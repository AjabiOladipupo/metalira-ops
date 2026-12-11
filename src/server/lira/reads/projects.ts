import "server-only";

import { z } from "zod";

import { formatDate } from "@/lib/dates";
import { formatNaira, type Kobo } from "@/lib/money";
import { budgetVersusActual } from "@/lib/project-budget";
import {
  KPI_STATUS_LABELS,
  RISK_KIND_LABELS,
  RISK_STATUS_LABELS,
  describeRating,
  describeTarget,
  formatKpiValue,
  sortRisks,
} from "@/lib/project-kpis";
import {
  PHASE_STATUS_LABELS,
  TASK_PRIORITY_LABELS,
  TASK_STATUS_LABELS,
  daysBetween,
  isTaskOverdue,
  shiftDate,
} from "@/lib/project-tasks";
import { PROJECT_STATUS_LABELS, PROJECT_TYPE_LABELS } from "@/lib/projects";
import { monthLabel } from "@/lib/revenue/costs";
import { organisationToday } from "@/server/business/contracts-data";
import type { ReadContext } from "@/server/capabilities/types";
import { loadProjectBudget, type ProjectBudgetView } from "@/server/projects/budget";
import {
  latestReading,
  loadProjectKpis,
  loadProjectRisks,
  type KpiView,
  type RiskView,
} from "@/server/projects/kpis";
import {
  loadProjectPeople,
  loadProjects,
  type ProjectPerson,
  type ProjectView,
} from "@/server/projects/projects";
import { loadProjectScope } from "@/server/projects/scope";
import {
  loadProjectPlan,
  loadTaskWorkers,
  type ProjectPlan,
  type TaskWorker,
} from "@/server/projects/tasks";

import { NOT_SHOWN } from "./revenue";

/**
 * Lira's project reads (slice 8.6, docs/PHASE_8.md "What 8.6 built"): a project's status facts
 * (for the status report Lira writes in its answer; nothing is stored), overdue tasks, KPIs off
 * track and budget versus actual. Each reads as the signed-in person, through the Projects pages'
 * own loaders, so row-level security and the database's area and pay checks apply exactly as on
 * screen. Names and work details only; never a personal number or contact detail. The budget
 * shows each part only when the role sees it on the page (`project_budget`'s `seen`): a hidden
 * part is "Not shown", never ₦0, and the actual total isn't added up.
 */

export const projectInput = z.object({
  project: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .optional()
    .describe("The project's name, as the person said it. Leave it out for every project."),
  client: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .optional()
    .describe("The project's client, only when two projects share a name."),
});

export const projectRequiredInput = z.object({
  project: z.string().trim().min(1).max(120).describe("The project's name, as the person said it."),
  client: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .optional()
    .describe("The project's client, only when two projects share a name."),
});

type Input = z.output<typeof projectInput>;

/** At most this many projects are read in one answer, newest first. */
export const PROJECTS_READ = 20;
/** Rows a list read returns before `more`. */
export const PROJECT_ROWS = 40;

type Supabase = ReadContext["supabase"];

export interface ProjectReadDeps {
  projects?: (ctx: ReadContext) => Promise<ProjectView[]>;
  clients?: (ctx: ReadContext, ids: string[]) => Promise<Map<string, string>>;
  today?: (ctx: ReadContext) => Promise<string>;
  plan?: (ctx: ReadContext, projectId: string) => Promise<ProjectPlan>;
  kpis?: (ctx: ReadContext, projectId: string) => Promise<KpiView[] | null>;
  risks?: (ctx: ReadContext, projectId: string) => Promise<RiskView[] | null>;
  scopeVersion?: (ctx: ReadContext, projectId: string) => Promise<number | null>;
  people?: (ctx: ReadContext) => Promise<ProjectPerson[]>;
  workers?: (ctx: ReadContext) => Promise<TaskWorker[]>;
  budget?: (ctx: ReadContext, projectId: string) => Promise<ProjectBudgetView | null>;
}

async function readClientNames(ctx: ReadContext, ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const { data, error } = await ctx.supabase
    .from("clients")
    .select("id, name")
    .eq("organisation_id", ctx.organisationId)
    .in("id", ids);
  if (error) return new Map();
  return new Map((data ?? []).map((c) => [c.id, c.name]));
}

async function latestScopeVersion(supabase: Supabase, org: string, projectId: string) {
  const scope = await loadProjectScope(supabase, org, projectId);
  const versions = scope?.versions ?? [];
  return versions.length > 0 ? Math.max(...versions.map((v) => v.version)) : null;
}

function withDefaults(deps: ProjectReadDeps): Required<ProjectReadDeps> {
  return {
    projects: deps.projects ?? ((c) => loadProjects(c.supabase, c.organisationId)),
    clients: deps.clients ?? readClientNames,
    today: deps.today ?? ((c) => organisationToday(c.supabase, c.organisationId)),
    plan: deps.plan ?? ((c, id) => loadProjectPlan(c.supabase, c.organisationId, id)),
    kpis: deps.kpis ?? ((c, id) => loadProjectKpis(c.supabase, c.organisationId, id)),
    risks: deps.risks ?? ((c, id) => loadProjectRisks(c.supabase, c.organisationId, id)),
    scopeVersion:
      deps.scopeVersion ?? ((c, id) => latestScopeVersion(c.supabase, c.organisationId, id)),
    people: deps.people ?? ((c) => loadProjectPeople(c.supabase, c.organisationId)),
    workers: deps.workers ?? ((c) => loadTaskWorkers(c.supabase, c.organisationId)),
    budget: deps.budget ?? ((c, id) => loadProjectBudget(c.supabase, c.organisationId, id)),
  };
}

const fold = (s: string) => s.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");

interface Found {
  projects: ProjectView[];
  clients: Map<string, string>;
  /** Set when a named project wasn't found or was ambiguous. */
  problem?: string;
}

/** The projects a read covers: the one named, or every one not cancelled (newest first). */
async function projectsFor(
  ctx: ReadContext,
  input: Input,
  d: Required<ProjectReadDeps>,
  options: { includeClosed: boolean },
): Promise<Found> {
  const all = await d.projects(ctx);
  if (!input.project) {
    const open = all.filter(
      (p) => p.status !== "cancelled" && (options.includeClosed || p.status !== "done"),
    );
    const clients = await d.clients(
      ctx,
      [...new Set(open.map((p) => p.clientId))].filter((id): id is string => id !== null),
    );
    return { projects: open, clients };
  }
  const named = all.filter((p) => fold(p.name) === fold(input.project!));
  const clients = await d.clients(
    ctx,
    [...new Set(named.map((p) => p.clientId))].filter((id): id is string => id !== null),
  );
  let found = named;
  if (input.client) {
    found = named.filter(
      (p) => p.clientId !== null && fold(clients.get(p.clientId) ?? "") === fold(input.client!),
    );
  }
  if (found.length === 0) {
    return {
      projects: [],
      clients,
      problem: `There's no project called ${input.project}${input.client ? ` for ${input.client}` : ""} that you can see.`,
    };
  }
  if (found.length > 1) {
    return {
      projects: [],
      clients,
      problem: `More than one project is called ${input.project}. Name its client too.`,
    };
  }
  return { projects: found, clients };
}

function projectName(p: ProjectView, clients: Map<string, string>): string {
  const client = p.clientId ? clients.get(p.clientId) : undefined;
  return client ? `${p.name} (${client})` : p.name;
}

function assigneeName(
  task: { assigneeMembershipId: string | null; assigneeWorkerId: string | null },
  people: Map<string, string>,
  workers: Map<string, string>,
): string | null {
  if (task.assigneeMembershipId) return people.get(task.assigneeMembershipId) ?? "A manager";
  if (task.assigneeWorkerId) return workers.get(task.assigneeWorkerId) ?? "A worker";
  return null;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// ---------------------------------------------------------------------------
// projects.status
// ---------------------------------------------------------------------------

/**
 * Without a project: the list (name, client, status, dates). With one: its status facts, for
 * the status report Lira writes: phases, tasks by status, overdue and due in the next 7 days,
 * each KPI's latest reading, the open risks and issues, and whether a scope statement is set.
 */
export async function projectsStatusRead(
  ctx: ReadContext,
  input: Input,
  deps: ProjectReadDeps = {},
) {
  const d = withDefaults(deps);
  const found = await projectsFor(ctx, input, d, { includeClosed: true });
  if (found.problem) return { found: false, note: found.problem };
  const today = await d.today(ctx);
  if (!input.project) {
    const shown = found.projects.slice(0, PROJECT_ROWS);
    return {
      today: formatDate(today),
      projects: found.projects.length,
      rows: shown.map((p) => ({
        project: projectName(p, found.clients),
        type: PROJECT_TYPE_LABELS[p.projectType],
        status: PROJECT_STATUS_LABELS[p.status],
        start: p.startDate ? formatDate(p.startDate) : null,
        target: p.targetDate ? formatDate(p.targetDate) : null,
      })),
      more: found.projects.length - shown.length,
      note: "Cancelled projects are left out. Name a project for its status.",
    };
  }
  const project = found.projects[0]!;
  const [plan, kpis, risks, scopeVersion, people, workers] = await Promise.all([
    d.plan(ctx, project.id),
    d.kpis(ctx, project.id),
    d.risks(ctx, project.id),
    d.scopeVersion(ctx, project.id),
    d.people(ctx),
    d.workers(ctx),
  ]);
  const peopleBy = new Map(people.map((p) => [p.membershipId, p.name]));
  const workersBy = new Map(workers.map((w) => [w.workerId, w.name]));
  const live = plan.tasks.filter((t) => t.status !== "cancelled");
  const byStatus = (s: string) => live.filter((t) => t.status === s).length;
  const overdue = live.filter((t) => isTaskOverdue(t, today));
  const soon = live.filter(
    (t) =>
      t.dueDate !== null &&
      t.dueDate >= today &&
      t.dueDate <= shiftDate(today, 7) &&
      (t.status === "todo" || t.status === "in_progress" || t.status === "blocked"),
  );
  const phaseName = new Map(plan.phases.map((p) => [p.id, p.name]));
  const liveKpis = (kpis ?? []).filter((k) => k.retiredAt === null);
  const openRisks = risks
    ? sortRisks(
        risks.map((r) => ({
          ...r,
          ...r.updates[0]!,
          kind: r.kind,
          createdAt: r.createdAt,
        })),
      ).filter((r) => r.status !== "closed")
    : null;
  return {
    found: true,
    today: formatDate(today),
    project: projectName(project, found.clients),
    type: PROJECT_TYPE_LABELS[project.projectType],
    status: PROJECT_STATUS_LABELS[project.status],
    manager: project.managerMembershipId
      ? (peopleBy.get(project.managerMembershipId) ?? null)
      : null,
    start: project.startDate ? formatDate(project.startDate) : null,
    target: project.targetDate ? formatDate(project.targetDate) : null,
    scope: scopeVersion === null ? "No scope statement yet" : `Scope version ${scopeVersion}`,
    phases: plan.phases.map((p) => ({
      name: p.name,
      status: PHASE_STATUS_LABELS[p.status],
      start: p.startDate ? formatDate(p.startDate) : null,
      end: p.endDate ? formatDate(p.endDate) : null,
      tasks: live.filter((t) => t.phaseId === p.id).length,
      done: live.filter((t) => t.phaseId === p.id && t.status === "done").length,
    })),
    tasks: {
      total: live.length,
      toDo: byStatus("todo"),
      inProgress: byStatus("in_progress"),
      blocked: byStatus("blocked"),
      done: byStatus("done"),
      overdue: overdue.length,
      dueInNext7Days: soon.length,
    },
    overdueTasks: overdue.slice(0, 10).map((t) => ({
      title: t.title,
      phase: t.phaseId ? (phaseName.get(t.phaseId) ?? null) : null,
      due: formatDate(t.dueDate!),
      daysLate: daysBetween(t.dueDate!, today),
      for: assigneeName(t, peopleBy, workersBy),
    })),
    kpis:
      kpis === null
        ? NOT_SHOWN
        : liveKpis.map((k) => {
            const latest = latestReading(k);
            return {
              name: k.name,
              target: describeTarget(k, k.unit),
              latest: latest ? formatKpiValue(latest.valueMilli, k.unit) : "No reading yet",
              status: latest ? KPI_STATUS_LABELS[latest.status] : "No reading yet",
              measured: latest ? formatDate(latest.measuredOn) : null,
            };
          }),
    openRisksAndIssues:
      openRisks === null
        ? NOT_SHOWN
        : openRisks.slice(0, 10).map((r) => ({
            kind: RISK_KIND_LABELS[r.kind],
            title: r.title,
            rating: describeRating(r),
            status: RISK_STATUS_LABELS[r.status],
            owner: r.ownerName,
          })),
    note: "Budget versus actual is its own read (projects.budget). Lira writes a status report from these facts; nothing is saved.",
  };
}

// ---------------------------------------------------------------------------
// projects.overdue_tasks
// ---------------------------------------------------------------------------

/** Open tasks past their deadline, latest first, on one project or every open one. */
export async function projectsOverdueTasksRead(
  ctx: ReadContext,
  input: Input,
  deps: ProjectReadDeps = {},
) {
  const d = withDefaults(deps);
  const found = await projectsFor(ctx, input, d, { includeClosed: false });
  if (found.problem) return { found: false, note: found.problem };
  const today = await d.today(ctx);
  const projects = found.projects.slice(0, PROJECTS_READ);
  const [plans, people, workers] = await Promise.all([
    Promise.all(projects.map((p) => d.plan(ctx, p.id))),
    d.people(ctx),
    d.workers(ctx),
  ]);
  const peopleBy = new Map(people.map((p) => [p.membershipId, p.name]));
  const workersBy = new Map(workers.map((w) => [w.workerId, w.name]));
  const rows = projects.flatMap((p, i) => {
    const plan = plans[i]!;
    const phaseName = new Map(plan.phases.map((ph) => [ph.id, ph.name]));
    return plan.tasks
      .filter((t) => isTaskOverdue(t, today))
      .map((t) => ({
        project: projectName(p, found.clients),
        task: t.title,
        phase: t.phaseId ? (phaseName.get(t.phaseId) ?? null) : null,
        due: t.dueDate!,
        daysLate: daysBetween(t.dueDate!, today),
        status: TASK_STATUS_LABELS[t.status],
        priority: TASK_PRIORITY_LABELS[t.priority],
        for: assigneeName(t, peopleBy, workersBy),
      }));
  });
  rows.sort(
    (a, b) =>
      b.daysLate - a.daysLate || a.project.localeCompare(b.project) || a.task.localeCompare(b.task),
  );
  const shown = rows.slice(0, PROJECT_ROWS);
  return {
    today: formatDate(today),
    projectsChecked: projects.length,
    ...(found.projects.length > projects.length
      ? { projectsNotChecked: found.projects.length - projects.length }
      : {}),
    overdue: rows.length,
    rows: shown.map((r) => ({ ...r, due: formatDate(r.due) })),
    more: rows.length - shown.length,
    note:
      rows.length === 0
        ? `No open task is past its deadline (${plural(projects.length, "project", "projects")} checked).`
        : "Open tasks (to do, in progress or blocked) whose deadline has passed, latest first.",
  };
}

// ---------------------------------------------------------------------------
// projects.kpis_off_track
// ---------------------------------------------------------------------------

/** KPIs whose latest reading is off track (red) or at risk (amber), off track first. */
export async function projectsKpisOffTrackRead(
  ctx: ReadContext,
  input: Input,
  deps: ProjectReadDeps = {},
) {
  const d = withDefaults(deps);
  const found = await projectsFor(ctx, input, d, { includeClosed: false });
  if (found.problem) return { found: false, note: found.problem };
  const projects = found.projects.slice(0, PROJECTS_READ);
  const all = await Promise.all(projects.map((p) => d.kpis(ctx, p.id)));
  if (projects.length > 0 && all.every((k) => k === null)) {
    return { found: true, kpis: NOT_SHOWN, note: "Your role doesn't see project KPIs on screen." };
  }
  let noReading = 0;
  let onTrack = 0;
  const rows = projects.flatMap((p, i) => {
    const kpis = (all[i] ?? []).filter((k) => k.retiredAt === null);
    return kpis.flatMap((k) => {
      const latest = latestReading(k);
      if (!latest) {
        noReading += 1;
        return [];
      }
      if (latest.status === "green") {
        onTrack += 1;
        return [];
      }
      return [
        {
          project: projectName(p, found.clients),
          kpi: k.name,
          status: KPI_STATUS_LABELS[latest.status],
          latest: formatKpiValue(latest.valueMilli, k.unit),
          target: describeTarget(
            {
              direction: k.direction,
              targetMilli: latest.targetMilli,
              amberMilli: latest.amberMilli,
            },
            k.unit,
          ),
          measured: formatDate(latest.measuredOn),
          red: latest.status === "red",
        },
      ];
    });
  });
  rows.sort((a, b) => Number(b.red) - Number(a.red) || a.project.localeCompare(b.project));
  const shown = rows.slice(0, PROJECT_ROWS);
  return {
    found: true,
    projectsChecked: projects.length,
    offTrack: rows.filter((r) => r.red).length,
    atRisk: rows.filter((r) => !r.red).length,
    onTrack,
    noReadingYet: noReading,
    rows: shown.map((r) => ({
      project: r.project,
      kpi: r.kpi,
      status: r.status,
      latest: r.latest,
      target: r.target,
      measured: r.measured,
    })),
    more: rows.length - shown.length,
    note: "Judged on each KPI's latest reading against the target and amber threshold in force when it was measured.",
  };
}

// ---------------------------------------------------------------------------
// projects.budget
// ---------------------------------------------------------------------------

const money = (kobo: Kobo | null) => (kobo === null ? NOT_SHOWN : formatNaira(kobo));
const hours = (minutes: number) =>
  `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")} min`;

/**
 * One project's budget versus actual, as the project page shows it to this role: budget by
 * category, the actual and what is left or over. A part the role doesn't see on screen (costs,
 * materials, labour pay) is "Not shown", and the actual total and what is left are then "Not
 * shown" too, never ₦0 and never a sum of the parts the role sees. Slice 8.8: only approved
 * budget lines count (versions waiting for approval are counted apart), and labour shows to the
 * operations manager and the Projects pack only as a total of 3 or more people, none above half.
 */
export async function projectsBudgetRead(
  ctx: ReadContext,
  input: z.output<typeof projectRequiredInput>,
  deps: ProjectReadDeps = {},
) {
  const d = withDefaults(deps);
  const found = await projectsFor(ctx, input, d, { includeClosed: true });
  if (found.problem) return { found: false, note: found.problem };
  const project = found.projects[0]!;
  const [budget, plan] = await Promise.all([d.budget(ctx, project.id), d.plan(ctx, project.id)]);
  if (budget === null) {
    return {
      found: true,
      project: projectName(project, found.clients),
      budget: NOT_SHOWN,
      note: "The budget isn't shown to your role on the project page.",
    };
  }
  const costMap = budget.actual.costs
    ? new Map(budget.actual.costs.map((c) => [c.costCategoryId, c.amountKobo]))
    : null;
  const names = new Map<string, string>([
    ...budget.categories.map((c) => [c.id, c.name] as const),
    ...(budget.actual.costs ?? []).map((c) => [c.costCategoryId, c.name] as const),
    ...budget.lines
      .filter((l) => l.costCategoryId && l.costCategoryName)
      .map((l) => [l.costCategoryId!, l.costCategoryName!] as const),
  ]);
  const result = budgetVersusActual(
    budget.lines,
    {
      costs: costMap,
      materialsKobo: budget.actual.materialsKobo,
      labourKobo: budget.actual.labourKobo,
    },
    plan.phases.map((p) => p.id),
  );
  const hidden = [
    budget.seen.costs ? null : "costs",
    budget.seen.materials ? null : "materials",
    budget.seen.labour ? null : "labour pay",
  ].filter((x): x is string => x !== null);
  const variance = result.totals.varianceKobo;
  return {
    found: true,
    project: projectName(project, found.clients),
    actualTo: budget.asOf ? `End of ${monthLabel(budget.asOf)}` : null,
    lines: budget.lines.length,
    budget: formatNaira(result.totals.budgetKobo),
    actual: money(result.totals.actualKobo),
    left:
      variance === null ? NOT_SHOWN : variance >= 0n ? formatNaira(variance) : "None: over budget",
    overBudget: variance === null ? NOT_SHOWN : variance < 0n ? formatNaira(-variance) : "No",
    byCategory: result.rows.map((r) => ({
      category:
        r.category === "labour"
          ? "Labour"
          : r.category === "materials"
            ? "Materials"
            : (names.get(r.costCategoryId ?? "") ?? "A cost category"),
      budget: formatNaira(r.budgetKobo),
      actual: money(r.actualKobo),
      leftOrOver:
        r.varianceKobo === null
          ? NOT_SHOWN
          : r.varianceKobo >= 0n
            ? `${formatNaira(r.varianceKobo)} left`
            : `${formatNaira(-r.varianceKobo)} over`,
    })),
    labourHours: hours(budget.actual.labourMinutes),
    labourHoursNotYetPaid: hours(budget.actual.labourMinutesWaiting),
    ...(hidden.length > 0 ? { notShown: hidden } : {}),
    // Slice 8.8: labour shown to this role only as a total of 3 or more people, none above half.
    ...(budget.labourReason === "past_month"
      ? {
          labourNote:
            "Labour is shown to your role only as this month's total; an earlier month's is Not shown.",
        }
      : {}),
    ...(budget.labourReason === "few_workers" || budget.labourReason === "dominant"
      ? {
          labourNote:
            "Labour is shown to your role only as a total of 3 or more people with pay, none more than half of it, so one person's pay can't be worked out; it is Not shown here.",
        }
      : {}),
    ...(budget.labourReason === "runs_left_out"
      ? {
          labourNote:
            "Each pay run with labour on this project paid fewer than 3 people, or one person more than half of it, so labour is Not shown.",
        }
      : {}),
    // Re-review H-2: the total view is an estimate, never one person's pay.
    ...(budget.labourBasis === "run_average"
      ? { labourBasis: "estimated at the company's average labour rate" }
      : {}),
    ...(budget.labourPartial
      ? {
          labourPartNote:
            "Some pay runs are left out of labour so one person's pay can't be worked out.",
        }
      : {}),
    // Slice 8.8: versions waiting for a second person's approval count nowhere yet.
    ...(budget.waiting.length > 0
      ? {
          waitingForApproval: budget.waiting.length,
          waitingNote:
            "Budget line versions waiting for a second person's approval aren't in the budget yet; the last approved amounts stay in force. Lira never approves them.",
        }
      : {}),
    note:
      hidden.length > 0
        ? `Your role doesn't see ${hidden.join(" or ")} on screen, so ${hidden.length === 1 ? "that part is" : "those parts are"} "Not shown" and the actual total isn't added up.`
        : "Actual is what is tagged to this project to the end of the month shown. Hours not yet paid are in no naira figure.",
  };
}
