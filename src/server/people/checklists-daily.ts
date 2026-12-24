import "server-only";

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
      organisation_id: z.uuid(),
      user_id: z.uuid(),
      ref_id: z.uuid(),
      tasks: z.number(),
      people: z.number(),
    }),
  ),
});
type Notice = z.output<typeof answerSchema>["notices"][number];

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

/** At most this many calls: 200 people's lists each. */
const MOST_CALLS = 25;

/**
 * Checklists' part of the 06:00 job (slice 2.3): the database puts lists right and closes old ones, then each
 * manager named on a new list gets one email for all their new tasks. Stops at `deadline`; the next day
 * takes what is left.
 */
export async function runChecklistsDaily(deadline: number): Promise<ChecklistsDailyResult> {
  const admin = createAdminSupabase({ channel: "system" });
  const result = { repaired: 0, started: 0, caughtUp: 0, closed: 0, failed: 0, emailed: 0 };
  const notices: Notice[] = [];
  for (let i = 0; i < MOST_CALLS && (i === 0 || Date.now() < deadline); i += 1) {
    const { data, error } = await admin.rpc("checklists_daily");
    if (error) throw new Error(`The daily checklists run failed (${error.code})`);
    const day = answerSchema.parse(data);
    result.repaired += day.repaired;
    result.started += day.started;
    result.caughtUp += day.caught_up;
    result.closed += day.closed;
    result.failed += day.failed;
    notices.push(...day.notices);
    if (!day.more) break;
  }
  for (const n of notices) {
    if (Date.now() >= deadline) break;
    if (await emailTasks(admin, n)) result.emailed += 1;
  }
  return result;
}

async function emailTasks(
  admin: ReturnType<typeof createAdminSupabase>,
  n: Notice,
): Promise<boolean> {
  try {
    const { data: user } = await admin.auth.admin.getUserById(n.user_id);
    const to = user.user?.email;
    if (!to || !user.user?.email_confirmed_at || !z.email().safeParse(to).success) return false;
    const claim = await admin.rpc("claim_manager_email", {
      p_organisation_id: n.organisation_id,
      p_kind: "checklist_tasks",
      p_ref_id: n.ref_id,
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
      .eq("id", n.organisation_id)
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
      idempotencyKey: `checklist-tasks/${n.ref_id}`,
    });
    return sent.status === "sent";
  } catch (error) {
    console.error("checklists.email_failed:", error instanceof Error ? error.name : "unknown");
    return false;
  }
}
