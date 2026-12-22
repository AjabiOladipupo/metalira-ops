/**
 * Slice 7.0: labour cost by site (docs/PHASE_7.md "What 7.0 built") against the real database.
 * - `private.labour_cost_split` gives exactly what src/lib/revenue/labour.ts gives on the shared
 *   fixture fixtures/revenue/labour-split.json (tests/unit/revenue/labour.test.ts runs the TS).
 * - `labour_cost_lines` on a released October run (period 20 Sep to 19 Oct):
 *   - a worker's payslip is shared over two client sites and an office day, across two months, with
 *     the Work Unit's contract, to the kobo; a worker with no days is one unallocated bucket;
 *   - a day the released payslip covers is never an estimate; a day in the next (open) period is;
 *   - a submitted run, then an approved one, stays estimate (another company);
 *   - paging by line_key; owner, HR and Finance read it; admin, ops_manager, line_manager, a custom
 *     role with Payroll hidden, anonymous callers and another company are refused; 13 months refused.
 * - someone who doesn't clock in (slice 12.9): overhead at an office or with no site, their client
 *   site's cost otherwise, a mid-cycle switch weighed by working days; and a company with no such
 *   setting reads the same rows as before one was made for somebody else;
 * Days are inserted as the database owner with ordinary triggers off (as helpers/unbilled.ts does).
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import fixture from "../../fixtures/revenue/labour-split.json";
import type { Database } from "@/types/db";

import { approveRun, seedSubmittedRun } from "./helpers/payout";
import { releasedRun } from "./helpers/payout-matches";
import {
  adminClient,
  anonClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

type Role = Database["public"]["Enums"]["membership_role"];

const DENIED = "42501";

let admin: Client;
let db: pg.Client;

async function addMember(user: TestUser, role: Role, orgId: string) {
  const { error } = await insertMembership(admin, {
    organisation_id: orgId,
    user_id: user.id,
    role,
  });
  expect(error).toBeNull();
}

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
});

afterAll(async () => {
  await db?.end();
});

describe("labour_cost_split agrees with labour.ts", () => {
  it.each(fixture.cases.map((c) => [c.name, c] as const))("%s", async (_name, c) => {
    const { rows } = await db.query<{
      month: string;
      bucket: string;
      siteId: string | null;
      contractId: string | null;
      minutes: number;
      costKobo: string;
    }>(
      `select month::text as month, bucket, site_id::text as "siteId",
         contract_id::text as "contractId", minutes::integer as minutes,
         cost_kobo::text as "costKobo"
       from private.labour_cost_split($1::bigint, $2::date, $3::jsonb)`,
      [c.costKobo, c.fallbackMonth, JSON.stringify(c.lines)],
    );
    expect(rows).toEqual(c.expected);
  });
});

interface Day {
  date: string;
  siteId: string;
  minutes: number;
  contractId?: string;
}

/** Approved days for one worker in one timesheet period, with Work Units where a contract is named. */
async function addDays(
  orgId: string,
  workerId: string,
  period: { start: string; end: string },
  days: Day[],
) {
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    const timesheetId = randomUUID();
    await db.query(
      `insert into public.timesheets (id, organisation_id, worker_id, period_start, period_end)
       values ($1, $2, $3, $4, $5)`,
      [timesheetId, orgId, workerId, period.start, period.end],
    );
    for (const d of days) {
      const lineId = randomUUID();
      await db.query(
        `insert into public.timesheet_lines (
           id, organisation_id, timesheet_id, worker_id, work_date, no_shift_punch_id, site_id,
           worked_minutes, status
         ) values ($1, $2, $3, $4, $5, $6, $7, $8, 'pending')`,
        [lineId, orgId, timesheetId, workerId, d.date, randomUUID(), d.siteId, d.minutes],
      );
      // The posted-period freeze fires even with triggers off and refuses inserting a decided
      // day, so the day goes in pending and is approved after, as a day approved before posting.
      await db.query("update public.timesheet_lines set status = 'approved' where id = $1", [
        lineId,
      ]);
      if (d.contractId) {
        await db.query(
          `insert into public.work_units (
             organisation_id, contract_id, site_id, post_id, shift_id, timesheet_line_id,
             worker_id, kind, work_date, unit, quantity_minutes, ot_minutes, contract_type,
             billable, approved_decision_id
           ) values ($1, $2, $3, $4, $5, $6, $7, 'shift_post', $8, 'shift', $9, 0, 'manned_post',
             true, $10)`,
          [
            orgId,
            d.contractId,
            d.siteId,
            randomUUID(),
            randomUUID(),
            lineId,
            workerId,
            d.date,
            d.minutes,
            randomUUID(),
          ],
        );
      }
    }
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

async function addSite(orgId: string, kind: "client" | "office", name: string): Promise<string> {
  const id = randomUUID();
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    await db.query(
      `insert into public.sites (id, organisation_id, client_id, kind, name)
       values ($1, $2, $3, $4, $5)`,
      [id, orgId, kind === "client" ? randomUUID() : null, kind, name],
    );
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
  return id;
}

const OCT = { start: "2026-09-20", end: "2026-10-19" };
const NOV = { start: "2026-10-20", end: "2026-11-19" };

type Line = Database["public"]["Functions"]["labour_cost_lines"]["Returns"][number];

const read = (client: Client, orgId: string, from = "2026-09-01", to = "2026-10-31") =>
  client.rpc("labour_cost_lines", { p_organisation_id: orgId, p_from: from, p_to: to });

describe("labour_cost_lines", () => {
  let owner: TenantUser;
  let finance: TestUser;
  let runId: string;
  let employerCost: bigint;
  let workerA: string;
  let workerB: string;
  let costA: bigint;
  let siteOne: string;
  let siteTwo: string;
  let office: string;
  const contract = randomUUID();

  beforeAll(async () => {
    owner = await createTenantUser("labour-owner", "Labour Cost Org");
    finance = await createTestUser("labour-fin");
    await addMember(finance, "finance", owner.orgId);
    const run = await releasedRun(admin, owner, finance, { count: 2 });
    runId = run.runId;
    workerA = run.workers[0]!.workerId;
    workerB = run.workers[1]!.workerId;
    const { data, error } = await admin
      .from("payroll_runs")
      .select("employer_cost_kobo::text, status")
      .eq("id", runId)
      .single();
    expect(error).toBeNull();
    expect(data?.status).toBe("released");
    employerCost = BigInt(data?.employer_cost_kobo ?? "0");
    expect(employerCost > 0n).toBe(true);
    const slip = await db.query<{ cost: string }>(
      "select employer_cost_kobo::text as cost from public.payslips where run_id = $1 and worker_id = $2",
      [runId, workerA],
    );
    costA = BigInt(slip.rows[0]!.cost);
    siteOne = await addSite(owner.orgId, "client", "Labour Site One");
    siteTwo = await addSite(owner.orgId, "client", "Labour Site Two");
    office = await addSite(owner.orgId, "office", "Labour Head Office");
    await addDays(owner.orgId, workerA, OCT, [
      { date: "2026-09-25", siteId: siteOne, minutes: 480, contractId: contract },
      { date: "2026-10-05", siteId: siteTwo, minutes: 601 },
      { date: "2026-10-06", siteId: office, minutes: 299 },
    ]);
    await addDays(owner.orgId, workerA, NOV, [
      { date: "2026-10-25", siteId: siteOne, minutes: 480 },
    ]);
  });

  it("shares a released payslip over two sites, an office day and two months, to the kobo", async () => {
    const { data, error } = await read(owner.client, owner.orgId);
    expect(error).toBeNull();
    const rows = (data ?? []) as Line[];
    const a = rows.filter((r) => r.basis === "actual" && r.worker_id === workerA);
    expect(
      a.map((r) => [r.month, r.bucket, r.site_id, r.contract_id, r.approved_minutes, r.run_id]),
    ).toEqual(
      expect.arrayContaining([
        ["2026-09-01", "site", siteOne, contract, 480, runId],
        ["2026-10-01", "site", siteTwo, null, 601, runId],
        ["2026-10-01", "office", null, null, 299, runId],
      ]),
    );
    expect(a).toHaveLength(3);
    expect(a.reduce((s, r) => s + BigInt(r.cost_kobo), 0n)).toBe(costA);
    const b = rows.filter((r) => r.basis === "actual" && r.worker_id === workerB);
    expect(b).toEqual([
      expect.objectContaining({
        bucket: "unallocated",
        site_id: null,
        month: "2026-10-01",
        approved_minutes: 0,
      }),
    ]);
    const actual = rows.filter((r) => r.basis === "actual" && r.run_id === runId);
    expect(actual.reduce((s, r) => s + BigInt(r.cost_kobo), 0n)).toBe(employerCost);
    // Paid days are never estimates; the next period's day is, with no cost and no run.
    const estimates = rows.filter((r) => r.basis === "estimate");
    expect(estimates.filter((r) => r.period_start === OCT.start)).toEqual([]);
    expect(estimates).toEqual([
      expect.objectContaining({
        worker_id: workerA,
        period_start: NOV.start,
        period_end: NOV.end,
        month: "2026-10-01",
        site_id: siteOne,
        approved_minutes: 480,
        cost_kobo: null,
        run_id: null,
      }),
    ]);
  });

  it("pages by line_key without losing or repeating a row", async () => {
    const whole = ((await read(owner.client, owner.orgId)).data ?? []) as Line[];
    const paged: Line[] = [];
    let after: string | undefined;
    for (;;) {
      const { data, error } = await owner.client.rpc("labour_cost_lines", {
        p_organisation_id: owner.orgId,
        p_from: "2026-09-01",
        p_to: "2026-10-31",
        p_limit: 2,
        ...(after ? { p_after: after } : {}),
      });
      expect(error).toBeNull();
      const page = (data ?? []) as Line[];
      if (page.length === 0) break;
      paged.push(...page);
      after = page[page.length - 1]!.line_key;
    }
    expect(paged.map((r) => r.line_key)).toEqual(whole.map((r) => r.line_key));
    expect(new Set(paged.map((r) => r.line_key)).size).toBe(paged.length);
  });

  it("leaves months outside the range out", async () => {
    const { data, error } = await read(owner.client, owner.orgId, "2026-12-01", "2026-12-31");
    expect(error).toBeNull();
    expect(data ?? []).toEqual([]);
  });

  it("lets Finance and HR read it", async () => {
    const hr = await createTestUser("labour-hr");
    await addMember(hr, "hr", owner.orgId);
    for (const user of [finance, hr]) {
      const { data, error } = await read(user.client, owner.orgId);
      expect(error).toBeNull();
      expect(((data ?? []) as Line[]).filter((r) => r.basis === "actual").length).toBe(4);
    }
  });

  it.each(["admin", "ops_manager", "line_manager"] as const)("refuses %s", async (role) => {
    const user = await createTestUser(`labour-${role}`);
    await addMember(user, role, owner.orgId);
    const { data, error } = await read(user.client, owner.orgId);
    expect(data).toBeNull();
    expect(error?.code).toBe(DENIED);
  });

  it("refuses a custom role with Payroll hidden", async () => {
    const areas = [
      "roster",
      "attendance",
      "timesheets",
      "people",
      "team",
      "leave",
      "clients",
      "projects",
      "unbilled",
      "invoices",
      "collections",
      "revenue",
      "settings",
    ];
    const made = await owner.client.rpc("create_custom_role", {
      p_organisation_id: owner.orgId,
      p_name: "Labour books",
      p_packs: ["finance", "hr"],
      p_areas: areas,
    });
    expect(made.error).toBeNull();
    const user = await createTestUser("labour-custom");
    const { data: token, error } = await owner.client.rpc("create_membership_invite", {
      p_organisation_id: owner.orgId,
      p_email: user.email,
      p_role: "custom",
      p_custom_role_id: made.data!,
    });
    expect(error).toBeNull();
    expect(
      (await user.client.rpc("accept_membership_invite", { p_token: token! })).error,
    ).toBeNull();
    const refused = await read(user.client, owner.orgId);
    expect(refused.data).toBeNull();
    // A role hiding an area is refused with the area code, as every area check does.
    expect(refused.error?.code).toBe("MLAR1");
  });

  it("never lets another company read it", async () => {
    const other = await createTenantUser("labour-other", "Labour Other Org");
    const { data, error } = await read(other.client, owner.orgId);
    expect(data).toBeNull();
    expect(error?.code).toBe(DENIED);
    const own = await read(other.client, other.orgId);
    expect(own.error).toBeNull();
    expect(own.data ?? []).toEqual([]);
  });

  it("refuses anonymous callers and more than 12 months", async () => {
    const anon = await read(anonClient(), owner.orgId);
    expect(anon.data).toBeNull();
    expect(anon.error).not.toBeNull();
    const long = await read(owner.client, owner.orgId, "2026-01-31", "2027-01-01");
    expect(long.error?.code).toBe("22023");
    const year = await read(owner.client, owner.orgId, "2026-01-15", "2026-12-31");
    expect(year.error).toBeNull();
  });
});

describe("people who don't clock in (slice 12.9, money review M2)", () => {
  it("keeps their pay in overhead, and never charges a client for days after the switch", async () => {
    const owner = await createTenantUser("labour-off", "Labour Off Org");
    const finance = await createTestUser("labour-off-fin");
    await addMember(finance, "finance", owner.orgId);
    const run = await releasedRun(admin, owner, finance, { count: 4 });
    const [clerk, switched, atClient, on] = run.workers.map((w) => w.workerId) as [
      string,
      string,
      string,
      string,
    ];
    const head = await addSite(owner.orgId, "office", "Off Head Office");
    const clientA = await addSite(owner.orgId, "client", "Off Client A");
    const cost = new Map(
      (
        await db.query<{ w: string; c: string }>(
          "select worker_id as w, employer_cost_kobo::text as c from public.payslips where run_id = $1",
          [run.runId],
        )
      ).rows.map((r) => [r.w, BigInt(r.c)]),
    );
    // 20 to 30 September at client A: seven working days, then off.
    const seven = ["21", "22", "23", "24", "25", "28", "29"].map((d) => ({
      date: `2026-09-${d}`,
      siteId: clientA,
      minutes: 480,
    }));
    await addDays(owner.orgId, switched, OCT, seven);
    await addDays(owner.orgId, on, OCT, seven);
    const before = await read(owner.client, owner.orgId);
    expect(before.error).toBeNull();
    const of = (rows: Line[], id: string) =>
      rows
        .filter((r) => r.worker_id === id && r.basis === "actual")
        .map((r) => [r.month, r.bucket, r.site_id, r.approved_minutes, BigInt(r.cost_kobo)]);
    // As it was: the clerk's pay nowhere, and client A charged the switched person's whole cycle.
    expect(of(before.data as Line[], clerk)).toEqual([
      ["2026-10-01", "unallocated", null, 0, cost.get(clerk)],
    ]);
    expect(of(before.data as Line[], switched)).toEqual([
      ["2026-09-01", "site", clientA, 3360, cost.get(switched)],
    ]);

    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query(
      "alter table public.attendance_settings disable trigger attendance_settings_stamp",
    );
    let version = 0;
    for (const [worker, from] of [
      [clerk, OCT.start],
      [switched, "2026-10-01"],
      [atClient, OCT.start],
    ]) {
      version += 1;
      await db.query(
        `insert into public.attendance_settings
           (organisation_id, version, scope, worker_id, attendance, effective_from, created_by)
         values ($1, $2, 'worker', $3, 'off', $4, $5)`,
        [owner.orgId, version, worker, from, owner.id],
      );
    }
    for (const [worker, site] of [
      [clerk, head],
      [atClient, clientA],
    ]) {
      await db.query(
        `insert into public.worker_assignments (organisation_id, worker_id, site_id, effective_from)
         values ($1, $2, $3, '2025-01-06')`,
        [owner.orgId, worker, site],
      );
    }
    await db.query(
      "alter table public.attendance_settings enable always trigger attendance_settings_stamp",
    );
    await db.query("commit");

    const after = await read(owner.client, owner.orgId);
    expect(after.error).toBeNull();
    const rows = after.data as Line[];
    // 7 working days from 21 to 30 September with 1 to 19 October's 13, less any holiday.
    const { rows: held } = await db.query<{ n: number }>(
      `select count(*)::integer as n from public.public_holidays
       where organisation_id = $1 and removed_at is null
         and holiday_date between '2026-10-01' and '2026-10-19'
         and extract(isodow from holiday_date) < 6`,
      [owner.orgId],
    );
    const october = 13 - held[0]!.n;
    const inOctober = (total: bigint, september: number) =>
      (total * BigInt(october)) / BigInt(october + september);
    const clerkRows = of(rows, clerk);
    expect(clerkRows.map((r) => r.slice(0, 4))).toEqual([
      ["2026-09-01", "office", null, 0],
      ["2026-10-01", "office", null, 0],
    ]);
    expect(clerkRows.reduce((s, r) => s + (r[4] as bigint), 0n)).toBe(cost.get(clerk));
    const switchedRows = of(rows, switched);
    expect(switchedRows.map((r) => r.slice(0, 4))).toEqual([
      ["2026-09-01", "site", clientA, 3360],
      ["2026-10-01", "office", null, 0],
    ]);
    const overhead = switchedRows[1]![4] as bigint;
    const expected = inOctober(cost.get(switched)!, 7);
    expect(overhead === expected || overhead === expected + 1n).toBe(true);
    expect((switchedRows[0]![4] as bigint) + overhead).toBe(cost.get(switched));
    // Mapped to a client's site: the cost stays there.
    expect(of(rows, atClient).map((r) => r.slice(0, 4))).toEqual([
      ["2026-09-01", "site", clientA, 0],
      ["2026-10-01", "site", clientA, 0],
    ]);
    // Someone who clocks in is untouched, to the kobo.
    expect(rows.filter((r) => r.worker_id === on)).toEqual(
      (before.data as Line[]).filter((r) => r.worker_id === on),
    );
    // The open period is estimated from their working days so far, as weight, never as hours.
    const open = await read(owner.client, owner.orgId, "2026-11-01", "2026-11-30");
    expect(open.error).toBeNull();
    const estimate = (open.data as Line[]).filter((r) => r.worker_id === clerk);
    expect(estimate.length).toBeGreaterThan(0);
    for (const r of estimate) {
      expect(r).toMatchObject({ basis: "estimate", bucket: "office", approved_minutes: 0 });
      expect(r.off_minutes).toBeGreaterThan(0);
      expect(r.off_minutes % 480).toBe(0);
    }
  });
});

describe("labour_cost_lines before release", () => {
  it("keeps a submitted, then approved, run's days as estimates", async () => {
    const owner = await createTenantUser("labour-open", "Labour Open Org");
    const finance = await createTestUser("labour-open-fin");
    await addMember(finance, "finance", owner.orgId);
    const run = await seedSubmittedRun(admin, owner, { count: 1 });
    const worker = run.workers[0]!.workerId;
    const site = await addSite(owner.orgId, "client", "Labour Open Site");
    await addDays(owner.orgId, worker, OCT, [{ date: "2026-10-02", siteId: site, minutes: 480 }]);
    const check = async () => {
      const { data, error } = await read(owner.client, owner.orgId);
      expect(error).toBeNull();
      const rows = (data ?? []) as Line[];
      expect(rows.filter((r) => r.basis === "actual")).toEqual([]);
      expect(rows).toEqual([
        expect.objectContaining({
          worker_id: worker,
          basis: "estimate",
          site_id: site,
          approved_minutes: 480,
        }),
      ]);
    };
    await check();
    await approveRun(admin, owner.orgId, run.runId, finance);
    await check();
  });
});

/**
 * 7.7 review L-c (7.0 low): a day a released payslip names as a standing source is paid, so it
 * drops out of the estimate: a correction run naming a day of the next (open) period, and a
 * regular run paying an earlier period's day as arrears. Released runs and their sources are
 * written with the user triggers off and put back exactly as they were, in one transaction (as
 * tests/rls/pay-estimate-sources.test.ts and tests/rls/margins.test.ts do).
 */
describe("labour_cost_lines and days a released payslip names (review L-c)", () => {
  const SEP = { start: "2026-08-20", end: "2026-09-19" };
  const guarded = ["public.payroll_runs", "public.payslips", "public.payslip_sources"];
  const triggers = `select tgrelid::regclass::text as t, tgname, tgenabled
    from pg_trigger where not tgisinternal and tgrelid = any($1::regclass[]) order by 1, 2`;
  const enable: Record<string, string> = {
    A: "enable always",
    O: "enable",
    R: "enable replica",
    D: "disable",
  };

  async function triggersOff(work: () => Promise<void>) {
    await db.query("begin");
    try {
      await db.query("set local session_replication_role = replica");
      const before = (
        await db.query<{ t: string; tgname: string; tgenabled: string }>(triggers, [guarded])
      ).rows;
      for (const t of guarded) await db.query(`alter table ${t} disable trigger user`);
      await work();
      for (const r of before) {
        await db.query(`alter table ${r.t} ${enable[r.tgenabled]} trigger "${r.tgname}"`);
      }
      expect((await db.query(triggers, [guarded])).rows).toEqual(before);
      await db.query("commit");
    } catch (error) {
      await db.query("rollback");
      throw error;
    }
  }

  async function lineOf(orgId: string, workerId: string, date: string): Promise<string> {
    const { rows } = await db.query<{ id: string }>(
      `select id::text from public.timesheet_lines
       where organisation_id = $1 and worker_id = $2 and work_date = $3`,
      [orgId, workerId, date],
    );
    expect(rows).toHaveLength(1);
    return rows[0]!.id;
  }

  async function nameDay(
    orgId: string,
    payslip: { id: string; runId: string; workerId: string },
    lineId: string,
    date: string,
  ) {
    await db.query(
      `insert into public.payslip_sources (organisation_id, payslip_id, run_id, worker_id,
         source_kind, source_id, from_date, to_date, line_positions, stands)
       values ($1, $2, $3, $4, 'timesheet_line', $5, $6, $6, '{1}', true)`,
      [orgId, payslip.id, payslip.runId, payslip.workerId, lineId, date],
    );
  }

  it("drops a day named by a released correction run or paid as arrears by a regular run", async () => {
    const owner = await createTenantUser("labour-named", "Labour Named Org");
    const finance = await createTestUser("labour-named-fin");
    await addMember(finance, "finance", owner.orgId);
    const run = await releasedRun(admin, owner, finance, { count: 2 });
    const [a, b] = run.workers as [(typeof run.workers)[number], (typeof run.workers)[number]];
    const site = await addSite(owner.orgId, "client", "Labour Named Site");
    // Worker A: a day in the next (open) period. Worker B: a day in the period before October's
    // run, which no released run covers.
    await addDays(owner.orgId, a.workerId, NOV, [
      { date: "2026-10-22", siteId: site, minutes: 480 },
    ]);
    await addDays(owner.orgId, b.workerId, SEP, [
      { date: "2026-09-10", siteId: site, minutes: 300 },
    ]);
    const estimates = async () => {
      const { data, error } = await read(owner.client, owner.orgId);
      expect(error).toBeNull();
      return ((data ?? []) as Line[]).filter((r) => r.basis === "estimate");
    };
    expect(
      (await estimates()).map((r) => [r.worker_id, r.period_start, r.approved_minutes]).sort(),
    ).toEqual(
      [
        [a.workerId, NOV.start, 480],
        [b.workerId, SEP.start, 300],
      ].sort(),
    );

    // A released correction run for worker A that names the open day.
    const aLine = await lineOf(owner.orgId, a.workerId, "2026-10-22");
    const correction = randomUUID();
    await triggersOff(async () => {
      await db.query(
        `insert into public.payroll_runs
         select (jsonb_populate_record(null::public.payroll_runs, to_jsonb(r) || jsonb_build_object(
           'id', $2::uuid, 'kind', 'off_cycle', 'off_cycle_reason', 'correction',
           'off_cycle_note', 'Labour cost test correction'))).*
         from public.payroll_runs r where r.id = $1`,
        [run.runId, correction],
      );
      const { rows } = await db.query<{ id: string }>(
        `insert into public.payslips
         select (jsonb_populate_record(null::public.payslips, to_jsonb(p) || jsonb_build_object(
           'id', gen_random_uuid(), 'run_id', $2::uuid))).*
         from public.payslips p where p.run_id = $1 and p.worker_id = $3
         returning id::text`,
        [run.runId, correction, a.workerId],
      );
      expect(rows).toHaveLength(1);
      await nameDay(
        owner.orgId,
        { id: rows[0]!.id, runId: correction, workerId: a.workerId },
        aLine,
        "2026-10-22",
      );
    });
    expect((await estimates()).map((r) => r.worker_id)).toEqual([b.workerId]);

    // October's released regular run pays worker B's September day as arrears.
    const bLine = await lineOf(owner.orgId, b.workerId, "2026-09-10");
    await triggersOff(async () => {
      await nameDay(
        owner.orgId,
        { id: b.payslipId, runId: run.runId, workerId: b.workerId },
        bLine,
        "2026-09-10",
      );
    });
    expect(await estimates()).toEqual([]);

    // The correction's pay is actual cost (worker A has no October days: unallocated), never an
    // estimate as well.
    const { data } = await read(owner.client, owner.orgId);
    const fromCorrection = ((data ?? []) as Line[]).filter((r) => r.run_id === correction);
    expect(fromCorrection.length).toBeGreaterThan(0);
    expect(fromCorrection.every((r) => r.basis === "actual" && r.worker_id === a.workerId)).toBe(
      true,
    );
  });
});
