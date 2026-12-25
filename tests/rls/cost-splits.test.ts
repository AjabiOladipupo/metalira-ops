/**
 * Slice 3.11: splitting a person's cost (migration 20270115150000_cost_splits.sql) against the real
 * database. A split changes reports only: month totals stay to the kobo, project labour follows it,
 * and before its first month (or without one) every read is as it was. Writes are owner, HR and
 * Finance only, checked again by the database.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { allocateKobo } from "@/lib/money";
import { loadLabourCost } from "@/server/revenue/labour-cost";

import { releasedRun } from "./helpers/payout-matches";
import { withCard } from "./helpers/rota-pay";
import {
  adminClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let finance: TestUser;
let ops: TestUser;
let workerA: string;
let costA: bigint;
const project = randomUUID();
const otherProject = randomUUID();
let grant = "";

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

const reads = async () => {
  const labour = await loadLabourCost(owner.client, owner.orgId, {
    from: "2026-09-01",
    to: "2026-10-31",
  });
  const budget = await owner.client.rpc("project_budget", {
    p_organisation_id: owner.orgId,
    p_project_id: project,
  });
  const totals = await owner.client.rpc("project_totals", { p_organisation_id: owner.orgId });
  expect(budget.error).toBeNull();
  expect(totals.error).toBeNull();
  const of = (totals.data as { projects: { project_id: string; labour_kobo: string }[] }).projects;
  return {
    lines: labour.lines
      .map((l) => `${l.workerId}|${l.month}|${l.bucket}|${l.costTag ?? ""}|${l.costKobo}`)
      .sort(),
    budget: (budget.data as { actual: { labour_kobo: string } }).actual.labour_kobo,
    total: of.find((p) => p.project_id === project)!.labour_kobo,
    all: labour.lines,
  };
};

const split = (
  user: TestUser,
  from: string,
  parts: { kind: string; id: string | null; bps: number }[],
  worker = workerA,
) =>
  user.client.rpc("set_worker_cost_split", {
    p_organisation_id: owner.orgId,
    p_worker_id: worker,
    p_effective_from: from,
    p_parts: parts,
    p_reason: "Funder agreement",
  });

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("split-owner", "Cost Split Org");
  finance = await createTestUser("split-fin");
  ops = await createTestUser("split-ops");
  for (const [user, role] of [
    [finance, "finance"],
    [ops, "ops_manager"],
  ] as const) {
    const { error } = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: user.id,
      role,
    });
    expect(error).toBeNull();
  }
  const run = await releasedRun(admin, owner, finance, { count: 2 });
  workerA = run.workers[0]!.workerId;
  const slip = await db.query<{ cost: string }>(
    "select employer_cost_kobo::text as cost from public.payslips where run_id = $1 and worker_id = $2",
    [run.runId, workerA],
  );
  costA = BigInt(slip.rows[0]!.cost);
  await asReplica(async () => {
    for (const [id, name] of [
      [project, "Borehole programme"],
      [otherProject, "Food parcels"],
    ]) {
      await db.query(
        `insert into public.projects
           (id, organisation_id, name, project_type, kind, status)
         values ($1, $2, $3, 'internal', 'physical', 'active')`,
        [id, owner.orgId, name],
      );
    }
  });
});

afterAll(async () => {
  await db?.end();
});

describe("cost splits", () => {
  let before: Awaited<ReturnType<typeof reads>>;

  it("leaves every read as it was for a split that starts after the months read", async () => {
    before = await reads();
    const made = await finance.client.rpc("set_cost_grant", {
      p_organisation_id: owner.orgId,
      p_grant_id: null as unknown as string,
      p_name: "Water grant",
    });
    expect(made.error).toBeNull();
    grant = made.data as string;
    expect(
      (await split(owner, "2027-06-01", [{ kind: "grant", id: grant, bps: 10_000 }])).error,
    ).toBeNull();
    const after = await reads();
    expect(after).toEqual(before);
  });

  it("shares a released month by the percentages, to the kobo, in every read", async () => {
    const parts = [
      { kind: "project", id: project, bps: 6000 },
      { kind: "grant", id: grant, bps: 4000 },
    ];
    expect((await split(finance, "2026-09-01", parts)).error).toBeNull();
    const after = await reads();
    const mine = after.all.filter((l) => l.workerId === workerA);
    expect(mine.reduce((n, l) => n + l.costKobo, 0n)).toBe(costA);
    const [grantShare, projectShare] = allocateKobo(costA, [4000n, 6000n]);
    expect(mine.find((l) => l.costTag === `grant|${grant}`)?.costKobo).toBe(grantShare);
    expect(after.budget).toBe(String(projectShare));
    expect(after.total).toBe(String(projectShare));
    const others = (r: typeof after) => r.lines.filter((l) => !l.startsWith(workerA));
    expect(others(after)).toEqual(others(before));
  });

  it("ends a split with an empty version, back to what reports showed", async () => {
    expect((await split(owner, "2026-09-01", [])).error).toBeNull();
    expect(await reads()).toEqual(before);
  });

  it("refuses other roles, bad splits, and changes to what was written", async () => {
    const whole = [{ kind: "overhead", id: null, bps: 10_000 }];
    expect((await split(ops, "2026-09-01", whole)).error?.code).toBe("42501");
    expect(
      (await split(owner, "2026-09-01", [{ kind: "overhead", id: null, bps: 9999 }])).error?.code,
    ).toBe("MLCG1");
    expect(
      (await split(owner, "2026-09-01", [{ kind: "grant", id: randomUUID(), bps: 10_000 }])).error
        ?.code,
    ).toBe("MLCG2");
    expect((await split(owner, "2026-09-02", whole)).error?.code).toBe("MLCG1");
    await expect(
      db.query("update public.worker_cost_splits set reason = 'x' where organisation_id = $1", [
        owner.orgId,
      ]),
    ).rejects.toMatchObject({ code: "MLCG1" });
    const opsRead = await ops.client
      .from("worker_cost_splits")
      .select("id")
      .eq("organisation_id", owner.orgId);
    expect(opsRead.data).toEqual([]);
  });

  it("applies to the operations manager's totals, whose small-group rule still holds", async () => {
    expect(
      (await split(owner, "2026-09-01", [{ kind: "project", id: otherProject, bps: 10_000 }]))
        .error,
    ).toBeNull();
    const totals = await ops.client.rpc("site_labour_totals", {
      p_organisation_id: owner.orgId,
      p_from: "2026-09-01",
      p_to: "2026-10-31",
    });
    expect(totals.error).toBeNull();
    const rows = (totals.data as { rows: { costKobo: string | null }[] }).rows;
    expect(rows.every((r) => r.costKobo === null)).toBe(true);
  });

  it("keeps the days worked for a payslip's months before the split starts", async () => {
    expect((await split(owner, "2026-09-01", [])).error).toBeNull();
    await asReplica(async () => {
      const timesheet = randomUUID();
      await db.query(
        `insert into public.timesheets (id, organisation_id, worker_id, period_start, period_end)
         values ($1, $2, $3, '2026-09-20', '2026-10-19')`,
        [timesheet, owner.orgId, workerA],
      );
      for (const day of ["2026-09-25", "2026-10-05"]) {
        const line = randomUUID();
        const site = randomUUID();
        await db.query(
          `insert into public.timesheet_lines
             (id, organisation_id, timesheet_id, worker_id, work_date, no_shift_punch_id, site_id,
              worked_minutes, status)
           values ($1, $2, $3, $4, $5, $6, $7, 480, 'pending')`,
          [line, owner.orgId, timesheet, workerA, day, randomUUID(), site],
        );
        await db.query("update public.timesheet_lines set status = 'approved' where id = $1", [
          line,
        ]);
        await db.query(
          `insert into public.work_units
             (organisation_id, contract_id, site_id, post_id, shift_id, timesheet_line_id,
              worker_id, kind, work_date, unit, quantity_minutes, ot_minutes, contract_type,
              billable, approved_decision_id, project_id)
           values ($1, $2, $3, $4, $5, $6, $7, 'shift_post', $8, 'shift', 480, 0, 'manned_post',
             true, $9, $10)`,
          [
            owner.orgId,
            randomUUID(),
            site,
            randomUUID(),
            randomUUID(),
            line,
            workerA,
            day,
            randomUUID(),
            project,
          ],
        );
      }
    });
    const whole = await reads();
    const sep = whole.all
      .filter((l) => l.workerId === workerA && l.month === "2026-09-01")
      .reduce((n, l) => n + l.costKobo, 0n);
    expect(sep > 0n && sep < costA).toBe(true);
    expect(whole.budget).toBe(String(costA));

    const all = [{ kind: "grant", id: grant, bps: 10_000 }];
    expect((await split(owner, "2026-10-01", all)).error).toBeNull();
    const after = await reads();
    expect(after.budget).toBe(String(sep));
    expect(after.total).toBe(String(sep));
    expect(
      after.all.filter((l) => l.workerId === workerA).reduce((n, l) => n + l.costKobo, 0n),
    ).toBe(costA);
  });
});

describe("who may split, and the operations manager's small groups", () => {
  const set = (
    client: Client,
    orgId: string,
    worker: string,
    parts: { kind: string; id: string | null; bps: number }[],
  ) =>
    client.rpc("set_worker_cost_split", {
      p_organisation_id: orgId,
      p_worker_id: worker,
      p_effective_from: "2026-09-01",
      p_parts: parts,
      p_reason: "Funder agreement",
    });
  const whole = [{ kind: "overhead", id: null, bps: 10_000 }];

  it("lets a super admin, and refuses Lira, a role hiding Payroll and another company", async () => {
    const boss = await createTenantUser("split-own2", "Split Access Org");
    const superAdmin = await createTestUser("split-super");
    const added = await insertMembership(admin, {
      organisation_id: boss.orgId,
      user_id: superAdmin.id,
      role: "super_admin",
    });
    expect(added.error).toBeNull();
    const made = await boss.client.rpc("create_custom_role", {
      p_organisation_id: boss.orgId,
      p_name: "Books without pay",
      p_packs: ["line_manager", "finance"],
      p_areas: ["people", "invoices"],
    });
    expect(made.error).toBeNull();
    const hidden = await createTestUser("split-hidden");
    const invite = await boss.client.rpc("create_membership_invite", {
      p_organisation_id: boss.orgId,
      p_email: hidden.email,
      p_role: "custom",
      p_custom_role_id: made.data!,
    });
    expect(invite.error).toBeNull();
    const accepted = await hidden.client.rpc("accept_membership_invite", {
      p_token: invite.data!,
    });
    expect(accepted.error).toBeNull();

    const worker = randomUUID();
    await db.query(
      `insert into public.workers
         (id, organisation_id, staff_id, first_name, last_name, employment_type, start_date)
       values ($1, $2, 'S1', 'Ada', 'Obi', 'permanent', '2025-01-06')`,
      [worker, boss.orgId],
    );

    expect((await set(superAdmin.client, boss.orgId, worker, whole)).error).toBeNull();
    expect((await set(hidden.client, boss.orgId, worker, whole)).error?.code).toBe("MLAR1");
    const lira = await withCard(boss);
    expect((await set(lira, boss.orgId, worker, whole)).error?.code).toBe("MLCG0");

    // The first company's people, grants, projects and sites are not this one's.
    const site = await db.query<{ id: string }>(
      `insert into public.sites (organisation_id, name, kind) values ($1, 'Far office', 'office')
       returning id`,
      [owner.orgId],
    );
    for (const [kind, id] of [
      ["grant", grant],
      ["project", project],
      ["site", site.rows[0]!.id],
    ] as const) {
      const theirs = await set(boss.client, boss.orgId, worker, [{ kind, id, bps: 10_000 }]);
      expect(theirs.error?.code, kind).toBe("MLCG2");
    }
    expect((await set(boss.client, boss.orgId, workerA, whole)).error?.code).toBe("MLCG2");
    expect((await set(boss.client, owner.orgId, workerA, whole)).error?.code).toBe("42501");
    const rename = await boss.client.rpc("set_cost_grant", {
      p_organisation_id: boss.orgId,
      p_grant_id: grant,
      p_name: "Taken over",
    });
    expect(rename.error?.code).toBe("MLCG2");
  });

  it("doesn't count a share under 10% towards the 3 workers at a site", async () => {
    const company = await createTenantUser("split-small", "Split Small Org");
    const money = await createTestUser("split-small-fin");
    const manager = await createTestUser("split-small-ops");
    for (const [user, role] of [
      [money, "finance"],
      [manager, "ops_manager"],
    ] as const) {
      const { error } = await insertMembership(admin, {
        organisation_id: company.orgId,
        user_id: user.id,
        role,
      });
      expect(error).toBeNull();
    }
    const run = await releasedRun(admin, company, money, { count: 3 });
    const [third, first, second] = run.workers.map((w) => w.workerId) as [string, string, string];
    const at = randomUUID();
    await asReplica(async () => {
      await db.query(
        `insert into public.sites (id, organisation_id, client_id, name, kind)
         values ($1, $2, $3, 'Small site', 'client')`,
        [at, company.orgId, randomUUID()],
      );
    });
    const toSite = (worker: string, bps: number) =>
      set(company.client, company.orgId, worker, [
        { kind: "site", id: at, bps },
        ...(bps === 10_000 ? [] : [{ kind: "overhead", id: null, bps: 10_000 - bps }]),
      ]);
    const reason = async () => {
      const read = await manager.client.rpc("site_labour_totals", {
        p_organisation_id: company.orgId,
        p_from: "2026-10-01",
        p_to: "2026-10-31",
      });
      expect(read.error).toBeNull();
      const rows = (read.data as { rows: { bucket: string; reason: string | null }[] }).rows;
      return rows.find((r) => r.bucket === "site")?.reason;
    };
    for (const worker of [first, second]) expect((await toSite(worker, 10_000)).error).toBeNull();
    expect((await toSite(third, 999)).error).toBeNull();
    expect(await reason()).toBe("few_workers");
    expect((await toSite(third, 1000)).error).toBeNull();
    expect(await reason()).not.toBe("few_workers");
  });
});

describe("speed", () => {
  it("reads project totals for 500 split people over 24 months under 8 seconds", async () => {
    const company = await createTenantUser("split-big", "Split Big Org");
    const org = company.orgId;
    const money = await createTestUser("split-big-fin");
    const joined = await insertMembership(admin, {
      organisation_id: org,
      user_id: money.id,
      role: "finance",
    });
    expect(joined.error).toBeNull();
    // A run of the usual kind first, for the company's rule set.
    const usual = await releasedRun(admin, company, money, { count: 1 });
    const rules = await db.query<{ id: string }>(
      "select rule_set_id::text as id from public.payroll_runs where id = $1",
      [usual.runId],
    );
    // History written straight in: these guards (on even for replica writes) are off for this
    // transaction only, and back to "always" before it commits.
    const guards = [
      ["payroll_runs", "payroll_runs_guard"],
      ["payslips", "payslips_guard"],
      ["payslips", "payslips_pay_exclusion"],
      ["timesheet_lines", "timesheet_lines_freeze_posted"],
      ["timesheet_lines", "timesheet_lines_freeze_paid"],
      ["work_units", "work_units_tag_unpaid"],
    ] as const;
    await asReplica(async () => {
      for (const [table, trigger] of guards) {
        await db.query(`alter table public.${table} disable trigger ${trigger}`);
      }
      await db.query(
        `insert into public.workers
           (organisation_id, staff_id, first_name, last_name, employment_type, start_date)
         select $1, 'B' || n, 'Person', n::text, 'permanent', '2024-01-01'
         from generate_series(1, 500) n`,
        [org],
      );
      await db.query(
        `insert into public.projects (organisation_id, name, project_type, kind, status)
         select $1, 'Programme ' || n, 'internal', 'physical', 'active'
         from generate_series(1, 5) n`,
        [org],
      );
      await db.query(
        `insert into public.payroll_runs
           (organisation_id, period_start, period_end, pay_date, rule_set_id, prepared_by, status,
            submitted_at, submitted_by, approved_at, approved_by, released_at, released_by)
         select $1, m::date, (m + interval '1 month' - interval '1 day')::date,
           (m + interval '1 month' - interval '1 day')::date, $2, gen_random_uuid(),
           'released', now(), gen_random_uuid(), now(), gen_random_uuid(), now(),
           gen_random_uuid()
         from generate_series('2024-09-01'::timestamp, '2026-08-01', '1 month') m`,
        [org, rules.rows[0]!.id],
      );
      await db.query(
        `insert into public.payslips
           (organisation_id, run_id, worker_id, gross_kobo, paye_kobo, pension_employee_kobo,
            pension_employer_kobo, nhf_kobo, other_deductions_kobo, net_kobo,
            carried_forward_kobo, nsitf_kobo, itf_kobo, employer_cost_kobo, rule_set_id,
            employment_type, cycle_days, rostered_days, employed_rostered_days,
            leave_deducted_days, trace, trace_version)
         select $1, r.id, w.id, 10000001, 0, 0, 0, 0, 0, 10000001, 0, 0, 0, 10000001,
           r.rule_set_id, 'permanent', 30, 22, 22, 0,
           '{"trace_version":1,"steps":[]}', 1
         from public.payroll_runs r
         join public.workers w on w.organisation_id = r.organisation_id
         where r.organisation_id = $1 and r.period_start < '2026-09-01'
           and w.staff_id like 'B%'`,
        [org],
      );
      await db.query(
        `insert into public.timesheets
           (organisation_id, worker_id, period_start, period_end)
         select $1, w.id, r.period_start, r.period_end
         from public.payroll_runs r
         join public.workers w on w.organisation_id = r.organisation_id
         where r.organisation_id = $1 and r.period_start < '2026-09-01'
           and w.staff_id like 'B%'`,
        [org],
      );
      await db.query(
        `insert into public.timesheet_lines
           (organisation_id, timesheet_id, worker_id, work_date, no_shift_punch_id,
            worked_minutes, status)
         select $1, t.id, t.worker_id, t.period_start + d, gen_random_uuid(), 480, 'approved'
         from public.timesheets t cross join generate_series(0, 21) d
         where t.organisation_id = $1 and t.period_start < '2026-09-01'`,
        [org],
      );
      await db.query(
        `with p as (
           select array_agg(id order by id) as ids from public.projects where organisation_id = $1
         )
         insert into public.work_units
           (organisation_id, contract_id, site_id, post_id, shift_id, timesheet_line_id,
            worker_id, kind, work_date, unit, quantity_minutes, ot_minutes, contract_type,
            billable, approved_decision_id, project_id)
         select $1, gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
           l.id, l.worker_id, 'shift_post', l.work_date, 'shift', 480, 0, 'manned_post', true,
           gen_random_uuid(), p.ids[1 + (extract(day from l.work_date)::int % 5)]
         from public.timesheet_lines l cross join p
         where l.organisation_id = $1 and l.work_date < '2026-09-01'`,
        [org],
      );
      await db.query(
        `with p as (
           select array_agg(id order by id) as ids from public.projects where organisation_id = $1
         )
         insert into public.worker_cost_splits
           (organisation_id, worker_id, version, effective_from, parts, reason, created_by)
         select $1, w.id, 1, '2024-09-01',
           jsonb_build_array(
             jsonb_build_object('kind', 'project', 'id', p.ids[1], 'bps', 6000),
             jsonb_build_object('kind', 'project', 'id', p.ids[2], 'bps', 4000)),
           'Speed test', gen_random_uuid()
         from public.workers w cross join p
         where w.organisation_id = $1 and w.staff_id like 'B%'`,
        [org],
      );
      for (const [table, trigger] of guards) {
        await db.query(`alter table public.${table} enable always trigger ${trigger}`);
      }
    });
    for (const fresh of [false, true]) {
      if (fresh) {
        for (const table of [
          "workers",
          "payroll_runs",
          "payslips",
          "timesheets",
          "timesheet_lines",
          "work_units",
          "worker_cost_splits",
          "payslip_sources",
        ]) {
          await db.query(`analyze public.${table}`);
        }
      }
      const started = performance.now();
      const { data, error } = await company.client.rpc("project_totals", {
        p_organisation_id: org,
      });
      const took = Math.round(performance.now() - started);
      console.log(`project totals, 500 split, 24 months, fresh=${fresh}: ${took} ms`);
      expect(error).toBeNull();
      const rows = (data as { projects: { labour_kobo: string }[] }).projects;
      expect(rows.reduce((n, r) => n + BigInt(r.labour_kobo), 0n)).toBe(10000001n * 500n * 24n);
      expect(took).toBeLessThan(8_000);
    }
  }, 300_000);
});
