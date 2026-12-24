import "server-only";

import { randomUUID } from "node:crypto";

import { createElement } from "react";
import { z } from "zod";

import { INBOX_EMAIL_CAPS } from "@/lib/inbox";
import { emailAppUrl } from "@/server/email/config";
import { sendEmail } from "@/server/email/send";
import { emailDisplayName } from "@/server/email/team";
import {
  ChecklistTasksEmail,
  checklistTasksSubject,
} from "@/server/email/templates/checklist-tasks";
import { createAdminSupabase } from "@/server/supabase/admin";

const answerSchema = z.object({
  repaired: z.number(),
  started: z.number(),
  caught_up: z.number(),
  closed: z.number(),
  failed: z.number(),
  more: z.boolean(),
  notices: z.array(
    z.object({
      user_id: z.uuid(),
      tasks: z.number(),
      people: z.number(),
    }),
  ),
});

export interface ChecklistsDailyResult {
  /** Lists the database couldn't start when somebody was added or ended, started now (System health counts them). */
  repaired: number;
  /** Lists left for the morning because many people were added or ended at once. */
  started: number;
  caughtUp: number;
  closed: number;
  failed: number;
  emailed: number;
}

/** At most this many calls for one company: 100 people's lists each. */
const MOST_CALLS = 25;
const COMPANIES = 500;

/**
 * Checklists' part of the 06:00 job (slice 2.3). Company by company, in calls of a second or two so that
 * nobody waits for one: the database puts lists right and closes old ones, and every call may say which
 * managers named on new lists have tasks. Each of them gets one email for all of theirs. Stops at `deadline`;
 * the next day takes what is left.
 */
export async function runChecklistsDaily(deadline: number): Promise<ChecklistsDailyResult> {
  const admin = createAdminSupabase({ channel: "system" });
  const result = { repaired: 0, started: 0, caughtUp: 0, closed: 0, failed: 0, emailed: 0 };
  let after: string | undefined;
  while (Date.now() < deadline) {
    const { data: companies, error } = await admin.rpc("checklists_companies", {
      p_after: after,
      p_limit: COMPANIES,
    });
    if (error) throw new Error(`Could not list the companies with checklists (${error.code})`);
    for (const organisationId of companies ?? []) {
      if (Date.now() >= deadline) break;
      const told = new Map<string, { tasks: number; people: number }>();
      for (let i = 0; i < MOST_CALLS && (i === 0 || Date.now() < deadline); i += 1) {
        const { data, error: failed } = await admin.rpc("checklists_daily", {
          p_organisation_id: organisationId,
        });
        if (failed) {
          // One company's trouble never stops the next one's.
          console.error("checklists.company_failed:", failed.code);
          result.failed += 1;
          break;
        }
        const day = answerSchema.parse(data);
        result.repaired += day.repaired;
        result.started += day.started;
        result.caughtUp += day.caught_up;
        result.closed += day.closed;
        result.failed += day.failed;
        for (const n of day.notices) {
          const had = told.get(n.user_id) ?? { tasks: 0, people: 0 };
          told.set(n.user_id, { tasks: had.tasks + n.tasks, people: had.people + n.people });
        }
        if (!day.more) break;
      }
      // Marked as told already, so these go even past the deadline: a few managers a company.
      for (const [userId, n] of told) {
        if (await emailTasks(admin, organisationId, userId, n)) result.emailed += 1;
      }
    }
    if ((companies ?? []).length < COMPANIES) break;
    after = companies!.at(-1);
  }
  return result;
}

async function emailTasks(
  admin: ReturnType<typeof createAdminSupabase>,
  organisationId: string,
  userId: string,
  n: { tasks: number; people: number },
): Promise<boolean> {
  try {
    const ref = randomUUID();
    const { data: user } = await admin.auth.admin.getUserById(userId);
    const to = user.user?.email;
    if (!to || !user.user?.email_confirmed_at || !z.email().safeParse(to).success) return false;
    const claim = await admin.rpc("claim_manager_email", {
      p_organisation_id: organisationId,
      p_kind: "checklist_tasks",
      p_ref_id: ref,
      p_recipients: 1,
      p_org_cap: INBOX_EMAIL_CAPS.perCompany,
      p_global_cap: INBOX_EMAIL_CAPS.overall,
    });
    if (claim.error) throw new Error(claim.error.code);
    // The day's emails are used up: the tasks are on Home and in the morning email once they are late.
    if (!claim.data) return false;
    const { data: org } = await admin
      .from("organisations")
      .select("name")
      .eq("id", organisationId)
      .maybeSingle();
    const appUrl = emailAppUrl();
    const sent = await sendEmail({
      to,
      subject: checklistTasksSubject(n.tasks),
      react: createElement(ChecklistTasksEmail, {
        organisationName: emailDisplayName(org?.name ?? null),
        tasks: n.tasks,
        people: n.people,
        listUrl: `${appUrl}/app/people/checklists?list=mine`,
        appUrl,
      }),
      tags: [{ name: "type", value: "checklist_tasks" }],
      idempotencyKey: `checklist-tasks/${ref}`,
    });
    return sent.status === "sent";
  } catch (error) {
    console.error("checklists.email_failed:", error instanceof Error ? error.name : "unknown");
    return false;
  }
}
