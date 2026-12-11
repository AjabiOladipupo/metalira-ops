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
