/**
 * Project phases and tasks (slice 8.1, docs/PHASE_8.md "What 8.1 built"; migration
 * 20261211110000_project_tasks.sql). Plain data and pure helpers shared by the server, the pages
 * and the tests. No amounts.
 */

export const TASK_STATUSES = ["todo", "in_progress", "blocked", "done", "cancelled"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const TASK_STATUS_LABELS: Record<TaskStatus, string> = {
  todo: "To do",
  in_progress: "In progress",
  blocked: "Blocked",
  done: "Done",
  cancelled: "Cancelled",
};

/** Status chip tone (src/components/status.tsx): never colour alone, the label is always shown. */
export const TASK_STATUS_TONES: Record<TaskStatus, "done" | "pending" | "partial" | "action"> = {
  todo: "pending",
  in_progress: "partial",
  blocked: "action",
  done: "done",
  cancelled: "done",
};

/** A task still to finish: it can be overdue and is reminded. */
export const OPEN_TASK_STATUSES: readonly TaskStatus[] = ["todo", "in_progress", "blocked"];

/** What a manager assignee may set on their own task (a runner sets any status). */
export const ASSIGNEE_TASK_STATUSES: readonly TaskStatus[] = [
  "todo",
  "in_progress",
  "blocked",
  "done",
];

/** What a worker sets on their own task in the worker app (owner decision 2: mark done). */
export const WORKER_TASK_STATUSES: readonly TaskStatus[] = ["todo", "done"];

export const TASK_PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];

export const TASK_PRIORITY_LABELS: Record<TaskPriority, string> = {
  low: "Low",
  normal: "Normal",
  high: "High",
  urgent: "Urgent",
};

export const PHASE_STATUSES = ["not_started", "in_progress", "done"] as const;
export type PhaseStatus = (typeof PHASE_STATUSES)[number];

export const PHASE_STATUS_LABELS: Record<PhaseStatus, string> = {
  not_started: "Not started",
  in_progress: "In progress",
  done: "Done",
};

/** The database's limits (MLPT9). */
export const MAX_PHASES = 30;
export const MAX_TASKS = 500;
export const MAX_CHECKLIST_ITEMS = 30;
export const MAX_DEPENDENCIES = 20;
/** Days between two reminders of the same overdue task (the first is the day after its deadline). */
export const REMINDER_EVERY_DAYS = 7;

export function isTaskStatus(value: unknown): value is TaskStatus {
  return typeof value === "string" && (TASK_STATUSES as readonly string[]).includes(value);
}

export function isTaskPriority(value: unknown): value is TaskPriority {
  return typeof value === "string" && (TASK_PRIORITIES as readonly string[]).includes(value);
}

export function isPhaseStatus(value: unknown): value is PhaseStatus {
  return typeof value === "string" && (PHASE_STATUSES as readonly string[]).includes(value);
}

export function isOpenTask(status: TaskStatus): boolean {
  return OPEN_TASK_STATUSES.includes(status);
}

/**
 * Whether a task is overdue on `today` (YYYY-MM-DD in the company's time zone): a deadline before
 * today and the task still open (to do, in progress or blocked).
 */
export function isTaskOverdue(
  task: { dueDate: string | null; status: TaskStatus },
  today: string,
): boolean {
  return task.dueDate !== null && task.dueDate < today && isOpenTask(task.status);
}

/** `date` (YYYY-MM-DD) moved by `days`. */
export function shiftDate(date: string, days: number): string {
  const t = Date.parse(`${date}T00:00:00Z`) + days * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/**
 * Whether the daily job reminds a task today (the twin of claim_project_task_reminders): open,
 * overdue, and no reminder in the last REMINDER_EVERY_DAYS days. So the first reminder comes the
 * day after the deadline and the next a week later; never twice on one day.
 */
export function reminderDue(
  task: { dueDate: string | null; status: TaskStatus },
  today: string,
  lastRemindedOn: string | null,
): boolean {
  if (!isTaskOverdue(task, today)) return false;
  return lastRemindedOn === null || lastRemindedOn <= shiftDate(today, -REMINDER_EVERY_DAYS);
}

export interface DependencyEdge {
  /** The task that waits ... */
  taskId: string;
  /** ... for this one. */
  dependsOnId: string;
}

/**
 * Whether adding "taskId waits for dependsOnId" would make a loop with `edges` (the database
 * refuses it too, MLPT4). A task waiting for itself is a loop.
 */
export function wouldCreateCycle(
  edges: readonly DependencyEdge[],
  taskId: string,
  dependsOnId: string,
): boolean {
  if (taskId === dependsOnId) return true;
  const next = new Map<string, string[]>();
  for (const e of edges) {
    const list = next.get(e.taskId);
    if (list) list.push(e.dependsOnId);
    else next.set(e.taskId, [e.dependsOnId]);
  }
  const seen = new Set<string>();
  const stack = [dependsOnId];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (id === taskId) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const n of next.get(id) ?? []) stack.push(n);
  }
  return false;
}

export interface TaskCounts {
  open: number;
  overdue: number;
  done: number;
  total: number;
}

/** Counts for tiles: cancelled tasks are left out of every count. */
export function taskCounts(
  tasks: readonly { dueDate: string | null; status: TaskStatus }[],
  today: string,
): TaskCounts {
  let open = 0;
  let overdue = 0;
  let done = 0;
  let total = 0;
  for (const t of tasks) {
    if (t.status === "cancelled") continue;
    total += 1;
    if (isOpenTask(t.status)) open += 1;
    if (t.status === "done") done += 1;
    if (isTaskOverdue(t, today)) overdue += 1;
  }
  return { open, overdue, done, total };
}

/** The board's columns, in order; cancelled tasks are not on the board. */
export const BOARD_COLUMNS: readonly TaskStatus[] = ["todo", "in_progress", "blocked", "done"];

/** Tasks by board column, each column in the order given. */
export function boardColumns<T extends { status: TaskStatus }>(
  tasks: readonly T[],
): { status: TaskStatus; tasks: T[] }[] {
  return BOARD_COLUMNS.map((status) => ({
    status,
    tasks: tasks.filter((t) => t.status === status),
  }));
}

export interface TimelineItem {
  id: string;
  startDate: string | null;
  endDate: string | null;
}

export interface TimelineBar {
  id: string;
  /** Percent of the range's width from its left edge, 0 to 100. */
  left: number;
  /** Percent of the range's width, at least 1 so a one-day bar still shows. */
  width: number;
}

export interface Timeline {
  from: string;
  to: string;
  days: number;
  bars: Map<string, TimelineBar>;
  /** Where today falls, in percent, or null when outside the range. */
  todayAt: number | null;
}

/**
 * A simple date-bar timeline: the range runs from the earliest date to the latest of the items
 * (a start alone or a deadline alone is a one-day bar). Items with no date get no bar. Null when
 * no item has a date.
 */
export function buildTimeline(items: readonly TimelineItem[], today: string): Timeline | null {
  const dated = items
    .map((i) => {
      const start = i.startDate ?? i.endDate;
      const end = i.endDate ?? i.startDate;
      return start && end ? { id: i.id, start, end: end < start ? start : end } : null;
    })
    .filter((x): x is { id: string; start: string; end: string } => x !== null);
  if (dated.length === 0) return null;
  let from = dated[0]!.start;
  let to = dated[0]!.end;
  for (const d of dated) {
    if (d.start < from) from = d.start;
    if (d.end > to) to = d.end;
  }
  const days = daysBetween(from, to) + 1;
  const bars = new Map<string, TimelineBar>();
  for (const d of dated) {
    const left = (daysBetween(from, d.start) / days) * 100;
    const width = Math.max(1, ((daysBetween(d.start, d.end) + 1) / days) * 100);
    bars.set(d.id, { id: d.id, left, width: Math.min(width, 100 - left) });
  }
  const todayAt =
    today >= from && today <= to ? ((daysBetween(from, today) + 0.5) / days) * 100 : null;
  return { from, to, days, bars, todayAt };
}
