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
