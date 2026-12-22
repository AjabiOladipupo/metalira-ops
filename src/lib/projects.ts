import type { Role } from "@/lib/roles";

/**
 * Projects (slice 8.0, docs/PHASE_8.md "What 8.0 built"; migration
 * 20261211100000_projects_core.sql). Plain data and pure helpers shared by the server and the
 * pages. No amounts: budgets and costing arrive in 8.4.
 */

/**
 * Who runs projects (owner decision 1, 10 Dec 2026): owner, super admin, admin, the operations
 * manager and anyone holding the Projects pack. The database's private.project_runner_packs().
 */
export const PROJECT_RUNNERS = [
  "owner",
  "super_admin",
  "admin",
  "ops_manager",
  "projects",
] as const satisfies readonly Role[];

/** Who reads projects: the runners and Finance. The database's private.project_reader_packs(). */
export const PROJECT_READERS = [...PROJECT_RUNNERS, "finance"] as const satisfies readonly Role[];

export const PROJECT_KINDS = ["physical", "digital"] as const;
export type ProjectKind = (typeof PROJECT_KINDS)[number];

export const PROJECT_KIND_LABELS: Record<ProjectKind, string> = {
  physical: "Physical",
  digital: "Digital",
};

export const PROJECT_KIND_HINTS: Record<ProjectKind, string> = {
  physical: "Work at a site: crews, materials and shifts.",
  digital: "Deliverables with no site.",
};

export const PROJECT_TYPES = ["client", "internal"] as const;
export type ProjectType = (typeof PROJECT_TYPES)[number];

export const PROJECT_TYPE_LABELS: Record<ProjectType, string> = {
  client: "Client project",
  internal: "Internal",
};

export const PROJECT_STATUSES = ["planning", "active", "on_hold", "done", "cancelled"] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

export const PROJECT_STATUS_LABELS: Record<ProjectStatus, string> = {
  planning: "Planning",
  active: "Active",
  on_hold: "On hold",
  done: "Done",
  cancelled: "Cancelled",
};

/** Status chip tone for each status (src/components/status.tsx): never colour alone. */
export const PROJECT_STATUS_TONES: Record<ProjectStatus, "done" | "pending" | "partial"> = {
  planning: "pending",
  active: "partial",
  on_hold: "pending",
  done: "done",
  cancelled: "done",
};

/** Statuses a project can take costs, materials and work in (never cancelled). */
export const TAGGABLE_PROJECT_STATUSES: readonly ProjectStatus[] = [
  "planning",
  "active",
  "on_hold",
  "done",
];

/** The most days one "Tag work" call covers, and the most work units it tags. */
export const MAX_PROJECT_WORK_DAYS = 366;
export const MAX_PROJECT_WORK_UNITS = 5000;
/** The most members a project holds at once. */
export const MAX_PROJECT_MEMBERS = 50;

export function isProjectStatus(value: unknown): value is ProjectStatus {
  return typeof value === "string" && (PROJECT_STATUSES as readonly string[]).includes(value);
}

export function isProjectKind(value: unknown): value is ProjectKind {
  return typeof value === "string" && (PROJECT_KINDS as readonly string[]).includes(value);
}

export function isProjectType(value: unknown): value is ProjectType {
  return typeof value === "string" && (PROJECT_TYPES as readonly string[]).includes(value);
}

/**
 * Whether a project is past its target date on `today` (YYYY-MM-DD): a target set, before today,
 * and the project still planning, active or on hold.
 */
export function isProjectOverdue(
  project: { targetDate: string | null; status: ProjectStatus },
  today: string,
): boolean {
  return (
    project.targetDate !== null &&
    project.targetDate < today &&
    (project.status === "planning" || project.status === "active" || project.status === "on_hold")
  );
}

/** Whole days from `from` to `to` (YYYY-MM-DD), counting both. */
export function daysInclusive(from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  return Math.round((b - a) / 86_400_000) + 1;
}

/** "12 h 30 min" from minutes; "0 h" for none. */
export function formatMinutes(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${h.toLocaleString("en-NG")} h` : `${h.toLocaleString("en-NG")} h ${m} min`;
}

export interface ProjectCounts {
  total: number;
  open: number;
  overdue: number;
  done: number;
}

/** The list's tiles: all projects, those still open, open ones past their target, done. */
export function projectCounts(
  projects: readonly { targetDate: string | null; status: ProjectStatus }[],
  today: string,
): ProjectCounts {
  let open = 0;
  let overdue = 0;
  let done = 0;
  for (const p of projects) {
    if (p.status === "planning" || p.status === "active" || p.status === "on_hold") open += 1;
    if (p.status === "done") done += 1;
    if (isProjectOverdue(p, today)) overdue += 1;
  }
  return { total: projects.length, open, overdue, done };
}

// ---------------------------------------------------------------------------
// Slice PJ.S: Simple or Advanced project tools (docs/PHASE_8.md "What PJ.S built")
// ---------------------------------------------------------------------------

/**
 * The company's project tools (organisations.project_tools): Simple, the default, shows a project
 * as tasks and stages; Advanced adds targets, risks, scope, budgets, stage checks, dependencies,
 * checklists, the timeline and templates. Nothing is deleted when it changes.
 */
export const PROJECT_TOOLS = ["simple", "advanced"] as const;
export type ProjectTools = (typeof PROJECT_TOOLS)[number];

export const PROJECT_TOOLS_LABELS: Record<ProjectTools, string> = {
  simple: "Simple",
  advanced: "Advanced",
};

export const PROJECT_TOOLS_HINTS: Record<ProjectTools, string> = {
  simple: "Tasks, stages and billing on one screen.",
  advanced:
    "Also targets, risks, changes to the work, budgets, two-person stage checks, task links and checklists.",
};

export function isProjectTools(value: unknown): value is ProjectTools {
  return typeof value === "string" && (PROJECT_TOOLS as readonly string[]).includes(value);
}

/** The company's mode from a stored value: anything not "advanced" reads as Simple. */
export function projectToolsOf(value: unknown): ProjectTools {
  return value === "advanced" ? "advanced" : "simple";
}

/** Who switches project tools: an owner or a super admin (Settings shown). */
export const PROJECT_TOOLS_SETTERS = ["owner", "super_admin"] as const satisfies readonly Role[];

/**
 * Who marks a stage done in Simple (one person): the project's manager, an owner, a super admin
 * or an operations manager. The database's mark_project_stage_done (MLJS4).
 */
export const STAGE_MARKERS = [
  "owner",
  "super_admin",
  "ops_manager",
] as const satisfies readonly Role[];

/** The plain words the project screens use for 8.x's terms (PJ.S wording pass). */
export const PROJECT_WORDS = {
  phase: "Stage",
  phases: "Stages",
  milestone: "Stage amount",
  phaseReview: "Stage check",
  scope: "The work",
  scopeChange: "Change to the work",
  kpi: "Target",
  kpis: "Targets",
  reading: "Reading",
  risk: "Risk",
  issue: "Problem",
  dependency: "Waits for",
  budget: "Budget",
} as const;

// ---------------------------------------------------------------------------
// Tasks on a Simple project page
// ---------------------------------------------------------------------------

export const TASK_FILTERS = ["all", "mine", "overdue"] as const;
export type TaskFilter = (typeof TASK_FILTERS)[number];

export const TASK_FILTER_LABELS: Record<TaskFilter, string> = {
  all: "All",
  mine: "Mine",
  overdue: "Overdue",
};

export function taskFilterOf(value: unknown): TaskFilter {
  return typeof value === "string" && (TASK_FILTERS as readonly string[]).includes(value)
    ? (value as TaskFilter)
    : "all";
}

interface TaskLike {
  status: string;
  dueDate: string | null;
  assigneeMembershipId: string | null;
}

/** Open: not done and not cancelled. */
export function isTaskOpen(task: { status: string }): boolean {
  return task.status !== "done" && task.status !== "cancelled";
}

/** Overdue: open, with a due date before today. */
export function isTaskOverdue(task: TaskLike, today: string): boolean {
  return isTaskOpen(task) && task.dueDate !== null && task.dueDate < today;
}

/** The tasks one filter shows ("Mine": the reader's own, by their membership). */
export function filterTasks<T extends TaskLike>(
  tasks: readonly T[],
  filter: TaskFilter,
  me: { membershipId: string | null; today: string },
): T[] {
  if (filter === "mine") {
    return tasks.filter(
      (t) => me.membershipId !== null && t.assigneeMembershipId === me.membershipId,
    );
  }
  if (filter === "overdue") return tasks.filter((t) => isTaskOverdue(t, me.today));
  return [...tasks];
}

/** Open tasks first (earliest due first, undated last), then done and cancelled ones. */
export function sortTasksForList<T extends TaskLike & { createdAt: string }>(
  tasks: readonly T[],
): T[] {
  const rank = (t: T) => (isTaskOpen(t) ? 0 : 1);
  return [...tasks].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (a.dueDate ?? "9999-12-31").localeCompare(b.dueDate ?? "9999-12-31") ||
      a.createdAt.localeCompare(b.createdAt),
  );
}

/** The open task due next (the earliest due date), or null when no open task has one. */
export function nextDueTask<T extends TaskLike>(tasks: readonly T[]): T | null {
  let best: T | null = null;
  for (const t of tasks) {
    if (!isTaskOpen(t) || t.dueDate === null) continue;
    if (best === null || t.dueDate < (best.dueDate ?? "")) best = t;
  }
  return best;
}

// ---------------------------------------------------------------------------
// Stages on a Simple project page
// ---------------------------------------------------------------------------

export type StageState = "open" | "waiting" | "done";

export const STAGE_STATE_LABELS: Record<StageState, string> = {
  open: "Not done",
  waiting: "Check waiting",
  done: "Done",
};

/** A stage's state from its reviews: done once one is approved, waiting while one is undecided. */
export function stageStateOf(reviews: readonly { decision: string | null }[]): StageState {
  if (reviews.some((r) => r.decision === "approved")) return "done";
  if (reviews.some((r) => r.decision === null)) return "waiting";
  return "open";
}

/**
 * The contract a new client project bills under when the person didn't choose one: the client's
 * only live contract, else none (a person chooses it later).
 */
export function inferContractId(
  contracts: readonly { id: string; clientId: string | null; live: boolean }[],
  clientId: string | null,
): string | null {
  if (clientId === null) return null;
  const live = contracts.filter((c) => c.clientId === clientId && c.live);
  return live.length === 1 ? live[0]!.id : null;
}

// ---------------------------------------------------------------------------
// The task list's groups (PJ.S, owner 17 Dec 2026: a list grouped by status, a board by column)
// ---------------------------------------------------------------------------

export const TASK_GROUPS = [
  { key: "todo", label: "To do", statuses: ["todo"], addStatus: "todo" },
  {
    key: "in_progress",
    label: "In progress",
    statuses: ["in_progress", "blocked"],
    addStatus: "in_progress",
  },
  { key: "done", label: "Done", statuses: ["done", "cancelled"], addStatus: "done" },
] as const;
export type TaskGroupKey = (typeof TASK_GROUPS)[number]["key"];

/** The group a task status sits in. */
export function taskGroupOf(status: string): TaskGroupKey {
  if (status === "in_progress" || status === "blocked") return "in_progress";
  if (status === "done" || status === "cancelled") return "done";
  return "todo";
}

/** "AO" from "Ada Okafor"; "?" when there's no name. */
export function initialsOf(name: string | null | undefined): string {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  const first = parts[0]!.charAt(0);
  const last = parts.length > 1 ? parts[parts.length - 1]!.charAt(0) : "";
  return `${first}${last}`.toUpperCase();
}

/** "7 of 12 done" and the bar's width in whole percent (cancelled tasks count nowhere). */
export function taskProgress(tasks: readonly { status: string }[]): TaskProgress {
  const counted = tasks.filter((t) => t.status !== "cancelled");
  return progressOf(counted.filter((t) => t.status === "done").length, counted.length);
}

export interface TaskProgress {
  done: number;
  total: number;
  percent: number;
  label: string;
}

/** The same from counts (cancelled tasks already left out of `total`). */
export function progressOf(done: number, total: number): TaskProgress {
  return {
    done,
    total,
    percent: total === 0 ? 0 : Math.round((done / total) * 100),
    label:
      total === 0
        ? "No tasks"
        : `${done.toLocaleString("en-NG")} of ${total.toLocaleString("en-NG")} done`,
  };
}

/**
 * The project's cost so far as one line (8.4's actuals, as the budget section shows them): the
 * sum of the parts the reader sees, and the parts not shown to them. Null when none is shown.
 */
export function costSoFar(
  budget: {
    actual: { costsKobo: bigint | null; materialsKobo: bigint | null; labourKobo: bigint | null };
  } | null,
): { totalKobo: bigint; hidden: string[] } | null {
  if (!budget) return null;
  const parts: [string, bigint | null][] = [
    ["costs", budget.actual.costsKobo],
    ["materials", budget.actual.materialsKobo],
    ["labour", budget.actual.labourKobo],
  ];
  const shown = parts.filter(([, v]) => v !== null);
  if (shown.length === 0) return null;
  return {
    totalKobo: shown.reduce((sum, [, v]) => sum + (v ?? 0n), 0n),
    hidden: parts.filter(([, v]) => v === null).map(([k]) => k),
  };
}

// ---------------------------------------------------------------------------
// The projects list's quick filters (PJ.S)
// ---------------------------------------------------------------------------

export const PROJECT_FILTERS = ["all", "active", "mine", "overdue"] as const;
export type ProjectFilter = (typeof PROJECT_FILTERS)[number];

export const PROJECT_FILTER_LABELS: Record<ProjectFilter, string> = {
  all: "All",
  active: "Active",
  mine: "Mine",
  overdue: "Overdue",
};

export function projectFilterOf(value: unknown): ProjectFilter {
  return typeof value === "string" && (PROJECT_FILTERS as readonly string[]).includes(value)
    ? (value as ProjectFilter)
    : "all";
}

/**
 * Whether a project shows under a quick filter. Active: planning, active or on hold. Mine: the
 * reader manages it, is on it, or has a task on it. Overdue: past its end date, or with an
 * overdue task. `tasks` is what the database counted for the project (slice 13.13).
 */
export function projectMatches(
  filter: ProjectFilter,
  project: {
    id: string;
    status: ProjectStatus;
    targetDate: string | null;
    managerMembershipId: string | null;
  },
  tasks: { overdue: number; mine: boolean } | null,
  me: { membershipId: string | null; memberOf: ReadonlySet<string>; today: string },
): boolean {
  const open =
    project.status === "planning" || project.status === "active" || project.status === "on_hold";
  switch (filter) {
    case "active":
      return open;
    case "mine":
      return (
        me.membershipId !== null &&
        (project.managerMembershipId === me.membershipId ||
          me.memberOf.has(project.id) ||
          tasks?.mine === true)
      );
    case "overdue":
      return isProjectOverdue(project, me.today) || (open && (tasks?.overdue ?? 0) > 0);
    default:
      return true;
  }
}
