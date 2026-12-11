/**
 * Slice 8.6: the sample projects behind fixtures/lira/projects.md, at Coastline Security on
 * Tuesday 1 Dec 2026. Lekki Fit-out (Greenfield Foods, active, a scope statement in force),
 * Ikoyi CCTV upgrade (Harbour Freight, planning, no scope yet) and Ajah Guard House (internal,
 * cancelled). The reads' loaders and the plan card's basis are replaced by these rows; the
 * budget's hidden parts follow the role, as the database's `project_budget` gives them.
 */
import type { ManagerRole } from "@/lib/roles";
import type { ProjectBudgetView } from "@/server/projects/budget";
import type { KpiView, RiskView } from "@/server/projects/kpis";
import type { PlanBasis } from "@/server/projects/lira-plan";
import type { ProjectView } from "@/server/projects/projects";
import type { ScopeHistory } from "@/server/projects/scope";
import type { ProjectPlan } from "@/server/projects/tasks";
import type { ProjectReadDeps } from "@/server/lira/reads/projects";

export const TODAY = "2026-12-01";

const id = (n: string) => `00000000-0000-4000-8000-000000000${n}`;

export const LEKKI = id("8a1");
export const IKOYI = id("8a2");
export const AJAH = id("8a3");
const GREENFIELD = id("0c1");
const HARBOUR = id("0c2");
const TUNDE = id("9b1");
const NGOZI = id("9b2");
const MUSA = id("9c1");
const DESIGN = id("8d1");
const BUILD = id("8d2");
const SNAGS = id("8e1");
const BEHIND = id("8e2");
const SAFETY = id("8e3");
const CAMERAS = id("8e4");
const SCOPE_V1 = id("8f1");
const HIRE = id("8c1");

function project(p: Partial<ProjectView> & Pick<ProjectView, "id" | "name">): ProjectView {
  return {
    projectType: "client",
    kind: "physical",
    clientId: null,
    contractId: null,
    siteId: null,
    managerMembershipId: null,
    description: null,
    startDate: null,
    targetDate: null,
    status: "active",
    createdAt: "2026-11-01T09:00:00Z",
    ...p,
  };
}

export const PROJECTS: ProjectView[] = [
  project({
    id: IKOYI,
    name: "Ikoyi CCTV upgrade",
    clientId: HARBOUR,
    status: "planning",
    targetDate: "2027-03-31",
    createdAt: "2026-11-25T09:00:00Z",
  }),
  project({
    id: LEKKI,
    name: "Lekki Fit-out",
    clientId: GREENFIELD,
    managerMembershipId: TUNDE,
    startDate: "2026-11-02",
    targetDate: "2027-02-26",
  }),
  project({
    id: AJAH,
    name: "Ajah Guard House",
    projectType: "internal",
    status: "cancelled",
    createdAt: "2026-10-01T09:00:00Z",
  }),
];

const CLIENTS = new Map([
  [GREENFIELD, "Greenfield Foods"],
  [HARBOUR, "Harbour Freight"],
]);

function task(
  t: Partial<ProjectPlan["tasks"][number]> & { id: string; title: string },
): ProjectPlan["tasks"][number] {
  return {
    phaseId: null,
    notes: null,
    assigneeMembershipId: null,
    assigneeWorkerId: null,
    startDate: null,
    dueDate: null,
    priority: "normal",
    status: "todo",
    doneAt: null,
    createdAt: "2026-11-02T09:00:00Z",
    updatedAt: "2026-11-02T09:00:00Z",
    checklist: [],
    waitsFor: [],
    ...t,
  };
}

const PLANS: Record<string, ProjectPlan> = {
  [LEKKI]: {
    phases: [
      {
        id: DESIGN,
        name: "Design",
        position: 1,
        startDate: "2026-11-02",
        endDate: "2026-11-20",
        status: "done",
      },
      {
        id: BUILD,
        name: "Build",
        position: 2,
        startDate: "2026-11-23",
        endDate: "2027-02-12",
        status: "in_progress",
      },
    ],
    tasks: [
      task({
        id: id("7a1"),
        title: "Confirm partition layout",
        phaseId: DESIGN,
        dueDate: "2026-11-18",
        status: "done",
      }),
      task({
        id: id("7a2"),
        title: "Order partition boards",
        phaseId: BUILD,
        dueDate: "2026-11-25",
        priority: "high",
        status: "in_progress",
        assigneeMembershipId: NGOZI,
      }),
      task({
        id: id("7a3"),
        title: "Book electrician for first fix",
        phaseId: BUILD,
        dueDate: "2026-11-28",
        assigneeWorkerId: MUSA,
      }),
      task({
        id: id("7a4"),
        title: "Install reception desk",
        phaseId: BUILD,
        dueDate: "2026-12-15",
      }),
      task({ id: id("7a5"), title: "Snag walk with the client", dueDate: "2026-12-05" }),
    ],
  },
  [IKOYI]: {
    phases: [],
    tasks: [
      task({
        id: id("7b1"),
        title: "Survey camera points",
        dueDate: "2026-11-30",
        priority: "urgent",
      }),
    ],
  },
  [AJAH]: { phases: [], tasks: [] },
};

function kpi(
  k: Omit<KpiView, "readingCount" | "readings" | "retiredAt" | "updatedAt"> & {
    reading?: { value: bigint; on: string; status: "green" | "amber" | "red" };
  },
): KpiView {
  const { reading, ...rest } = k;
  return {
    ...rest,
    retiredAt: null,
    updatedAt: "2026-11-02T09:00:00Z",
    readingCount: reading ? 1 : 0,
    readings: reading
      ? [
          {
            id: id(`6${k.id.slice(-2)}`),
            measuredOn: reading.on,
            valueMilli: reading.value,
            targetMilli: k.targetMilli,
            amberMilli: k.amberMilli,
            status: reading.status,
            note: null,
            correctsId: null,
            corrected: false,
            recordedAt: `${reading.on}T16:00:00Z`,
            recordedByName: "Tunde Bakare",
          },
        ]
      : [],
  };
}

const KPIS: Record<string, KpiView[]> = {
  [LEKKI]: [
    kpi({
      id: SNAGS,
      name: "Snags closed",
      unit: "%",
      direction: "higher",
      targetMilli: 95000n,
      amberMilli: 85000n,
      reading: { value: 40000n, on: "2026-11-30", status: "red" },
    }),
    kpi({
      id: BEHIND,
      name: "Days behind plan",
      unit: "days",
      direction: "lower",
      targetMilli: 0n,
      amberMilli: 5000n,
      reading: { value: 3000n, on: "2026-11-28", status: "amber" },
    }),
    kpi({
      id: SAFETY,
      name: "Safety checks done",
      unit: "%",
      direction: "higher",
      targetMilli: 100000n,
      amberMilli: 90000n,
      reading: { value: 100000n, on: "2026-11-30", status: "green" },
    }),
  ],
  [IKOYI]: [
    kpi({
      id: CAMERAS,
      name: "Cameras surveyed",
      unit: "%",
      direction: "higher",
      targetMilli: 100000n,
      amberMilli: null,
    }),
  ],
  [AJAH]: [],
};

function risk(
  r: Pick<RiskView, "id" | "kind" | "title"> & Partial<RiskView["updates"][number]>,
): RiskView {
  return {
    id: r.id,
    kind: r.kind,
    title: r.title,
    description: null,
    createdAt: "2026-11-10T09:00:00Z",
    createdByName: "Tunde Bakare",
    updates: [
      {
        seq: 1,
        status: r.status ?? "open",
        likelihood: r.likelihood ?? null,
        impact: r.impact ?? null,
        severity: r.severity ?? null,
        ownerMembershipId: r.ownerName ? NGOZI : null,
        ownerName: r.ownerName ?? null,
        mitigation: null,
        reason: null,
        createdAt: "2026-11-10T09:00:00Z",
        createdByName: "Tunde Bakare",
      },
    ],
  };
}

const RISKS: Record<string, RiskView[]> = {
  [LEKKI]: [
    risk({
      id: id("5a1"),
      kind: "risk",
      title: "Board delivery late",
      likelihood: "medium",
      impact: "high",
      ownerName: "Ngozi Eze",
    }),
    risk({
      id: id("5a2"),
      kind: "issue",
      title: "Lift out of service",
      severity: "medium",
      status: "in_progress",
    }),
    risk({
      id: id("5a3"),
      kind: "risk",
      title: "Permit delay",
      likelihood: "low",
      impact: "medium",
      status: "closed",
    }),
  ],
  [IKOYI]: [],
  [AJAH]: [],
};

const line = (
  n: string,
  category: "labour" | "materials" | "cost",
  description: string,
  amountKobo: bigint,
  costCategoryId: string | null = null,
) => ({
  id: id(`4${n}`),
  lineId: id(`3${n}`),
  version: 1,
  category,
  costCategoryId,
  phaseId: BUILD,
  description,
  amountKobo,
  removed: false,
  costCategoryName: costCategoryId ? "Equipment hire" : null,
  phaseName: "Build",
  reason: null,
  createdAt: "2026-11-05T09:00:00Z",
  createdByName: "Tunde Bakare",
  approvedByName: "Ada Obi",
  beforeApprovals: false,
});

/** Lekki Fit-out's budget as `project_budget` gives it to a role that sees pay, or not. */
function lekkiBudget(seesPay: boolean): ProjectBudgetView {
  return {
    asOf: "2026-11",
    lines: [
      line("a1", "labour", "Fit-out crew", 600_000_000n),
      line("a2", "materials", "Boards, paint and fittings", 250_000_000n),
      line("a3", "cost", "Scaffold and lift hire", 80_000_000n, HIRE),
    ],
    waiting: [],
    history: [],
    historyTotal: 0,
    seen: { costs: true, materials: true, labour: seesPay },
    labourView: seesPay ? "full" : "none",
    labourReason: seesPay ? null : "not_shown",
    actual: {
      costs: [{ costCategoryId: HIRE, name: "Equipment hire", amountKobo: 35_000_000n }],
      costsKobo: 35_000_000n,
      materialsKobo: 110_000_000n,
      labourKobo: seesPay ? 275_000_000n : null,
      labourMinutes: 30_000,
      labourMinutesWaiting: 2_400,
    },
    totals: {
      budgetKobo: 930_000_000n,
      actualKobo: seesPay ? 420_000_000n : null,
      varianceKobo: seesPay ? 510_000_000n : null,
    },
    categories: [{ id: HIRE, name: "Equipment hire" }],
    youRun: true,
    youApprove: true,
  };
}

/**
 * Who sees project labour on the project page (owner's decision, 11 Dec 2026: owner, super admin,
 * Finance and the operations manager, and the Projects pack; HR doesn't read projects, admins
 * don't see labour).
 */
const SEES_PAY: readonly ManagerRole[] = ["owner", "super_admin", "finance", "ops_manager"];

/** The reads' loaders for a role. */
export function projectDeps(role: ManagerRole): ProjectReadDeps {
  return {
    projects: async () => PROJECTS,
    clients: async (_ctx, ids) =>
      new Map(ids.flatMap((i) => (CLIENTS.has(i) ? [[i, CLIENTS.get(i)!]] : []))),
    today: async () => TODAY,
    plan: async (_ctx, p) => PLANS[p] ?? { phases: [], tasks: [] },
    kpis: async (_ctx, p) => KPIS[p] ?? [],
    risks: async (_ctx, p) => RISKS[p] ?? [],
    scopeVersion: async (_ctx, p) => (p === LEKKI ? 1 : null),
    people: async () => [
      { membershipId: TUNDE, name: "Tunde Bakare", runsProjects: true },
      { membershipId: NGOZI, name: "Ngozi Eze", runsProjects: true },
    ],
    workers: async () => [
      { workerId: MUSA, name: "Musa Ibrahim", staffId: "CS-0101", working: true },
    ],
    budget: async (_ctx, p) => (p === LEKKI ? lekkiBudget(SEES_PAY.includes(role)) : null),
  };
}

/** The plan card's basis for a project, as `loadPlanBasis` reads it. */
export async function planBasis(_ctx: unknown, projectId: string): Promise<PlanBasis | null> {
  const p = PROJECTS.find((x) => x.id === projectId);
  if (!p) return null;
  return {
    today: TODAY,
    project: {
      id: p.id,
      name: p.name,
      status: p.status,
      client: p.clientId ? (CLIENTS.get(p.clientId) ?? null) : null,
    },
    scopeVersionId: p.id === LEKKI ? SCOPE_V1 : null,
    phases: (PLANS[p.id]?.phases ?? []).map((ph) => ({ id: ph.id, name: ph.name })),
    kpis: (KPIS[p.id] ?? []).map((k) => ({
      id: k.id,
      name: k.name,
      unit: k.unit,
      updatedAt: k.updatedAt,
    })),
  };
}

export const PLAN_DEPS = { projects: async () => PROJECTS, basis: planBasis };

/**
 * Lekki Fit-out's scope as `project_scope_history` gives it (version 1 in force), and Ikoyi's
 * (none yet), for the scope change request card (slice 8.8).
 */
export function scopeHistory(projectId: string): ScopeHistory | null {
  if (projectId === IKOYI || projectId === AJAH)
    return { versions: [], changes: [], youDecide: true };
  if (projectId !== LEKKI) return null;
  return {
    versions: [
      {
        id: SCOPE_V1,
        version: 1,
        changeId: null,
        deliverables: "Open-plan office fitted out\nTwo meeting rooms",
        inScope: "Partitions, ceilings and lighting",
        outOfScope: "Furniture",
        acceptanceCriteria: "Snag list closed and signed by the client",
        createdAt: "2026-11-02T09:00:00Z",
        createdByName: "Tunde Bakare",
      },
    ],
    changes: [],
    youDecide: true,
  };
}

export const SCOPE_DEPS = {
  projects: async () => PROJECTS,
  scope: async (_ctx: unknown, projectId: string) => scopeHistory(projectId),
};
