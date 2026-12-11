/**
 * Slice 8.8, the Phase 8 owner follow-ups (owner, 11 Dec 2026), against the real database
 * (migration 20261211170000_phase_8_followups.sql):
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

import { labourSplit, type LabourSlip } from "@/lib/project-budget";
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

import { releasedRun } from "./helpers/payout-matches";
import {
  adminClient,
  type Client,
  createTenantUser,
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

const read = (user: TestUser, projectId: string, orgId = owner.orgId) =>
  user.client.rpc("project_budget", {
    p_organisation_id: orgId,
    p_project_id: projectId,
    p_as_of: AS_OF,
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
async function addDays(
  workerId: string,
  days: { date: string; minutes: number; project: string }[],
) {
  await asReplica(async () => {
    const timesheetId = randomUUID();
    await db.query(
      `insert into public.timesheets (id, organisation_id, worker_id, period_start, period_end)
       values ($1, $2, $3, $4, $5)`,
      [timesheetId, owner.orgId, workerId, OCT.start, OCT.end],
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
  const paid = await db.query<{ w: string; cost: string }>(
    "select worker_id::text as w, employer_cost_kobo::text as cost from public.payslips where run_id = $1",
    [run.runId],
  );
  for (const r of paid.rows) slipOf.set(r.w, BigInt(r.cost));
  site = randomUUID();
  await asReplica(async () => {
    await db.query(
      `insert into public.sites (id, organisation_id, client_id, kind, name)
       values ($1, $2, $3, 'client', 'Follow-ups Site')`,
      [site, owner.orgId, randomUUID()],
    );
  });
  // Each worker has 1,000 minutes in the period, so the even project's shares are alike.
  const plan: Record<string, { date: string; minutes: number; project: string }[]> = {
    [a]: [
      { date: "2026-10-01", minutes: 100, project: spread },
      { date: "2026-10-02", minutes: 880, project: dominated },
      { date: "2026-10-03", minutes: 20, project: pair },
    ],
    [b]: [
      { date: "2026-10-01", minutes: 100, project: spread },
      { date: "2026-10-02", minutes: 5, project: dominated },
      { date: "2026-10-03", minutes: 20, project: pair },
      { date: "2026-10-04", minutes: 875, project: elsewhere },
    ],
    [c]: [
      { date: "2026-10-01", minutes: 100, project: spread },
      { date: "2026-10-02", minutes: 5, project: dominated },
      { date: "2026-10-04", minutes: 895, project: elsewhere },
    ],
  };
  for (const [w, days] of Object.entries(plan)) await addDays(w, days);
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

describe("who sees project labour (owner answer 3)", () => {
  it("shows owner, super admin and Finance the figure", async () => {
    for (const user of [owner, superAdmin, finance]) {
      for (const project of [spread, dominated, pair]) {
        const view = toProjectBudget((await read(user, project)).data);
        expect(view.labourView).toBe("full");
        expect(view.actual.labourKobo, project).toBe(sharesOf(project).reduce((x, y) => x + y, 0n));
        expect(view.seen.labour).toBe(true);
      }
    }
  });

  it("shows the ops manager and the Projects pack only a total of 3 or more, none above half", async () => {
    const even = sharesOf(spread);
    expect(even.filter((s) => s > 0n)).toHaveLength(3);
    const evenTotal = even.reduce((x, y) => x + y, 0n);
    expect(even.every((s) => s * 2n <= evenTotal)).toBe(true);
    const skew = sharesOf(dominated);
    const skewTotal = skew.reduce((x, y) => x + y, 0n);
    expect(skew.some((s) => s * 2n > skewTotal)).toBe(true);

    for (const user of [ops, projectsUser]) {
      const shown = toProjectBudget((await read(user, spread)).data);
      expect(shown.labourView).toBe("total");
      expect(shown.actual.labourKobo).toBe(evenTotal);
      expect(shown.labourReason).toBeNull();

      const big = toProjectBudget((await read(user, dominated)).data);
      expect(big.actual.labourKobo).toBeNull();
      expect(big.labourReason).toBe("dominant");
      expect(big.seen.labour).toBe(false);

      const two = toProjectBudget((await read(user, pair)).data);
      expect(two.actual.labourKobo).toBeNull();
      expect(two.labourReason).toBe("few_workers");

      // No released labour at all names nobody's pay.
      const none = toProjectBudget((await read(user, budgetProject)).data);
      expect(none.actual.labourKobo).toBe(0n);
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

    // The email claim is once a record, inside the shared caps.
    const claim = () =>
      admin.rpc("claim_manager_email", {
        p_organisation_id: owner.orgId,
        p_kind: "project_kpi_red",
        p_ref_id: red,
        p_recipients: 2,
        p_org_cap: 30,
        p_global_cap: 80,
      });
    expect((await claim()).data).toBe(true);
    expect((await claim()).data).toBe(false);
  });
});
