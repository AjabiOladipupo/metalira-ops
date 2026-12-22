import { pickBars } from "@/lib/charts";
import { roundHalfUp, sumKobo, type Kobo } from "@/lib/money";
import {
  costSoFar,
  isProjectOverdue,
  isProjectStatus,
  projectMatches,
  type ProjectFilter,
  type ProjectStatus,
  type ProjectTools,
  type ProjectType,
} from "@/lib/projects";

/**
 * Slice 13.13: the Projects dashboard's figures (docs/PHASE_13.md "13.13 design: Projects"). The
 * money of each project is what its own page shows (8.4 and 8.8: approved budget versions, actual
 * cost to the end of this month), read for every project at once by the database's project_totals.
 */

export interface ProjectTotals {
  budgetKobo: Kobo;
  /** Budget lines in force; 0: the project has no approved budget. */
  budgetLines: number;
  budgetWaiting: number;
  /** Null: not shown to the reader. */
  costsKobo: Kobo | null;
  materialsKobo: Kobo | null;
  labourKobo: Kobo | null;
  labourMinutesWaiting: number;
}

/** A project's tasks and targets: their own quick read, so slow money never hides them. */
export interface ProjectWork {
  targetsOffTrack: number;
  tasks: {
    todo: number;
    in_progress: number;
    blocked: number;
    done: number;
    overdue: number;
    nextDue: string | null;
    mine: boolean;
  };
}

export interface CompanyProjectTotals {
  seen: { costs: boolean; materials: boolean; labour: boolean };
  projects: ReadonlyMap<string, ProjectTotals>;
}

export type CompanyProjectWork = ReadonlyMap<string, ProjectWork>;

/** Actual cost so far, or null when a part of it isn't shown: never a part-sum called spend. */
export function spendOf(t: ProjectTotals): Kobo | null {
  if (t.costsKobo === null || t.materialsKobo === null || t.labourKobo === null) return null;
  return t.costsKobo + t.materialsKobo + t.labourKobo;
}

export const isOpenProject = (status: ProjectStatus) =>
  status === "planning" || status === "active" || status === "on_hold";

// ---------------------------------------------------------------------------
// Filters
// ---------------------------------------------------------------------------

export const NOBODY = "none";
export const INTERNAL = "internal";

export interface DashboardProject {
  id: string;
  name: string;
  projectType: ProjectType;
  status: ProjectStatus;
  targetDate: string | null;
  clientId: string | null;
  managerMembershipId: string | null;
}

export type StatusFilter = "all" | "open" | ProjectStatus;

export interface ProjectDashboardFilter {
  status: StatusFilter;
  /** A membership id, "none" for no manager, or null for anyone. */
  manager: string | null;
  /** A client id, "internal", or null for all. */
  client: string | null;
}

/** The Status filter from the address; the list's old "Active" link (`show=active`) is "Open". */
export function statusFilterOf(status: unknown, show: unknown): StatusFilter {
  if (status === "open" || isProjectStatus(status)) return status;
  return show === "active" ? "open" : "all";
}

export function matchesFilter(p: DashboardProject, f: ProjectDashboardFilter): boolean {
  return (
    (f.status === "all" ||
      (f.status === "open" ? isOpenProject(p.status) : p.status === f.status)) &&
    (f.manager === null || (p.managerMembershipId ?? NOBODY) === f.manager) &&
    (f.client === null ||
      (f.client === INTERNAL ? p.projectType === "internal" : p.clientId === f.client))
  );
}

/**
 * The projects the page lists. Mine and Overdue also read tasks: when those couldn't be read
 * (`work` null) the list isn't narrowed by them, and `notNarrowed` has the
 * page say so, rather than leave projects out in silence.
 */
export function listedProjects<P extends DashboardProject>(
  projects: readonly P[],
  filter: ProjectDashboardFilter,
  show: ProjectFilter,
  work: CompanyProjectWork | null,
  me: Parameters<typeof projectMatches>[3],
): { shown: P[]; notNarrowed: "mine" | "overdue" | null } {
  const listed = work ? show : "all";
  return {
    shown: projects.filter(
      (p) =>
        matchesFilter(p, filter) && projectMatches(listed, p, work?.get(p.id)?.tasks ?? null, me),
    ),
    notNarrowed: !work && (show === "mine" || show === "overdue") ? show : null,
  };
}

// ---------------------------------------------------------------------------
// Cards and charts
// ---------------------------------------------------------------------------

/**
 * Off track: an open project past its end date or, with Advanced tools, with a target in use whose
 * latest reading is off track. The budget isn't part of it: some roles don't see spend, and two
 * people would then read different counts.
 */
export function offTrackReasons(
  p: Pick<DashboardProject, "status" | "targetDate">,
  w: ProjectWork | undefined,
  tools: ProjectTools,
  today: string,
): { pastEnd: boolean; target: boolean } {
  return {
    pastEnd: isProjectOverdue(p, today),
    target: tools === "advanced" && isOpenProject(p.status) && (w?.targetsOffTrack ?? 0) > 0,
  };
}

export interface ProjectMoney {
  id: string;
  name: string;
  /** Null: no approved budget. */
  budget: Kobo | null;
  spend: Kobo | null;
  costs: Kobo | null;
  materials: Kobo | null;
  labour: Kobo | null;
  /** How far spend is over the budget; 0 when it isn't, null when either is missing. */
  over: Kobo | null;
}

export interface BudgetUsed {
  /** Projects with an approved budget: the only ones on either side of the sum. */
  projects: number;
  budget: Kobo;
  spend: Kobo | null;
  /** "95%", whole and half up, but never 100% unless it is exactly that; null: spend isn't shown. */
  percent: string | null;
  over: Kobo | null;
  /** Projects over their own budget, whatever the others have left. */
  projectsOver: number | null;
  /** Projects with no approved budget, and what they spent. */
  without: number;
  withoutSpend: Kobo | null;
}

export const TASK_COLUMNS = ["todo", "in_progress", "blocked", "done"] as const;

export interface ProjectDashboard {
  active: number;
  /** Of the active ones, by status. */
  byStatus: { status: ProjectStatus; count: number }[];
  pastEnd: number;
  /** The projects the money and the charts cover. */
  covers: "open" | "done" | "cancelled";
  covered: number;
  /** Null: tasks and targets couldn't be read. */
  work: {
    overdueTasks: number;
    projectsWithOverdue: number;
    targetsOff: number;
    tasks: Record<(typeof TASK_COLUMNS)[number], number>;
  } | null;
  /** Past the end date or a target off track; null when that takes targets that couldn't be read. */
  offTrack: number | null;
  /** Null: the money hasn't been read. */
  money: ProjectsMoney | null;
}

export interface ProjectsMoney {
  projects: ProjectMoney[];
  budgetUsed: BudgetUsed;
  /** Simple tools: the parts the reader sees, and which are left out. Null: none is shown. */
  cost: { total: Kobo; hidden: string[] } | null;
  labourSeen: boolean;
  linesWaiting: number;
  minutesWaiting: number;
}

/**
 * Everything above the list, from the projects the filters leave. The cards count open projects;
 * the money and the charts do too, unless the Status filter asks for done or cancelled ones. The
 * money and the tasks are two reads: either may be missing (null) without the other.
 */
export function projectDashboard(
  projects: readonly DashboardProject[],
  totals: CompanyProjectTotals | null,
  work: CompanyProjectWork | null,
  options: { status: StatusFilter; tools: ProjectTools; today: string },
): ProjectDashboard {
  const open = projects.filter((p) => isOpenProject(p.status));
  const covers =
    options.status === "done" || options.status === "cancelled" ? options.status : "open";
  const covered = covers === "open" ? open : projects;
  const reasons = open.map((p) =>
    offTrackReasons(p, work?.get(p.id), options.tools, options.today),
  );
  const overdue = (p: DashboardProject) => work?.get(p.id)?.tasks.overdue ?? 0;
  const tasks = (column: (typeof TASK_COLUMNS)[number]) =>
    covered.reduce((n, p) => n + (work?.get(p.id)?.tasks[column] ?? 0), 0);
  return {
    active: open.length,
    byStatus: (["active", "planning", "on_hold"] as const)
      .map((status) => ({ status, count: open.filter((p) => p.status === status).length }))
      .filter((s) => s.count > 0),
    pastEnd: reasons.filter((r) => r.pastEnd).length,
    covers,
    covered: covered.length,
    work: work && {
      overdueTasks: open.reduce((n, p) => n + overdue(p), 0),
      projectsWithOverdue: open.filter((p) => overdue(p) > 0).length,
      targetsOff: reasons.filter((r) => r.target).length,
      tasks: {
        todo: tasks("todo"),
        in_progress: tasks("in_progress"),
        blocked: tasks("blocked"),
        done: tasks("done"),
      },
    },
    offTrack:
      work || options.tools === "simple"
        ? reasons.filter((r) => r.pastEnd || r.target).length
        : null,
    money: totals && projectsMoney(covered, totals),
  };
}

function projectsMoney(
  covered: readonly DashboardProject[],
  totals: CompanyProjectTotals,
): ProjectsMoney {
  const seen = covered.flatMap((p) => {
    const t = totals.projects.get(p.id);
    return t ? [{ p, t }] : [];
  });
  const money = seen.map(({ p, t }): ProjectMoney => {
    const budget = t.budgetLines > 0 ? t.budgetKobo : null;
    const spend = spendOf(t);
    return {
      id: p.id,
      name: p.name,
      budget,
      spend,
      costs: t.costsKobo,
      materials: t.materialsKobo,
      labour: t.labourKobo,
      over: budget === null || spend === null ? null : spend > budget ? spend - budget : 0n,
    };
  });
  const parts = seen.map(({ t }) =>
    costSoFar({
      actual: { costsKobo: t.costsKobo, materialsKobo: t.materialsKobo, labourKobo: t.labourKobo },
    }),
  );
  const { costs, materials, labour } = totals.seen;
  return {
    projects: money,
    budgetUsed: budgetUsed(money),
    cost:
      costs || materials || labour
        ? {
            total: sumKobo(parts.map((c) => c?.totalKobo ?? 0n)),
            hidden: [
              ...(costs ? [] : ["costs"]),
              ...(materials ? [] : ["materials"]),
              ...(labour ? [] : ["labour"]),
            ],
          }
        : null,
    labourSeen: labour,
    linesWaiting: seen.reduce((n, { t }) => n + t.budgetWaiting, 0),
    minutesWaiting: seen.reduce((n, { t }) => n + t.labourMinutesWaiting, 0),
  };
}

/** A sum of spend, or null when any part of it isn't shown. */
const sumSpend = (rows: readonly ProjectMoney[]): Kobo | null =>
  rows.some((m) => m.spend === null) ? null : sumKobo(rows.map((m) => m.spend ?? 0n));

/** Rounding never says 100% of a budget that is over, or not yet all spent. */
function percentUsed(spend: Kobo, budget: Kobo): string {
  const percent =
    spend < 0n ? -roundHalfUp(-spend * 100n, budget) : roundHalfUp(spend * 100n, budget);
  if (percent === 100n && spend > budget) return "Over 100%";
  if (percent === 100n && spend < budget) return "99%";
  return `${percent.toLocaleString("en-NG")}%`;
}

export function budgetUsed(money: readonly ProjectMoney[]): BudgetUsed {
  const withBudget = money.filter((m) => m.budget !== null);
  const without = money.filter((m) => m.budget === null);
  const budget = sumKobo(withBudget.map((m) => m.budget ?? 0n));
  const spend = sumSpend(withBudget);
  return {
    projects: withBudget.length,
    budget,
    spend,
    percent: spend === null || budget <= 0n ? null : percentUsed(spend, budget),
    over: spend === null ? null : spend > budget ? spend - budget : 0n,
    projectsOver: spend === null ? null : withBudget.filter((m) => (m.over ?? 0n) > 0n).length,
    without: without.length,
    withoutSpend: sumSpend(without),
  };
}

/** Projects with a budget for the chart: most over it first, then the largest budgets. */
export function budgetBars(money: readonly ProjectMoney[], max = 8) {
  const rows = money
    .filter((m) => m.budget !== null)
    .sort((a, b) => {
      const by = (x: Kobo, y: Kobo) => (x > y ? -1 : x < y ? 1 : 0);
      return (
        by(a.over ?? 0n, b.over ?? 0n) ||
        by(a.budget ?? 0n, b.budget ?? 0n) ||
        a.name.localeCompare(b.name)
      );
    });
  return { bars: rows.slice(0, max), left: Math.max(0, rows.length - max), rows };
}

/** Simple tools: cost so far by project, highest first; projects with none are left out. */
export function costBars(money: readonly ProjectMoney[]) {
  const rows = money
    .map((m) => ({
      key: m.id,
      label: m.name,
      kobo: (m.costs ?? 0n) + (m.materials ?? 0n) + (m.labour ?? 0n),
    }))
    .filter((r) => r.kobo !== 0n);
  return { ...pickBars(rows), rows };
}
