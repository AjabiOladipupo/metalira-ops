import "server-only";

import { createElement } from "react";
import { z } from "zod";

import { OFFERS_PATH } from "@/lib/offers";
import { errorSummary } from "@/lib/observability/scrub";
import { emailAppUrl } from "@/server/email/config";
import { namesMetalira, sendClientEmail, sendEmail } from "@/server/email/send";
import { emailDisplayName } from "@/server/email/team";
import { OfferAnsweredEmail, offerAnsweredSubject } from "@/server/email/templates/offer-answered";
import { OfferLinkEmail, offerLinkSubject } from "@/server/email/templates/offer-link";
import { offerReportEmail } from "@/server/people/offer-report";
import { createAdminSupabase } from "@/server/supabase/admin";

import { finishAcceptedOffer } from "./offer-files";
import { newOfferSecret, offerUrl } from "./offer-links";

/**
 * Emails about job offers (slice 2.2b), counted apart from every other kind (private.offer_emails), and from each
 * other, so offers never use up what security and approval emails need. One that fails gives its place back.
 *
 * - To the person: the link. This is the only place a link's secret ever goes: it is made here, its
 *   fingerprint recorded, and it is forgotten. The email names the company and who sent it, and says what they
 *   will be asked; never the job, the pay or their name, and nothing can be answered from it.
 * - To whoever sent the offer: that somebody answered one. Neither who, nor what they said.
 */
const PLATFORM_CAP = 40;

/**
 * Offers' share of the day's emails for the whole platform, links and answer notices together: 25 and 15 of 40, so
 * offers never use most of a small email plan (100 a day). OFFER_EMAIL_PLATFORM_CAP raises the total on a paid plan.
 */
export function offerPlatformCap(
  kind: "link" | "answer",
  raw = process.env.OFFER_EMAIL_PLATFORM_CAP,
): number {
  const n = Number(raw);
  const total = Number.isInteger(n) && n > 1 ? Math.min(n, 5000) : PLATFORM_CAP;
  const links = Math.round((total * 5) / 8);
  return kind === "link" ? links : total - links;
}

async function claimAnswer(organisationId: string, offerId: string): Promise<boolean> {
  const { data, error } = await createAdminSupabase({ channel: "system" }).rpc(
    "claim_offer_email",
    {
      p_organisation_id: organisationId,
      p_kind: "answer",
      p_ref: offerId,
      p_platform_cap: offerPlatformCap("answer"),
    },
  );
  if (error) throw new Error(`Could not check the day's emails (${error.code})`);
  return data === true;
}

export type OfferDelivery = "sent" | "failed" | "limit" | "off";

const armedSchema = z.object({
  organisation_id: z.uuid(),
  offer_id: z.uuid(),
  email: z.email(),
  signer_name: z.string(),
  company_name: z.string(),
  expires_at: z.string(),
});

/** A company's or a person's name for an email, or a plain word: never one that passes for Metalira. */
const shownName = (name: string, otherwise: string) =>
  namesMetalira(name) ? otherwise : (emailDisplayName(name) ?? otherwise);

/**
 * Takes one of the day's emails, gives a link its secret and emails it. Says what became of it, which the offer's page
 * shows, and whether a link sent before still works: it does until this one's email has gone. Never throws.
 */
export async function emailOfferLink(
  linkId: string,
): Promise<{ delivery: OfferDelivery; olderWorks: boolean }> {
  const admin = createAdminSupabase({ channel: "system" });
  let delivery: OfferDelivery = "failed";
  try {
    const { secret, hash } = newOfferSecret();
    const { data, error } = await admin.rpc("arm_offer_link", {
      p_link_id: linkId,
      p_token_hash: hash,
      p_platform_cap: offerPlatformCap("link"),
    });
    if (error) throw new Error(`The link was not made (${error.code})`);
    if (!data) {
      delivery = "limit";
    } else {
      const o = armedSchema.parse(data);
      const company = shownName(o.company_name, "A company");
      const sent = await sendClientEmail({
        to: [o.email],
        organisationId: o.organisation_id,
        companyName: namesMetalira(o.company_name) ? null : o.company_name,
        subject: offerLinkSubject(company),
        react: createElement(OfferLinkEmail, {
          organisationName: company,
          senderName: shownName(o.signer_name, "Somebody there"),
          email: o.email,
          url: offerUrl(linkId, secret),
          expiresAt: o.expires_at,
          appUrl: emailAppUrl(),
          reportEmail: offerReportEmail(),
        }),
        tags: [{ name: "type", value: "job_offer" }],
        idempotencyKey: `offer-link/${linkId}`,
      });
      delivery = sent.status === "sent" ? "sent" : "off";
    }
  } catch (error) {
    console.error("offers.link_email_failed:", errorSummary(error));
  }
  if (delivery !== "limit") {
    const { error } = await admin.rpc("record_offer_delivery", {
      p_link_id: linkId,
      p_delivery: delivery,
    });
    if (error) console.error("offers.delivery_not_recorded:", error.code);
  }
  return { delivery, olderWorks: delivery !== "sent" && (await anotherWorks(linkId)) };
}

async function anotherWorks(linkId: string): Promise<boolean> {
  const admin = createAdminSupabase({ channel: "system" });
  const { data: link } = await admin
    .from("letter_links")
    .select("offer_id")
    .eq("id", linkId)
    .maybeSingle();
  if (!link) return false;
  const { count } = await admin
    .from("letter_links")
    .select("id", { count: "exact", head: true })
    .eq("offer_id", link.offer_id)
    .eq("delivery", "sent")
    .is("ended_at", null)
    .gt("expires_at", new Date().toISOString());
  return (count ?? 0) > 0;
}

/** After somebody answered: their accepted copy, then a word to whoever sent it. Never throws. */
export async function afterOfferAnswered(
  linkId: string,
  outcome: "accepted" | "declined",
): Promise<void> {
  try {
    const admin = createAdminSupabase({ channel: "system" });
    const { data, error } = await admin
      .from("letter_links")
      .select(
        "offer_id, organisation_id, job_offers!letter_links_offer_fkey ( sent_by ), organisations ( name )",
      )
      .eq("id", linkId)
      .maybeSingle();
    if (error || !data) throw new Error(error?.code ?? "gone");
    if (outcome === "accepted") {
      await finishAcceptedOffer(data.organisation_id, data.offer_id, false);
    }
    const sentBy = data.job_offers?.sent_by;
    if (!sentBy) return;
    // Still somebody who may know of offers: who left, or lost the role, is told nothing.
    const { data: member } = await admin
      .from("memberships")
      .select("packs")
      .eq("organisation_id", data.organisation_id)
      .eq("user_id", sentBy)
      .maybeSingle();
    if (!member?.packs.some((p) => ["owner", "super_admin", "hr"].includes(p))) return;
    const { data: user } = await admin.auth.admin.getUserById(sentBy);
    const to = user.user?.email;
    if (!to || !user.user?.email_confirmed_at || !z.email().safeParse(to).success) return;
    if (!(await claimAnswer(data.organisation_id, data.offer_id))) return;
    const appUrl = emailAppUrl();
    let sent = false;
    try {
      sent =
        (
          await sendEmail({
            to,
            subject: offerAnsweredSubject(),
            react: createElement(OfferAnsweredEmail, {
              organisationName: emailDisplayName(data.organisations?.name ?? null),
              offersUrl: `${appUrl}${OFFERS_PATH}?list=all`,
              appUrl,
            }),
            tags: [{ name: "type", value: "offer_answered" }],
            idempotencyKey: `offer-answered/${data.offer_id}`,
          })
        ).status === "sent";
    } finally {
      // One that didn't go uses nothing up.
      if (!sent) {
        await admin.rpc("release_offer_email", { p_kind: "answer", p_ref: data.offer_id });
      }
    }
  } catch (error) {
    console.error("offers.answered_email_failed:", errorSummary(error));
  }
}
