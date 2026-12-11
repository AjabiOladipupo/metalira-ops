/**
 * Slice 5.1: pay inputs (docs/PHASE_5.md 5.1) against the real database.
 * - payroll_period: the cycle holding a day (20th to 19th, paid on the 25th).
 * - payroll_inputs: owner, hr, finance and the secret key only; admin, ops_manager, a line
 *   manager, an untrusted session and another company get 42501; another company's worker id
 *   gives nothing; anon can't call it and nobody reaches the private definer from outside.
 * - Its jsonb parses with the earnings stage's Zod schema, carries no personal numbers, and runs
 *   through the earnings stage end to end (a joiner on 1 Oct: 13 of 21 rostered days).
 * - Owner decision, 23 Nov 2026: pay_rates reads for owner, hr and finance only (people.test.ts
 *   covers writes).
 *
 * - Slice 5.2: arrears leave out lines already paid on a standing payslip, count the off days
 *   already paid in the week, and count a week running into the cycle only up to the cycle; the
 *   inputs come back in the same order every time.
 *
 * Timesheet lines, shifts and leave are seeded as the database owner with triggers off for the
 * transaction (session_replication_role = replica), as timesheet-approval.test.ts does: the read
 * is under test here, not how those rows are made.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { sumKobo } from "@/lib/money";
import { computeEarnings, POLICY_DEFAULTS } from "@/lib/payroll/earnings";
import { parsePayrollInputs } from "@/lib/payroll/inputs";
import { canonicalJson } from "@/lib/payroll/run";
import type { Database } from "@/types/db";

import { resultsFor, saveResults } from "./helpers/payroll";
import {
  adminClient,
  anonClient,
  createTenantUser,
  createTestUser,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
  insertMembership,
  liveClaims,
} from "./helpers/supabase";

type Role = Database["public"]["Enums"]["membership_role"];

const PERMISSION_DENIED = "42501";
const OCT_START = "2026-09-20";
const TIN = "TIN-55501234";

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
const staff = {} as Record<"hr" | "finance" | "admin" | "ops" | "lineManager", TestUser>;
let joiner: string;
let steady: string;
let otherWorker: string;
let counter = 0;

async function addMember(user: TestUser, role: Role, orgId = owner.orgId) {
  const { error } = await insertMembership(admin, {
    organisation_id: orgId,
    user_id: user.id,
    role,
  });
  expect(error).toBeNull();
}

async function addWorker(orgId: string, startDate: string, extra: Record<string, unknown> = {}) {
  counter += 1;
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: orgId,
      staff_id: `PI-${String(counter).padStart(4, "0")}-${randomUUID().slice(0, 4)}`,
      first_name: "Musa",
      last_name: "Ibrahim",
      employment_type: "permanent",
      start_date: startDate,
      ...extra,
    })
    .select("id")
    .single();
  expect(error).toBeNull();
  const rate = await admin.from("pay_rates").insert({
    organisation_id: orgId,
    worker_id: data!.id,
    pay_type: "monthly",
    basic_kobo: 6_000_000,
    housing_kobo: 3_600_000,
    transport_kobo: 2_400_000,
    other_allowances_kobo: 0,
    effective_from: startDate,
  });
  expect(rate.error).toBeNull();
  return data!.id;
}

/** Seeds rows as the database owner with triggers (and so foreign keys) off. */
async function seedRaw(sql: string, params: unknown[]) {
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    await db.query(sql, params);
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

async function addLine(
  workerId: string,
  workDate: string,
  minutes: { worked: number; ot: number; status?: string; exceptions?: string[] },
) {
  const timesheetId = randomUUID();
  await seedRaw(
    `insert into public.timesheets (id, organisation_id, worker_id, period_start, period_end)
     values ($1, $2, $3, private.timesheet_period_start($4::date, 20),
             private.timesheet_period_end(private.timesheet_period_start($4::date, 20)))
     on conflict (organisation_id, worker_id, period_start) do nothing`,
    [timesheetId, owner.orgId, workerId, workDate],
  );
  const { rows } = await db.query<{ id: string }>(
    `select id from public.timesheets where organisation_id = $1 and worker_id = $2
       and period_start = private.timesheet_period_start($3::date, 20)`,
    [owner.orgId, workerId, workDate],
  );
  await seedRaw(
    `insert into public.timesheet_lines (organisation_id, timesheet_id, worker_id, work_date,
       shift_assignment_id, shift_id, post_id, scheduled_minutes, worked_minutes, ot_minutes,
       status, exceptions)
     values ($1, $2, $3, $4, gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 480, $5, $6,
             $7, $8)`,
    [
      owner.orgId,
      rows[0]!.id,
      workerId,
      workDate,
      minutes.worked,
      minutes.ot,
      minutes.status ?? "approved",
      minutes.exceptions ?? [],
    ],
  );
}

const inputs = (client: Client, orgId = owner.orgId, workerIds?: string[]) =>
  client.rpc("payroll_inputs", {
    p_organisation_id: orgId,
    p_period_start: OCT_START,
    ...(workerIds ? { p_worker_ids: workerIds } : {}),
  });

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("pi-owner", "Pay Inputs Org");
  other = await createTenantUser("pi-other", "Other Pay Inputs Org");
  staff.hr = await createTestUser("pi-hr");
  staff.finance = await createTestUser("pi-finance");
  staff.admin = await createTestUser("pi-admin");
  staff.ops = await createTestUser("pi-ops");
  staff.lineManager = await createTestUser("pi-lm");
  await addMember(staff.hr, "hr");
  await addMember(staff.finance, "finance");
  await addMember(staff.admin, "admin");
  await addMember(staff.ops, "ops_manager");
  await addMember(staff.lineManager, "line_manager");

  joiner = await addWorker(owner.orgId, "2026-10-01", {
    tin: TIN,
    tax_state: "Lagos",
    pfa_name: "Stanbic IBTC Pension",
    annual_rent_declared_kobo: 36_000_000,
  });
  steady = await addWorker(owner.orgId, "2025-01-06");
  otherWorker = await addWorker(other.orgId, "2025-01-06");
  // Left before the cycle: not in it.
  await addWorker(owner.orgId, "2025-01-06", { end_date: "2026-09-01", status: "ended" });

  const holiday = await admin
    .from("public_holidays")
    .insert({ organisation_id: owner.orgId, holiday_date: "2026-10-01", name: "Independence Day" });
  expect(holiday.error).toBeNull();

  // The steady worker: overtime on 1 Oct, a context day before the cycle, a pending day, a
  // no-show, and approved unpaid leave across the 19th and 20th.
  await addLine(steady, "2026-10-01", { worked: 480, ot: 20 });
  await addLine(steady, "2026-09-18", { worked: 480, ot: 0 });
  await addLine(steady, "2026-10-02", { worked: 480, ot: 0, status: "pending" });
  await addLine(steady, "2026-10-07", {
    worked: 0,
    ot: 0,
    status: "rejected",
    exceptions: ["no_show"],
  });
  await addLine(steady, "2026-10-20", { worked: 480, ot: 0 }); // next cycle

  const typeId = randomUUID();
  const requestId = randomUUID();
  await seedRaw(
    `insert into public.leave_types (id, organisation_id, code, name, counting, paid)
     values ($1, $2, 'unpaid', 'Unpaid', 'working_days', false)`,
    [typeId, owner.orgId],
  );
  await seedRaw(
    `insert into public.leave_requests (id, organisation_id, worker_id, leave_type_id, leave_year,
       start_date, end_date, days, status, decided_at)
     values ($1, $2, $3, $4, 2026, '2026-10-15', '2026-10-23', 7, 'approved', now())`,
    [requestId, owner.orgId, steady, typeId],
  );
  await seedRaw(
    `insert into public.leave_request_pay (request_id, organisation_id, pay_percent, pay_below_service)
     values ($1, $2, 0, false)`,
    [requestId, owner.orgId],
  );
});

afterAll(async () => {
  await db?.end();
});

describe("payroll_period", () => {
  it("gives the cycle holding a day: 20 Sep to 19 Oct, paid on 25 Oct", async () => {
    for (const day of ["2026-09-20", "2026-10-05", "2026-10-19"]) {
      const { data, error } = await staff.hr.client.rpc("payroll_period", {
        p_organisation_id: owner.orgId,
        p_date: day,
      });
      expect(error).toBeNull();
      expect(data).toEqual([
        { period_start: "2026-09-20", period_end: "2026-10-19", pay_date: "2026-10-25" },
      ]);
    }
    const refused = await staff.ops.client.rpc("payroll_period", {
      p_organisation_id: owner.orgId,
      p_date: "2026-10-05",
    });
    expect(refused.error?.code).toBe(PERMISSION_DENIED);
  });
});

describe("who reads pay inputs", () => {
  it("lets owner, hr, finance and the secret key read", async () => {
    for (const client of [owner.client, staff.hr.client, staff.finance.client, admin]) {
      const { data, error } = await inputs(client);
      expect(error).toBeNull();
      const ids = parsePayrollInputs(data).workers.map((w) => w.workerId);
      expect(ids.sort()).toEqual([joiner, steady].sort());
    }
  });

  it("refuses admin, ops managers and line managers (42501)", async () => {
    for (const client of [staff.admin.client, staff.ops.client, staff.lineManager.client]) {
      const { data, error } = await inputs(client);
      expect(error?.code).toBe(PERMISSION_DENIED);
      expect(data).toBeNull();
    }
  });

  it("refuses another company, and gives nothing for another company's worker id", async () => {
    expect((await inputs(other.client)).error?.code).toBe(PERMISSION_DENIED);
    const { data, error } = await inputs(owner.client, owner.orgId, [otherWorker]);
    expect(error).toBeNull();
    expect(parsePayrollInputs(data).workers).toEqual([]);
    const theirs = await inputs(other.client, other.orgId, [joiner, otherWorker]);
    expect(parsePayrollInputs(theirs.data).workers.map((w) => w.workerId)).toEqual([otherWorker]);
  });

  it("refuses an untrusted password session", async () => {
    const email = `rls-pi-untrusted-${randomUUID()}@example.test`;
    const password = `${randomUUID()}a1`;
    const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    expect(created.error).toBeNull();
    const client = anonClient();
    expect((await client.auth.signInWithPassword({ email, password })).error).toBeNull();
    await addMember({ id: created.data.user!.id, email, client }, "hr");
    expect((await inputs(client)).error?.code).toBe(PERMISSION_DENIED);
  });

  it("can't be called by anon, and the definer isn't reachable from outside", async () => {
    expect((await inputs(anonClient())).error).not.toBeNull();
    const { rows } = await db.query(
      `select has_function_privilege('anon', 'public.payroll_inputs(uuid, date, uuid[])', 'execute') as anon_public,
              has_function_privilege('anon', 'private.payroll_inputs(uuid, date, uuid[])', 'execute') as anon_private`,
    );
    expect(rows[0]).toMatchObject({ anon_public: false, anon_private: false });
  });

  it("refuses a period that doesn't start on the company's start day", async () => {
    const { error } = await owner.client.rpc("payroll_inputs", {
      p_organisation_id: owner.orgId,
      p_period_start: "2026-09-21",
    });
    expect(error?.code).toBe("22023");
  });
});

describe("what the inputs carry", () => {
  it("parses, carries no personal numbers, and prices a joiner on 1 Oct at 13 of 21 days", async () => {
    const { data, error } = await inputs(staff.finance.client);
    expect(error).toBeNull();
    const text = JSON.stringify(data);
    expect(text).not.toContain(TIN);
    expect(text).not.toMatch(/first_name|last_name|staff_id|bank|account|"nin|bvn|"rsa_pin/i);

    const parsed = parsePayrollInputs(data);
    expect(parsed.period).toEqual({
      start: "2026-09-20",
      end: "2026-10-19",
      payDate: "2026-10-25",
    });
    expect(parsed.holidays).toContain("2026-10-01");
    const j = parsed.workers.find((w) => w.workerId === joiner)!;
    expect(j.statutory).toMatchObject({
      taxState: "Lagos",
      hasTin: true,
      hasRsaPin: false,
      annualRentKobo: 36_000_000n,
    });
    expect(j.payRates[0]!.basic).toBe(6_000_000n);

    const policy = {
      standardShiftMinutes: parsed.organisation.standardShiftMinutes,
      hourlyRateDivisorDays: parsed.organisation.hourlyRateDivisorDays,
      workDaysPerWeek: parsed.organisation.workDaysPerWeek,
      ...POLICY_DEFAULTS,
    };
    const result = computeEarnings(
      {
        period: parsed.period,
        holidays: parsed.holidays,
        defaultWorkDays: parsed.organisation.defaultWorkDays,
        worker: j,
      },
      policy,
    );
    expect(result.days).toMatchObject({ rostered: 21, employedRostered: 13 });
    expect(sumKobo(result.lines.map((l) => l.amountKobo))).toBe(7_428_571n);
  });

  it("returns approved lines with context days, flags no-shows and open days, and approved leave", async () => {
    const { data } = await inputs(staff.hr.client, owner.orgId, [steady]);
    const [w] = parsePayrollInputs(data).workers;
    expect(w!.lines.map((l) => l.workDate)).toEqual(["2026-09-18", "2026-10-01"]);
    expect(w!.lines[1]).toMatchObject({ workedMinutes: 480, otMinutes: 20, hasShift: true });
    expect(w!.noShowDates).toEqual(["2026-10-07"]);
    expect(w!.openLineCount).toBe(1);
    expect(w!.arrears).toEqual([]); // nothing is posted until 5.3
    expect(w!.leave).toEqual([
      expect.objectContaining({
        typeCode: "unpaid",
        startDate: "2026-10-15",
        endDate: "2026-10-23",
        payPercent: 0,
        payBelowService: false,
      }),
    ]);
  });
});

describe("arrears are paid once", () => {
  // Slice 5.2 (decision 10): a timesheet line recorded as a source of a standing payslip never
  // comes back as arrears; the off days already paid in a week are counted from those sources;
  // and a week that runs into the cycle counts only its days before the cycle (money review M1).
  // timesheet_period_posted returns false until 5.3, so each check runs in a transaction that
  // replaces it (days before 20 Sep are "posted") and is rolled back.
  let arrearsOwner: TenantUser;
  let paidWorker: string;
  let paidRate: string;
  const lineIds: Record<string, string> = {};

  async function addLineIn(orgId: string, workerId: string, workDate: string, ot = 0) {
    const sheet = randomUUID();
    await seedRaw(
      `insert into public.timesheets (id, organisation_id, worker_id, period_start, period_end)
       values ($1, $2, $3, private.timesheet_period_start($4::date, 20),
               private.timesheet_period_end(private.timesheet_period_start($4::date, 20)))
       on conflict (organisation_id, worker_id, period_start) do nothing`,
      [sheet, orgId, workerId, workDate],
    );
    const { rows } = await db.query<{ id: string }>(
      `select id from public.timesheets where organisation_id = $1 and worker_id = $2
         and period_start = private.timesheet_period_start($3::date, 20)`,
      [orgId, workerId, workDate],
    );
    const id = randomUUID();
    await seedRaw(
      `insert into public.timesheet_lines (id, organisation_id, timesheet_id, worker_id, work_date,
         shift_assignment_id, shift_id, post_id, scheduled_minutes, worked_minutes, ot_minutes, status)
       values ($1, $2, $3, $4, $5, gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 480, 480,
               $6, 'approved')`,
      [id, orgId, rows[0]!.id, workerId, workDate, ot],
    );
    return id;
  }

  /** payroll_run_inputs as the secret key with days before 20 Sep "posted", rolled back. */
  async function postedInputs(orgId: string, workerIds: string[]) {
    await db.query("begin");
    try {
      await db.query(
        `create or replace function private.timesheet_period_posted(p_organisation_id uuid, p_work_date date)
         returns boolean language sql stable set search_path = '' as $$ select p_work_date < date '2026-09-20' $$`,
      );
      await db.query("select set_config('request.jwt.claims', $1, true)", [
        await liveClaims(db, { role: "service_role" }),
      ]);
      const { rows } = await db.query<{ doc: unknown }>(
        "select private.payroll_run_inputs($1, $2, $3::uuid[], null) as doc",
        [orgId, OCT_START, workerIds],
      );
      return parsePayrollInputs(rows[0]!.doc);
    } finally {
      await db.query("rollback");
    }
  }

  beforeAll(async () => {
    arrearsOwner = await createTenantUser("pi-arrears", "Pay Inputs Arrears Org");
    paidWorker = await addWorker(arrearsOwner.orgId, "2025-01-06");
    const { data: rate } = await admin
      .from("pay_rates")
      .select("id")
      .eq("worker_id", paidWorker)
      .single();
    paidRate = rate!.id;
    // 10 Sep was paid on the September run (its overtime); 11 Sep was approved after posting.
    lineIds.paid = await addLineIn(arrearsOwner.orgId, paidWorker, "2026-09-10", 30);
    lineIds.late = await addLineIn(arrearsOwner.orgId, paidWorker, "2026-09-11", 30);
    const created = await arrearsOwner.client.rpc("create_payroll_run", {
      p_organisation_id: arrearsOwner.orgId,
      p_period_start: "2026-08-20",
    });
    expect(created.error).toBeNull();
    const saved = await saveResults(
      admin,
      arrearsOwner,
      created.data!,
      resultsFor(
        { workerId: paidWorker, payRateId: paidRate, adjustmentId: null },
        {
          period: { start: "2026-08-20", end: "2026-09-19" },
          extra: [
            {
              code: "overtime",
              label: "Overtime, 30 min at ₦750.00 an hour",
              amount: 37_500,
              sources: [
                {
                  kind: "timesheet_line",
                  id: lineIds.paid,
                  from: "2026-09-10",
                  to: "2026-09-10",
                  off_day: false,
                },
              ],
            },
          ],
          anomalies: [],
        },
      ),
    );
    expect(saved.error).toBeNull();
  });

  it("leaves out a line already paid on a standing payslip, and keeps the one approved late", async () => {
    const parsed = await postedInputs(arrearsOwner.orgId, [paidWorker]);
    const ids = parsed.workers[0]!.arrears.map((a) => a.id);
    expect(ids).toContain(lineIds.late);
    expect(ids).not.toContain(lineIds.paid);
  });

  it("pays a week's off day once when the week runs into the cycle (Mon 14 Sep and Sun 20 Sep)", async () => {
    const w = await addWorker(arrearsOwner.orgId, "2025-01-06");
    // Mon 14 to Fri 18 Sep approved after September posted (arrears), Sun 20 Sep in the cycle:
    // six shift days in the ISO week, so one off day, paid by the current cycle's rule on Sunday.
    for (const d of [
      "2026-09-14",
      "2026-09-15",
      "2026-09-16",
      "2026-09-17",
      "2026-09-18",
      "2026-09-20",
    ]) {
      await addLineIn(arrearsOwner.orgId, w, d);
    }
    const parsed = await postedInputs(arrearsOwner.orgId, [w]);
    const worker = parsed.workers[0]!;
    expect(worker.arrears).toHaveLength(5);
    expect(worker.arrears.every((a) => a.weekShiftDays === 5)).toBe(true);
    const result = computeEarnings(
      {
        period: parsed.period,
        holidays: parsed.holidays,
        defaultWorkDays: parsed.organisation.defaultWorkDays,
        worker,
      },
      {
        standardShiftMinutes: parsed.organisation.standardShiftMinutes,
        hourlyRateDivisorDays: parsed.organisation.hourlyRateDivisorDays,
        workDaysPerWeek: parsed.organisation.workDaysPerWeek,
        ...POLICY_DEFAULTS,
      },
    );
    const offDayPay = sumKobo(
      result.lines
        .filter((l) => l.code === "off_day" || l.code === "arrears")
        .map((l) => l.amountKobo),
    );
    expect(offDayPay).toBe(600_000n);
  });

  it("counts the off days other runs already paid in an arrears day's week", async () => {
    const w = await addWorker(arrearsOwner.orgId, "2025-01-06");
    const { data: rate } = await admin.from("pay_rates").select("id").eq("worker_id", w).single();
    // Mon 7 to Sat 12 Sep: Sat 12 was paid as off-day work on a standing payslip; Mon 7 is late.
    const sat = await addLineIn(arrearsOwner.orgId, w, "2026-09-12");
    for (const d of ["2026-09-08", "2026-09-09", "2026-09-10", "2026-09-11"]) {
      await addLineIn(arrearsOwner.orgId, w, d);
    }
    const mon = await addLineIn(arrearsOwner.orgId, w, "2026-09-07");
    const run = await admin
      .from("payroll_runs")
      .select("id")
      .eq("organisation_id", arrearsOwner.orgId)
      .eq("period_start", "2026-08-20")
      .single();
    // Recalculate the September draft with both workers: the second one's off day on Saturday.
    const doc = resultsFor(
      { workerId: paidWorker, payRateId: paidRate, adjustmentId: null },
      {
        period: { start: "2026-08-20", end: "2026-09-19" },
        extra: [
          {
            code: "overtime",
            label: "Overtime",
            amount: 37_500,
            sources: [
              { kind: "timesheet_line", id: lineIds.paid, from: "2026-09-10", to: "2026-09-10" },
            ],
          },
        ],
        anomalies: [],
      },
    );
    const second = resultsFor(
      { workerId: w, payRateId: rate!.id, adjustmentId: null },
      {
        period: { start: "2026-08-20", end: "2026-09-19" },
        extra: [
          {
            code: "off_day",
            label: "Off-day work, 1 day of 8 h",
            amount: 600_000,
            sources: [
              {
                kind: "timesheet_line",
                id: sat,
                from: "2026-09-12",
                to: "2026-09-12",
                off_day: true,
              },
            ],
          },
        ],
        anomalies: [],
      },
    );
    const both = {
      ...doc,
      payslips: [...(doc.payslips as unknown[]), ...(second.payslips as unknown[])],
      totals: Object.fromEntries(
        Object.entries(doc.totals as Record<string, string | number>).map(([k, v]) => [
          k,
          k === "worker_count"
            ? 2
            : String(BigInt(v as string) + BigInt((second.totals as Record<string, string>)[k]!)),
        ]),
      ),
    };
    expect((await saveResults(admin, arrearsOwner, run.data!.id, both)).error).toBeNull();
    const parsed = await postedInputs(arrearsOwner.orgId, [w]);
    const monday = parsed.workers[0]!.arrears.find((a) => a.id === mon)!;
    expect(monday).toMatchObject({ weekShiftDays: 6, weekOffDaysPaid: 1 });
    expect(parsed.workers[0]!.arrears.map((a) => a.id)).not.toContain(sat);
  });

  // Slice HO.2 (money re-check M1 and M2): office days never count as rostered field days.
  // The engine leaves office days out of the off day and the sixth-shift rule, so the read gives
  // `last_rostered` and the arrears week counts without them.
  async function officeOf(orgId: string): Promise<string> {
    const { rows } = await db.query<{ id: string }>(
      "select id::text from public.sites where organisation_id = $1 and kind = 'office' limit 1",
      [orgId],
    );
    return rows[0]!.id;
  }

  async function mapTo(
    orgId: string,
    workerId: string,
    siteId: string,
    from: string,
    to: string | null,
  ) {
    await seedRaw(
      `insert into public.worker_assignments (organisation_id, worker_id, site_id, effective_from, effective_to)
       values ($1, $2, $3, $4::date, $5::date)`,
      [orgId, workerId, siteId, from, to],
    );
  }

  async function assigned(orgId: string, workerId: string, siteId: string, day: string) {
    await seedRaw(
      `insert into public.shift_assignments (organisation_id, shift_id, site_id, shift_date, worker_id,
         starts_at, ends_at, status)
       values ($1, gen_random_uuid(), $2, $3::date, $4, $3::date + time '08:00',
         $3::date + time '17:00', 'assigned')`,
      [orgId, siteId, day, workerId],
    );
  }

  /** The off-day pay (off-day and arrears lines) the engine gives for these inputs. */
  function offDayPay(parsed: Awaited<ReturnType<typeof postedInputs>>): bigint {
    const result = computeEarnings(
      {
        period: parsed.period,
        holidays: parsed.holidays,
        defaultWorkDays: parsed.organisation.defaultWorkDays,
        worker: parsed.workers[0]!,
      },
      {
        standardShiftMinutes: parsed.organisation.standardShiftMinutes,
        hourlyRateDivisorDays: parsed.organisation.hourlyRateDivisorDays,
        workDaysPerWeek: parsed.organisation.workDaysPerWeek,
        ...POLICY_DEFAULTS,
      },
    );
    return sumKobo(
      result.lines
        .filter((l) => l.code === "off_day" || l.code === "arrears")
        .map((l) => l.amountKobo),
    );
  }

  it("gives a mover's last rostered day off office days, the shifts past the period too (M1)", async () => {
    const office = await officeOf(arrearsOwner.orgId);
    const clientId = randomUUID();
    const clientSite = randomUUID();
    await seedRaw(
      "insert into public.clients (id, organisation_id, name) values ($1, $2, 'Mover Client')",
      [clientId, arrearsOwner.orgId],
    );
    await seedRaw(
      "insert into public.sites (id, organisation_id, client_id, name) values ($1, $2, $3, 'Mover Gate')",
      [clientSite, arrearsOwner.orgId, clientId],
    );
    // At the client's site to Sun 4 Oct with a shift on Fri 25 Sep; at the office from Mon 5 Oct
    // with an office shift on Wed 30 Dec, after the period.
    const mover = await addWorker(arrearsOwner.orgId, "2025-01-06");
    await mapTo(arrearsOwner.orgId, mover, clientSite, "2025-01-06", "2026-10-04");
    await mapTo(arrearsOwner.orgId, mover, office, "2026-10-05", null);
    await assigned(arrearsOwner.orgId, mover, clientSite, "2026-09-25");
    await assigned(arrearsOwner.orgId, mover, office, "2026-12-30");
    // Office staff from the start, with only a future office shift: never rostered for payroll.
    const officeOnly = await addWorker(arrearsOwner.orgId, "2025-01-06");
    await mapTo(arrearsOwner.orgId, officeOnly, office, "2025-01-06", null);
    await assigned(arrearsOwner.orgId, officeOnly, office, "2026-12-30");

    const parsed = await postedInputs(arrearsOwner.orgId, [mover, officeOnly]);
    const byId = new Map(parsed.workers.map((w) => [w.workerId, w]));
    expect(byId.get(mover)!.lastRostered).toBe("2026-09-25");
    expect(byId.get(officeOnly)!.lastRostered).toBeNull();
  });

  it("counts a mixed week's field shifts only: no off day for a late Saturday after office days (M2)", async () => {
    const office = await officeOf(arrearsOwner.orgId);
    const week = [
      "2026-09-07",
      "2026-09-08",
      "2026-09-09",
      "2026-09-10",
      "2026-09-11",
      "2026-09-12",
    ];
    // At the office Mon 7 to Wed 9 Sep, in the field Thu 10 to Sat 12 Sep; all approved late.
    const mixed = await addWorker(arrearsOwner.orgId, "2025-01-06");
    await mapTo(arrearsOwner.orgId, mixed, office, "2026-09-07", "2026-09-09");
    for (const d of week) await addLineIn(arrearsOwner.orgId, mixed, d);
    const mixedInputs = await postedInputs(arrearsOwner.orgId, [mixed]);
    const saturday = mixedInputs.workers[0]!.arrears.find((a) => a.workDate === "2026-09-12")!;
    expect(saturday).toMatchObject({ weekShiftDays: 3, weekShiftRank: 3 });
    expect(offDayPay(mixedInputs)).toBe(0n);

    // The same six days all in the field: the sixth is off-day work.
    const field = await addWorker(arrearsOwner.orgId, "2025-01-06");
    for (const d of week) await addLineIn(arrearsOwner.orgId, field, d);
    const fieldInputs = await postedInputs(arrearsOwner.orgId, [field]);
    expect(fieldInputs.workers[0]!.arrears.find((a) => a.workDate === "2026-09-12")).toMatchObject({
      weekShiftDays: 6,
      weekShiftRank: 6,
    });
    expect(offDayPay(fieldInputs)).toBe(600_000n);
  });

  it("never counts an office day another run paid as off-day work against a field week (M2)", async () => {
    const office = await officeOf(arrearsOwner.orgId);
    // At the office on Mon 31 Aug, paid there as off-day work on a standing payslip; in the field
    // Tue 1 to Sun 6 Sep, six shift days approved late: the sixth is still owed as off-day work.
    const w = await addWorker(arrearsOwner.orgId, "2025-01-06");
    await mapTo(arrearsOwner.orgId, w, office, "2026-08-31", "2026-08-31");
    const monday = await addLineIn(arrearsOwner.orgId, w, "2026-08-31");
    for (const d of [
      "2026-09-01",
      "2026-09-02",
      "2026-09-03",
      "2026-09-04",
      "2026-09-05",
      "2026-09-06",
    ]) {
      await addLineIn(arrearsOwner.orgId, w, d);
    }
    await db.query("begin");
    try {
      await db.query("set local session_replication_role = replica");
      await db.query("alter table public.payslip_sources disable trigger payslip_sources_guard");
      await db.query(
        `insert into public.payslip_sources (organisation_id, payslip_id, run_id, worker_id,
           source_kind, source_id, from_date, to_date, off_day, line_positions, stands)
         values ($1, gen_random_uuid(), gen_random_uuid(), $2, 'timesheet_line', $3,
           '2026-08-31', '2026-08-31', true, '{1}', true)`,
        [arrearsOwner.orgId, w, monday],
      );
      await db.query("commit");
    } catch (error) {
      await db.query("rollback");
      throw error;
    } finally {
      await db.query(
        "alter table public.payslip_sources enable always trigger payslip_sources_guard",
      );
    }
    const parsed = await postedInputs(arrearsOwner.orgId, [w]);
    const sunday = parsed.workers[0]!.arrears.find((a) => a.workDate === "2026-09-06")!;
    expect(sunday).toMatchObject({ weekShiftDays: 6, weekOffDaysPaid: 0 });
    expect(offDayPay(parsed)).toBe(600_000n);
  });

  it("gives the same inputs, in the same order, every time (the hash is stable)", async () => {
    const a = await inputs(staff.hr.client);
    const b = await inputs(staff.hr.client);
    expect(JSON.stringify(a.data)).toBe(JSON.stringify(b.data));
    expect(canonicalJson(a.data)).toBe(canonicalJson(b.data));
  });
});

describe("the audit log hides pay from admins (security review H1; stricter in slice 5.8)", () => {
  // Slice 5.8 (phase review, security): admins also see no row of any other payroll or statutory
  // entity and no payroll.* event (tests/rls/payroll-fixup.test.ts checks each one); they keep
  // the rest of the log, such as workers.
  it("shows pay_rates audit rows to the owner only; admins keep the log's non-pay entities", async () => {
    const mine = await owner.client.from("audit_log").select("id").eq("entity", "pay_rates");
    expect((mine.data ?? []).length).toBeGreaterThan(0);
    const adminPay = await staff.admin.client
      .from("audit_log")
      .select("id, before, after")
      .eq("entity", "pay_rates");
    expect(adminPay.error).toBeNull();
    expect(adminPay.data).toEqual([]);
    const adminWorkers = await staff.admin.client
      .from("audit_log")
      .select("id")
      .eq("entity", "workers");
    expect((adminWorkers.data ?? []).length).toBeGreaterThan(0);
    // hr and finance never read the audit log (unchanged).
    for (const client of [staff.hr.client, staff.finance.client, staff.ops.client]) {
      const { data } = await client.from("audit_log").select("id").limit(5);
      expect(data).toEqual([]);
    }
  });
});

describe("pay rates: owner, hr and finance only (owner decision, 23 Nov 2026)", () => {
  it("shows pay rates to owner, hr and finance, and to nobody else", async () => {
    for (const client of [owner.client, staff.hr.client, staff.finance.client]) {
      const { data } = await client.from("pay_rates").select("id").eq("worker_id", joiner);
      expect(data).toHaveLength(1);
    }
    for (const client of [
      staff.admin.client,
      staff.ops.client,
      staff.lineManager.client,
      other.client,
    ]) {
      const { data } = await client.from("pay_rates").select("id").eq("worker_id", joiner);
      expect(data).toEqual([]);
    }
  });
});
