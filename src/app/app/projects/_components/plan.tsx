import Link from "next/link";

import { EmptyState } from "@/components/empty-state";
import { formatDate } from "@/lib/dates";
import {
  PHASE_STATUS_LABELS,
  TASK_STATUS_LABELS,
  buildTimeline,
  isTaskOverdue,
} from "@/lib/project-tasks";
import { PROJECT_TEMPLATES } from "@/lib/project-templates";
import { cn } from "@/lib/utils";
import type { ProjectPlan, TaskView } from "@/server/projects/tasks";

import { plural } from "../../people/_components/display";
import { PhaseControls, PhaseForm, TemplateForm } from "./plan-forms";

/**
 * A project's plan (slice 8.1, docs/PHASE_8.md "What 8.1 built"; slice PJ.S): the task list and
 * board are in task-workspace.tsx; here are Advanced's timeline (date bars) and its stages list
 * with the add and template forms. Names only; no amounts.
 */

export const PLAN_VIEWS = ["list", "board", "timeline"] as const;
/** Slice PJ.S: Simple shows List and Board; Advanced adds Timeline. */
export const SIMPLE_PLAN_VIEWS = ["list", "board"] as const;
export type PlanView = (typeof PLAN_VIEWS)[number];

export const VIEW_LABELS: Record<PlanView, string> = {
  list: "List",
  board: "Board",
  timeline: "Timeline",
};

export function isPlanView(value: unknown): value is PlanView {
  return typeof value === "string" && (PLAN_VIEWS as readonly string[]).includes(value);
}

function taskHref(projectId: string, taskId: string) {
  return `/app/projects/${projectId}/tasks/${taskId}`;
}

export function TimelineView({
  projectId,
  plan,
  today,
}: {
  projectId: string;
  plan: ProjectPlan;
  today: string;
}) {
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
      <EmptyState
        message="Nothing is dated yet. Give stages or tasks a start date or a due date to see them here."
        noAction="A section of a project page: its add form follows, or the sentence says who adds."
      />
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

/**
 * Advanced: the project's stages (8.1's phases) with their order, dates and status, and the forms
 * to add one or start from a sector template (slice PJ.S: tasks are on the task list above).
 */
export function StagesList({
  projectId,
  plan,
  canRun,
  closed,
  dated,
}: {
  projectId: string;
  plan: ProjectPlan;
  canRun: boolean;
  closed: boolean;
  dated: boolean;
}) {
  const empty = plan.phases.length === 0;
  return (
    <div className="flex flex-col gap-3" data-testid="stage-list">
      {empty ? (
        <EmptyState
          message={
            canRun && !closed
              ? "No stages yet. Add one below, or start from a template."
              : "No stages yet."
          }
          noAction="A section of a project page: its add form follows, or the sentence says who adds."
        />
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {plan.phases.map((phase, index) => {
            const tasks = plan.tasks.filter((t) => t.phaseId === phase.id);
            return (
              <li
                key={phase.id}
                className="flex flex-col gap-2 rounded-xl border border-line px-4 py-3"
                data-testid="plan-phase"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-col">
                    <span className="font-semibold break-words">
                      {index + 1}. {phase.name}
                    </span>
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
                  </div>
                  {canRun && !closed ? (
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
                {canRun && !closed ? (
                  <details>
                    <summary className="cursor-pointer text-sm font-semibold">Edit stage</summary>
                    <div className="pt-3">
                      <PhaseForm projectId={projectId} phase={phase} />
                    </div>
                  </details>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {canRun && !closed ? (
        <>
          <details>
            <summary className="cursor-pointer text-sm font-semibold">Add a stage</summary>
            <div className="pt-3">
              <PhaseForm projectId={projectId} />
            </div>
          </details>
          <details open={empty && plan.tasks.length === 0}>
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
        </>
      ) : null}
    </div>
  );
}
