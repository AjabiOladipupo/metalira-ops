import "server-only";

import { z } from "zod";

import { isConfirmedBankApprover } from "@/lib/access";
import { COMPANY_BANK_APPROVERS } from "@/lib/company-bank";
import { formatDateTime } from "@/lib/dates";
import {
  sendCompanyBankAppliedEmail,
  sendCompanyBankApprovedEmail,
  sendCompanyBankApproverLeftEmail,
  sendCompanyBankRequestedEmail,
  sendCompanyBankSoloEmail,
  sendCompanyBankSoloReminderEmail,
} from "@/server/email/company-bank";
import { recipientsSeeingArea } from "@/server/identity/area-members";
import { createAdminSupabase } from "@/server/supabase/admin";

import { issueSoloCancelLink } from "./solo-bank-change";

/**
 * Emails about the company bank account (slice 2.3):
 * - requested: approvers (owner and finance, never the requester) when a request is waiting;
 * - approved: every owner and finance user when a second person approves, so a change nobody
 *   asked for can be stopped during the 72-hour hold;
 * - applied: every owner and finance user when an account takes effect (the first account during
 *   setup takes effect at once, so it gets only this one);
 * - solo (FP.3): instead of "approved", for a change the company's only approver confirmed alone:
 *   to the owner, with a cancel link that works without signing in until the 7-day hold ends.
 *   Metalira support is not told (owner decision, 2 Dec 2026).
 * - new member (owner decision, 3 Dec 2026): a change approved when the approver or the requester
 *   joined (or the approver became an owner or finance user) less than 7 days before waits 7 days; owners get the cancel-link email, finance users
 *   the approved email with the 7-day date.
 *
 * A held change (solo or new member) is not in force until its email went (security review M2):
 * the database refuses to apply it before then, and its row is marked only after at least one
 * owner's email was accepted, never on bad input or after giving up, and only while the hold
 * runs. One that never gets its email stays out of force and can be stopped in the app.
 *
 * All three are sweeps over the rows themselves, not hooks on the app's actions: a request or an
 * approval made straight against the Data API is announced just the same. Each row is marked
 * (`requested_notified_at`, `approved_notified_at`, `applied_notified_at`; only the secret key can
 * write them, and the trigger allows each once, for its own status) only after its emails went,
 * so a failed send is retried by the next sweep for up to NOTICE_RETRY_DAYS. Sends carry an
 * idempotency key per row, kind and recipient, so overlapping sweeps send each email once.
 *
 * Sweeps run after every change in the app (`after()`), when the bank account page loads, and
 * daily (`/api/cron/bank-detail-changes`; Vercel Hobby allows daily crons only), so an approval
 * made outside the app is announced within a day, well inside the 72-hour hold. They read
 * with the secret key because addresses live in Supabase Auth. A failed send is logged by error
 * name only, never with an address, a name or digits.
 */

type Admin = ReturnType<typeof createAdminSupabase>;

const DAY = 86_400_000;
/** How long a failed email is retried before the sweep gives up on it. */
export const NOTICE_RETRY_DAYS = 7;
/**
 * Security re-review L-2: a held change's cancel-link email counts only if it goes at least 24
 * hours before the hold ends (the database refuses to mark it later). The sweep stops sending 10
 * minutes earlier than that, so an email that goes is always one the database accepts. A change
 * whose email didn't go in time stays out of force until an approver stops it.
 */
export const HELD_EMAIL_MIN_LEAD_MS = DAY + 10 * 60_000;

function logFailure(what: string, error: unknown): void {
  console.error(`billing.${what}:`, error instanceof Error ? error.name : "unknown");
}

const COLUMNS =
  "id, organisation_id, requested_by, status, solo_change, new_approver_hold, bank_name, bank_account_last4, created_at, decided_at, applies_after, activated_at, organisations ( name )";

/** The company's owners' user ids. */
async function ownerIdsOf(admin: Admin, organisationId: string): Promise<Set<string>> {
  const { data, error } = await admin
    .from("memberships")
    .select("user_id")
    .eq("organisation_id", organisationId)
    .eq("role", "owner");
  if (error) throw new Error(`Could not read owners: ${error.code}`);
  return new Set((data ?? []).map((m) => m.user_id));
}

/**
 * Owner, super admin and confirmed finance members with a confirmed address, as
 * { userId, email }. A Finance holder an owner hasn't confirmed can't approve (CR.3), so they
 * aren't emailed.
 */
async function recipients(
  admin: Admin,
  organisationId: string,
  except: string | null,
  roles: readonly ("owner" | "super_admin" | "finance")[] = COMPANY_BANK_APPROVERS,
): Promise<{ userId: string; email: string }[]> {
  const { data, error } = await admin
    .from("memberships")
    .select("user_id, packs, payroll_approver_confirmed_at")
    .eq("organisation_id", organisationId)
    .overlaps("packs", [...roles]);
  if (error) throw new Error(`Could not read approvers: ${error.code}`);
  const ids = [
    ...new Set((data ?? []).filter((m) => isConfirmedBankApprover(m)).map((m) => m.user_id)),
  ].filter((id) => id !== except);
  const out: { userId: string; email: string }[] = [];
  // CR.4: the company bank account is part of Settings; a role that hides it isn't emailed.
  for (const userId of await recipientsSeeingArea(admin, organisationId, "settings", ids)) {
    const { data: user } = await admin.auth.admin.getUserById(userId);
    const email = user.user?.email;
    if (email && user.user?.email_confirmed_at) out.push({ userId, email });
  }
  return out;
}

type Kind = "requested" | "approved" | "applied";

const KINDS: Record<
  Kind,
  {
    statuses: ("pending" | "approved" | "active" | "retired")[];
    column: "requested_notified_at" | "approved_notified_at" | "applied_notified_at";
  }
> = {
  requested: { statuses: ["pending"], column: "requested_notified_at" },
  approved: { statuses: ["approved"], column: "approved_notified_at" },
  // A replaced account nobody was told about is marked without an email.
  applied: { statuses: ["active", "retired"], column: "applied_notified_at" },
};

function markPatch(kind: Kind, at: string) {
  switch (kind) {
    case "requested":
      return { requested_notified_at: at };
    case "approved":
      return { approved_notified_at: at };
    case "applied":
      return { applied_notified_at: at };
  }
}

/**
 * Sends one kind of email for every row that needs it and marks each row once its emails went.
 * `organisationId` null sweeps every organisation (cron routes only). Returns emails sent.
 */
async function sweep(kind: Kind, organisationId: string | null): Promise<number> {
  const { statuses, column } = KINDS[kind];
  try {
    const admin = createAdminSupabase();
    let query = admin
      .from("organisation_bank_accounts")
      .select(COLUMNS)
      .in("status", statuses)
      .is(column, null)
      .order("created_at")
      .limit(200);
    if (organisationId) query = query.eq("organisation_id", organisationId);
    const { data: due, error } = await query;
    if (error) throw new Error(`Could not read bank accounts: ${error.code}`);

    let sent = 0;
    for (const row of due ?? []) {
      if (!row.organisations) continue;
      const held = kind === "approved" && (row.solo_change || row.new_approver_hold);
      let delivered = true;
      // Held changes: owners' cancel-link emails accepted (at least one is needed to mark it).
      let ownersReached = 0;
      let ownerIds = new Set<string>();
      try {
        const common = {
          accountId: row.id,
          organisationName: row.organisations.name,
          bankName: row.bank_name,
          last4: row.bank_account_last4,
        };
        let send: ((to: { userId: string; email: string }) => Promise<unknown>) | null = null;
        let except: string | null = null;
        let roles: readonly ("owner" | "super_admin" | "finance")[] = COMPANY_BANK_APPROVERS;
        if (kind === "requested") {
          const { data: profile } = await admin
            .from("profiles")
            .select("full_name")
            .eq("user_id", row.requested_by)
            .maybeSingle();
          const requesterName = profile?.full_name?.trim() || null;
          except = row.requested_by;
          send = (to) =>
            sendCompanyBankRequestedEmail({
              ...common,
              to: to.email,
              recipientId: to.userId,
              requesterName,
            });
        } else if (kind === "approved" && row.applies_after && held) {
          // A cancel link is useful only with a day of the hold left (L-2); after that, nothing to
          // send (the database keeps the change out of force; it can be stopped in the app).
          if (Date.parse(row.applies_after) - Date.now() > HELD_EMAIL_MIN_LEAD_MS) {
            const at = formatDateTime(row.applies_after);
            const newMember = row.new_approver_hold;
            ownerIds = await ownerIdsOf(admin, row.organisation_id);
            // Solo: the owner only. New member: owners with the cancel link, finance users told.
            roles = newMember ? COMPANY_BANK_APPROVERS : ["owner"];
            send = async (to) =>
              ownerIds.has(to.userId)
                ? sendCompanyBankSoloEmail({
                    ...common,
                    to: to.email,
                    recipientId: to.userId,
                    at,
                    holdEndsAt: row.applies_after!,
                    cancelUrl: await issueSoloCancelLink(admin, row.id, to.userId),
                    newMember,
                  })
                : sendCompanyBankApprovedEmail({
                    ...common,
                    to: to.email,
                    recipientId: to.userId,
                    at,
                    newMember,
                  });
          } else {
            continue;
          }
        } else if (kind === "approved" && row.applies_after) {
          const at = formatDateTime(row.applies_after);
          send = (to) =>
            sendCompanyBankApprovedEmail({ ...common, to: to.email, recipientId: to.userId, at });
        } else if (kind === "applied" && row.status === "active" && row.activated_at) {
          const at = formatDateTime(row.activated_at);
          send = (to) =>
            sendCompanyBankAppliedEmail({ ...common, to: to.email, recipientId: to.userId, at });
        }
        if (send) {
          for (const to of await recipients(admin, row.organisation_id, except, roles)) {
            try {
              await send(to);
              sent += 1;
              if (ownerIds.has(to.userId)) ownersReached += 1;
            } catch (sendError) {
              logFailure(`company_bank_${kind}_email_failed`, sendError);
              // Bad input never becomes good: don't retry it forever. A held change is never
              // marked without its email (security review M2).
              if (held || !(sendError instanceof z.ZodError)) delivered = false;
            }
          }
        }
      } catch (readError) {
        logFailure(`company_bank_${kind}_notice_failed`, readError);
        delivered = false;
      }

      const since = Date.parse(
        (kind === "requested" ? row.created_at : (row.decided_at ?? row.created_at)) ?? "",
      );
      // A held change counts as announced only once an owner's cancel-link email was accepted,
      // and is never given up on (it then stays out of force).
      if (held && (!delivered || ownersReached === 0)) continue;
      const givenUp = !delivered && Date.now() - since > NOTICE_RETRY_DAYS * DAY;
      if (!delivered && !givenUp) continue;
      const { error: markError } = await admin
        .from("organisation_bank_accounts")
        .update(markPatch(kind, new Date().toISOString()))
        .eq("id", row.id)
        .eq("status", row.status)
        .is(column, null);
      if (markError) logFailure(`company_bank_${kind}_mark_failed`, markError);
    }
    return sent;
  } catch (error) {
    logFailure(`company_bank_${kind}_notice_failed`, error);
    return 0;
  }
}

/**
 * FP.3 (owner decision, 3 Dec 2026): the reminder to every owner about a day before a solo
 * change's 7-day hold ends, with the same cancel link. The database lists holds ending within 36
 * hours whose reminder hasn't gone (the daily job always lands 12 to 36 hours ahead) and records
 * each one once its emails went; a failed send is retried by the next sweep while the hold runs.
 * Returns emails sent.
 */
export async function sendSoloReminders(organisationId: string | null): Promise<number> {
  let sent = 0;
  try {
    const admin = createAdminSupabase();
    const { data: due, error } = await admin.rpc("solo_bank_reminders_due", {
      p_organisation_id: organisationId as string,
    });
    if (error) throw new Error(`Could not read reminders: ${error.code}`);
    for (const row of due ?? []) {
      let delivered = true;
      try {
        const at = formatDateTime(row.applies_after);
        for (const to of await recipients(admin, row.organisation_id, null, ["owner"])) {
          try {
            await sendCompanyBankSoloReminderEmail({
              to: to.email,
              recipientId: to.userId,
              accountId: row.account_id,
              organisationName: row.organisation_name,
              bankName: row.bank_name,
              last4: row.bank_account_last4,
              at,
              holdEndsAt: row.applies_after,
              cancelUrl: await issueSoloCancelLink(admin, row.account_id, to.userId),
              newMember: row.new_approver_hold,
            });
            sent += 1;
          } catch (sendError) {
            logFailure("company_bank_solo_reminder_email_failed", sendError);
            if (!(sendError instanceof z.ZodError)) delivered = false;
          }
        }
      } catch (readError) {
        logFailure("company_bank_solo_reminder_failed", readError);
        delivered = false;
      }
      if (!delivered) continue;
      const { error: markError } = await admin.rpc("mark_solo_bank_reminder_sent", {
        p_account_id: row.account_id,
        p_hold_ends_at: row.applies_after,
      });
      if (markError) logFailure("company_bank_solo_reminder_mark_failed", markError);
    }
  } catch (error) {
    logFailure("company_bank_solo_reminder_failed", error);
  }
  return sent;
}

/**
 * FP.3 (security review H2): tells an owner or finance user who was removed or demoted, leaving
 * the company with one approver or none, so they can raise the alarm if they didn't expect it.
 * The database records every such change, whatever path made it; each is announced once, and a
 * failed send is retried for 7 days. Returns emails sent.
 */
export async function sendApproverLeftNotices(organisationId: string | null): Promise<number> {
  let sent = 0;
  try {
    const admin = createAdminSupabase();
    const { data: due, error } = await admin.rpc("company_bank_approver_departures_due", {
      p_organisation_id: organisationId as string,
    });
    if (error) throw new Error(`Could not read departures: ${error.code}`);
    for (const row of due ?? []) {
      let delivered = true;
      try {
        const { data: user } = await admin.auth.admin.getUserById(row.user_id);
        const email = user.user?.email;
        // No confirmed address (or the user is gone): nothing to send, nothing to retry.
        if (email && user.user?.email_confirmed_at) {
          await sendCompanyBankApproverLeftEmail({
            to: email,
            departureId: row.id,
            organisationName: row.organisation_name,
            removed: row.new_role === null,
          });
          sent += 1;
        }
      } catch (sendError) {
        logFailure("company_bank_approver_left_email_failed", sendError);
        if (!(sendError instanceof z.ZodError)) delivered = false;
      }
      if (!delivered) continue;
      const { error: markError } = await admin.rpc(
        "mark_company_bank_approver_departure_notified",
        {
          p_id: row.id,
        },
      );
      if (markError) logFailure("company_bank_approver_left_mark_failed", markError);
    }
  } catch (error) {
    logFailure("company_bank_approver_left_failed", error);
  }
  return sent;
}

/**
 * Every company bank account email that is due, for one organisation or (null, cron routes
 * only) all of them. Safe to call any number of times.
 */
export async function sendCompanyBankNotices(organisationId: string | null): Promise<{
  requested: number;
  approved: number;
  applied: number;
  reminded: number;
  approverLeft: number;
}> {
  const requested = await sweep("requested", organisationId);
  const approved = await sweep("approved", organisationId);
  const applied = await sweep("applied", organisationId);
  const reminded = await sendSoloReminders(organisationId);
  const approverLeft = await sendApproverLeftNotices(organisationId);
  return { requested, approved, applied, reminded, approverLeft };
}

/**
 * The scheduled job (daily, with the bank-change route): applies every
 * account whose hold has ended, in case pg_cron is not running, then sends every email due.
 */
export async function runCompanyBankJob(): Promise<{
  applied: number;
  notified: Awaited<ReturnType<typeof sendCompanyBankNotices>>;
}> {
  let applied = 0;
  try {
    const admin = createAdminSupabase();
    // No signed-in user: the database allows every organisation (null) for the secret key only.
    const { data, error } = await admin.rpc("apply_due_org_bank_accounts", {
      p_organisation_id: null as unknown as string,
    });
    if (error) throw new Error(`Could not apply bank accounts: ${error.code}`);
    applied = data ?? 0;
  } catch (error) {
    logFailure("company_bank_apply_job_failed", error);
  }
  const notified = await sendCompanyBankNotices(null);
  return { applied, notified };
}
