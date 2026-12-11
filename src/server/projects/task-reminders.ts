import "server-only";

import { createElement } from "react";
import { z } from "zod";

import { formatDate } from "@/lib/dates";
import { INBOX_EMAIL_CAPS } from "@/lib/inbox";
import { emailAppUrl } from "@/server/email/config";
import { sendEmail } from "@/server/email/send";
import { emailDisplayName } from "@/server/email/team";
import { TasksOverdueEmail, tasksOverdueSubject } from "@/server/email/templates/tasks-overdue";
import { createAdminSupabase } from "@/server/supabase/admin";
import { notifyWorker } from "@/server/workforce/notify";

/**
 * Overdue project-task reminders (slice 8.1), from the daily cron route
 * (/api/cron/query-reminders) after the low-stock digest. public.claim_project_task_reminders
 * picks the open tasks of planning or active projects past their deadline (in each company's own
 * time zone) with no reminder in the last 7 days, and records one reminder row per task for
 * today (unique: once per task per day at most, even if two runs overlap). Then each assignee is
 * told once for all of theirs:
 *
 * - a worker: one inbox item linking to /m/tasks, and an email within notifyWorker's caps;
 * - a manager: one email within the shared manager caps (public.claim_manager_email, kind
 *   `project_task_overdue`, referenced by their first reminder row). Managers have no inbox yet
 *   (docs/PHASE_4.md), so in the app they see the overdue count on My tasks and Home.
 *
 * Titles, project names and deadlines only. A notice that fails is counted and not retried that
 * day (the task and its deadline still show in the app). Logs counts and error names only.
 */

type Admin = ReturnType<typeof createAdminSupabase>;

const PASS = 200;
const MAX_LISTED = 10;

export interface TaskReminderRow {
  reminder_id: string;
  organisation_id: string;
  task_id: string;
  title: string;
  project_name: string;
  due_date: string;
  assignee_membership_id: string | null;
  assignee_user_id: string | null;
  assignee_worker_id: string | null;
}

export interface TaskReminderGroup {
  organisationId: string;
  /** "w:<worker id>" or "m:<membership id>". */
  key: string;
  workerId: string | null;
  userId: string | null;
  rows: TaskReminderRow[];
}

/** One group per assignee per company, in the order the rows came (oldest deadline first). */
export function groupReminders(rows: readonly TaskReminderRow[]): TaskReminderGroup[] {
  const groups = new Map<string, TaskReminderGroup>();
  for (const row of rows) {
    const key = row.assignee_worker_id
      ? `w:${row.assignee_worker_id}`
      : row.assignee_membership_id
        ? `m:${row.assignee_membership_id}`
        : null;
    if (!key) continue;
    const id = `${row.organisation_id}|${key}`;
    const group = groups.get(id);
    if (group) group.rows.push(row);
    else {
      groups.set(id, {
        organisationId: row.organisation_id,
        key,
        workerId: row.assignee_worker_id,
        userId: row.assignee_user_id,
        rows: [row],
      });
    }
  }
  return [...groups.values()];
}

/** The worker's inbox item for their overdue tasks: plain text, a worker-app link. */
export function workerTasksNotice(
  rows: readonly { title: string; project_name: string; due_date: string }[],
) {
  const listed = rows.slice(0, MAX_LISTED);
  const more = rows.length - listed.length;
  const lines = listed.map((r) => `${r.title} (${r.project_name}): due ${formatDate(r.due_date)}`);
  if (more > 0) lines.push(`and ${more} more`);
  return {
    kind: "task_overdue",
    title:
      rows.length === 1
        ? "A task is past its deadline"
        : `${rows.length} tasks are past their deadline`,
    body: `${lines.join("\n")}\n\nMark each one done in Tasks when it is finished.`.slice(0, 1000),
    link: "/m/tasks",
  };
}

export interface TaskReminderResult {
  reminded: number;
  workersTold: number;
  managersEmailed: number;
  skipped: number;
  failed: number;
}

async function emailManager(admin: Admin, group: TaskReminderGroup, appUrl: string) {
  if (!group.userId) return "skipped" as const;
  const first = group.rows[0];
  if (!first) return "skipped" as const;
  const { data: user } = await admin.auth.admin.getUserById(group.userId);
  const to = user.user?.email;
  if (!to || !user.user?.email_confirmed_at || !z.email().safeParse(to).success) {
    return "skipped" as const;
  }
  const claim = await admin.rpc("claim_manager_email", {
    p_organisation_id: group.organisationId,
    p_kind: "project_task_overdue",
    p_ref_id: first.reminder_id,
    p_recipients: 1,
    p_org_cap: INBOX_EMAIL_CAPS.perCompany,
    p_global_cap: INBOX_EMAIL_CAPS.overall,
  });
  if (claim.error) throw new Error(`Could not check the email caps (${claim.error.code})`);
  if (!claim.data) return "skipped" as const;
  const { data: org } = await admin
    .from("organisations")
    .select("name")
    .eq("id", group.organisationId)
    .maybeSingle();
  const listed = group.rows.slice(0, MAX_LISTED);
  await sendEmail({
    to,
    subject: tasksOverdueSubject(group.rows.length),
    react: createElement(TasksOverdueEmail, {
      organisationName: emailDisplayName(org?.name ?? null),
      tasks: listed.map((r) => ({
        title: emailDisplayName(r.title) ?? "A task",
        project: emailDisplayName(r.project_name) ?? "a project",
        due: formatDate(r.due_date),
      })),
      myTasksUrl: `${appUrl}/app/my-tasks`,
      appUrl,
    }),
    tags: [{ name: "type", value: "project_task_overdue" }],
    idempotencyKey: `project-task-overdue/${first.reminder_id}`,
  });
  return "sent" as const;
}

export async function runTaskReminders(): Promise<TaskReminderResult> {
  const admin = createAdminSupabase({ channel: "system" });
  const result: TaskReminderResult = {
    reminded: 0,
    workersTold: 0,
    managersEmailed: 0,
    skipped: 0,
    failed: 0,
  };
  const { data, error } = await admin.rpc("claim_project_task_reminders", { p_limit: PASS });
  if (error) throw new Error(`Could not claim task reminders (${error.code})`);
  const rows = (data ?? []) as TaskReminderRow[];
  result.reminded = rows.length;
  const appUrl = emailAppUrl();

  for (const group of groupReminders(rows)) {
    try {
      if (group.workerId) {
        await notifyWorker(group.organisationId, group.workerId, workerTasksNotice(group.rows));
        result.workersTold += 1;
      } else if ((await emailManager(admin, group, appUrl)) === "sent") {
        result.managersEmailed += 1;
      } else {
        result.skipped += 1;
      }
    } catch (groupError) {
      result.failed += 1;
      console.error(
        "projects.task_reminder_failed:",
        groupError instanceof Error ? groupError.name : "unknown",
      );
    }
  }
  return result;
}
