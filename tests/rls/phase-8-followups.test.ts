/**
 * Slice 8.8, the Phase 8 owner follow-ups (owner, 11 Dec 2026), against the real database
 * (migration 20261212120000_phase_8_followups.sql):
 * - Budget approval: a version counts only once a different person approves it (owner, super
 *   admin, Finance, ops manager, the Projects pack); never the person who entered it (MLBGB), only
 *   the line's latest version (MLBGC), once (MLBGD), a rejection with a reason (MLBG9); the last
 *   approved version stays in force meanwhile; no solo path; insert-only for the table owner
 *   too (MLBG1); audited.
 * - Who sees project labour: owner, super admin and Finance with Payroll shown see the figure;
 *   the ops manager and the Projects pack only a total of 3 or more workers with pay, none above
 *   half (7.5's rule), else null with the reason; admins see none; HR reads no project.
 * - Notices: the scope change and KPI notice reads give the right people (never the person who
 *   acted), only once a KPI turns red, and only to the secret key; the email claim is once a
 *   record.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { labourActual, labourSplit, type LabourSlip } from "@/lib/project-budget";
import { runMutation } from "@/server/identity/mutate";
import { toProjectBudget } from "@/server/projects/budget";
import { saveKpiSpec, recordReadingSpec } from "@/server/projects/kpis";
import { saveProjectSpec } from "@/server/projects/projects";
import {
  decideScopeChangeSpec,
  raiseScopeChangeSpec,
  setProjectScopeSpec,
} from "@/server/projects/scope";
import { toNoticeFacts } from "@/server/projects/notices";
import type { Database } from "@/types/db";

import { namePaidDay, withPayrollTriggersOff } from "./helpers/paid-days";
import { releasedRun } from "./helpers/payout-matches";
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
const OCT = { start: "2026-09-20", end: "2026-10-19" };
const AS_OF = "2026-10-01";
void AS_OF;

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let solo: TenantUser;
let ops: TestUser;
let finance: TestUser;
let hr: TestUser;
let companyAdmin: TestUser;
let superAdmin: TestUser;
let projectsUser: TestUser;
let hidden: TestUser;
let budgetProject = "";
let cancelled = "";
let spread = "";
let dominated = "";
let pair = "";
let elsewhere = "";
let site = "";
let slips: LabourSlip[] = [];
const slipOf = new Map<string, bigint>();
const payslipOf = new Map<string, string>();
let runId = "";
let workerIds: string[] = [];

async function addMember(user: TestUser, role: Role, orgId = owner.orgId) {
  const { error } = await insertMembership(admin, {
    organisation_id: orgId,
    user_id: user.id,
    role,
  });
  expect(error).toBeNull();
}

const ctxOf = (user: TestUser, role: Role, orgId = owner.orgId) => ({
  supabase: user.client,
  userId: user.id,
  organisationId: orgId,
  role,
});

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

async function customRoleUser(label: string, name: string, packs: Role[], areas: string[]) {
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

const newProject = async (name: string, status: "active" | "cancelled" = "active") =>
  (
    await runMutation(ctxOf(ops, "ops_manager"), saveProjectSpec, {
      name,
      projectType: "internal",
      kind: "physical",
      status,
    })
  ).id;

/** This month by default (review H1: the total labour view is this month only). */
const read = (user: TestUser, projectId: string, orgId = owner.orgId, asOf?: string) =>
  user.client.rpc("project_budget", {
    p_organisation_id: orgId,
    p_project_id: projectId,
    ...(asOf ? { p_as_of: asOf } : {}),
  });

const save = (
  user: TestUser,
  projectId: string,
  args: Record<string, unknown>,
  orgId = owner.orgId,
) =>
  user.client.rpc("save_project_budget_line", {
    p_organisation_id: orgId,
    p_project_id: projectId,
    ...args,
  } as never);

const decide = (
  user: TestUser,
  projectId: string,
  versionId: string,
  decision: string,
  reason?: string,
  orgId = owner.orgId,
) =>
  user.client.rpc("decide_project_budget_line", {
    p_organisation_id: orgId,
    p_project_id: projectId,
    p_version_id: versionId,
    p_decision: decision,
    ...(reason ? { p_reason: reason } : {}),
  });

/** Approved days for one worker in the released October period, each with a tagged Work Unit. */
/**
 * Approved, tagged days. A whole-period run paid every approved day of its worker in its period
 * that no other released payslip sources (third review H-A: no timing), so these join the
 * released October payslips whenever they are approved.
 */
async function addDays(
  workerId: string,
  days: { date: string; minutes: number; project: string }[],
): Promise<string[]> {
  const ids: string[] = [];
  await asReplica(async () => {
    // One timesheet a worker and period: reused when days are added later.
    await db.query(
      `insert into public.timesheets (id, organisation_id, worker_id, period_start, period_end)
       values ($1, $2, $3, $4, $5) on conflict do nothing`,
      [randomUUID(), owner.orgId, workerId, OCT.start, OCT.end],
    );
    const { rows: sheet } = await db.query<{ id: string }>(
      `select id::text from public.timesheets
       where organisation_id = $1 and worker_id = $2 and period_start = $3`,
      [owner.orgId, workerId, OCT.start],
    );
    const timesheetId = sheet[0]!.id;
    for (const d of days) {
      const lineId = randomUUID();
      ids.push(lineId);
      await db.query(
        `insert into public.timesheet_lines (
           id, organisation_id, timesheet_id, worker_id, work_date, no_shift_punch_id, site_id,
           worked_minutes, status
         ) values ($1, $2, $3, $4, $5, $6, $7, $8, 'pending')`,
        [lineId, owner.orgId, timesheetId, workerId, d.date, randomUUID(), site, d.minutes],
      );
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
          d.project,
        ],
      );
    }
  });
  return ids;
}

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("fu-owner", "Follow-ups Org");
  solo = await createTenantUser("fu-solo", "Solo Projects Org");
  // Slice PJ.S: these tests use Advanced project tools.
  await useAdvancedProjectTools(owner.orgId);
  await useAdvancedProjectTools(solo.orgId);
  ops = await createTestUser("fu-ops", "Tunde Ops");
  finance = await createTestUser("fu-fin", "Ada Finance");
  hr = await createTestUser("fu-hr");
  companyAdmin = await createTestUser("fu-admin");
  superAdmin = await createTestUser("fu-super");
  await addMember(ops, "ops_manager");
  await addMember(finance, "finance");
  await addMember(hr, "hr");
  await addMember(companyAdmin, "admin");
  await addMember(superAdmin, "super_admin");
  projectsUser = await customRoleUser(
    "fu-pm",
    "Project manager",
    ["line_manager", "projects"],
    ["projects", "roster", "attendance"],
  );
  hidden = await customRoleUser(
    "fu-hidden",
    "Operations without projects",
    ["ops_manager"],
    ["attendance", "costs"],
  );

  budgetProject = await newProject("Warehouse refit");
  cancelled = await newProject("Called off", "cancelled");
  spread = await newProject("Three people evenly");
  dominated = await newProject("Mostly one person");
  pair = await newProject("Two people");
  elsewhere = await newProject("Everything else");

  // Labour: a released run of 3 workers; one project shared evenly by all three, one mostly one
  // worker's, one by two workers only.
  const run = await releasedRun(admin, owner, finance, { count: 3 });
  const [a, b, c] = run.workers.map((w) => w.workerId) as [string, string, string];
  runId = run.runId;
  const paid = await db.query<{ w: string; cost: string; id: string }>(
    "select worker_id::text as w, employer_cost_kobo::text as cost, id::text from public.payslips where run_id = $1",
    [run.runId],
  );
  for (const r of paid.rows) {
    slipOf.set(r.w, BigInt(r.cost));
    payslipOf.set(r.w, r.id);
  }
  workerIds = [a, b, c];
  site = randomUUID();
  await asReplica(async () => {
    await db.query(
      `insert into public.sites (id, organisation_id, client_id, kind, name)
       values ($1, $2, $3, 'client', 'Follow-ups Site')`,
      [site, owner.orgId, randomUUID()],
    );
  });
  // Worker A has 1,000 minutes in the period, B 2,000 and C 3,000, so their pay per minute
  // differs and a project's actual figure isn't the run's average.
  const plan: Record<string, { date: string; minutes: number; project: string }[]> = {
    [a]: [
      { date: "2026-10-01", minutes: 100, project: spread },
      { date: "2026-10-02", minutes: 880, project: dominated },
      { date: "2026-10-03", minutes: 20, project: pair },
    ],
    [b]: [
      { date: "2026-10-01", minutes: 100, project: spread },
      { date: "2026-10-02", minutes: 5, project: dominated },
      { date: "2026-10-03", minutes: 30, project: pair },
      { date: "2026-10-04", minutes: 865, project: elsewhere },
      { date: "2026-10-08", minutes: 1000, project: elsewhere },
    ],
    [c]: [
      { date: "2026-10-01", minutes: 100, project: spread },
      { date: "2026-10-02", minutes: 5, project: dominated },
      { date: "2026-10-04", minutes: 895, project: elsewhere },
      { date: "2026-10-08", minutes: 1000, project: elsewhere },
      { date: "2026-10-09", minutes: 1000, project: elsewhere },
    ],
  };
  for (const [w, days] of Object.entries(plan)) {
    await addDays(w, days);
  }
  slips = Object.entries(plan).map(([w, days]) => {
    const byProject = new Map<string, bigint>();
    for (const d of days)
      byProject.set(d.project, (byProject.get(d.project) ?? 0n) + BigInt(d.minutes));
    return {
      costKobo: slipOf.get(w)!,
      minutes: [...byProject].map(([projectId, minutes]) => ({ projectId, minutes })),
    };
  });
}, 300_000);

afterAll(async () => {
  await db?.end();
});

/** Each worker's share of a project's labour, by the pure split. */
function sharesOf(projectId: string): bigint[] {
  return slips.map((s) =>
    labourSplit(s)
      .filter((p) => p.projectId === projectId)
      .reduce((sum, p) => sum + p.shareKobo, 0n),
  );
}

describe("budget approval: a second person", () => {
  let lineId = "";
  let v1 = "";

  it("keeps a new line out of the budget until someone else approves it", async () => {
    const saved = await save(ops, budgetProject, {
      p_category: "labour",
      p_description: "Fitters for two weeks",
      p_amount_kobo: "50000000",
    });
    expect(saved.error).toBeNull();
    ({ id: v1, line_id: lineId } = saved.data as { id: string; line_id: string });

    const before = toProjectBudget((await read(owner, budgetProject)).data);
    expect(before.lines).toEqual([]);
    expect(before.totals.budgetKobo).toBe(0n);
    expect(before.waiting).toHaveLength(1);
    expect(before.waiting[0]).toMatchObject({
      id: v1,
      enteredByYou: false,
      youApprove: true,
      someoneElseApproves: true,
    });
    const mine = toProjectBudget((await read(ops, budgetProject)).data);
    expect(mine.waiting[0]).toMatchObject({ enteredByYou: true, youApprove: false });

    // Never the person who entered it; never an admin, HR or a role hiding Projects.
    expect((await decide(ops, budgetProject, v1, "approved")).error?.code).toBe("MLBGB");
    for (const user of [companyAdmin, hr]) {
      expect((await decide(user, budgetProject, v1, "approved")).error?.code).toBe(DENIED);
    }
    expect((await decide(hidden, budgetProject, v1, "approved")).error?.code).toBe("MLAR1");
    expect((await decide(ops, budgetProject, v1, "maybe")).error?.code).toBe("22023");

    expect((await decide(finance, budgetProject, v1, "approved")).error).toBeNull();
    expect((await decide(owner, budgetProject, v1, "approved")).error?.code).toBe("MLBGD");
    const after = toProjectBudget((await read(owner, budgetProject)).data);
    expect(after.lines.map((l) => [l.id, l.amountKobo, l.approvedByName])).toEqual([
      [v1, 50000000n, "Ada Finance"],
    ]);
    expect(after.totals.budgetKobo).toBe(50000000n);
    expect(after.waiting).toEqual([]);
  });

  it("keeps the last approved version in force while a change waits", async () => {
    const v2 = await save(ops, budgetProject, {
      p_category: "labour",
      p_description: "Fitters for three weeks",
      p_amount_kobo: "75000000",
      p_line_id: lineId,
      p_base_version: 1,
      p_reason: "A third week",
    });
    expect(v2.error).toBeNull();
    const v2id = (v2.data as { id: string }).id;
    let view = toProjectBudget((await read(finance, budgetProject)).data);
    expect(view.totals.budgetKobo).toBe(50000000n);
    expect(view.lines[0]!.id).toBe(v1);
    expect(view.waiting.map((w) => [w.id, w.amountKobo])).toEqual([[v2id, 75000000n]]);

    // The Projects pack approves it.
    expect((await decide(projectsUser, budgetProject, v2id, "approved")).error).toBeNull();
    view = toProjectBudget((await read(finance, budgetProject)).data);
    expect(view.totals.budgetKobo).toBe(75000000n);
    expect(view.history.map((h) => [h.version, h.decision])).toEqual([[1, "approved"]]);

    // Two changes in a row: only the latest is decided (MLBGC); a rejection needs a reason.
    const v3 = await save(ops, budgetProject, {
      p_category: "labour",
      p_description: "Fitters for four weeks",
      p_amount_kobo: "90000000",
      p_line_id: lineId,
      p_base_version: 2,
      p_reason: "A fourth week",
    });
    const v4 = await save(ops, budgetProject, {
      p_category: "labour",
      p_description: "Fitters for five weeks",
      p_amount_kobo: "99000000",
      p_line_id: lineId,
      p_base_version: 3,
      p_reason: "A fifth week",
    });
    const v3id = (v3.data as { id: string }).id;
    const v4id = (v4.data as { id: string }).id;
    expect((await decide(owner, budgetProject, v3id, "approved")).error?.code).toBe("MLBGC");
    expect((await decide(owner, budgetProject, v4id, "rejected")).error?.code).toBe("MLBG9");
    expect(
      (await decide(owner, budgetProject, v4id, "rejected", "Two weeks is plenty")).error,
    ).toBeNull();
    view = toProjectBudget((await read(owner, budgetProject)).data);
    expect(view.totals.budgetKobo).toBe(75000000n);
    expect(view.waiting).toEqual([]);
    const byVersion = new Map(view.history.map((h) => [h.version, h]));
    expect(byVersion.get(3)?.decision).toBeNull();
    expect(byVersion.get(4)).toMatchObject({
      decision: "rejected",
      decisionReason: "Two weeks is plenty",
    });
  });

  it("removes a line only once the removal is approved", async () => {
    const removed = await ops.client.rpc("remove_project_budget_line", {
      p_organisation_id: owner.orgId,
      p_project_id: budgetProject,
      p_line_id: lineId,
      p_base_version: 4,
      p_reason: "Client does the fitting",
    });
    expect(removed.error).toBeNull();
    const removal = (removed.data as { id: string }).id;
    let view = toProjectBudget((await read(owner, budgetProject)).data);
    expect(view.totals.budgetKobo).toBe(75000000n);
    expect(view.waiting[0]).toMatchObject({ id: removal, removed: true });
    expect((await decide(superAdmin, budgetProject, removal, "approved")).error).toBeNull();
    view = toProjectBudget((await read(owner, budgetProject)).data);
    expect(view.lines).toEqual([]);
    expect(view.totals.budgetKobo).toBe(0n);
  });

  it("leaves a line open after a rejected removal, and removes it only once approved (M3)", async () => {
    const project = await newProject("Removal check");
    const added = await save(ops, project, {
      p_category: "materials",
      p_description: "Tiles",
      p_amount_kobo: "300000",
    });
    const line = (added.data as { line_id: string; id: string }).line_id;
    expect(
      (await decide(finance, project, (added.data as { id: string }).id, "approved")).error,
    ).toBeNull();
    const removeLine = (base: number, reason = "Client buys the tiles") =>
      ops.client.rpc("remove_project_budget_line", {
        p_organisation_id: owner.orgId,
        p_project_id: project,
        p_line_id: line,
        p_base_version: base,
        p_reason: reason,
      });
    const removal = await removeLine(1);
    expect(removal.error).toBeNull();
    // A removal waiting: a second one is refused, and the line still counts.
    expect((await removeLine(2)).error?.code).toBe("MLBG5");
    expect(
      (await decide(owner, project, (removal.data as { id: string }).id, "rejected", "We buy them"))
        .error,
    ).toBeNull();

    // Re-review L-2: after the removal, a "change" equal to the version in force changes nothing.
    expect(
      (
        await save(ops, project, {
          p_category: "materials",
          p_description: "Tiles",
          p_amount_kobo: "300000",
          p_line_id: line,
          p_base_version: 2,
          p_reason: "Same again",
        })
      ).error?.code,
    ).toBe("MLBG7");
    // Rejected: the line can still be changed (from the latest version) and removed again.
    const changed = await save(ops, project, {
      p_category: "materials",
      p_description: "Tiles",
      p_amount_kobo: "350000",
      p_line_id: line,
      p_base_version: 2,
      p_reason: "Dearer tiles",
    });
    expect(changed.error).toBeNull();
    expect((changed.data as { version: number }).version).toBe(3);
    let view = toProjectBudget((await read(owner, project)).data);
    expect(view.lines.map((l) => [l.version, l.amountKobo])).toEqual([[1, 300000n]]);
    expect(view.waiting.map((w) => [w.version, w.removed])).toEqual([[3, false]]);

    const again = await removeLine(3, "Client buys them after all");
    expect(again.error).toBeNull();
    const removalTwo = again.data as { id: string };
    view = toProjectBudget((await read(owner, project)).data);
    // Re-review L-1: the removal copies the version in force (₦3,000), not the waiting change.
    expect(view.waiting[0]).toMatchObject({ version: 4, removed: true, amountKobo: 300000n });
    expect(view.totals.budgetKobo).toBe(300000n);
    expect((await decide(finance, project, removalTwo.id, "approved")).error).toBeNull();
    view = toProjectBudget((await read(owner, project)).data);
    expect(view.lines).toEqual([]);
    // Removed once approved: no change or removal after that.
    expect(
      (
        await save(ops, project, {
          p_category: "materials",
          p_description: "Tiles",
          p_amount_kobo: "1",
          p_line_id: line,
          p_base_version: 4,
          p_reason: "Back again",
        })
      ).error?.code,
    ).toBe("MLBG5");
    expect((await removeLine(4)).error?.code).toBe("MLBG5");
  });

  it("has no solo path: a company with one approver sees that a second person is needed", async () => {
    const project = (
      await runMutation(ctxOf(solo, "owner", solo.orgId), saveProjectSpec, {
        name: "Solo job",
        projectType: "internal",
        kind: "digital",
        status: "active",
      })
    ).id;
    const saved = await save(
      solo,
      project,
      { p_category: "materials", p_description: "Paint", p_amount_kobo: "100000" },
      solo.orgId,
    );
    expect(saved.error).toBeNull();
    const id = (saved.data as { id: string }).id;
    const view = toProjectBudget((await read(solo, project, solo.orgId)).data);
    expect(view.waiting[0]).toMatchObject({ enteredByYou: true, someoneElseApproves: false });
    expect((await decide(solo, project, id, "approved", undefined, solo.orgId)).error?.code).toBe(
      "MLBGB",
    );
    expect(view.totals.budgetKobo).toBe(0n);
  });

  it("refuses a cancelled project and a version of another project", async () => {
    expect((await decide(owner, cancelled, randomUUID(), "approved")).error?.code).toBe("MLBG2");
    expect((await decide(owner, budgetProject, randomUUID(), "approved")).error?.code).toBe(
      "MLBG5",
    );
  });

  it("is insert-only and two-person for the table owner too, and audited", async () => {
    const saved = await save(ops, budgetProject, {
      p_category: "materials",
      p_description: "Sealant",
      p_amount_kobo: "200000",
    });
    const id = (saved.data as { id: string }).id;
    expect(
      await dbCode(
        `insert into public.project_budget_line_decisions
           (organisation_id, project_id, budget_line_id, decision, decided_by)
         values ($1, $2, $3, 'approved', $4)`,
        [owner.orgId, budgetProject, id, ops.id],
      ),
    ).toBe("MLBGB");
    expect(
      await dbCode(
        `insert into public.project_budget_line_decisions
           (organisation_id, project_id, budget_line_id, decision, basis)
         values ($1, $2, $3, 'approved', 'before_approvals')`,
        [owner.orgId, budgetProject, id],
      ),
    ).toBe("MLBGB");
    expect(
      await dbCode(
        "update public.project_budget_line_decisions set decision = 'rejected' where project_id = $1",
        [budgetProject],
      ),
    ).toBe("MLBG1");
    expect(
      await dbCode("delete from public.project_budget_line_decisions where project_id = $1", [
        budgetProject,
      ]),
    ).toBe("MLBG1");
    const direct = await owner.client
      .from("project_budget_line_decisions")
      .insert({
        organisation_id: owner.orgId,
        project_id: budgetProject,
        budget_line_id: id,
        decision: "approved",
        decided_by: owner.id,
      } as never)
      .select("id");
    expect(direct.data ?? null).toBeNull();
    const { rows } = await db.query<{ n: string }>(
      `select count(*)::text as n from public.audit_log
       where organisation_id = $1 and entity = 'project_budget_line_decisions'
         and (after ->> 'project_id') = $2`,
      [owner.orgId, budgetProject],
    );
    expect(Number(rows[0]!.n)).toBe(4);
    // Read under RLS by the project readers only.
    const seen = await finance.client
      .from("project_budget_line_decisions")
      .select("id")
      .eq("project_id", budgetProject);
    expect(seen.data).toHaveLength(4);
    for (const user of [hr, hidden]) {
      const none = await user.client
        .from("project_budget_line_decisions")
        .select("id")
        .eq("project_id", budgetProject);
      expect(none.data ?? []).toEqual([]);
    }
  });
});

/**
 * Third review L-B and M-C: the released employer cost equals what the paid days share out to
 * projects and to untagged days, plus the payslips not linked to any day, to the kobo.
 */
async function invariant() {
  const { rows } = await db.query<{
    total: string;
    tagged: string;
    untagged: string;
    unlinked: string;
  }>(
    `with pd as (select * from private.payslip_paid_days($1, date '2999-12-31')),
     slips as (select distinct payslip_id, cost_kobo from pd where basis <> 'none'),
     alloc as (
       select u.pid, u.part
       from slips s
       cross join lateral (
         select array_agg(k.pid order by k.pid is null, k.pid::text collate "C") as pids,
           array_agg(k.m order by k.pid is null, k.pid::text collate "C") as ms
         from (
           select pd.project_id as pid, sum(pd.minutes)::bigint as m
           from pd where pd.payslip_id = s.payslip_id and pd.basis <> 'none'
           group by pd.project_id
         ) k
       ) a
       cross join lateral unnest(a.pids, private.allocate_kobo(s.cost_kobo, a.ms)) as u(pid, part)
     )
     select
       (select coalesce(sum(p.employer_cost_kobo), 0) from public.payslips p
         join public.payroll_runs r on r.id = p.run_id
         where p.organisation_id = $1 and r.status = 'released'
           and r.kind in ('regular', 'off_cycle'))::text as total,
       (select coalesce(sum(part), 0) from alloc where pid is not null)::text as tagged,
       (select coalesce(sum(part), 0) from alloc where pid is null)::text as untagged,
       (select coalesce(sum(cost_kobo), 0) from pd where basis = 'none')::text as unlinked`,
    [owner.orgId],
  );
  const r = rows[0]!;
  return {
    total: BigInt(r.total),
    tagged: BigInt(r.tagged),
    untagged: BigInt(r.untagged),
    unlinked: BigInt(r.unlinked),
  };
}

describe("who sees project labour (owner's decision, 11 Dec 2026: actual cost)", () => {
  it("shows the owner, super admin, Finance, the ops manager and the Projects pack the actual cost", async () => {
    for (const user of [owner, superAdmin, finance, ops, projectsUser]) {
      for (const project of [spread, dominated, pair]) {
        const view = toProjectBudget((await read(user, project)).data);
        expect(view.labourView).toBe("full");
        expect(view.labourReason).toBeNull();
        expect(view.actual.labourKobo, project).toBe(sharesOf(project).reduce((x, y) => x + y, 0n));
        expect(view.seen.labour).toBe(true);
      }
      // Any month, not only this one.
      const past = toProjectBudget((await read(user, spread, owner.orgId, "2026-10-01")).data);
      expect(past.actual.labourKobo).toBe(sharesOf(spread).reduce((x, y) => x + y, 0n));
    }
  });

  it("shows admins no labour naira, and HR reads no project", async () => {
    const view = toProjectBudget((await read(companyAdmin, spread)).data);
    expect(view.labourView).toBe("none");
    expect(view.labourReason).toBe("not_shown");
    expect(view.actual.labourKobo).toBeNull();
    expect(view.totals.actualKobo).toBeNull();
    expect(view.actual.labourMinutes).toBe(300);
    expect((await read(hr, spread)).error?.code).toBe(DENIED);
  });

  it("shares the released cost out to the kobo (L-B)", async () => {
    const r = await invariant();
    expect(r.unlinked).toBe(0n);
    expect(r.tagged + r.untagged + r.unlinked).toBe(r.total);
  });
});

describe("review fixes to project labour (H-A, M-1, L-B, arrears)", () => {
  let lateDay = "";

  it("lets a monthly worker's late day join its period's payslip, never waiting (H-A)", async () => {
    const before = toProjectBudget((await read(owner, spread)).data);
    const [a] = workerIds as [string];
    // A late day in the released period, approved after the run: the engine pays a monthly
    // worker's late day with no source (the salary covered it), so it joins October's payslip.
    [lateDay] = (await addDays(a, [{ date: "2026-10-05", minutes: 600, project: spread }])) as [
      string,
    ];
    const withLate = slips.map((slip, i) =>
      i === 0
        ? {
            ...slip,
            minutes: slip.minutes.map((m) =>
              m.projectId === spread ? { ...m, minutes: m.minutes + 600n } : m,
            ),
          }
        : slip,
    );
    const after = toProjectBudget((await read(owner, spread)).data);
    expect(after.actual.labourKobo).toBe(labourActual(withLate, spread));
    expect(after.actual.labourKobo).not.toBe(before.actual.labourKobo);
    expect(after.actual.labourMinutesWaiting).toBe(0);
    for (const project of [dominated, pair]) {
      expect(toProjectBudget((await read(owner, project)).data).actual.labourKobo).toBe(
        labourActual(withLate, project),
      );
    }
    const r = await invariant();
    expect(r.tagged + r.untagged + r.unlinked).toBe(r.total);
  });

  it("shares an adjustment-only payslip over the worker's paid days in its run's period (M-1)", async () => {
    const [, b] = workerIds as [string, string];
    const before = toProjectBudget((await read(owner, spread)).data);
    // A released correction run paying worker B again, with no day of its own.
    const correction = randomUUID();
    await asReplica(() =>
      withPayrollTriggersOff(db, async () => {
        await db.query(
          `insert into public.payroll_runs
           select (jsonb_populate_record(null::public.payroll_runs, to_jsonb(r) || jsonb_build_object(
             'id', $2::uuid, 'kind', 'off_cycle', 'off_cycle_reason', 'correction',
             'off_cycle_note', 'Project labour test correction'))).*
           from public.payroll_runs r where r.id = $1`,
          [runId, correction],
        );
        await db.query(
          `insert into public.payslips
           select (jsonb_populate_record(null::public.payslips, to_jsonb(p) || jsonb_build_object(
             'id', gen_random_uuid(), 'run_id', $2::uuid))).*
           from public.payslips p where p.run_id = $1 and p.worker_id = $3`,
          [runId, correction, b],
        );
      }),
    );
    // Shared over B's paid days in the run's period, each day once (L-A).
    const bShare = labourActual(
      [
        {
          costKobo: slipOf.get(b)!,
          minutes: [
            { projectId: spread, minutes: 100n },
            { projectId: dominated, minutes: 5n },
            { projectId: pair, minutes: 30n },
            { projectId: elsewhere, minutes: 1865n },
          ],
        },
      ],
      spread,
    );
    const after = toProjectBudget((await read(owner, spread)).data);
    expect(after.actual.labourKobo).toBe(before.actual.labourKobo! + bShare);
    expect(toProjectBudget((await read(ops, spread)).data).actual.labourKobo).toBe(
      after.actual.labourKobo,
    );
    const r = await invariant();
    expect(r.tagged + r.untagged + r.unlinked).toBe(r.total);
  });

  it("keeps a payslip with no paid day as not linked to any day (L-B)", async () => {
    const [, b] = workerIds as [string, string];
    // A released one-off run for B in a period where B has no day.
    const oneOff = randomUUID();
    await asReplica(() =>
      withPayrollTriggersOff(db, async () => {
        await db.query(
          `insert into public.payroll_runs
           select (jsonb_populate_record(null::public.payroll_runs, to_jsonb(r) || jsonb_build_object(
             'id', $2::uuid, 'kind', 'off_cycle', 'off_cycle_reason', 'one_off',
             'off_cycle_note', 'Project labour test bonus', 'period_start', '2026-11-20',
             'period_end', '2026-12-19', 'pay_date', '2026-12-19'))).*
           from public.payroll_runs r where r.id = $1`,
          [runId, oneOff],
        );
        await db.query(
          `insert into public.payslips
           select (jsonb_populate_record(null::public.payslips, to_jsonb(p) || jsonb_build_object(
             'id', gen_random_uuid(), 'run_id', $2::uuid))).*
           from public.payslips p where p.run_id = $1 and p.worker_id = $3`,
          [runId, oneOff, b],
        );
      }),
    );
    const r = await invariant();
    expect(r.unlinked).toBe(slipOf.get(b));
    expect(r.tagged + r.untagged + r.unlinked).toBe(r.total);
  });

  it("moves a daily day paid as arrears to the run that sources it, and nothing waits", async () => {
    const [a] = workerIds as [string];
    const soloMonth = await newProject("Month two only");
    // Month 2: a released regular run for worker A; it also sources A's late October day as
    // arrears (a source the engine records for a day it pays as arrears), so that day no longer
    // counts in October's payslip.
    const nextRun = randomUUID();
    const nextSlip = randomUUID();
    await asReplica(() =>
      withPayrollTriggersOff(db, async () => {
        await db.query(
          `insert into public.payroll_runs
           select (jsonb_populate_record(null::public.payroll_runs, to_jsonb(r) || jsonb_build_object(
             'id', $2::uuid, 'period_start', '2026-10-20', 'period_end', '2026-11-19'))).*
           from public.payroll_runs r where r.id = $1`,
          [runId, nextRun],
        );
        await db.query(
          `insert into public.payslips
           select (jsonb_populate_record(null::public.payslips, to_jsonb(p) || jsonb_build_object(
             'id', $2::uuid, 'run_id', $3::uuid))).*
           from public.payslips p where p.run_id = $1 and p.worker_id = $4`,
          [runId, nextSlip, nextRun, a],
        );
      }),
    );
    await addDays(a, [
      { date: "2026-10-25", minutes: 480, project: spread },
      { date: "2026-10-26", minutes: 120, project: soloMonth },
    ]);
    await db.query("begin");
    try {
      await namePaidDay(db, {
        organisationId: owner.orgId,
        payslipId: nextSlip,
        runId: nextRun,
        workerId: a,
        lineId: lateDay,
        date: "2026-10-05",
      });
      await db.query("commit");
    } catch (e) {
      await db.query("rollback");
      throw e;
    }

    const [, b] = workerIds as [string, string];
    const bShare = labourActual(
      [
        {
          costKobo: slipOf.get(b)!,
          minutes: [
            { projectId: spread, minutes: 100n },
            { projectId: dominated, minutes: 5n },
            { projectId: pair, minutes: 30n },
            { projectId: elsewhere, minutes: 1865n },
          ],
        },
      ],
      spread,
    );
    // October as first released (the late day out of it again), B's correction, and A's
    // month-2 payslip over its paid days (1,080 spread minutes, 120 on the other project).
    const shareTwo = labourActual(
      [
        {
          costKobo: slipOf.get(a)!,
          minutes: [
            { projectId: spread, minutes: 1080n },
            { projectId: soloMonth, minutes: 120n },
          ],
        },
      ],
      spread,
    );
    for (const user of [owner, ops, projectsUser]) {
      const view = toProjectBudget((await read(user, spread)).data);
      expect(view.actual.labourKobo).toBe(
        sharesOf(spread).reduce((x, y) => x + y, 0n) + bShare + shareTwo,
      );
      expect(view.actual.labourMinutesWaiting).toBe(0);
    }
    const r = await invariant();
    expect(r.tagged + r.untagged + r.unlinked).toBe(r.total);
  });
});

describe("notices", () => {
  let project = "";
  let changeId = "";
  let kpiId = "";

  beforeAll(async () => {
    // The ops manager adds the project, so manages it.
    project = await newProject("Lekki notices");
    await runMutation(ctxOf(ops, "ops_manager"), setProjectScopeSpec, {
      projectId: project,
      deliverables: "Twelve cameras recording",
    });
    const { rows } = await db.query<{ id: string }>(
      "select id::text from public.project_scope_versions where project_id = $1",
      [project],
    );
    ({ id: changeId } = await runMutation(ctxOf(superAdmin, "super_admin"), raiseScopeChangeSpec, {
      projectId: project,
      baseVersionId: rows[0]!.id,
      summary: "Add the server room",
      reason: "The client asked",
      impact: "One more week of work",
      deliverables: "Twelve cameras recording\nServer room fit-out",
    }));
    ({ id: kpiId } = await runMutation(ctxOf(ops, "ops_manager"), saveKpiSpec, {
      projectId: project,
      name: "Snags closed",
      unit: "%",
      direction: "higher",
      target: "90",
    }));
  });

  const scopeNotice = (event: string, client: Client = admin) =>
    client.rpc("project_scope_change_notice", {
      p_organisation_id: owner.orgId,
      p_change_id: changeId,
      p_event: event,
    });

  it("tells the people who can decide a raised request, never the raiser", async () => {
    const { data, error } = await scopeNotice("raised");
    expect(error).toBeNull();
    const facts = toNoticeFacts(data)!;
    expect(facts.projectName).toBe("Lekki notices");
    expect(facts.recipients[0]).toBe(ops.id);
    expect(facts.recipients).toContain(owner.id);
    expect(facts.recipients).not.toContain(superAdmin.id);
    expect(facts.recipients).not.toContain(finance.id);
    expect(facts.recipients).not.toContain(companyAdmin.id);
    expect(JSON.stringify(data)).not.toMatch(/Server room|week/);
    // Not decided yet: no decided notice.
    expect((await scopeNotice("decided")).data).toBeNull();
  });

  it("tells the raiser of an approval, and only the secret key reads it", async () => {
    await runMutation(ctxOf(ops, "ops_manager"), decideScopeChangeSpec, {
      projectId: project,
      changeId,
      decision: "approved",
    });
    const facts = toNoticeFacts((await scopeNotice("decided")).data)!;
    expect(facts.decision).toBe("approved");
    expect(facts.recipients).toEqual([superAdmin.id]);
    expect(facts.actorName).toBe("Tunde Ops");
    expect(facts.decisionId).toMatch(/^[0-9a-f-]{36}$/);
    expect((await scopeNotice("raised")).data).toBeNull();
    expect((await scopeNotice("decided", owner.client)).error?.code).toBe(DENIED);
    expect(
      (
        await owner.client.rpc("project_kpi_red_notice", {
          p_organisation_id: owner.orgId,
          p_measurement_id: randomUUID(),
        })
      ).error?.code,
    ).toBe(DENIED);
  });

  it("tells the manager and owners once when a KPI turns red, never on every red reading", async () => {
    const record = async (user: TestUser, role: Role, value: string, extra = {}) =>
      (
        await runMutation(ctxOf(user, role), recordReadingSpec, {
          projectId: project,
          kpiId,
          measuredOn: "2026-12-01",
          value,
          ...extra,
        })
      ).id;
    const notice = async (id: string) =>
      toNoticeFacts(
        (
          await admin.rpc("project_kpi_red_notice", {
            p_organisation_id: owner.orgId,
            p_measurement_id: id,
          })
        ).data,
      );

    const green = await record(ops, "ops_manager", "95");
    expect(await notice(green)).toBeNull();
    const red = await record(superAdmin, "super_admin", "50");
    const facts = (await notice(red))!;
    expect(facts.kpiName).toBe("Snags closed");
    expect(facts.recipients).toEqual(expect.arrayContaining([ops.id, owner.id]));
    expect(facts.recipients).not.toContain(superAdmin.id);
    expect(facts.recipients).not.toContain(finance.id);
    // Still red: no second notice.
    const stillRed = await record(ops, "ops_manager", "40");
    expect(await notice(stillRed)).toBeNull();
    // Back to green, then red again: a notice again, not to the person who recorded it.
    await record(ops, "ops_manager", "92");
    const again = await record(ops, "ops_manager", "10");
    const second = (await notice(again))!;
    expect(second.recipients).toEqual([owner.id]);
    // A correction of the red reading that stays red: no notice (it was red before).
    const fixed = await record(ops, "ops_manager", "11", {
      correctsId: again,
      note: "Typed it wrong",
    });
    expect(await notice(fixed)).toBeNull();

    // Review M2: project notices have their own claim and cap; the shared claim refuses them.
    const shared = await admin.rpc("claim_manager_email", {
      p_organisation_id: owner.orgId,
      p_kind: "project_kpi_red",
      p_ref_id: red,
      p_recipients: 2,
      p_org_cap: 30,
      p_global_cap: 80,
    });
    expect(shared.error?.code).toBe("22023");
    const claim = (kind: string, ref: string, recipients = 2) =>
      admin.rpc("claim_project_notice_email", {
        p_organisation_id: owner.orgId,
        p_kind: kind,
        p_ref_id: ref,
        p_recipients: recipients,
      });
    expect((await claim("project_kpi_red", red)).data).toBe(true);
    expect((await claim("project_kpi_red", red)).data).toBe(false);
    // One off-track notice a KPI a day: the next red reading of the same KPI isn't emailed.
    expect((await claim("project_kpi_red", again)).data).toBe(false);
    // Another company's record is never claimed.
    expect(
      (
        await admin.rpc("claim_project_notice_email", {
          p_organisation_id: solo.orgId,
          p_kind: "project_scope_raised",
          p_ref_id: changeId,
          p_recipients: 1,
        })
      ).data,
    ).toBe(false);
    // 10 emails a company a day: 2 so far, then 5 and 3 fit, and one more doesn't.
    expect((await claim("project_scope_raised", changeId, 5)).data).toBe(true);
    const { rows: decision } = await db.query<{ id: string }>(
      "select id::text from public.project_scope_decisions where change_id = $1",
      [changeId],
    );
    expect((await claim("project_scope_decided", decision[0]!.id, 3)).data).toBe(true);
    const { rows: kpi2 } = await db.query<{ id: string }>(
      `insert into public.project_kpis (organisation_id, project_id, name, unit, direction,
         target_milli, created_by)
       values ($1, $2, 'Doors hung', 'doors', 'higher', 10000, $3) returning id::text`,
      [owner.orgId, project, ops.id],
    );
    const { rows: m2 } = await db.query<{ id: string }>(
      `insert into public.project_kpi_measurements (organisation_id, project_id, kpi_id,
         measured_on, value_milli, direction, target_milli, status, recorded_by)
       values ($1, $2, $3, '2026-12-01', 1000, 'higher', 10000, 'red', $4) returning id::text`,
      [owner.orgId, project, kpi2[0]!.id, ops.id],
    );
    expect((await claim("project_kpi_red", m2[0]!.id, 1)).data).toBe(false);
    // The shared caps don't count them: a shared claim with a company cap of 1 still goes.
    const sharedStill = await admin.rpc("claim_manager_email", {
      p_organisation_id: owner.orgId,
      p_kind: "project_task_overdue",
      p_ref_id: randomUUID(),
      p_recipients: 1,
      p_org_cap: 1,
      p_global_cap: 1000,
    });
    expect(sharedStill.data).toBe(true);
  });
});
