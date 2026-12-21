import "server-only";

import { createElement } from "react";
import { z } from "zod";

import { formatDate, todayIn } from "@/lib/dates";
import { INBOX_EMAIL_CAPS } from "@/lib/inbox";
import { writtenStatementDue } from "@/lib/probation";
import { emailAppUrl } from "@/server/email/config";
import { sendEmail } from "@/server/email/send";
import { emailDisplayName } from "@/server/email/team";
import { ProbationDueEmail, probationDueSubject } from "@/server/email/templates/probation-due";
import { usersCoveredByDigest, type DigestCoverage } from "@/server/home/daily-digest";
import { recipientsSeeingArea } from "@/server/identity/area-members";
import { createAdminSupabase } from "@/server/supabase/admin";

import { pickProbationRecipients } from "./probation-recipients";

/**
 * The probation reminder (slice L2.18; docs/RULES_NIGERIA.md "Probation presets": "a reminder
 * goes to HR 14 days before the end date"). Run from the daily cron route
 * (/api/cron/query-reminders) after the query reminders. For each undecided probation of an
 * employee still working, within 14 days of its end or past it, that has had no reminder
 * (public.probation_reminders_due), one email to the company's HR (else its owners and super
 * admins), at most 5, never a custom role hiding People and never the employee themselves. The
 * email also gives the Labour Act s.7 written statement's date (3 months from the start).
 *
 * Slice 11.14: a manager who has the morning email on and gets its probations row isn't emailed
 * here (that email lists the probations to decide each morning). The reminder is still recorded
 * once (a claim for the rest, or for one place when everyone is spared), so the list of due
 * reminders moves on.
 *
 * Managers have no inbox yet (docs/PHASE_4.md), so the in-app notice is the "to decide" badge on
 * People and the Probation page. Inside the shared caps: one public.claim_manager_email per
 * probation (kind `probation_due`), so it is reminded once; a claim the caps refuse is tried
 * again the next day. Logs counts and error names only, never names.
 */

type Admin = ReturnType<typeof createAdminSupabase>;

const PASS = 100;

export interface ProbationReminderResult {
  due: number;
  emailed: number;
  skipped: number;
  failed: number;
}

async function addressesFor(
  admin: Admin,
  organisationId: string,
  workerId: string,
  coverage?: DigestCoverage,
): Promise<{ addresses: string[]; spared: number }> {
  const { data, error } = await admin
    .from("memberships")
    .select("user_id, packs, worker_id")
    .eq("organisation_id", organisationId)
    .overlaps("packs", ["owner", "super_admin", "hr"]);
  if (error) throw new Error(`Could not read managers (${error.code})`);
  const members = (data ?? []).map((m) => ({
    userId: m.user_id,
    packs: (m.packs ?? []) as readonly string[],
    workerId: m.worker_id,
  }));
  const seeing = new Set(
    await recipientsSeeingArea(
      admin,
      organisationId,
      "people",
      members.map((m) => m.userId),
    ),
  );
  const users = pickProbationRecipients(
    members.filter((m) => seeing.has(m.userId)),
    workerId,
  );
  const covered = await usersCoveredByDigest(
    organisationId,
    users,
    "probation_due",
    admin,
    coverage,
  );
  const addresses: string[] = [];
  for (const userId of users) {
    if (covered.has(userId)) continue;
    const { data: user } = await admin.auth.admin.getUserById(userId);
    const to = user.user?.email;
    if (to && user.user?.email_confirmed_at && z.email().safeParse(to).success) {
      if (!addresses.some((a) => a.toLowerCase() === to.toLowerCase())) addresses.push(to);
    }
  }
  return { addresses, spared: covered.size };
}

export async function runProbationReminders(
  options: { coverage?: DigestCoverage } = {},
): Promise<ProbationReminderResult> {
  const admin = createAdminSupabase({ channel: "system" });
  const result: ProbationReminderResult = { due: 0, emailed: 0, skipped: 0, failed: 0 };
  const { data, error } = await admin.rpc("probation_reminders_due", { p_limit: PASS });
  if (error) throw new Error(`Could not list probations (${error.code})`);
  const appUrl = emailAppUrl();
  const orgs = new Map<string, { name: string | null; timezone: string | null }>();

  for (const row of data ?? []) {
    result.due += 1;
    try {
      const { addresses, spared } = await addressesFor(
        admin,
        row.organisation_id,
        row.worker_id,
        options.coverage,
      );
      if (addresses.length === 0 && spared === 0) {
        result.skipped += 1;
        continue;
      }
      const claim = await admin.rpc("claim_manager_email", {
        p_organisation_id: row.organisation_id,
        p_kind: "probation_due",
        p_ref_id: row.probation_id,
        p_recipients: Math.max(1, addresses.length),
        p_org_cap: INBOX_EMAIL_CAPS.perCompany,
        p_global_cap: INBOX_EMAIL_CAPS.overall,
      });
      if (claim.error) throw new Error(`Could not check the email caps (${claim.error.code})`);
      if (!claim.data || addresses.length === 0) {
        result.skipped += 1;
        continue;
      }
      let org = orgs.get(row.organisation_id);
      if (!org) {
        const { data: found } = await admin
          .from("organisations")
          .select("name, timezone")
          .eq("id", row.organisation_id)
          .maybeSingle();
        org = { name: found?.name ?? null, timezone: found?.timezone ?? null };
        orgs.set(row.organisation_id, org);
      }
      const today = todayIn(org.timezone ?? "Africa/Lagos");
      const overdue = row.ends_on < today;
      const name = emailDisplayName(`${row.first_name} ${row.last_name}`.trim()) ?? "An employee";
      const employee = `${name} (${row.staff_id})`;
      for (const [i, to] of addresses.entries()) {
        try {
          await sendEmail({
            to,
            subject: probationDueSubject(employee, overdue),
            react: createElement(ProbationDueEmail, {
              organisationName: emailDisplayName(org.name),
              employee,
              endsOn: formatDate(row.ends_on),
              overdue,
              statementDue: formatDate(writtenStatementDue(row.starts_on)),
              employeeUrl: `${appUrl}/app/people/${row.worker_id}#probation`,
              appUrl,
            }),
            tags: [{ name: "type", value: "probation_due" }],
            idempotencyKey: `probation-due/${row.probation_id}/${i}`,
          });
          result.emailed += 1;
        } catch (sendError) {
          result.failed += 1;
          console.error(
            "people.probation_email_failed:",
            sendError instanceof Error ? sendError.name : "unknown",
          );
        }
      }
    } catch (rowError) {
      result.failed += 1;
      console.error(
        "people.probation_reminder_failed:",
        rowError instanceof Error ? rowError.name : "unknown",
      );
    }
  }
  return result;
}
