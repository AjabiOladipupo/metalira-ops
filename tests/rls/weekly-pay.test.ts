/**
 * Slice 3.9 weekly pay: a weekly-paid person is left out of the monthly run and paid by a week's run,
 * with PAYE counted in weeks, a second approver, a bank file, and no day paid twice.
 */

import { createHash, randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runMutation } from "@/server/identity/mutate";
import { createRunSpec, recalculateRunSpec, submitRunSpec } from "@/server/payroll/runs";
import { weeklyRunSpec } from "@/server/payroll/weekly";
import type { Database } from "@/types/db";

import { releaseThroughBankFile } from "./helpers/payout";
import {
  adminClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  insertMembershipAsOwner,
  loadLocalEnv,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

type Role = Database["public"]["Enums"]["membership_role"];

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let hr: TestUser;
let finance: TestUser;
let daily: string;
let salaried: string;

const ctxOf = (user: TestUser, role: Role) => ({
  supabase: user.client,
  userId: user.id,
  organisationId: owner.orgId,
  role,
});

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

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

/** An approved timesheet day for the worker, with a shift. */
async function addLine(orgId: string, workerId: string, workDate: string) {
  await seedRaw(
    `insert into public.timesheets (organisation_id, worker_id, period_start, period_end)
     values ($1, $2, private.timesheet_period_start($3::date, 20),
             private.timesheet_period_end(private.timesheet_period_start($3::date, 20)))
     on conflict (organisation_id, worker_id, period_start) do nothing`,
    [orgId, workerId, workDate],
  );
  const id = randomUUID();
  await seedRaw(
    `insert into public.timesheet_lines (id, organisation_id, timesheet_id, worker_id, work_date,
       shift_assignment_id, shift_id, post_id, scheduled_minutes, worked_minutes, ot_minutes,
       status, exceptions)
     select $1, $2, t.id, $3, $4, gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 480,
            480, 60, 'approved', '{}'
     from public.timesheets t
     where t.organisation_id = $2 and t.worker_id = $3
       and t.period_start = private.timesheet_period_start($4::date, 20)`,
    [id, orgId, workerId, workDate],
  );
  return id;
}

async function addWorker(first: string, rate: Record<string, unknown>) {
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: owner.orgId,
      staff_id: `WK-${randomUUID().slice(0, 6)}`,
      first_name: first,
      last_name: "Payee",
      employment_type: "permanent",
      start_date: "2026-11-20",
      tax_state: "Lagos",
    } as never)
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  const added = await admin.from("pay_rates").insert({
    organisation_id: owner.orgId,
    worker_id: data.id,
    effective_from: "2026-11-20",
    ...rate,
  } as never);
  expect(added.error).toBeNull();
  return data.id;
}

const slipOf = async (runId: string, workerId: string) => {
  const { data } = await admin
    .from("payslips")
    .select("*")
    .eq("run_id", runId)
    .eq("worker_id", workerId)
    .maybeSingle();
  return data;
};

const weekly = (workerId: string, on = true, from = "2026-11-20") =>
  hr.client.rpc("set_worker_weekly_pay", {
    p_organisation_id: owner.orgId,
    p_worker_id: workerId,
    p_weekly: on,
    p_effective_from: from,
  });

const week = (start: string, pay: string) =>
  hr.client.rpc("create_weekly_run", {
    p_organisation_id: owner.orgId,
    p_week_start: start,
    p_pay_date: pay,
  });

const recalc = (runId: string) => runMutation(ctxOf(hr, "hr"), recalculateRunSpec, { runId });

async function post(runId: string, release = true) {
  await recalc(runId);
  const { data } = await admin
    .from("payroll_anomalies")
    .select("id, code, severity")
    .eq("run_id", runId);
  expect(data!.filter((a) => a.severity === "blocking")).toEqual([]);
  if (data!.length > 0) {
    const ack = await hr.client.rpc("acknowledge_payroll_anomalies", {
      p_organisation_id: owner.orgId,
      p_run_id: runId,
      p_anomaly_ids: data!.map((a) => a.id),
    });
    expect(ack.error).toBeNull();
  }
  await runMutation(ctxOf(hr, "hr"), submitRunSpec, { runId });
  const clock = await admin.rpc("payroll_clock");
  const run = await admin.from("payroll_runs").select("inputs_sha256").eq("id", runId).single();
  const check = await admin.rpc("record_payroll_approval_check", {
    p_organisation_id: owner.orgId,
    p_run_id: runId,
    p_actor: finance.id,
    p_inputs_sha256: run.data!.inputs_sha256!,
    p_read_started_at: clock.data!,
  });
  expect(check.error).toBeNull();
  const approved = await finance.client.rpc("approve_payroll_run", {
    p_organisation_id: owner.orgId,
    p_run_id: runId,
  });
  expect(approved.error).toBeNull();
  // Approved is enough to post a period; only the weekly runs go on to the bank file here.
  if (release) await releaseThroughBankFile(admin, owner, runId, finance);
}

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("wk-owner", "Weekly Pay Org");
  hr = await createTestUser("wk-hr", "Halima Bello");
  finance = await createTestUser("wk-finance", "Femi Finance");
  for (const [user, role] of [
    [hr, "hr"],
    [finance, "finance"],
  ] as const) {
    const { error } = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: user.id,
      role,
    });
    expect(error).toBeNull();
  }
  await db.query(
    "update public.memberships set payroll_approver_confirmed_at = now() where organisation_id = $1 and role = 'finance'",
    [owner.orgId],
  );
  daily = await addWorker("Dayo", { pay_type: "daily", daily_rate_kobo: 6_000_000 });
  salaried = await addWorker("Sade", {
    pay_type: "monthly",
    basic_kobo: 6_000_000,
    housing_kobo: 3_600_000,
    transport_kobo: 2_400_000,
    other_allowances_kobo: 0,
  });
  // Pension applies from three employees.
  await addWorker("Tobi", {
    pay_type: "monthly",
    basic_kobo: 6_000_000,
    housing_kobo: 0,
    transport_kobo: 0,
    other_allowances_kobo: 0,
  });
  for (const d of ["07", "08", "09", "10", "11", "14", "15", "16", "17", "18"]) {
    await addLine(owner.orgId, daily, `2026-12-${d}`);
  }
});

afterAll(async () => {
  await db?.end();
});

describe("weekly pay", () => {
  let first: string;

  it("is off until the company switches it on", async () => {
    expect((await weekly(daily)).error?.code).toBe("MLWK1");
    expect((await week("2026-12-07", "2026-12-15")).error?.code).toBe("MLWK1");
    const hrOn = await hr.client.rpc("set_weekly_pay", {
      p_organisation_id: owner.orgId,
      p_enabled: true,
    });
    expect(hrOn.error?.code).toBe("42501");
    const on = await owner.client.rpc("set_weekly_pay", {
      p_organisation_id: owner.orgId,
      p_enabled: true,
    });
    expect(on.error).toBeNull();
  });

  it("takes only daily or hourly pay, and leaves them out of the month", async () => {
    expect((await weekly(salaried)).error?.code).toBe("MLWK2");
    expect((await weekly(daily)).error).toBeNull();
    const month = await runMutation(ctxOf(hr, "hr"), createRunSpec, {
      periodStart: "2026-11-20",
    });
    expect(await slipOf(month.runId, daily)).toBeNull();
    expect(await slipOf(month.runId, salaried)).not.toBeNull();
    // Named as left out, with no days counted as waiting to be paid outside.
    const { data: left } = await hr.client.rpc("payroll_left_out", {
      p_organisation_id: owner.orgId,
      p_period_start: "2026-11-20",
      p_run_id: month.runId,
    });
    expect(left).toMatchObject([{ reason: "Paid by the week", approved_days: 0 }]);
  });

  it("pays a week's approved days, with PAYE on the week x 52", async () => {
    const created = await week("2026-12-07", "2026-12-15");
    expect(created.error).toBeNull();
    first = created.data!;
    expect((await week("2026-12-07", "2026-12-15")).error?.code).toBe("MLWK6");
    await post(first);
    const slip = (await slipOf(first, daily))!;
    // Five days at ₦60,000, and each day's hour of overtime.
    expect(slip.gross_kobo).toBeGreaterThanOrEqual(30_000_000);
    expect(slip.pension_employee_kobo).toBeGreaterThan(0);
    expect(slip.paye_kobo).toBeGreaterThan(0);
    console.log("week 1", slip.gross_kobo, slip.paye_kobo, slip.pension_employee_kobo);
    const trace = JSON.stringify(slip.trace);
    expect(trace).toContain("× 52");
    const { data: owed } = await admin
      .from("statutory_remittances")
      .select("kind, due_date, amount_kobo")
      .eq("run_id", first);
    expect(owed!.map((r) => r.kind)).toEqual(expect.arrayContaining(["paye", "pension"]));
    console.log(owed);
  }, 60_000);

  it("counts the second week cumulatively and pays no day twice", async () => {
    const created = await week("2026-12-14", "2026-12-22");
    expect(created.error).toBeNull();
    await post(created.data!);
    const a = (await slipOf(first, daily))!;
    const b = (await slipOf(created.data!, daily))!;
    expect(b.gross_kobo).toBe(a.gross_kobo);
    // The same pay two weeks running: the same PAYE, to the rounding kobo.
    expect(Math.abs(b.paye_kobo - a.paye_kobo)).toBeLessThanOrEqual(1);
    // A day approved late: the week run again pays that day and no other.
    await addLine(owner.orgId, daily, "2026-12-19");
    const again = await week("2026-12-14", "2026-12-22");
    expect(again.error).toBeNull();
    await recalc(again.data!);
    const late = (await slipOf(again.data!, daily))!;
    expect(late.gross_kobo).toBeGreaterThan(0);
    expect(late.gross_kobo).toBeLessThan(a.gross_kobo / 2);
    await post(again.data!);
  }, 60_000);

  const switchCompany = (client: Client, on: boolean, org = owner.orgId) =>
    client.rpc("set_weekly_pay", { p_organisation_id: org, p_enabled: on });

  it("lets only an owner or super admin switch it, never one's own pay or another company", async () => {
    const boss = await createTestUser("wk-super", "Sola Super");
    await insertMembershipAsOwner(owner.orgId, boss.id, "super_admin");
    expect((await switchCompany(boss.client, true)).error).toBeNull();
    const other = await createTenantUser("wk-other", "Another Org");
    expect((await switchCompany(other.client, true)).error?.code).toBe("42501");
    const cross = await other.client.rpc("set_worker_weekly_pay", {
      p_organisation_id: owner.orgId,
      p_worker_id: daily,
      p_weekly: false,
      p_effective_from: "2026-12-20",
    });
    expect(cross.error?.code).toBe("42501");
    // HR's own employee record: nobody sets how they are paid themselves.
    const own = await addWorker("Halima", { pay_type: "daily", daily_rate_kobo: 1_000_000 });
    const link = (id: string | null) =>
      db.query(
        "update public.memberships set worker_id = $3 where organisation_id = $1 and user_id = $2",
        [owner.orgId, hr.id, id],
      );
    await db.query("set session_replication_role = replica");
    await link(own);
    await db.query("set session_replication_role = origin");
    expect((await weekly(own)).error?.code).toBe("MLPOW");
    await db.query("set session_replication_role = replica");
    await link(null);
    await db.query("set session_replication_role = origin");
  });

  it("never loses an approved day: unpaid weekly days are shown, then owed on the monthly run", async () => {
    await addLine(owner.orgId, daily, "2026-12-21");
    // Approved after its week was run, then they move to monthly pay.
    await addLine(owner.orgId, daily, "2026-11-23");
    const { data: seen } = await hr.client.rpc("weekly_attention", {
      p_organisation_id: owner.orgId,
    });
    // Only weeks before this one are listed: the week of 21 December has been one since the 28th.
    expect(seen).toMatchObject({
      unpaid: [
        { week_start: "2026-11-23", days: 1 },
        { week_start: "2026-12-21", days: 1 },
      ],
    });
    const { data: month } = await admin
      .from("payroll_runs")
      .select("id")
      .eq("organisation_id", owner.orgId)
      .eq("kind", "regular")
      .single();
    await post(month!.id, false);
    // The weekly payslips end before 20 December, so monthly pay can restart there.
    expect((await weekly(daily, false, "2026-12-20")).error).toBeNull();
    expect((await switchCompany(owner.client, false)).error?.code).toBe("MLWK8");
    const next = await runMutation(ctxOf(hr, "hr"), createRunSpec, { periodStart: "2026-12-20" });
    await recalc(next.runId);
    const slip = (await slipOf(next.runId, daily))!;
    const { rows } = await db.query<{ work_date: string }>(
      `select to_char(l.work_date, 'YYYY-MM-DD') as work_date
       from public.payslip_sources s join public.timesheet_lines l on l.id = s.source_id
       where s.payslip_id = $1 order by 1`,
      [slip.id],
    );
    // The late weekly day as arrears, with the monthly day; nothing a week already paid.
    expect(rows.map((r) => r.work_date)).toEqual(["2026-11-23", "2026-12-21"]);
  }, 60_000);

  it("refuses an opening balance in that tax year, and fails only that person on a run", async () => {
    const musa = await addWorker("Musa", { pay_type: "daily", daily_rate_kobo: 5_000_000 });
    const opening = (year: number, worker = musa) =>
      seedRaw(
        `insert into public.payroll_opening_balances
           (organisation_id, worker_id, tax_year, as_of_month, ytd_gross_kobo, ytd_chargeable_kobo,
            ytd_paye_kobo, ytd_pension_kobo, reason, created_by)
         values ($1, $2, $3, make_date($3::integer, 1, 1), 100, 100, 0, 0, 'test', $4) returning id`,
        [owner.orgId, worker, year, hr.id],
      );
    const other = await addWorker("Obi", { pay_type: "daily", daily_rate_kobo: 5_000_000 });
    await opening(2027, other);
    expect((await weekly(other, true, "2026-12-20")).error?.code).toBe("MLWKB");
    // Marked first, balance recorded after: the week's run is made and only Musa fails.
    expect((await weekly(musa, true, "2026-12-20")).error).toBeNull();
    await opening(2026);
    await addLine(owner.orgId, musa, "2026-12-21");
    const ife = await addWorker("Ife", { pay_type: "daily", daily_rate_kobo: 5_000_000 });
    expect((await weekly(ife, true, "2026-12-20")).error).toBeNull();
    await addLine(owner.orgId, ife, "2026-12-21");
    const made = await week("2026-12-21", "2026-12-24");
    expect(made.error).toBeNull();
    await recalc(made.data!);
    expect(await slipOf(made.data!, musa)).toBeNull();
    expect(await slipOf(made.data!, ife)).not.toBeNull();
    const { data: problems } = await admin
      .from("payroll_anomalies")
      .select("code, worker_id, severity")
      .eq("run_id", made.data!)
      .eq("worker_id", musa);
    // Left off with a named warning, so nobody else's pay waits on it.
    expect(problems?.filter((p) => p.severity === "blocking")).toEqual([]);
    expect(problems?.map((p) => p.code)).toContain("weekly_left_off");
    // A switch back is refused while the open week covers the date.
    expect((await weekly(musa, false, "2026-12-20")).error?.code).toBe("MLWKC");
    const gone = await hr.client.rpc("discard_off_cycle_run", {
      p_organisation_id: owner.orgId,
      p_run_id: made.data!,
      p_reason: "test",
    });
    expect(gone.error).toBeNull();
    expect((await weekly(musa, false, "2026-12-20")).error).toBeNull();
  }, 60_000);

  it("pays a late monthly day as arrears on a week, and warns about a weekly leaver", async () => {
    const ada = await addWorker("Ada", { pay_type: "daily", daily_rate_kobo: 1_000_000 });
    expect((await weekly(ada, true, "2026-12-20")).error).toBeNull();
    expect((await switchCompany(owner.client, false)).error?.code).toBe("MLWK8");
    // Worked while monthly, in the period already approved, and approved late.
    // (Replica mode can't skip the posted-period guard, so the guard is off for this insert.)
    await db.query("alter table public.timesheet_lines disable trigger user");
    await addLine(owner.orgId, ada, "2026-11-25").finally(() =>
      db.query("alter table public.timesheet_lines enable trigger user"),
    );
    await addLine(owner.orgId, ada, "2026-12-22");
    const made = await week("2026-12-21", "2026-12-24");
    expect(made.error).toBeNull();
    await recalc(made.data!);
    const slip = (await slipOf(made.data!, ada))!;
    const { rows } = await db.query<{ work_date: string }>(
      `select to_char(l.work_date, 'YYYY-MM-DD') as work_date
       from public.payslip_sources s join public.timesheet_lines l on l.id = s.source_id
       where s.payslip_id = $1 order by 1`,
      [slip.id],
    );
    expect(rows.map((r) => r.work_date)).toEqual(["2026-11-25", "2026-12-22"]);
    await db.query("update public.workers set end_date = current_date where id = $1", [ada]);
    const { data } = await hr.client.rpc("weekly_attention", { p_organisation_id: owner.orgId });
    expect(data).toMatchObject({ leavers: ["Ada Payee"] });
    const gone = await hr.client.rpc("discard_off_cycle_run", {
      p_organisation_id: owner.orgId,
      p_run_id: made.data!,
      p_reason: "test",
    });
    expect(gone.error).toBeNull();
  }, 60_000);

  it("won't move someone to weekly pay past an approved claim, and warns of a later one", async () => {
    const uche = await addWorker("Uche", { pay_type: "daily", daily_rate_kobo: 1_000_000 });
    const claim = async (worker: string) => {
      const receipt = randomUUID();
      await seedRaw(
        `insert into public.expense_receipts
           (id, organisation_id, worker_id, storage_path, mime_type, size_bytes, sha256, uploaded_by)
         values ($1, $2, $3, $5, 'image/jpeg', 10, $6, $4) returning id`,
        [receipt, owner.orgId, worker, hr.id, `${owner.orgId}/${receipt}.jpg`, sha256(receipt)],
      );
      const id = randomUUID();
      await seedRaw(
        `insert into public.expense_claims
           (organisation_id, worker_id, category, amount_kobo, spent_on, note, receipt_id,
            needs_finance, submitted_by, id)
         values ($1, $2, 'transport', 1000, '2026-12-01', 'Bus fare', $3, false, $4, $5) returning id`,
        [owner.orgId, worker, receipt, hr.id, id],
      );
      await seedRaw(
        `insert into public.expense_claim_decisions
           (organisation_id, claim_id, worker_id, seq, step, decision, decided_by, business_confirmed)
         values ($1, $2, $3, 1, 'manager', 'approved', $4, true) returning id`,
        [owner.orgId, id, worker, owner.id],
      );
    };
    await claim(uche);
    expect((await weekly(uche, true, "2026-12-20")).error?.code).toBe("MLWKA");
    const { rows } = await db.query<{ id: string }>(
      "select id from public.workers where organisation_id = $1 and first_name = 'Ada'",
      [owner.orgId],
    );
    await claim(rows[0]!.id);
    const { data } = await hr.client.rpc("weekly_attention", { p_organisation_id: owner.orgId });
    expect(data).toMatchObject({ claims: ["Ada Payee"] });
  });

  it("pays the others when one has only unpaid leave, and leaves a refused one off by name", async () => {
    const uju = await addWorker("Uju", { pay_type: "daily", daily_rate_kobo: 1_000_000 });
    const kemi = await addWorker("Kemi", { pay_type: "daily", daily_rate_kobo: 1_000_000 });
    const femi = await addWorker("Femi", { pay_type: "daily", daily_rate_kobo: 1_000_000 });
    for (const id of [uju, kemi, femi]) {
      expect((await weekly(id, true, "2026-12-20")).error).toBeNull();
    }
    await addLine(owner.orgId, kemi, "2026-12-23");
    await addLine(owner.orgId, femi, "2026-12-23");
    await seedRaw(
      `insert into public.payroll_opening_balances
         (organisation_id, worker_id, tax_year, as_of_month, ytd_gross_kobo, ytd_chargeable_kobo,
          ytd_paye_kobo, ytd_pension_kobo, reason, created_by)
       values ($1, $2, 2026, '2026-01-01', 100, 100, 0, 0, 'test', $3)`,
      [owner.orgId, femi, hr.id],
    );
    // Uju's week holds unpaid leave and nothing else.
    const type = await admin
      .from("leave_types")
      .insert({
        organisation_id: owner.orgId,
        name: "Unpaid",
        code: "unpaid_wk",
        paid: false,
      } as never)
      .select("id")
      .single();
    expect(type.error).toBeNull();
    await seedRaw(
      `insert into public.leave_requests
         (organisation_id, worker_id, leave_type_id, leave_year, start_date, end_date, days,
          status, created_by)
       values ($1, $2, $3, 2026, '2026-12-22', '2026-12-22', 1, 'approved', $4)`,
      [owner.orgId, uju, type.data!.id, hr.id],
    );
    await seedRaw(
      `insert into public.leave_request_pay
         (request_id, organisation_id, pay_percent, pay_below_service)
       select id, organisation_id, 0, false from public.leave_requests where worker_id = $1`,
      [uju],
    );
    const made = await week("2026-12-21", "2026-12-24");
    expect(made.error).toBeNull();
    await recalc(made.data!);
    expect(await slipOf(made.data!, kemi)).not.toBeNull();
    expect(await slipOf(made.data!, uju)).toBeNull();
    expect(await slipOf(made.data!, femi)).toBeNull();
    const { data: problems } = await admin
      .from("payroll_anomalies")
      .select("code, worker_id, severity, detail")
      .eq("run_id", made.data!)
      .in("worker_id", [uju, femi]);
    expect(problems?.filter((p) => p.severity === "blocking")).toEqual([]);
    expect(problems?.filter((p) => p.code === "weekly_left_off")).toMatchObject([
      { worker_id: femi, detail: { reason: expect.stringContaining("weekly PAYE") } },
    ]);
    await post(made.data!);
    // An item added by hand is dated to the week's end and pays no day: it covers nothing.
    await db.query("alter table public.payslip_sources disable trigger payslip_sources_guard");
    await seedRaw(
      `insert into public.payslip_sources
         (organisation_id, payslip_id, run_id, worker_id, source_kind, source_id, from_date,
          to_date, line_positions)
       values ($1, gen_random_uuid(), $2, $3, 'adjustment', gen_random_uuid(), '2026-12-21',
               '2026-12-27', '{1}')`,
      [owner.orgId, made.data!, uju],
    ).finally(() =>
      db.query("alter table public.payslip_sources enable always trigger payslip_sources_guard"),
    );
    expect((await weekly(uju, false, "2026-12-20")).error?.code).not.toBe("MLWKC");
  }, 60_000);

  it("leaves a company with weekly pay off untouched", async () => {
    const plain = await createTenantUser("wk-plain", "Plain Org");
    const added = await admin.from("workers").insert({
      organisation_id: plain.orgId,
      staff_id: "PL-1",
      first_name: "Pat",
      last_name: "Plain",
      employment_type: "permanent",
      start_date: "2026-11-20",
    } as never);
    expect(added.error).toBeNull();
    const run = await plain.client.rpc("create_payroll_run", {
      p_organisation_id: plain.orgId,
      p_period_start: "2026-11-20",
    });
    expect(run.error?.message).toBeUndefined();
    const inputs = async () => {
      const { data, error } = await plain.client.rpc("payroll_run_inputs", {
        p_organisation_id: plain.orgId,
        p_period_start: "2026-11-20",
        p_run_id: run.data!,
      });
      expect(error?.message).toBeUndefined();
      return data;
    };
    const before = await inputs();
    expect((await switchCompany(plain.client, true, plain.orgId)).error).toBeNull();
    expect(await inputs()).toEqual(before);
    const { data } = await plain.client.rpc("weekly_attention", {
      p_organisation_id: plain.orgId,
    });
    expect(data).toEqual({ unpaid: [], leavers: [], claims: [] });
  });

  it("refuses a week that doesn't start on a Monday, and says why", async () => {
    await expect(
      runMutation(ctxOf(hr, "hr"), weeklyRunSpec, {
        weekStart: "2026-12-08",
        payDate: "2026-12-15",
      }),
    ).rejects.toThrow(/Monday/);
  });
});
