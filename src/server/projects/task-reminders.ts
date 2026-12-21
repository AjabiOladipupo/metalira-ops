import "server-only";

import { createElement } from "react";
import { z } from "zod";

import { formatDate } from "@/lib/dates";
import { INBOX_EMAIL_CAPS } from "@/lib/inbox";
import { emailAppUrl } from "@/server/email/config";
import { sendEmail } from "@/server/email/send";
import { emailDisplayName } from "@/server/email/team";
import { TasksOverdueEmail, tasksOverdueSubject } from "@/server/email/templates/tasks-overdue";
import { usersCoveredByDigest, type DigestCoverage } from "@/server/home/daily-digest";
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
 *   (docs/PHASE_4.md), so in the app they see the overdue count on My tasks and Home. A manager
 *   who has the morning email on and gets its tasks row (slice 11.14) isn't emailed here: that
 *   email counts their overdue tasks every morning. The reminder rows are still recorded.
 *
 * Claims go in batches of TASK_REMINDER_BATCH people, taken in turns across companies, each with
 * all their due tasks (review L4). A batch is sent in full before the next is claimed, and no
 * batch is claimed after TASK_REMINDER_BUDGET_MS from the start of the cron run, well inside the
 * route's 60 seconds; whoever isn't claimed is reminded on the next run.
 *
 * Titles, project names and deadlines only. A notice that fails is counted and not retried that
 * day (the task and its deadline still show in the app). Logs counts and error names only.
 */

type Admin = ReturnType<typeof createAdminSupabase>;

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
  /** True when the run stopped claiming for time; the rest wait for the next run. */
  outOfTime: boolean;
}

async function emailManager(
  admin: Admin,
  group: TaskReminderGroup,
  appUrl: string,
  coverage?: DigestCoverage,
) {
  if (!group.userId) return "skipped" as const;
  const first = group.rows[0];
  if (!first) return "skipped" as const;
  if (
    (
      await usersCoveredByDigest(
        group.organisationId,
        [group.userId],
        "task_overdue",
        admin,
        coverage,
      )
    ).size > 0
  ) {
    return "skipped" as const;
  }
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

/** People claimed at a time: each batch is sent in full before the next is claimed. */
export const TASK_REMINDER_BATCH = 20;
/** No batch is claimed this long after the cron run started (the route's limit is 60 s). */
export const TASK_REMINDER_BUDGET_MS = 35_000;

export interface BudgetRun<T> {
  /** Claims the next batch (recorded as reminded once claimed). */
  claim: () => Promise<T[]>;
  /** Sends one claimed item; never throws (failures are counted by the caller). */
  send: (item: T) => Promise<void>;
  now: () => number;
  /** Claiming stops at this time; a batch already claimed is always sent in full. */
  deadline: number;
  batch: number;
}

/**
 * Claims and sends in batches until nothing is left, a batch comes back short, or the deadline
 * passes (review L4). Every claimed item is attempted, so nothing is recorded as reminded without
 * a send; what isn't claimed waits for the next run. Returns how many batches were claimed and
 * whether it stopped for time.
 */
export async function runWithinBudget<T>(
  run: BudgetRun<T>,
): Promise<{ batches: number; outOfTime: boolean }> {
  let batches = 0;
  for (;;) {
    if (run.now() >= run.deadline) return { batches, outOfTime: true };
    const items = await run.claim();
    if (items.length > 0) batches += 1;
    for (const item of items) await run.send(item);
    if (items.length < run.batch) return { batches, outOfTime: false };
  }
}

export async function runTaskReminders(
  options: { startedAt?: number; now?: () => number; coverage?: DigestCoverage } = {},
): Promise<TaskReminderResult> {
  const now = options.now ?? Date.now;
  const startedAt = options.startedAt ?? now();
  const admin = createAdminSupabase({ channel: "system" });
  const result: TaskReminderResult = {
    reminded: 0,
    workersTold: 0,
    managersEmailed: 0,
    skipped: 0,
    failed: 0,
    outOfTime: false,
  };
  const appUrl = emailAppUrl();

  const { outOfTime } = await runWithinBudget<TaskReminderGroup>({
    now,
    deadline: startedAt + TASK_REMINDER_BUDGET_MS,
    batch: TASK_REMINDER_BATCH,
    claim: async () => {
      const { data, error } = await admin.rpc("claim_project_task_reminders", {
        p_assignees: TASK_REMINDER_BATCH,
      });
      if (error) throw new Error(`Could not claim task reminders (${error.code})`);
      const rows = (data ?? []) as TaskReminderRow[];
      result.reminded += rows.length;
      return groupReminders(rows);
    },
    send: async (group) => {
      try {
        if (group.workerId) {
          await notifyWorker(group.organisationId, group.workerId, workerTasksNotice(group.rows));
          result.workersTold += 1;
        } else if ((await emailManager(admin, group, appUrl, options.coverage)) === "sent") {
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
    },
  });
  result.outOfTime = outOfTime;
  return result;
}
