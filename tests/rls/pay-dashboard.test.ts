/**
 * Slice 13.9 (docs/PHASE_13.md "13.9"): the Pay staff dashboard's figures on real runs, read by
 * each member under their own row-level security. The sums themselves are in
 * tests/unit/payroll/dashboard.test.tsx.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type pg from "pg";

import { buildPayDashboard } from "@/lib/payroll/dashboard";
import { loadOpenTurns, loadPayDashboard } from "@/server/payroll/dashboard-data";
import { listAllRuns } from "@/server/payroll/run-data";

import { noError } from "./helpers/no-error";
import { approveRun, NET, releaseThroughBankFile, seedSubmittedRun } from "./helpers/payout";
import { joinSeat } from "./helpers/payroll-seats";
import {
  adminClient,
  type Client,
  createTenantUser,
  createTestUser,
  insertMembership,
  pgClient,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

const OCT = "2026-10-01";
const GROSS = 12_000_000n;

let admin: Client;
let db: pg.Client;

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
});
afterAll(async () => {
  await db?.end();
});

async function read(user: TestUser, orgId: string, department: string | null = null) {
  const runs = await listAllRuns(user.client, orgId);
  const data = await loadPayDashboard(user.client, orgId, runs, OCT);
  return {
    runs,
    data,
    board: buildPayDashboard({ runs, ...data, month: OCT, department }),
  };
}

async function join(owner: TenantUser, role: "hr" | "finance" | "admin" | "ops_manager") {
  const user = await createTestUser(`pdash-${role}`);
  const { error } = await insertMembership(admin, {
    organisation_id: owner.orgId,
    user_id: user.id,
    role,
  });
  noError(error, "joined");
  return user;
}

describe("a run of two people, one in a department under another", () => {
  let owner: TenantUser;
  let hr: TestUser;
  let finance: TestUser;
  let runId: string;
  let operations: string;

  beforeAll(async () => {
    owner = await createTenantUser("pdash-owner", "Harbour Guard Services");
    hr = await join(owner, "hr");
    finance = await join(owner, "finance");
    const seeded = await seedSubmittedRun(admin, owner, { count: 2 });
    runId = seeded.runId;
    const top = await owner.client
      .from("departments")
      .insert({ organisation_id: owner.orgId, name: "Operations" })
      .select("id")
      .single();
    noError(top.error, "department");
    operations = top.data!.id;
    const under = await owner.client
      .from("departments")
      .insert({ organisation_id: owner.orgId, name: "Warehouse", parent_id: operations })
      .select("id")
      .single();
    noError(under.error, "department under it");
    const moved = await admin
      .from("workers")
      .update({ department_id: under.data!.id })
      .eq("id", seeded.workers[0]!.workerId);
    noError(moved.error, "moved");
  });

  it("owner, super admin, HR and Finance (People hidden too) read the same figures", async () => {
    const superAdmin = await joinSeat(admin, db, owner, "super admin");
    const noPeople = await joinSeat(admin, db, owner, "finance hiding people");
    for (const user of [owner, superAdmin, hr, finance, noPeople]) {
      const { board, runs } = await read(user, owner.orgId);
      expect(board.month).toMatchObject({ people: 2, estimate: true, broken: [] });
      expect(board.month.amounts.gross).toBe(2n * GROSS);
      expect(board.month.amounts.gross).toBe(runs[0]!.totals.grossKobo);
      expect(board.month.amounts.net).toBe(2n * BigInt(NET));
      // What the same people cost, as Money overview takes it from these payslips.
      const a = board.month.amounts;
      expect(a.gross + a.pensionEmployer + a.nsitf + a.itf).toBe(a.employerCost);
      expect(a.employerCost).toBe(runs[0]!.totals.employerCostKobo);
      expect(board.departments.map((r) => [r.label, r.amounts.gross])).toEqual([
        ["Operations > Warehouse", GROSS],
        ["No department", GROSS],
      ]);
    }
  });

  it("filters to a department with those under it, down to one person for these roles", async () => {
    const { board } = await read(finance, owner.orgId, operations);
    expect(board.month.people).toBe(1);
    expect(board.month.amounts.gross).toBe(GROSS);
  });

  it("gives nothing to an admin, an ops manager, a role hiding Payroll or another company", async () => {
    const hidden = await joinSeat(admin, db, owner, "finance hiding payroll");
    const other = await createTenantUser("pdash-other", "Eko Clean Services");
    for (const user of [
      await join(owner, "admin"),
      await join(owner, "ops_manager"),
      hidden,
      other,
    ]) {
      const { runs, data } = await read(user, owner.orgId);
      expect(runs).toEqual([]);
      expect(data.slips).toEqual([]);
    }
  });

  it("says whose turn the open run is, as the run's own page does", async () => {
    const runs = await listAllRuns(finance.client, owner.orgId);
    const [turn] = await loadOpenTurns(finance.client, owner.orgId, runs, finance.id, "2026-10-20");
    expect(turn?.result?.turn).toMatchObject({
      who: "you",
      title: "Your turn: approve or return this run",
    });
  });

  it("is final once released", async () => {
    await approveRun(admin, owner.orgId, runId, finance);
    await releaseThroughBankFile(admin, owner, runId, finance);
    const { board } = await read(hr, owner.orgId);
    expect(board.month).toMatchObject({ people: 2, estimate: false, gaps: [] });
  });

  it("blanks a month whose payslips don't equal the run, and keeps the list of runs", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query(
      `update public.payroll_runs set gross_kobo = gross_kobo + 1,
         other_deductions_kobo = other_deductions_kobo + 1,
         employer_cost_kobo = employer_cost_kobo + 1 where id = $1`,
      [runId],
    );
    await db.query("commit");
    const { board, runs } = await read(hr, owner.orgId);
    expect(runs).toHaveLength(1);
    expect(board.month.broken.map((r) => r.id)).toEqual([runId]);
    expect(board.departments).toEqual([]);
    quiet.mockRestore();
  });
});

describe("a run of more people than one answer holds", () => {
  it("counts everyone past 1,000 payslips", async () => {
    const owner = await createTenantUser("pdash-large", "Lagoon Facility Services");
    const { runId, workers } = await seedSubmittedRun(admin, owner);
    const extra = 1_150;
    const columnsOf = async (table: string, except: string[]) => {
      const { rows } = await db.query<{ column_name: string }>(
        `select column_name from information_schema.columns
         where table_schema = 'public' and table_name = $1 and is_generated = 'NEVER'
           and column_name <> all($2::text[])`,
        [table, except],
      );
      return rows.map((r) => `"${r.column_name}"`);
    };
    const w = (await columnsOf("workers", ["id", "staff_id"])).join(", ");
    const p = await columnsOf("payslips", ["id", "worker_id"]);
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query(
      `with added as (
         insert into public.workers (id, staff_id, ${w})
         select gen_random_uuid(), 'BIG-' || n, ${w}
         from public.workers, generate_series(1, ${extra}) n where id = $1
         returning id)
       insert into public.payslips (id, worker_id, ${p.join(", ")})
       select gen_random_uuid(), added.id, ${p.map((c) => `s.${c}`).join(", ")}
       from added, public.payslips s where s.run_id = $2`,
      [workers[0]!.workerId, runId],
    );
    const money = [
      "gross",
      "paye",
      "pension_employee",
      "pension_employer",
      "nhf",
      "other_deductions",
      "net",
      "nsitf",
      "itf",
      "employer_cost",
    ];
    await db.query(
      `update public.payroll_runs set worker_count = ${extra + 1},
         ${money.map((m) => `${m}_kobo = ${m}_kobo * ${extra + 1}`).join(", ")} where id = $1`,
      [runId],
    );
    await db.query("commit");
    const { board } = await read(owner, owner.orgId);
    expect(board.month.broken).toEqual([]);
    expect(board.month.people).toBe(extra + 1);
    expect(board.month.amounts.gross).toBe(BigInt(extra + 1) * GROSS);
  }, 60_000);
});
