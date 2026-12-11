import Link from "next/link";

import { EmptyState } from "@/components/empty-state";
import { Status } from "@/components/status";
import { formatDate } from "@/lib/dates";
import {
  PHASE_STATUS_LABELS,
  TASK_PRIORITY_LABELS,
  TASK_STATUS_LABELS,
  TASK_STATUS_TONES,
  boardColumns,
  buildTimeline,
  isTaskOverdue,
  taskCounts,
} from "@/lib/project-tasks";
import { PROJECT_TEMPLATES } from "@/lib/project-templates";
import { cn } from "@/lib/utils";
import type { PhaseView, ProjectPlan, TaskView } from "@/server/projects/tasks";

import { plural } from "../../people/_components/display";
import { PhaseControls, PhaseForm, TaskForm, TemplateForm, type Option } from "./plan-forms";

/**
 * A project's plan (slice 8.1, docs/PHASE_8.md "What 8.1 built"): its phases and tasks as a list
 * (by phase), a board (by status) or a timeline (date bars). Runners add phases, tasks and
 * templates here; a task's own page edits it. Names only; no amounts.
 */

export const PLAN_VIEWS = ["list", "board", "timeline"] as const;
export type PlanView = (typeof PLAN_VIEWS)[number];

const VIEW_LABELS: Record<PlanView, string> = {
  list: "List",
  board: "Board",
  timeline: "Timeline",
};

export function isPlanView(value: unknown): value is PlanView {
  return typeof value === "string" && (PLAN_VIEWS as readonly string[]).includes(value);
}

interface PlanProps {
  projectId: string;
  plan: ProjectPlan;
  today: string;
  view: PlanView;
  canRun: boolean;
  /** The project is cancelled: its plan is read-only. */
  closed: boolean;
  /** The project has a start date (templates date their tasks from it). */
  dated: boolean;
  /** "m:<membership id>" or "w:<worker id>" to a name. */
  assigneeName: (task: TaskView) => string | null;
  managers: readonly Option[];
  workers: readonly Option[];
}

function taskHref(projectId: string, taskId: string) {
  return `/app/projects/${projectId}/tasks/${taskId}`;
}

function TaskMeta({ task, today, who }: { task: TaskView; today: string; who: string | null }) {
  const done = task.checklist.filter((i) => i.done).length;
  return (
    <span className="text-sm text-fg-muted">
      {[
        who ?? "Nobody yet",
        task.dueDate ? `due ${formatDate(task.dueDate)}` : null,
        task.priority !== "normal" ? TASK_PRIORITY_LABELS[task.priority] : null,
        task.checklist.length > 0 ? `${done}/${task.checklist.length} checked` : null,
        task.waitsFor.length > 0 ? `waits for ${task.waitsFor.length}` : null,
      ]
        .filter(Boolean)
        .join(" · ")}
      {isTaskOverdue(task, today) ? " · " : null}
      {isTaskOverdue(task, today) ? (
        <span className="font-semibold text-foreground">Overdue</span>
      ) : null}
    </span>
  );
}

function TaskRow({
  projectId,
  task,
  today,
  who,
}: {
  projectId: string;
  task: TaskView;
  today: string;
  who: string | null;
}) {
  return (
    <li
      className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 rounded-lg border border-line px-4 py-2"
      data-testid="task-row"
    >
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <Link href={taskHref(projectId, task.id)} className="font-medium break-words">
          {task.title}
        </Link>
        <TaskMeta task={task} today={today} who={who} />
      </span>
      <Status tone={TASK_STATUS_TONES[task.status]}>{TASK_STATUS_LABELS[task.status]}</Status>
    </li>
  );
}

function ListView(props: PlanProps & { phases: PhaseView[] }) {
  const { projectId, plan, today, canRun, closed, assigneeName } = props;
  const loose = plan.tasks.filter((t) => t.phaseId === null);
  const groups: { phase: PhaseView | null; tasks: TaskView[] }[] = [
    ...plan.phases.map((phase) => ({
      phase,
      tasks: plan.tasks.filter((t) => t.phaseId === phase.id),
    })),
    ...(loose.length > 0 ? [{ phase: null, tasks: loose }] : []),
  ];
  return (
    <div className="flex flex-col gap-5" data-testid="plan-list">
      {groups.map(({ phase, tasks }, index) => (
        <section
          key={phase?.id ?? "none"}
          aria-label={phase?.name ?? "Tasks with no phase"}
          className="flex flex-col gap-2"
          data-testid="plan-phase"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-col">
              <h3 className="m-0 text-base font-semibold break-words">
                {phase ? `${index + 1}. ${phase.name}` : "No phase"}
              </h3>
              {phase ? (
                <span className="text-sm text-fg-muted">
                  {[
                    PHASE_STATUS_LABELS[phase.status],
                    phase.startDate ? `from ${formatDate(phase.startDate)}` : null,
                    phase.endDate ? `to ${formatDate(phase.endDate)}` : null,
                    plural(tasks.length, "task", "tasks"),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              ) : null}
            </div>
            {phase && canRun && !closed ? (
              <PhaseControls
                projectId={projectId}
                phaseId={phase.id}
                name={phase.name}
                first={index === 0}
                last={index === plan.phases.length - 1}
                empty={tasks.length === 0}
              />
            ) : null}
          </div>
          {tasks.length === 0 ? (
            <p className="m-0 text-sm text-fg-muted">No tasks in this phase yet.</p>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {tasks.map((task) => (
                <TaskRow
                  key={task.id}
                  projectId={projectId}
                  task={task}
                  today={today}
                  who={assigneeName(task)}
                />
              ))}
            </ul>
          )}
          {phase && canRun && !closed ? (
            <details>
              <summary className="cursor-pointer text-sm font-semibold">Edit phase</summary>
              <div className="pt-3">
                <PhaseForm projectId={projectId} phase={phase} />
              </div>
            </details>
          ) : null}
        </section>
      ))}
    </div>
  );
}

function BoardView({ projectId, plan, today, assigneeName }: PlanProps) {
  return (
    <div
      className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))] gap-3"
      data-testid="plan-board"
    >
      {boardColumns(plan.tasks).map((column) => (
        <section
          key={column.status}
          aria-label={TASK_STATUS_LABELS[column.status]}
          className="flex min-w-0 flex-col gap-2 rounded-xl bg-surface p-3"
        >
          <h3 className="m-0 text-sm font-semibold">
            {TASK_STATUS_LABELS[column.status]} · {column.tasks.length.toLocaleString("en-NG")}
          </h3>
          {column.tasks.length === 0 ? (
            <p className="m-0 text-sm text-fg-muted">None.</p>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {column.tasks.map((task) => (
                <li
                  key={task.id}
                  className="flex flex-col gap-0.5 rounded-lg border border-line bg-background px-3 py-2"
                  data-testid="board-card"
                >
                  <Link href={taskHref(projectId, task.id)} className="font-medium break-words">
                    {task.title}
                  </Link>
                  <TaskMeta task={task} today={today} who={assigneeName(task)} />
                </li>
              ))}
            </ul>
          )}
        </section>
      ))}
    </div>
  );
}

function TimelineView({ projectId, plan, today }: PlanProps) {
  const phaseOf = new Map(plan.phases.map((p) => [p.id, p]));
  const rows = [
    ...plan.phases.map((p) => ({
      id: `phase:${p.id}`,
      label: p.name,
      startDate: p.startDate,
      endDate: p.endDate,
      phase: true,
      task: null as TaskView | null,
    })),
    ...plan.tasks
      .filter((t) => t.status !== "cancelled")
      .map((t) => ({
        id: `task:${t.id}`,
        label: t.title,
        startDate: t.startDate,
        endDate: t.dueDate,
        phase: false,
        task: t,
      })),
  ];
  // Phases in order, each followed by its tasks; tasks with no phase last.
  const ordered = [
    ...plan.phases.flatMap((p) => [
      rows.find((r) => r.id === `phase:${p.id}`)!,
      ...rows.filter((r) => r.task?.phaseId === p.id),
    ]),
    ...rows.filter((r) => r.task && (r.task.phaseId === null || !phaseOf.has(r.task.phaseId))),
  ];
  const timeline = buildTimeline(rows, today);
  if (!timeline) {
    return (
      <EmptyState message="Nothing is dated yet. Give phases or tasks a start date or a deadline to see them here." />
    );
  }
  return (
    <div className="flex flex-col gap-2" data-testid="plan-timeline">
      <p className="m-0 text-sm text-fg-muted">
        {formatDate(timeline.from)} to {formatDate(timeline.to)} ·{" "}
        {plural(timeline.days, "day", "days")}
      </p>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {ordered.map((row) => {
          const bar = timeline.bars.get(row.id);
          const overdue = row.task ? isTaskOverdue(row.task, today) : false;
          return (
            <li key={row.id} className="flex min-w-0 flex-col gap-1" data-testid="timeline-row">
              <span
                className={cn("min-w-0 text-sm break-words", row.phase ? "font-semibold" : "pl-3")}
              >
                {row.task ? (
                  <Link href={taskHref(projectId, row.task.id)}>{row.label}</Link>
                ) : (
                  row.label
                )}
                {row.task ? (
                  <span className="text-fg-muted">
                    {" "}
                    · {TASK_STATUS_LABELS[row.task.status]}
                    {overdue ? " · Overdue" : ""}
                  </span>
                ) : null}
              </span>
              <div className="relative h-3 w-full overflow-hidden rounded-full bg-surface">
                {bar ? (
                  <div
                    className={cn(
                      "absolute inset-y-0 rounded-full",
                      row.phase
                        ? "bg-foreground/40"
                        : row.task?.status === "done"
                          ? "bg-foreground/30"
                          : "bg-foreground",
                    )}
                    style={{ left: `${bar.left}%`, width: `${bar.width}%` }}
                    title={`${row.startDate ? formatDate(row.startDate) : ""}${row.endDate ? ` to ${formatDate(row.endDate)}` : ""}`}
                  />
                ) : null}
                {timeline.todayAt !== null ? (
                  <div
                    className="absolute inset-y-0 w-0.5 bg-signal"
                    style={{ left: `${timeline.todayAt}%` }}
                    aria-hidden
                  />
                ) : null}
              </div>
              {bar ? null : <span className="text-xs text-fg-muted">No dates</span>}
            </li>
          );
        })}
      </ul>
      {timeline.todayAt !== null ? (
        <p className="m-0 text-xs text-fg-muted">The thin line is today.</p>
      ) : null}
    </div>
  );
}

/** The plan: view switch, counts, the chosen view and (for runners) the add forms. */
export function ProjectPlanSection(props: PlanProps) {
  const { projectId, plan, today, view, canRun, closed, dated, managers, workers } = props;
  const counts = taskCounts(plan.tasks, today);
  const phases = plan.phases.map((p) => ({ value: p.id, label: p.name }));
  const empty = plan.phases.length === 0 && plan.tasks.length === 0;
  return (
    <div className="flex flex-col gap-4">
      <p className="m-0 text-sm text-fg-muted" data-testid="plan-counts">
        {[
          plural(plan.phases.length, "phase", "phases"),
          plural(counts.total, "task", "tasks"),
          `${counts.open.toLocaleString("en-NG")} open`,
          counts.overdue > 0 ? `${counts.overdue.toLocaleString("en-NG")} overdue` : null,
          `${counts.done.toLocaleString("en-NG")} done`,
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      <nav aria-label="Plan view" className="flex flex-wrap gap-2">
        {(["list", "board", "timeline"] as const).map((v) => (
          <Link
            key={v}
            href={`/app/projects/${projectId}?view=${v}#plan`}
            aria-current={v === view ? "page" : undefined}
            className={cn(
              "inline-flex min-h-11 items-center rounded-lg border px-4 text-sm font-medium no-underline",
              v === view
                ? "border-foreground bg-foreground text-background hover:text-background"
                : "border-line text-foreground hover:bg-surface hover:text-foreground",
            )}
          >
            {VIEW_LABELS[v]}
          </Link>
        ))}
      </nav>
      {empty ? (
        <EmptyState
          message={
            canRun && !closed
              ? "No phases or tasks yet. Start from a template, or add a phase and tasks below."
              : "No phases or tasks yet."
          }
        />
      ) : view === "board" ? (
        <BoardView {...props} />
      ) : view === "timeline" ? (
        <TimelineView {...props} />
      ) : (
        <ListView {...props} phases={plan.phases} />
      )}
      {canRun && !closed ? (
        <div className="flex flex-col gap-3">
          <details open={empty}>
            <summary className="cursor-pointer text-sm font-semibold">Add a task</summary>
            <div className="pt-3">
              <TaskForm
                projectId={projectId}
                phases={phases}
                managers={managers}
                workers={workers}
              />
            </div>
          </details>
          <details>
            <summary className="cursor-pointer text-sm font-semibold">Add a phase</summary>
            <div className="pt-3">
              <PhaseForm projectId={projectId} />
            </div>
          </details>
          <details open={empty}>
            <summary className="cursor-pointer text-sm font-semibold">
              Start from a template
            </summary>
            <div className="pt-3">
              <TemplateForm
                projectId={projectId}
                dated={dated}
                templates={PROJECT_TEMPLATES.map((t) => ({
                  value: t.key,
                  label: t.label,
                  description: t.description,
                }))}
              />
            </div>
          </details>
        </div>
      ) : closed ? (
        <p className="m-0 text-sm text-fg-muted">
          This project is cancelled. Reopen it to change its plan.
        </p>
      ) : null}
    </div>
  );
}
