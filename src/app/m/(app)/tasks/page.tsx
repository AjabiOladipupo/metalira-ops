import type { Metadata } from "next";
import { Suspense } from "react";

import { Illustration } from "@/components/illustration";
import { Status } from "@/components/status";
import { formatDate, lagosToday } from "@/lib/dates";
import { workerMessages } from "@/lib/messages/worker";
import {
  TASK_PRIORITY_LABELS,
  TASK_STATUS_LABELS,
  TASK_STATUS_TONES,
  isTaskOverdue,
} from "@/lib/project-tasks";
import { createServerSupabase } from "@/lib/supabase/server";
import { requireWorkerPageSession } from "@/server/identity/worker-session";
import { loadMyTasks, type MyTaskView } from "@/server/projects/tasks";

import { WorkerTopBar } from "../../_components/worker-top-bar";
import { MarkDoneButton, MyChecklistTick } from "./task-actions";

export const metadata: Metadata = { title: "Tasks" };

function TaskCard({ task, today }: { task: MyTaskView; today: string }) {
  const done = task.status === "done";
  const overdue = isTaskOverdue(task, today);
  const waiting = task.waitingOn > 0 && !done;
  return (
    <li
      className="flex flex-col gap-3 rounded-xl border border-line px-4 py-3"
      data-testid="worker-task"
    >
      <div className="flex flex-col gap-1">
        <span className="text-[15px] font-semibold break-words">{task.title}</span>
        <span className="text-sm text-fg-muted">
          {[task.projectName, task.phaseName].filter(Boolean).join(workerMessages.separator)}
        </span>
        <div className="flex flex-wrap gap-2">
          <Status tone={TASK_STATUS_TONES[task.status]}>{TASK_STATUS_LABELS[task.status]}</Status>
          {overdue ? <Status tone="action">Overdue</Status> : null}
        </div>
        <span className="text-sm text-fg-muted">
          {[
            task.dueDate ? `Due ${formatDate(task.dueDate)}` : "No deadline",
            task.priority !== "normal" ? `${TASK_PRIORITY_LABELS[task.priority]} priority` : null,
          ]
            .filter(Boolean)
            .join(workerMessages.separator)}
        </span>
      </div>
      {task.notes ? (
        <p className="m-0 text-[15px] break-words whitespace-pre-line">{task.notes}</p>
      ) : null}
      {task.checklist.length > 0 ? (
        <ul className="m-0 flex list-none flex-col gap-1 p-0">
          {task.checklist.map((item) => (
            <li key={item.id}>
              <MyChecklistTick
                itemId={item.id}
                label={item.label}
                done={item.done}
                disabled={false}
              />
            </li>
          ))}
        </ul>
      ) : null}
      {waiting ? (
        <p className="m-0 text-sm text-fg-muted">
          This waits for another task to be done first. Ask your supervisor if it is held up.
        </p>
      ) : null}
      <MarkDoneButton taskId={task.id} done={done} title={task.title} waiting={waiting} />
    </li>
  );
}

async function Tasks() {
  const session = await requireWorkerPageSession();
  const supabase = await createServerSupabase();
  const today = lagosToday();
  const tasks = (await loadMyTasks(supabase, session.organisationId)).filter((t) => t.asWorker);
  const open = tasks.filter((t) => t.status !== "done");
  const done = tasks.filter((t) => t.status === "done");
  if (tasks.length === 0) {
    return (
      <section
        data-testid="my-tasks-empty"
        className="flex items-center gap-3 rounded-xl border border-dashed border-line px-4 py-3"
      >
        <p className="m-0 min-w-0 flex-1 text-sm text-fg-muted">
          No project tasks for you. When your company gives you one, it shows here.
        </p>
        <Illustration name="worker-profile" size="worker" decorative />
      </section>
    );
  }
  return (
    <>
      {open.length === 0 ? (
        <p className="m-0 text-sm text-fg-muted">All your tasks are done.</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-3 p-0" data-testid="worker-tasks">
          {open.map((task) => (
            <TaskCard key={task.id} task={task} today={today} />
          ))}
        </ul>
      )}
      {done.length > 0 ? (
        <section aria-labelledby="tasks-done" className="flex flex-col gap-3">
          <h2 id="tasks-done" className="m-0 font-display text-lg font-bold">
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

/**
 * The worker's own project tasks (slice 8.1, owner decision 2): view them and mark them done.
 * Names only: the task, its notes and checklist, its phase and project; never a project's
 * description, budget or other people.
 */
export default function MyTasksPage() {
  return (
    <main className="flex flex-1 flex-col">
      <div className="px-4 pt-3 pb-1">
        <WorkerTopBar back={{ href: "/m/me", label: workerMessages.back.me }} inbox>
          <h1 className="m-0 font-display text-xl font-bold">Tasks</h1>
        </WorkerTopBar>
      </div>
      <div className="flex flex-col gap-5 px-4 pt-2 pb-4">
        <Suspense fallback={<span aria-hidden className="h-64 w-full rounded bg-surface" />}>
          <Tasks />
        </Suspense>
      </div>
    </main>
  );
}
