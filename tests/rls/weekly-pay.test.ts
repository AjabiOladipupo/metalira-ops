/**
 * Slice 3.9 weekly pay: a weekly-paid person is left out of the monthly run and paid by a week's run,
 * with PAYE counted in weeks, a second approver, a bank file, and no day paid twice.
 */

import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runMutation } from "@/server/identity/mutate";
import { createRunSpec, recalculateRunSpec, submitRunSpec } from "@/server/payroll/runs";
import type { Database } from "@/types/db";

import { releaseThroughBankFile } from "./helpers/payout";
import {
  adminClient,
  createTenantUser,
  createTestUser,
  insertMembership,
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

async function post(runId: string) {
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
  await releaseThroughBankFile(admin, owner, runId, finance);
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
  }, 60_000);

  it("can't go back to monthly pay in the year, or be switched off while someone is weekly", async () => {
    expect((await weekly(daily, false, "2026-11-20")).error).not.toBeNull();
    const off = await owner.client.rpc("set_weekly_pay", {
      p_organisation_id: owner.orgId,
      p_enabled: false,
    });
    expect(off.error?.code).toBe("MLWK8");
  });
});
