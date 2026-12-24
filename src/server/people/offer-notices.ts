import "server-only";

import { createElement } from "react";
import { z } from "zod";

import { OFFERS_PATH } from "@/lib/offers";
import { errorSummary } from "@/lib/observability/scrub";
import { emailAppUrl } from "@/server/email/config";
import { clientSenderName, sendClientEmail, sendEmail } from "@/server/email/send";
import { emailDisplayName } from "@/server/email/team";
import { OfferAnsweredEmail, offerAnsweredSubject } from "@/server/email/templates/offer-answered";
import { OfferLinkEmail, offerLinkSubject } from "@/server/email/templates/offer-link";
import { createAdminSupabase } from "@/server/supabase/admin";

import { finishAcceptedOffer } from "./offer-files";
import { newOfferSecret, offerUrl } from "./offer-links";

/**
 * Emails about job offers (slice 2.2b), counted apart from every other kind (private.offer_emails), so
 * offers never use up what security and approval emails need.
 *
 * - To the person: the link. This is the only place a link's secret ever goes: it is made here, its
 *   fingerprint recorded, and it is forgotten. The email names the company and who sent it, and says what they
 *   will be asked; never the job, the pay or their name, and nothing can be answered from it.
 * - To whoever sent the offer: that somebody answered one. Neither who, nor what they said.
 */
const PLATFORM_CAP = 40;

function platformCap(): number {
  const n = Number(process.env.OFFER_EMAIL_PLATFORM_CAP);
  return Number.isInteger(n) && n > 0 ? Math.min(n, 5000) : PLATFORM_CAP;
}

async function claim(organisationId: string): Promise<boolean> {
  const { data, error } = await createAdminSupabase({ channel: "system" }).rpc("claim_offer_email", {
    p_organisation_id: organisationId,
    p_platform_cap: platformCap(),
  });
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

/** Gives a link its secret and emails it. Says what became of it, which the offer's page shows. Never throws. */
export async function emailOfferLink(linkId: string): Promise<OfferDelivery> {
  const admin = createAdminSupabase({ channel: "system" });
  let delivery: OfferDelivery = "failed";
  try {
    const { secret, hash } = newOfferSecret();
    const { data, error } = await admin.rpc("arm_offer_link", {
      p_link_id: linkId,
      p_token_hash: hash,
    });
    if (error) throw new Error(`The link was not made (${error.code})`);
    const o = armedSchema.parse(data);
    if (await claim(o.organisation_id)) {
      const company = emailDisplayName(o.company_name) ?? "A company";
      const ours = clientSenderName(o.company_name).startsWith("Invoice via");
      const sent = await sendClientEmail({
        to: [o.email],
        companyName: ours ? null : o.company_name,
        subject: offerLinkSubject(company),
        react: createElement(OfferLinkEmail, {
          organisationName: company,
          senderName: emailDisplayName(o.signer_name) ?? "Somebody there",
          email: o.email,
          url: offerUrl(linkId, secret),
          expiresAt: o.expires_at,
          appUrl: emailAppUrl(),
        }),
        tags: [{ name: "type", value: "job_offer" }],
        idempotencyKey: `offer-link/${linkId}`,
      });
      delivery = sent.status === "sent" ? "sent" : "off";
    } else {
      delivery = "limit";
    }
  } catch (error) {
    console.error("offers.link_email_failed:", errorSummary(error));
  }
  const { error } = await admin.rpc("record_offer_delivery", {
    p_link_id: linkId,
    p_delivery: delivery,
  });
  if (error) console.error("offers.delivery_not_recorded:", error.code);
  return delivery;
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
      .select("offer_id, organisation_id, job_offers!letter_links_offer_fkey ( sent_by ), organisations ( name )")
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
    if (!(await claim(data.organisation_id))) return;
    const appUrl = emailAppUrl();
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
    });
  } catch (error) {
    console.error("offers.answered_email_failed:", errorSummary(error));
  }
}
