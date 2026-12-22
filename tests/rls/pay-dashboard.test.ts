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
import { OCT_START, resultsFor } from "./helpers/payroll";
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

async function join(
  owner: TenantUser,
  role: "hr" | "finance" | "admin" | "ops_manager" | "line_manager",
) {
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

  it("gives nothing to an admin, an ops manager, a line manager, a role hiding Payroll, an ended session or another company", async () => {
    const hidden = await joinSeat(admin, db, owner, "finance hiding payroll");
    // Finance whose session was ended (signed out everywhere): their old token reads nothing.
    const revoked = await join(owner, "finance");
    expect((await read(revoked, owner.orgId)).data.slips).toHaveLength(2);
    const ended = await db.query("delete from auth.sessions where user_id = $1", [revoked.id]);
    expect(ended.rowCount).toBeGreaterThan(0);
    const other = await createTenantUser("pdash-other", "Eko Clean Services");
    for (const user of [
      await join(owner, "admin"),
      await join(owner, "ops_manager"),
      await join(owner, "line_manager"),
      revoked,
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

  it("blanks a month whose payslips don't equal the run, and names the run", async () => {
    // A posted run can't be changed, so its total is one kobo out only as read here.
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const runs = (await listAllRuns(hr.client, owner.orgId)).map((r) => ({
      ...r,
      totals: { ...r.totals, grossKobo: r.totals.grossKobo + 1n },
    }));
    const data = await loadPayDashboard(hr.client, owner.orgId, runs, OCT);
    const board = buildPayDashboard({ runs, ...data, month: OCT, department: null });
    expect(board.month.broken.map((r) => r.id)).toEqual([runId]);
    expect(board.departments).toEqual([]);
    quiet.mockRestore();
  });
});

describe("a run of more people than one answer holds", () => {
  it("counts everyone past 1,000 payslips", async () => {
    const owner = await createTenantUser("pdash-large", "Lagoon Facility Services");
    const count = 1_050;
    const added = await admin.from("workers").insert(
      Array.from({ length: count }, (_, i) => ({
        organisation_id: owner.orgId,
        staff_id: `BIG-${i}`,
        first_name: "Musa",
        last_name: "Ibrahim",
        employment_type: "permanent" as const,
        start_date: "2025-01-06",
        tax_state: "Lagos",
      })),
    );
    noError(added.error, "workers");
    await db.query(
      `insert into public.pay_rates (organisation_id, worker_id, pay_type, basic_kobo,
         housing_kobo, transport_kobo, other_allowances_kobo, effective_from)
       select organisation_id, id, 'monthly', 6000000, 3600000, 2400000, 0, '2025-01-06'
       from public.workers where organisation_id = $1`,
      [owner.orgId],
    );
    const { rows } = await db.query<{ workerId: string; payRateId: string }>(
      `select worker_id as "workerId", id as "payRateId" from public.pay_rates
       where organisation_id = $1`,
      [owner.orgId],
    );
    expect(rows).toHaveLength(count);
    const created = await owner.client.rpc("create_payroll_run", {
      p_organisation_id: owner.orgId,
      p_period_start: OCT_START,
    });
    noError(created.error, "created");
    type Doc = { payslips: unknown[]; totals: Record<string, string | number> };
    const docs = rows.map(
      (w) => resultsFor({ ...w, adjustmentId: null }, { anomalies: [] }) as unknown as Doc,
    );
    const doc = {
      ...docs[0]!,
      payslips: docs.flatMap((d) => d.payslips),
      totals: Object.fromEntries(
        Object.entries(docs[0]!.totals).map(([k, v]) => [
          k,
          typeof v === "number" ? v * count : String(BigInt(v) * BigInt(count)),
        ]),
      ),
    };
    // The run's own save as the server makes it, over a connection without the API's time limit.
    await db.query("begin");
    await db.query("set local role service_role");
    await db.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
    await db.query(
      `select public.save_payroll_results(p_organisation_id => $1, p_run_id => $2, p_actor => $3,
         p_results => $4, p_inputs_sha256 => $5)`,
      [owner.orgId, created.data!, owner.id, JSON.stringify(doc), "0".repeat(64)],
    );
    await db.query("commit");
    const { board } = await read(owner, owner.orgId);
    expect(board.month.broken).toEqual([]);
    expect(board.month.people).toBe(count);
    expect(board.month.amounts.gross).toBe(BigInt(count) * GROSS);
  }, 120_000);
});
