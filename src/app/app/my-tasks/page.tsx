import type { Metadata } from "next";
import Link from "next/link";

import { EmptyState } from "@/components/empty-state";
import { KpiTile } from "@/components/kpi-tile";
import { PageHeader } from "@/components/page-header";
import { Status } from "@/components/status";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/dates";
import {
  ASSIGNEE_TASK_STATUSES,
  TASK_PRIORITY_LABELS,
  TASK_STATUS_LABELS,
  TASK_STATUS_TONES,
  WORKER_TASK_STATUSES,
  isTaskOverdue,
  taskCounts,
} from "@/lib/project-tasks";
import { createServerSupabase } from "@/lib/supabase/server";
import { organisationToday } from "@/server/business/contracts-data";
import { getPageSession } from "@/server/identity/session";
import { loadMyTasks, type MyTaskView } from "@/server/projects/tasks";

import { canOpenPages } from "../_shell/can-open";
import { RouteGate } from "../_shell/slots";
import { ChecklistTick, TaskStatusForm } from "../projects/_components/plan-forms";

export const metadata: Metadata = { title: "My tasks" };

const PATH = "/app/my-tasks";

function TaskCard({ task, today }: { task: MyTaskView; today: string }) {
  const overdue = isTaskOverdue(task, today);
  return (
    <li
      className="flex flex-col gap-3 rounded-xl border border-line px-4 py-3"
      data-testid="my-task"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-[15px] font-semibold break-words">{task.title}</span>
          <span className="text-sm text-fg-muted">
            {[
              task.projectName,
              task.phaseName,
              task.dueDate ? `due ${formatDate(task.dueDate)}` : null,
              task.priority !== "normal" ? TASK_PRIORITY_LABELS[task.priority] : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </div>
        <div className="flex flex-wrap gap-2">
          <Status tone={TASK_STATUS_TONES[task.status]}>{TASK_STATUS_LABELS[task.status]}</Status>
          {overdue ? <Status tone="action">Overdue</Status> : null}
        </div>
      </div>
      {task.notes ? <p className="m-0 text-sm break-words">{task.notes}</p> : null}
      {task.waitingOn > 0 && task.status !== "done" ? (
        <p className="m-0 text-sm text-fg-muted">
          Waits for {task.waitingOn === 1 ? "1 other task" : `${task.waitingOn} other tasks`} to be
          done first.
        </p>
      ) : null}
      {task.checklist.length > 0 ? (
        <ul className="m-0 flex list-none flex-col gap-1 p-0">
          {task.checklist.map((item) => (
            <li key={item.id} className="flex">
              <ChecklistTick itemId={item.id} label={item.label} done={item.done} />
            </li>
          ))}
        </ul>
      ) : null}
      <TaskStatusForm
        taskId={task.id}
        status={task.status}
        statuses={task.asWorker ? WORKER_TASK_STATUSES : ASSIGNEE_TASK_STATUSES}
        title={task.title}
      />
    </li>
  );
}

/**
 * My tasks (slice 8.1): the project tasks that are the signed-in manager's own (and, for a login
 * linked to its own employee record, that record's), with their checklists. They move a task to
 * in progress, blocked or done and tick its checklist; the project manager edits the rest. Done
 * tasks stay listed for 30 days. Names only; no amounts.
 */
async function MyTasksPage() {
  const session = await getPageSession();
  const active = session?.active;
  if (!active) return null;
  const supabase = await createServerSupabase();
  const [tasks, today, canProjects] = await Promise.all([
    loadMyTasks(supabase, active.organisationId),
    organisationToday(supabase, active.organisationId),
    canOpenPages("/app/projects"),
  ]);
  const counts = taskCounts(tasks, today);
  const open = tasks.filter((t) => t.status !== "done");
  const done = tasks.filter((t) => t.status === "done");
  return (
    <>
      <PageHeader
        title="My tasks"
        description="Tasks given to you on projects. Mark them done as you go."
      />
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))] gap-3">
        <KpiTile label="Open" value={counts.open.toLocaleString("en-NG")} variant="filled" />
        <KpiTile label="Overdue" value={counts.overdue.toLocaleString("en-NG")} variant="filled" />
        <KpiTile
          label="Done"
          value={counts.done.toLocaleString("en-NG")}
          note="in the last 30 days"
          variant="filled"
        />
      </div>
      {open.length === 0 ? (
        <EmptyState
          message="Nothing to do. Tasks given to you on a project show here."
          action={
            canProjects["/app/projects"] ? (
              <Button asChild variant="outline" className="h-11 rounded-lg px-5">
                <Link href="/app/projects">Open projects</Link>
              </Button>
            ) : undefined
          }
          noAction="Tasks are given by a project manager; roles that can't open Projects see the sentence only."
          help="project-tasks"
        />
      ) : (
        <ul className="m-0 flex list-none flex-col gap-3 p-0" data-testid="my-tasks">
          {open.map((task) => (
            <TaskCard key={task.id} task={task} today={today} />
          ))}
        </ul>
      )}
      {done.length > 0 ? (
        <section aria-labelledby="my-tasks-done" className="flex flex-col gap-3">
          <h2 id="my-tasks-done" className="m-0 font-display text-lg font-bold">
            Done
          </h2>
          <ul className="m-0 flex list-none flex-col gap-3 p-0">
            {done.map((task) => (
              <TaskCard key={task.id} task={task} today={today} />
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href={PATH}>
      <div className="flex flex-col gap-4">
        <MyTasksPage />
      </div>
    </RouteGate>
  );
}
