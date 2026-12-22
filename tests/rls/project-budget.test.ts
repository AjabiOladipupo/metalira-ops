/**
 * Slice 8.4, budget and costing, against the real database (migration
 * 20261211140000_project_budget.sql), through the server's own specs and the functions:
 * - Done-when 3: fixtures/projects/budget.json's budget lines (written through the functions as
 *   versions), costs, materials and a released run's labour, read back by `project_budget`, add
 *   up to the kobo to what src/lib/project-budget.ts gives on the same sources.
 * - Who: the runners (owner, super admin, admin, ops manager, the Projects pack) add, change and
 *   remove lines; Finance reads and is refused writes; HR, line managers and another company read
 *   nothing (42501); a custom role hiding Projects is refused (MLAR1) and reads nothing.
 * - Each actual part only for the roles that see it on screen, else null: labour for the owner,
 *   super admins, Finance (with or without Payroll), ops managers and the Projects pack (the
 *   owner's decision, 11 Dec 2026), never admins; costs and materials for cost readers.
 * - Slice 8.8: every version here is approved by Finance (a second person) so it counts.
 * - Rules: MLBG2 to MLBG9; insert-only whoever writes (MLBG1, the table owner included); a phase
 *   with budget lines stays (MLPT1); every row audited.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import fixture from "../../fixtures/projects/budget.json";
import {
  labourActual,
  labourSplit,
  projectBudgetFromSources,
  type BudgetCategory,
  type LabourSlip,
} from "@/lib/project-budget";
import type { CostSchedule } from "@/lib/revenue/costs";
import { MutationError, runMutation } from "@/server/identity/mutate";
import {
  loadProjectBudget,
  removeBudgetLineSpec,
  saveBudgetLineSpec,
  toProjectBudget,
} from "@/server/projects/budget";
import { saveProjectSpec } from "@/server/projects/projects";
import type { Database } from "@/types/db";

import { releasedRun } from "./helpers/payout-matches";
import { expectTotalsMatchBudgets } from "./helpers/project-totals";
import {
  adminClient,
  type Client,
  createTenantUser,
  useAdvancedProjectTools,
  createTestUser,
  insertMembership,
  loadLocalEnv,
  pgClient,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

type Role = Database["public"]["Enums"]["membership_role"];

const DENIED = "42501";
const AS_OF = fixture.asOf;
const OCT = { start: "2026-09-20", end: "2026-10-19" };
const NOV = { start: "2026-10-20", end: "2026-11-19" };

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
let ops: TestUser;
let finance: TestUser;
let hr: TestUser;
let lineManager: TestUser;
let companyAdmin: TestUser;
let superAdmin: TestUser;
let projectsUser: TestUser;
let hidden: TestUser;
let financeNoPay: TestUser;
let project = "";
let cancelledProject = "";
let otherProject = "";
let site = "";
const phaseIds = new Map<string, string>();
const categoryIds = new Map<string, string>();
const lineIds = new Map<string, string>();
let expectedLabour = 0n;
let labourMinutes = 0;
let waitingMinutes = 0;
let labourSlips: LabourSlip[] = [];
let slipCostTotal = 0n;

async function addMember(user: TestUser, role: Role, orgId = owner.orgId) {
  const { error } = await insertMembership(admin, {
    organisation_id: orgId,
    user_id: user.id,
    role,
  });
  expect(error).toBeNull();
}

const ctxOf = (user: TestUser, role: Role) => ({
  supabase: user.client,
  userId: user.id,
  organisationId: owner.orgId,
  role,
});

async function refusedCode(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
    return undefined;
  } catch (error) {
    if (error instanceof MutationError) return error.code;
    return (error as { code?: string }).code;
  }
}

async function dbCode(sql: string, params: unknown[]): Promise<string | undefined> {
  try {
    await db.query(sql, params);
    return undefined;
  } catch (error) {
    return (error as { code?: string }).code;
  }
}

/** Runs `body` as the database owner with ordinary triggers (and foreign keys) off. */
async function asReplica(body: () => Promise<void>) {
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    await body();
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

const read = (user: TestUser, projectId = project, asOf: string | undefined = AS_OF) =>
  user.client.rpc("project_budget", {
    p_organisation_id: owner.orgId,
    p_project_id: projectId,
    ...(asOf ? { p_as_of: asOf } : {}),
  });

const save = (user: TestUser, args: Record<string, unknown>) =>
  user.client.rpc("save_project_budget_line", {
    p_organisation_id: owner.orgId,
    p_project_id: project,
    ...args,
  } as never);

const remove = (user: TestUser, args: Record<string, unknown>) =>
  user.client.rpc("remove_project_budget_line", {
    p_organisation_id: owner.orgId,
    p_project_id: project,
    ...args,
  } as never);

/** A fixture version's arguments for save_project_budget_line. */
function argsOf(v: (typeof fixture.versions)[number]) {
  return {
    p_category: v.category,
    p_cost_category_id: v.costCategoryId ? categoryIds.get(v.costCategoryId) : undefined,
    p_phase_id: v.phaseId ? phaseIds.get(v.phaseId) : undefined,
    p_description: v.description,
    p_amount_kobo: v.amountKobo,
  };
}

/** A custom role made by the owner, given to a new user who accepts the invite. */
async function customRoleUser(
  label: string,
  name: string,
  packs: Role[],
  areas: string[],
): Promise<TestUser> {
  const made = await owner.client.rpc("create_custom_role", {
    p_organisation_id: owner.orgId,
    p_name: name,
    p_packs: packs,
    p_areas: areas,
  });
  expect(made.error).toBeNull();
  const user = await createTestUser(label);
  const { data: token, error } = await owner.client.rpc("create_membership_invite", {
    p_organisation_id: owner.orgId,
    p_email: user.email,
    p_role: "custom",
    p_custom_role_id: made.data!,
  });
  expect(error).toBeNull();
  expect((await user.client.rpc("accept_membership_invite", { p_token: token! })).error).toBeNull();
  return user;
}

interface Day {
  date: string;
  minutes: number;
  /** True for this project, a project id for another, false for an untagged day. */
  project: boolean | string;
}

/**
 * Approved days for one worker in one timesheet period, each with an approved Work Unit. The
 * released regular run paid every approved day in its period that no other released payslip
 * sources (slice 8.8 third review H-A: a payslip is split over the days it paid).
 */
async function addDays(workerId: string, period: { start: string; end: string }, days: Day[]) {
  await asReplica(async () => {
    const timesheetId = randomUUID();
    await db.query(
      `insert into public.timesheets (id, organisation_id, worker_id, period_start, period_end)
       values ($1, $2, $3, $4, $5)`,
      [timesheetId, owner.orgId, workerId, period.start, period.end],
    );
    for (const d of days) {
      const lineId = randomUUID();
      await db.query(
        `insert into public.timesheet_lines (
           id, organisation_id, timesheet_id, worker_id, work_date, no_shift_punch_id, site_id,
           worked_minutes, status
         ) values ($1, $2, $3, $4, $5, $6, $7, $8, 'pending')`,
        [lineId, owner.orgId, timesheetId, workerId, d.date, randomUUID(), site, d.minutes],
      );
      // Inserted pending, then approved (the posted-period freeze refuses a decided insert).
      await db.query("update public.timesheet_lines set status = 'approved' where id = $1", [
        lineId,
      ]);
      await db.query(
        `insert into public.work_units (
           organisation_id, contract_id, site_id, post_id, shift_id, timesheet_line_id,
           worker_id, kind, work_date, unit, quantity_minutes, ot_minutes, contract_type,
           billable, approved_decision_id, project_id
         ) values ($1, $2, $3, $4, $5, $6, $7, 'shift_post', $8, 'shift', $9, 0, 'manned_post',
           true, $10, $11)`,
        [
          owner.orgId,
          randomUUID(),
          site,
          randomUUID(),
          randomUUID(),
          lineId,
          workerId,
          d.date,
          d.minutes,
          randomUUID(),
          d.project === true ? project : d.project === false ? null : d.project,
        ],
      );
    }
  });
}

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("budget-owner", "Budget Org");
  other = await createTenantUser("budget-other", "Budget Other Org");
  // Slice PJ.S: these tests use Advanced project tools.
  await useAdvancedProjectTools(owner.orgId);
  await useAdvancedProjectTools(other.orgId);
  ops = await createTestUser("budget-ops");
  finance = await createTestUser("budget-fin");
  hr = await createTestUser("budget-hr");
  lineManager = await createTestUser("budget-lm");
  companyAdmin = await createTestUser("budget-admin");
  superAdmin = await createTestUser("budget-super");
  await addMember(ops, "ops_manager");
  await addMember(finance, "finance");
  await addMember(hr, "hr");
  await addMember(lineManager, "line_manager");
  await addMember(companyAdmin, "admin");
  await addMember(superAdmin, "super_admin");
  projectsUser = await customRoleUser(
    "budget-pm",
    "Project manager",
    ["line_manager", "projects"],
    ["projects", "roster", "attendance"],
  );
  hidden = await customRoleUser(
    "budget-hidden",
    "Operations without projects",
    ["ops_manager"],
    ["attendance", "costs"],
  );
  financeNoPay = await customRoleUser(
    "budget-fin-nopay",
    "Books without payroll",
    ["finance"],
    ["projects", "costs", "stores", "invoices", "collections", "revenue"],
  );

  // The run is released first; it paid the approved days below in its period (slice 8.8).
  const run = await releasedRun(admin, owner, finance, { count: 2 });
  const [workerA, workerB] = run.workers.map((w) => w.workerId) as [string, string];
  const slips = await db.query<{ w: string; cost: string }>(
    "select worker_id::text as w, employer_cost_kobo::text as cost from public.payslips where run_id = $1",
    [run.runId],
  );
  const costOf = new Map(slips.rows.map((r) => [r.w, BigInt(r.cost)]));

  ({ id: project } = await runMutation(ctxOf(ops, "ops_manager"), saveProjectSpec, {
    name: "Warehouse deep clean",
    projectType: "internal",
    kind: "physical",
    status: "active",
  }));
  ({ id: cancelledProject } = await runMutation(ctxOf(ops, "ops_manager"), saveProjectSpec, {
    name: "Called off",
    projectType: "internal",
    kind: "digital",
    status: "cancelled",
  }));
  ({ id: otherProject } = await runMutation(ctxOf(ops, "ops_manager"), saveProjectSpec, {
    name: "Another job",
    projectType: "internal",
    kind: "digital",
    status: "active",
  }));

  site = randomUUID();
  const store = randomUUID();
  const item = randomUUID();
  await asReplica(async () => {
    await db.query(
      `insert into public.sites (id, organisation_id, client_id, kind, name)
       values ($1, $2, $3, 'client', 'Budget Site')`,
      [site, owner.orgId, randomUUID()],
    );
    await db.query(
      `insert into public.stores (id, organisation_id, name, site_id) values ($1, $2, 'Main store', $3)`,
      [store, owner.orgId, site],
    );
    await db.query(
      `insert into public.items (id, organisation_id, name, unit) values ($1, $2, 'Detergent', 'litre')`,
      [item, owner.orgId],
    );
    for (const [i, key] of fixture.phases.entries()) {
      const id = randomUUID();
      phaseIds.set(key, id);
      await db.query(
        `insert into public.project_phases (id, organisation_id, project_id, name, position)
         values ($1, $2, $3, $4, $5)`,
        [id, owner.orgId, project, i === 0 ? "Mobilisation" : "Delivery", i + 1],
      );
    }
    const names: Record<string, string> = {
      "cat-transport": "Transport",
      "cat-equipment": "Equipment",
      "cat-hire": "Hire",
      "cat-fuel": "Fuel",
    };
    for (const [key, name] of Object.entries(names)) {
      const id = randomUUID();
      categoryIds.set(key, id);
      await db.query(
        `insert into public.cost_categories (id, organisation_id, name, kind) values ($1, $2, $3, 'direct')`,
        [id, owner.orgId, name],
      );
    }
    const entryIds = new Map<string, string>();
    for (const e of fixture.costEntries) entryIds.set(e.id, randomUUID());
    for (const e of fixture.costEntries) {
      await db.query(
        `insert into public.cost_entries (
           id, organisation_id, category_id, amount_kobo, entry_date, schedule, start_month,
           end_month, spread_months, tag_kind, description, reverses_id, reason, created_by,
           project_id
         ) values ($1, $2, $3, $4, $5, $6, $5, $7, $8, 'overhead', $9, $10, $11, $12, $13)`,
        [
          entryIds.get(e.id),
          owner.orgId,
          categoryIds.get(e.categoryId),
          e.amountKobo,
          e.startMonth,
          e.schedule,
          e.endMonth,
          e.spreadMonths,
          `Fixture cost ${e.id}`,
          e.reversesId ? entryIds.get(e.reversesId) : null,
          e.reversesId ? "Fixture reversal" : null,
          owner.id,
          project,
        ],
      );
    }
    for (const m of fixture.movements) {
      const value = BigInt(m.valueKobo);
      await db.query(
        `insert into public.stock_movements (
           organisation_id, store_id, item_id, kind, qty_milli, unit_cost_kobo, value_kobo,
           movement_date, site_id, cost_entry_id, created_by, project_id
         ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [
          owner.orgId,
          store,
          item,
          m.kind,
          value < 0n ? -1000 : 1000,
          (value < 0n ? -value : value).toString(),
          m.valueKobo,
          m.date,
          site,
          m.costEntryId ? entryIds.get(m.costEntryId) : null,
          owner.id,
          project,
        ],
      );
    }
    // Another project's cost never counts here.
    await db.query(
      `insert into public.cost_entries (
         organisation_id, category_id, amount_kobo, entry_date, schedule, start_month, tag_kind,
         description, created_by, project_id
       ) values ($1, $2, 777777, '2026-10-01', 'one_off', '2026-10-01', 'overhead',
         'Other project cost', $3, $4)`,
      [owner.orgId, categoryIds.get("cat-fuel"), owner.id, otherProject],
    );
  });

  // Labour: worker A works 780 project minutes, 333 on another project and 601 untagged in the
  // released October period; worker B 240 project minutes and 240 on the other project (a tie);
  // worker A's November day is not paid yet.
  await addDays(workerA, OCT, [
    { date: "2026-09-25", minutes: 480, project: true },
    { date: "2026-10-05", minutes: 601, project: false },
    { date: "2026-10-06", minutes: 300, project: true },
    { date: "2026-10-07", minutes: 333, project: otherProject },
  ]);
  await addDays(workerB, OCT, [
    { date: "2026-10-01", minutes: 240, project: true },
    { date: "2026-10-02", minutes: 240, project: otherProject },
  ]);
  await addDays(workerA, NOV, [{ date: "2026-10-25", minutes: 480, project: true }]);
  labourSlips = [
    {
      costKobo: costOf.get(workerA)!,
      minutes: [
        { projectId: project, minutes: 780n },
        { projectId: otherProject, minutes: 333n },
        { projectId: null, minutes: 601n },
      ],
    },
    {
      costKobo: costOf.get(workerB)!,
      minutes: [
        { projectId: project, minutes: 240n },
        { projectId: otherProject, minutes: 240n },
      ],
    },
  ];
  slipCostTotal = costOf.get(workerA)! + costOf.get(workerB)!;
  expectedLabour = labourActual(labourSlips, project);
  expect(expectedLabour > 0n).toBe(true);
  labourMinutes = 480 + 300 + 240 + 480;
  waitingMinutes = 480;

  // The fixture's lines, version by version, through the functions. Slice 8.8: each version
  // counts once a second person approves it, so Finance approves each one the ops manager enters.
  const approve = async (data: unknown) => {
    const { error } = await finance.client.rpc("decide_project_budget_line", {
      p_organisation_id: owner.orgId,
      p_project_id: project,
      p_version_id: (data as { id: string }).id,
      p_decision: "approved",
    });
    expect(error).toBeNull();
  };
  for (const v of fixture.versions) {
    if (v.version === 1) {
      const { data, error } = await save(ops, argsOf(v));
      expect(error).toBeNull();
      lineIds.set(v.lineId, (data as { line_id: string }).line_id);
      await approve(data);
    } else if (v.removed) {
      const { data, error } = await remove(ops, {
        p_line_id: lineIds.get(v.lineId),
        p_base_version: v.version - 1,
        p_reason: "No longer needed",
      });
      expect(error).toBeNull();
      await approve(data);
    } else {
      const { data, error } = await save(ops, {
        ...argsOf(v),
        p_line_id: lineIds.get(v.lineId),
        p_base_version: v.version - 1,
        p_reason: "Quote came in",
      });
      expect(error).toBeNull();
      await approve(data);
    }
  }
}, 300_000);

afterAll(async () => {
  await db?.end();
});

/** What src/lib/project-budget.ts gives on the same sources, with the database's ids. */
function expectedFromSources(seen: { costs: boolean; materials: boolean; labour: boolean }) {
  return projectBudgetFromSources(
    {
      asOf: AS_OF,
      versions: fixture.versions.map((v) => ({
        ...v,
        lineId: lineIds.get(v.lineId)!,
        category: v.category as BudgetCategory,
        costCategoryId: v.costCategoryId ? categoryIds.get(v.costCategoryId)! : null,
        phaseId: v.phaseId ? phaseIds.get(v.phaseId)! : null,
        amountKobo: BigInt(v.amountKobo),
      })),
      costEntries: fixture.costEntries.map((e) => ({
        ...e,
        categoryId: categoryIds.get(e.categoryId)!,
        schedule: e.schedule as CostSchedule,
        amountKobo: BigInt(e.amountKobo),
      })),
      movements: fixture.movements.map((m) => ({
        kind: m.kind === "return" ? "return" : "issue",
        valueKobo: BigInt(m.valueKobo),
        costEntryId: m.costEntryId,
      })),
      projectId: project,
      labourSlips,
      seen,
    },
    fixture.phases.map((p) => phaseIds.get(p)!),
  );
}

describe("done-when 3: the database read adds up to the kobo", () => {
  it("gives the fixture's budget, costs and materials and the released run's labour", async () => {
    const { data, error } = await read(owner);
    expect(error).toBeNull();
    const view = toProjectBudget(data);
    expect(view.asOf).toBe(AS_OF);
    expect(view.seen).toEqual({ costs: true, materials: true, labour: true });
    expect(view.lines).toHaveLength(5);
    expect(view.totals.budgetKobo).toBe(BigInt(fixture.expected.totals.budgetKobo));
    expect(view.actual.costsKobo).toBe(BigInt(fixture.expected.costsKobo));
    expect(view.actual.materialsKobo).toBe(BigInt(fixture.expected.materialsKobo));
    expect(view.actual.labourKobo).toBe(expectedLabour);
    expect(view.actual.labourMinutes).toBe(labourMinutes);
    expect(view.actual.labourMinutesWaiting).toBe(waitingMinutes);
    const byName = Object.fromEntries(
      (view.actual.costs ?? []).map((c) => [c.name, c.amountKobo.toString()]),
    );
    expect(byName).toEqual({
      Equipment: fixture.expected.costsByCategory["cat-equipment"],
      Fuel: fixture.expected.costsByCategory["cat-fuel"],
      Hire: fixture.expected.costsByCategory["cat-hire"],
      Transport: fixture.expected.costsByCategory["cat-transport"],
    });
    const actual =
      BigInt(fixture.expected.costsKobo) + BigInt(fixture.expected.materialsKobo) + expectedLabour;
    expect(view.totals.actualKobo).toBe(actual);
    expect(view.totals.varianceKobo).toBe(BigInt(fixture.expected.totals.budgetKobo) - actual);
  });

  it("agrees with src/lib/project-budget.ts row by row", async () => {
    const view = toProjectBudget((await read(owner)).data);
    const lib = expectedFromSources({ costs: true, materials: true, labour: true });
    const { budgetVersusActual } = await import("@/lib/project-budget");
    const fromDb = budgetVersusActual(
      view.lines,
      {
        costs: new Map((view.actual.costs ?? []).map((c) => [c.costCategoryId, c.amountKobo])),
        materialsKobo: view.actual.materialsKobo,
        labourKobo: view.actual.labourKobo,
      },
      fixture.phases.map((p) => phaseIds.get(p)!),
    );
    const shape = (r: (typeof lib.rows)[number]) => [
      r.key,
      r.budgetKobo,
      r.actualKobo,
      r.varianceKobo,
      r.lines.map((l) => l.lineId).sort(),
    ];
    expect(fromDb.rows.map(shape)).toEqual(lib.rows.map(shape));
    expect(fromDb.phases.map((p) => [p.phaseId, p.budgetKobo])).toEqual(
      lib.phases.map((p) => [p.phaseId, p.budgetKobo]),
    );
    expect(fromDb.totals).toEqual(lib.totals);
    expect(view.totals).toEqual(lib.totals);
  });

  it("splits each payslip once: the projects' and untagged shares add up exactly (M1)", async () => {
    const mine = toProjectBudget((await read(owner)).data);
    const theirs = toProjectBudget((await read(owner, otherProject)).data);
    expect(mine.actual.labourKobo).toBe(expectedLabour);
    expect(theirs.actual.labourKobo).toBe(labourActual(labourSlips, otherProject));
    const untagged = labourSlips
      .flatMap((x) => labourSplit(x))
      .filter((p) => p.projectId === null)
      .reduce((sum, p) => sum + p.shareKobo, 0n);
    expect(mine.actual.labourKobo! + theirs.actual.labourKobo! + untagged).toBe(slipCostTotal);
  });

  it("stops every part at the end of an earlier month read (L1)", async () => {
    const asOf = "2026-10-01";
    const lib = projectBudgetFromSources(
      {
        asOf,
        versions: [],
        costEntries: fixture.costEntries.map((e) => ({
          ...e,
          categoryId: categoryIds.get(e.categoryId)!,
          schedule: e.schedule as CostSchedule,
          amountKobo: BigInt(e.amountKobo),
        })),
        // Movements to 31 October; c8's reversal starts in November, so not reversed yet.
        movements: fixture.movements
          .filter((m) => m.date <= "2026-10-31")
          .map((m) => ({
            kind: m.kind === "return" ? "return" : "issue",
            valueKobo: BigInt(m.valueKobo),
            costEntryId: m.costEntryId,
          })),
        projectId: project,
        labourSlips,
        seen: { costs: true, materials: true, labour: true },
      },
      [],
    );
    const october = toProjectBudget((await read(owner, project, asOf)).data);
    expect(october.asOf).toBe(asOf);
    const libCosts = lib.rows
      .filter((r) => r.category === "cost")
      .reduce((sum, r) => sum + (r.actualKobo ?? 0n), 0n);
    expect(october.actual.costsKobo).toBe(libCosts);
    expect(october.actual.costsKobo! < BigInt(fixture.expected.costsKobo)).toBe(true);
    expect(october.actual.materialsKobo).toBe(
      lib.rows.find((r) => r.key === "materials")?.actualKobo,
    );
    expect(october.actual.materialsKobo).toBe(5000033n - 1000010n);
    // The released run's period starts on 20 September, so its labour counts in October.
    expect(october.actual.labourKobo).toBe(expectedLabour);
    expect(october.actual.labourMinutes).toBe(labourMinutes);

    // September: only the 25 September day; the October days and the later costs don't count.
    const september = toProjectBudget((await read(owner, project, "2026-09-01")).data);
    expect(september.actual.labourMinutes).toBe(480);
    expect(september.actual.labourMinutesWaiting).toBe(0);
    expect(september.actual.materialsKobo).toBe(0n);
    expect(september.actual.labourKobo).toBe(expectedLabour);

    // August: no payslip period has started, so no labour yet.
    const august = toProjectBudget((await read(owner, project, "2026-08-01")).data);
    expect(august.actual.labourKobo).toBe(0n);
    expect(august.actual.labourMinutes).toBe(0);
  });

  it("keeps earlier versions and removals in the history", async () => {
    const view = toProjectBudget((await read(owner)).data);
    expect(view.history).toHaveLength(5);
    expect(view.historyTotal).toBe(5);
    expect(view.history.filter((h) => h.removed).map((h) => h.description)).toEqual(["Bus hire"]);
  });

  it("counts costs only to the month read (default this month), never a later one", async () => {
    const now = await read(owner, project, undefined);
    expect(now.error).toBeNull();
    const view = toProjectBudget(now.data);
    // c4 (December 2026) counts once its month has come.
    expect(view.actual.costsKobo! >= BigInt(fixture.expected.costsKobo)).toBe(true);
    expect((await read(owner, project, "2999-01-01")).error?.code).toBe("22023");
  });
});

describe("who reads what", () => {
  it("lets Finance read it all, as the owner and a super admin do", async () => {
    for (const user of [finance, superAdmin]) {
      const view = toProjectBudget((await read(user)).data);
      expect(view.seen).toEqual({ costs: true, materials: true, labour: true });
      expect(view.actual.labourKobo).toBe(expectedLabour);
    }
  });

  it("shows the ops manager and Finance with Payroll hidden the actual labour (owner, 11 Dec 2026)", async () => {
    // The owner's decision ("Actual cost, accept risk"): any month, the actual cost.
    for (const user of [ops, financeNoPay]) {
      const view = toProjectBudget((await read(user)).data);
      expect(view.seen).toEqual({ costs: true, materials: true, labour: true });
      expect(view.labourReason).toBeNull();
      expect(view.actual.labourKobo).toBe(expectedLabour);
      expect(view.totals.actualKobo).toBe(
        BigInt(fixture.expected.costsKobo) +
          BigInt(fixture.expected.materialsKobo) +
          expectedLabour,
      );
    }
  });

  it("hides labour (null, never 0) from admins", async () => {
    const { data, error } = await read(companyAdmin);
    expect(error).toBeNull();
    const view = toProjectBudget(data);
    expect(view.seen.labour).toBe(false);
    expect(view.actual.labourKobo).toBeNull();
    expect(view.labourReason).toBe("not_shown");
    expect(view.actual.costsKobo).toBe(BigInt(fixture.expected.costsKobo));
    expect(view.actual.materialsKobo).toBe(BigInt(fixture.expected.materialsKobo));
    expect(view.totals.actualKobo).toBeNull();
    expect(view.totals.varianceKobo).toBeNull();
    expect(view.totals.budgetKobo).toBe(BigInt(fixture.expected.totals.budgetKobo));
    // Hours are not pay: every reader sees them.
    expect(view.actual.labourMinutes).toBe(labourMinutes);
  });

  it("shows the Projects pack the budget and the actual labour, no costs or stock", async () => {
    const view = toProjectBudget((await read(projectsUser)).data);
    expect(view.seen).toEqual({ costs: false, materials: false, labour: true });
    expect(view.actual.costs).toBeNull();
    expect(view.actual.costsKobo).toBeNull();
    expect(view.actual.materialsKobo).toBeNull();
    expect(view.actual.labourKobo).toBe(expectedLabour);
    expect(view.totals.budgetKobo).toBe(BigInt(fixture.expected.totals.budgetKobo));
    expect(view.youRun).toBe(true);
    expect(toProjectBudget((await read(finance)).data).youRun).toBe(false);
  });

  it("refuses HR, line managers, another company and a role hiding Projects", async () => {
    for (const user of [hr, lineManager, other]) {
      const { data, error } = await read(user);
      expect(data).toBeNull();
      expect(error?.code).toBe(DENIED);
    }
    expect((await read(hidden)).error?.code).toBe("MLAR1");
    for (const user of [hr, lineManager, other, hidden]) {
      const { data } = await user.client
        .from("project_budget_lines")
        .select("id")
        .eq("project_id", project);
      expect(data ?? []).toEqual([]);
    }
    const { data } = await finance.client
      .from("project_budget_lines")
      .select("id")
      .eq("project_id", project);
    expect(data).toHaveLength(fixture.versions.length);
    expect(
      await loadProjectBudget(hr.client, owner.orgId, project),
      "the page gets null and says so",
    ).toBeNull();
  });
});

describe("every project at once (slice 13.13, project_totals)", () => {
  it("equals project_budget to the kobo for each role, hidden parts included", async () => {
    // A version waiting for approval counts nowhere, and shows as waiting in both.
    const waiting = await save(ops, {
      p_project_id: otherProject,
      p_category: "labour",
      p_description: "Extra crew, not approved",
      p_amount_kobo: "123456",
    });
    expect(waiting.error).toBeNull();
    // Three projects: one with a budget, one with only a version waiting, one cancelled.
    for (const user of [
      owner,
      superAdmin,
      finance,
      financeNoPay,
      ops,
      companyAdmin,
      projectsUser,
    ]) {
      expect(await expectTotalsMatchBudgets(user.client, db, owner.orgId)).toBe(3);
    }
    const rejected = await finance.client.rpc("decide_project_budget_line", {
      p_organisation_id: owner.orgId,
      p_project_id: otherProject,
      p_version_id: (waiting.data as { id: string }).id,
      p_decision: "rejected",
      p_reason: "Not needed",
    });
    expect(rejected.error).toBeNull();
    await expectTotalsMatchBudgets(owner.client, db, owner.orgId);
  });

  it("refuses HR, line managers, another company and a role hiding Projects", async () => {
    const totals = (user: TestUser) =>
      user.client.rpc("project_totals", { p_organisation_id: owner.orgId });
    for (const user of [hr, lineManager, other]) {
      const { data, error } = await totals(user);
      expect(data).toBeNull();
      expect(error?.code).toBe(DENIED);
    }
    expect((await totals(hidden)).error?.code).toBe("MLAR1");
    // The other company's owner reads their own projects only: none.
    expect(await expectTotalsMatchBudgets(other.client, db, other.orgId)).toBe(0);
  });
});

describe("writes", () => {
  it("are refused to Finance, HR, another company and a role hiding Projects", async () => {
    const args = { p_category: "labour", p_description: "Refused", p_amount_kobo: "100" };
    for (const user of [finance, hr, lineManager, other]) {
      expect((await save(user, args)).error?.code).toBe(DENIED);
    }
    expect((await save(hidden, args)).error?.code).toBe("MLAR1");
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(finance, "finance"), saveBudgetLineSpec, {
          projectId: project,
          category: "labour",
          description: "Refused",
          amount: "1",
        }),
      ),
    ).toBe("forbidden");
    const { data } = await finance.client
      .from("project_budget_lines")
      .insert({
        id: randomUUID(),
        organisation_id: owner.orgId,
        project_id: project,
        line_id: randomUUID(),
        version: 1,
        category: "labour",
        description: "Direct",
        amount_kobo: 1,
        created_by: finance.id,
      } as never)
      .select("id");
    expect(data ?? null).toBeNull();
  });

  it("lets the Projects pack, an admin and a super admin add, change and remove lines", async () => {
    for (const [user, label] of [
      [projectsUser, "pm"],
      [companyAdmin, "admin"],
      [superAdmin, "super"],
    ] as const) {
      const added = await save(user, {
        p_project_id: otherProject,
        p_category: "materials",
        p_description: `Paint (${label})`,
        p_amount_kobo: "250000",
      });
      expect(added.error).toBeNull();
      const lineId = (added.data as { line_id: string }).line_id;
      const changed = await save(user, {
        p_project_id: otherProject,
        p_line_id: lineId,
        p_base_version: 1,
        p_category: "materials",
        p_description: `Paint (${label})`,
        p_amount_kobo: "300000",
        p_reason: "More rooms",
      });
      expect(changed.error).toBeNull();
      expect((changed.data as { version: number }).version).toBe(2);
      const removed = await remove(user, {
        p_project_id: otherProject,
        p_line_id: lineId,
        p_base_version: 2,
        p_reason: "Client buys the paint",
      });
      expect(removed.error).toBeNull();
    }
  });

  it("parses naira at the server boundary and keeps kobo exact", async () => {
    const saved = await runMutation(ctxOf(ops, "ops_manager"), saveBudgetLineSpec, {
      projectId: otherProject,
      category: `cost:${categoryIds.get("cat-transport")}`,
      phaseId: "",
      description: "Fuel for the van",
      amount: "1,250,000.55",
    });
    const { rows } = await db.query<{ amount: string; category: string }>(
      "select amount_kobo::text as amount, category from public.project_budget_lines where id = $1",
      [saved.id],
    );
    expect(rows[0]).toEqual({ amount: "125000055", category: "cost" });
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(ops, "ops_manager"), saveBudgetLineSpec, {
          projectId: otherProject,
          lineId: saved.lineId,
          baseVersion: "1",
          category: `cost:${categoryIds.get("cat-transport")}`,
          description: "Fuel for the van",
          amount: "1250000.55",
          reason: "Same again",
        }),
      ),
    ).toBe("invalid");
    await runMutation(ctxOf(ops, "ops_manager"), removeBudgetLineSpec, {
      projectId: otherProject,
      lineId: saved.lineId,
      baseVersion: "1",
      reason: "Not needed",
    });
  });

  it("refuses a bad category, phase, amount, version, reason or a no-change", async () => {
    const base = { p_category: "labour", p_description: "Guards", p_amount_kobo: "500000" };
    expect((await save(ops, { ...base, p_category: "pay" })).error?.code).toBe("MLBG3");
    expect(
      (await save(ops, { ...base, p_cost_category_id: categoryIds.get("cat-fuel") })).error?.code,
    ).toBe("MLBG3");
    expect(
      (await save(ops, { ...base, p_category: "cost", p_cost_category_id: randomUUID() })).error
        ?.code,
    ).toBe("MLBG3");
    // An archived category takes no new line.
    const archived = randomUUID();
    await asReplica(async () => {
      await db.query(
        `insert into public.cost_categories (id, organisation_id, name, kind, status)
         values ($1, $2, 'Archived thing', 'direct', 'archived')`,
        [archived, owner.orgId],
      );
    });
    expect(
      (await save(ops, { ...base, p_category: "cost", p_cost_category_id: archived })).error?.code,
    ).toBe("MLBG3");
    // A phase of another project.
    const otherPhase = randomUUID();
    await asReplica(async () => {
      await db.query(
        `insert into public.project_phases (id, organisation_id, project_id, name, position)
         values ($1, $2, $3, 'Elsewhere', 1)`,
        [otherPhase, owner.orgId, otherProject],
      );
    });
    expect((await save(ops, { ...base, p_phase_id: otherPhase })).error?.code).toBe("MLBG4");
    for (const amount of ["0", "-5", "1.5", "1000000000001", "ten"]) {
      expect((await save(ops, { ...base, p_amount_kobo: amount })).error?.code, amount).toBe(
        "MLBG6",
      );
    }
    expect((await save(ops, { ...base, p_description: "See www.example.com" })).error?.code).toBe(
      "22023",
    );
    const l2 = lineIds.get("L2")!;
    const l2args = { ...argsOf(fixture.versions[2]!), p_line_id: l2 };
    expect((await save(ops, { ...l2args, p_base_version: 1 })).error?.code).toBe("MLBG9");
    expect(
      (await save(ops, { ...l2args, p_base_version: 1, p_reason: "Nothing new" })).error?.code,
    ).toBe("MLBG7");
    expect(
      (await save(ops, { ...l2args, p_base_version: 2, p_reason: "Stale page" })).error?.code,
    ).toBe("MLBG5");
    expect(
      (await remove(ops, { p_line_id: l2, p_base_version: 1, p_reason: "  " })).error?.code,
    ).toBe("MLBG9");
    // A removed line can be neither changed nor removed again.
    const l3 = lineIds.get("L3")!;
    expect(
      (await save(ops, { ...base, p_line_id: l3, p_base_version: 2, p_reason: "Back" })).error
        ?.code,
    ).toBe("MLBG5");
    expect(
      (await remove(ops, { p_line_id: l3, p_base_version: 2, p_reason: "Again" })).error?.code,
    ).toBe("MLBG5");
    expect(
      (await save(ops, { ...base, p_project_id: cancelledProject })).error?.code,
      "a cancelled project",
    ).toBe("MLBG2");
    expect((await save(ops, { ...base, p_project_id: randomUUID() })).error?.code).toBe("P0002");
  });

  it("keeps a phase with budget lines (MLPT1)", async () => {
    const { error } = await ops.client.rpc("remove_project_phase", {
      p_organisation_id: owner.orgId,
      p_phase_id: phaseIds.get("p1")!,
    });
    expect(error?.code).toBe("MLPT1");
  });
});

describe("insert-only and audited", () => {
  it("never edits or deletes a row, even for the table owner (MLBG1)", async () => {
    expect(
      await dbCode("update public.project_budget_lines set amount_kobo = 1 where project_id = $1", [
        project,
      ]),
    ).toBe("MLBG1");
    expect(
      await dbCode("delete from public.project_budget_lines where project_id = $1", [project]),
    ).toBe("MLBG1");
    expect(await dbCode("truncate public.project_budget_lines cascade", [])).toBe("MLBG1");
    const { data } = await owner.client
      .from("project_budget_lines")
      .update({ amount_kobo: 1 } as never)
      .eq("project_id", project)
      .select("id");
    expect(data ?? []).toEqual([]);
  });

  it("writes an audit row for every version", async () => {
    const { rows } = await db.query<{ n: string }>(
      `select count(*)::text as n from public.audit_log
       where organisation_id = $1 and entity = 'project_budget_lines' and action like '%.insert'
         and (after ->> 'project_id') = $2`,
      [owner.orgId, project],
    );
    expect(rows[0]!.n).toBe(String(fixture.versions.length));
  });
});
