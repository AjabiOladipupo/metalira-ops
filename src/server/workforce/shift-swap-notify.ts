import "server-only";

import { createElement } from "react";
import { z } from "zod";

import { INBOX_EMAIL_CAPS } from "@/lib/inbox";
import { formatShiftHours, formatShortDay } from "@/lib/roster";
import { emailAppUrl } from "@/server/email/config";
import { sendEmail } from "@/server/email/send";
import { emailDisplayName } from "@/server/email/team";
import { ShiftSwapEmail, shiftSwapSubject } from "@/server/email/templates/shift-swap";
import { createAdminSupabase } from "@/server/supabase/admin";

import { AlreadyNotifiedError, notifyWorker } from "./notify";

/**
 * Shift swap notices (slice 3.1; rule 8: in-app and email only). Workers get an inbox item, and an email
 * within the worker caps; a colleague's offer is told in the app only, since a worker's tap sends it to
 * many people. The managers who can decide have no inbox: they are emailed within the shared
 * manager caps, and the request waits on Home and the rota either way.
 *
 * Runs after the change has committed. The database says who to tell (`shift_swap_notice`, secret key
 * only), read back by id, never from request input. Never undoes anything; logs error names only.
 */

export type SwapEvent =
  "offered" | "open_posted" | "asked" | "accepted" | "refused" | "declined" | "approved" | "closed";

const facts = z.object({
  offer_id: z.uuid(),
  kind: z.enum(["give", "swap", "open"]),
  shift: z.object({
    date: z.string(),
    starts_at: z.string(),
    ends_at: z.string(),
    post_name: z.string(),
    site_name: z.string(),
  }),
  time_zone: z.string(),
  company: z.string().nullable(),
  from_worker_id: z.uuid().nullable(),
  from_name: z.string().nullable(),
  claim_worker_id: z.uuid().nullable(),
  claim_name: z.string().nullable(),
  claim_status: z.string().nullable(),
  reason: z.string().nullable(),
  workers: z.array(z.uuid()),
  managers: z.array(z.uuid()),
  repeat: z.boolean(),
  emails_left: z.number(),
});
type Facts = z.output<typeof facts>;

/** The words each person reads. Pure; exported for tests. */
export function swapMessage(
  event: SwapEvent,
  f: Facts,
  workerId: string,
): { title: string; body: string } {
  const when = `${formatShortDay(f.shift.date)}, ${formatShiftHours(f.shift.starts_at, f.shift.ends_at, f.time_zone)} at ${f.shift.site_name}`;
  const other = f.claim_name ?? "A colleague";
  switch (event) {
    case "offered":
      return f.kind === "swap"
        ? { title: "A colleague wants to swap a shift", body: `${f.from_name}: ${when}.` }
        : { title: "A shift is going", body: `${f.from_name} is giving away ${when}.` };
    case "open_posted":
      return { title: "An open shift", body: `${when}. Ask for it if you want it.` };
    case "asked":
      return f.kind === "swap"
        ? {
            title: `${other} wants to swap with you`,
            body: `For your shift on ${when}. Say yes or no.`,
          }
        : { title: `${other} asked for your shift`, body: `${when}. A manager decides.` };
    case "accepted":
      return { title: "Your swap was accepted", body: `${when}. A manager decides next.` };
    case "refused":
      return { title: "Your swap was not accepted", body: `${when}. Nothing changes.` };
    case "declined":
      return {
        title: "Your request was declined",
        body: f.reason ? `${when}. ${f.reason}` : `${when}. Nothing changes.`,
      };
    case "approved":
      if (f.kind === "swap") {
        return { title: "Your swap is approved", body: `${when}. Check My shifts.` };
      }
      return workerId === f.claim_worker_id
        ? { title: "The shift is yours", body: `${when}. It is on your rota.` }
        : {
            title: "Your shift was handed over",
            body: `${other} now works ${when}. You are no longer on it.`,
          };
    case "closed":
      return { title: "A shift request closed", body: `${when} is no longer open to you.` };
  }
}

async function emailManagers(
  admin: ReturnType<typeof createAdminSupabase>,
  organisationId: string,
  claimId: string,
  f: Facts,
  emailsLeft: number,
): Promise<void> {
  const addresses: string[] = [];
  for (const userId of f.managers.slice(0, Math.min(5, emailsLeft))) {
    const { data } = await admin.auth.admin.getUserById(userId);
    const to = data.user?.email;
    if (to && data.user?.email_confirmed_at && z.email().safeParse(to).success) addresses.push(to);
  }
  if (addresses.length === 0) return;
  const claim = await admin.rpc("claim_manager_email", {
    p_organisation_id: organisationId,
    p_kind: "shift_swap",
    p_ref_id: claimId,
    p_recipients: addresses.length,
    p_org_cap: INBOX_EMAIL_CAPS.perCompany,
    p_global_cap: INBOX_EMAIL_CAPS.overall,
  });
  if (claim.error) throw new Error(`Could not check the email caps (${claim.error.code})`);
  if (!claim.data) return;
  const appUrl = emailAppUrl();
  const organisationName = emailDisplayName(f.company);
  const who = emailDisplayName(f.claim_name) || "A worker";
  for (const [i, to] of addresses.entries()) {
    await sendEmail({
      to,
      subject: shiftSwapSubject(organisationName),
      react: createElement(ShiftSwapEmail, {
        organisationName,
        workerName: who,
        shiftLine: `${formatShortDay(f.shift.date)}, ${formatShiftHours(f.shift.starts_at, f.shift.ends_at, f.time_zone)}`,
        openUrl: `${appUrl}/app/roster/swaps`,
        appUrl,
      }),
      tags: [{ name: "type", value: "shift_swap" }],
      idempotencyKey: `shift-swap/${claimId}/${i}`,
    });
  }
}

/**
 * Tells whoever the database names about one change. `organisationId` comes from the verified session.
 * `publications` carries the new rota version of each site, so "Send notices again" doesn't tell the
 * same people twice.
 */
export async function notifyShiftSwap(
  organisationId: string,
  event: SwapEvent,
  ids: { offerId?: string; claimId?: string },
  publications: Record<string, string> = {},
): Promise<void> {
  try {
    z.uuid().parse(organisationId);
    const admin = createAdminSupabase({ channel: "system" });
    const { data, error } = await admin.rpc("shift_swap_notice", {
      p_organisation_id: organisationId,
      p_offer_id: (ids.offerId ?? null) as string,
      p_claim_id: (ids.claimId ?? null) as string,
      p_event: event === "open_posted" ? "offered" : event,
    });
    if (error) throw new Error(`Could not read the shift notice (${error.code})`);
    const parsed = facts.safeParse(data);
    if (!parsed.success) return;
    const f = parsed.data;
    const publicationId = Object.values(publications)[0];
    // Offers to colleagues, repeats and anything past the day's share for swap emails: app only.
    const quiet = event === "offered" || f.repeat;
    let left = f.emails_left;
    for (const workerId of f.workers) {
      const message = swapMessage(event, f, workerId);
      try {
        const sent = await notifyWorker(
          organisationId,
          workerId,
          { kind: "shift_swap", ...message, link: "/m/swaps" },
          {
            inAppOnly: quiet || left <= 0,
            ...(publicationId && event === "approved"
              ? { rosterPublicationId: publicationId }
              : {}),
          },
        );
        if (sent.email === "sent") left -= 1;
      } catch (e) {
        if (e instanceof AlreadyNotifiedError) continue;
        console.error("shift_swaps.notify_failed:", e instanceof Error ? e.name : "unknown error");
      }
    }
    if (ids.claimId && f.managers.length > 0) {
      await emailManagers(admin, organisationId, ids.claimId, f, left);
    }
  } catch (e) {
    console.error("shift_swaps.notice_failed:", e instanceof Error ? e.name : "unknown error");
  }
}
