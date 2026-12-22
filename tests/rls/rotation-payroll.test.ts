/**
 * Slice L2.19 (owner decision 13; confirm with an adviser): a rotation worker's unapproved days
 * off through the real database and the server engine.
 *
 * Day classification (`payroll_rotation_days`, review M1, M2, L1): a rostered client day counts
 * when every line the worker has that day is approved with no minutes (a no-show, or a day approved
 * at 0). A day with any line approved with minutes is worked, whatever the line (a second client
 * shift, a no-shift clock-in, an office shift). A pending, disputed or rejected line keeps the day
 * open (never deducted). A version closed by `effective_to` clips the days.
 *
 * Tunde Bakare is on "5 on, 2 off" with no end; Kemi Lawal's rotation ended on Sun 4 Oct. Both on
 * ₦120,000 a month, in the October 2026 cycle (20 Sep to 19 Oct):
 * - Tunde: Mon 28 Sep and Wed 7 Oct approved at 0 (deducted); Tue 29 Sep rejected, Wed 30 Sep
 *   pending, Thu 1 Oct disputed (open); Sun 4 Oct a second client line with minutes, Mon 5 Oct a
 *   no-shift clock-in, Tue 6 Oct an office shift (worked); Thu 8 Oct worked.
 * - Kemi: Thu 1 Oct approved at 0 (deducted); Wed 7 Oct approved at 0 but after her rotation.
 *
 * Deducted once (review H1): each deducted day is a `rotation_day` source on the payslip; once the
 * run posts, the days stay out of later reads and leave is never approved over them (MLTA5), paid or
 * unpaid, so the day is settled with an adjustment. Leave on another day is approved as usual.
 * The next read names the deducted days and the leave still waiting over them (review L-a, L-b).
 * Once the run is reversed its sources are freed and the leave is approved (review L-e).
 *
 * The contract clause (employment lawyer, 4 Dec 2026): without "Rotation deduction clause
 * confirmed" in force on the cycle's first day nothing is deducted and the run warns for each day;
 * HR confirms it (dated, audited) and the recalculated run deducts. A rotation set or stopped, or
 * the clause changed, after approval read the run is refused (MLPRF, review L-e).
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runMutation } from "@/server/identity/mutate";
import { approveRunSpec, createRunSpec, recalculateRunSpec } from "@/server/payroll/runs";
import type { Database } from "@/types/db";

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

const OCT_START = "2026-09-20";
const OCT_END = "2026-10-19";

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let hr: TestUser;
let finance: TestUser;
let finance2: TestUser;
let pattern: string;
let clientSite: string;
let office: string;
let tunde: string;
let kemi: string;
let tundeRotation: string;
let kemiRotation: string;
let octRun: string;
let unpaidType: string;
let paidType: string;
let shiftCount = 0;
let refusedLeave: string;

const ctxOf = (user: TestUser, role: Role) => ({
  supabase: user.client,
  userId: user.id,
  organisationId: owner.orgId,
  role,
});

async function asOwnerWithTriggersOff(sql: string, params: unknown[]) {
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    const out = await db.query(sql, params);
    await db.query("commit");
    return out;
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

async function addWorker(first: string, last: string): Promise<string> {
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: owner.orgId,
      staff_id: `RP-${randomUUID().slice(0, 6)}`,
      first_name: first,
      last_name: last,
      employment_type: "permanent",
      start_date: "2025-01-06",
      tax_state: "Lagos",
    })
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  const rate = await admin.from("pay_rates").insert({
    organisation_id: owner.orgId,
    worker_id: data.id,
    pay_type: "monthly",
    basic_kobo: 6_000_000,
    housing_kobo: 3_600_000,
    transport_kobo: 2_400_000,
    other_allowances_kobo: 0,
    effective_from: "2025-01-06",
  });
  if (rate.error) throw new Error(rate.error.message);
  await asOwnerWithTriggersOff(
    `insert into public.timesheets (organisation_id, worker_id, period_start, period_end)
     values ($1, $2, $3::date, $4::date)`,
    [owner.orgId, data.id, OCT_START, OCT_END],
  );
  return data.id;
}

/** A rotation version backdated as the database owner (members start them from tomorrow). */
async function addRotation(workerId: string, pattern: string, to: string | null): Promise<string> {
  const id = randomUUID();
  await asOwnerWithTriggersOff(
    `insert into public.worker_rotations (id, organisation_id, worker_id, pattern_id, post_id,
       anchor_date, effective_from, effective_to)
     values ($1, $2, $3, $4, gen_random_uuid(), date '2026-09-20', date '2026-09-01', $5::date)`,
    [id, owner.orgId, workerId, pattern, to],
  );
  return id;
}

/** A later version, from a date, as the database owner (a rotation set since approval read). */
async function addRotationFrom(workerId: string, from: string): Promise<void> {
  await asOwnerWithTriggersOff(
    `insert into public.worker_rotations (id, organisation_id, worker_id, pattern_id, post_id,
       anchor_date, effective_from, effective_to, created_at, updated_at)
     values (gen_random_uuid(), $1, $2, $3, gen_random_uuid(), $4::date, $4::date, null,
             clock_timestamp(), clock_timestamp())`,
    [owner.orgId, workerId, pattern, from],
  );
}

/** One timesheet line: at a client shift, an office shift, or a clock-in with no shift. */
async function addLine(
  workerId: string,
  workDate: string,
  at: "client" | "office" | "none",
  status: string,
  minutes: number,
): Promise<void> {
  const { rows } = await db.query<{ id: string }>(
    "select id from public.timesheets where organisation_id = $1 and worker_id = $2",
    [owner.orgId, workerId],
  );
  let assignment: string | null = null;
  if (at !== "none") {
    assignment = randomUUID();
    shiftCount += 1;
    await asOwnerWithTriggersOff(
      `insert into public.shift_assignments
         (id, organisation_id, shift_id, site_id, shift_date, worker_id, starts_at, ends_at)
       values ($1, $2, gen_random_uuid(), $3, $4::date, $5,
               $4::date + make_interval(mins => $6::int * 40),
               $4::date + make_interval(mins => $6::int * 40 + 30))`,
      [
        assignment,
        owner.orgId,
        at === "office" ? office : clientSite,
        workDate,
        workerId,
        shiftCount,
      ],
    );
  }
  await asOwnerWithTriggersOff(
    `insert into public.timesheet_lines (id, organisation_id, timesheet_id, worker_id, work_date,
       shift_assignment_id, shift_id, post_id, no_shift_punch_id, scheduled_minutes,
       worked_minutes, ot_minutes, status, exceptions)
     values (gen_random_uuid(), $1, $2, $3, $4::date, $5::uuid,
             case when $5::uuid is null then null else gen_random_uuid() end,
             case when $5::uuid is null then null else gen_random_uuid() end,
             case when $5::uuid is null then gen_random_uuid() else null end,
             case when $5::uuid is null then 0 else 480 end, $6, 0, $7,
             case when $5::uuid is null then array['no_shift'] else '{}'::text[] end)`,
    [owner.orgId, rows[0]!.id, workerId, workDate, assignment, minutes, status],
  );
}

interface RotationWorker {
  worker_id: string;
  ranges: { rotation_id: string; from: string; to: string }[];
  absent_dates: string[];
  open_dates: string[];
  deducted_dates: string[];
  leave_refused_dates: string[];
}

async function rotationRead(runId?: string) {
  const { data, error } = await hr.client.rpc("payroll_rotation_days", {
    p_organisation_id: owner.orgId,
    p_period_start: OCT_START,
    p_worker_ids: [tunde, kemi],
    ...(runId ? { p_run_id: runId } : {}),
  });
  expect(error).toBeNull();
  return data as unknown as { clause_confirmed: boolean; workers: RotationWorker[] };
}

async function rotationDays(runId?: string) {
  const { workers } = await rotationRead(runId);
  return new Map(workers.map((w) => [w.worker_id, w]));
}

/** The server's input check for `who` (as approve does), then their approval as an RPC. */
async function checkThenApprove(who: TestUser, between: () => Promise<void>) {
  const clock = await admin.rpc("payroll_clock");
  const { data: run } = await admin
    .from("payroll_runs")
    .select("inputs_sha256")
    .eq("id", octRun)
    .single();
  const check = await admin.rpc("record_payroll_approval_check", {
    p_organisation_id: owner.orgId,
    p_run_id: octRun,
    p_actor: who.id,
    p_inputs_sha256: run!.inputs_sha256!,
    p_read_started_at: clock.data!,
  });
  expect(check.error).toBeNull();
  await between();
  return who.client.rpc("approve_payroll_run", {
    p_organisation_id: owner.orgId,
    p_run_id: octRun,
  });
}

function setClause(by: TestUser, confirmed: boolean, from = OCT_START) {
  return by.client.rpc("set_rotation_clause", {
    p_organisation_id: owner.orgId,
    p_confirmed: confirmed,
    p_effective_from: from,
  });
}

async function pendingLeave(workerId: string, typeId: string, start: string, end: string) {
  const id = randomUUID();
  await asOwnerWithTriggersOff(
    `insert into public.leave_requests (id, organisation_id, worker_id, leave_type_id, leave_year,
       start_date, end_date, days, status)
     values ($1, $2, $3, $4, 2026, $5::date, $6::date, ($6::date - $5::date) + 1, 'pending_hr')`,
    [id, owner.orgId, workerId, typeId, start, end],
  );
  return id;
}

function decide(requestId: string) {
  return hr.client.rpc("decide_leave_hr", {
    p_organisation_id: owner.orgId,
    p_request_id: requestId,
    p_decision: "approved",
    p_note: "Form found",
  });
}

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("rotp-owner", "Rotation Payroll Org");
  hr = await createTestUser("rotp-hr", "Halima Bello");
  finance = await createTestUser("rotp-finance", "Femi Finance");
  finance2 = await createTestUser("rotp-finance2", "Funmi Finance");
  for (const [user, role] of [
    [hr, "hr"],
    [finance, "finance"],
    [finance2, "finance"],
  ] as const) {
    const { error } = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: user.id,
      role,
    });
    expect(error).toBeNull();
  }
  const client = await admin
    .from("clients")
    .insert({ organisation_id: owner.orgId, name: "Greenfield Foods" })
    .select("id")
    .single();
  expect(client.error).toBeNull();
  const site = await admin
    .from("sites")
    .insert({ organisation_id: owner.orgId, client_id: client.data!.id, name: "Apapa Warehouse 1" })
    .select("id")
    .single();
  expect(site.error).toBeNull();
  clientSite = site.data!.id;
  const { rows } = await db.query<{ id: string }>(
    "select id::text from public.sites where organisation_id = $1 and kind = 'office'",
    [owner.orgId],
  );
  office = rows[0]!.id;

  const made = await admin
    .from("rotation_patterns")
    .insert({ organisation_id: owner.orgId, name: "5 on, 2 off", cycle: "DDDDDOO" })
    .select("id")
    .single();
  expect(made.error).toBeNull();
  pattern = made.data!.id;

  tunde = await addWorker("Tunde", "Bakare");
  kemi = await addWorker("Kemi", "Lawal");
  tundeRotation = await addRotation(tunde, pattern, null);
  kemiRotation = await addRotation(kemi, pattern, "2026-10-04");

  await addLine(tunde, "2026-09-28", "client", "approved", 0);
  await addLine(tunde, "2026-09-29", "client", "rejected", 0);
  await addLine(tunde, "2026-09-30", "client", "pending", 0);
  await addLine(tunde, "2026-10-01", "client", "disputed", 0);
  await addLine(tunde, "2026-10-04", "client", "approved", 0);
  await addLine(tunde, "2026-10-04", "client", "approved", 480);
  await addLine(tunde, "2026-10-05", "client", "approved", 0);
  await addLine(tunde, "2026-10-05", "none", "approved", 480);
  await addLine(tunde, "2026-10-06", "client", "approved", 0);
  await addLine(tunde, "2026-10-06", "office", "approved", 480);
  await addLine(tunde, "2026-10-07", "client", "approved", 0);
  await addLine(tunde, "2026-10-08", "client", "approved", 480);
  await addLine(kemi, "2026-10-01", "client", "approved", 0);
  await addLine(kemi, "2026-10-07", "client", "approved", 0);

  unpaidType = randomUUID();
  paidType = randomUUID();
  await asOwnerWithTriggersOff(
    `insert into public.leave_types (id, organisation_id, code, name, counting, paid)
     values ($1, $3, 'unpaid', 'Unpaid', 'working_days', false),
            ($2, $3, 'annual', 'Annual', 'working_days', true)`,
    [unpaidType, paidType, owner.orgId],
  );
  const topUp = await hr.client.rpc("adjust_leave_balance", {
    p_organisation_id: owner.orgId,
    p_worker_id: tunde,
    p_leave_type_id: paidType,
    p_year: 2026,
    p_days: 10,
    p_reason: "Opening balance",
  });
  expect(topUp.error).toBeNull();
});

afterAll(async () => {
  await db?.end();
});

describe("which rotation days count (review M1, M2, L1)", () => {
  it("deducts only days where every line is approved with no minutes", async () => {
    const days = await rotationDays();
    expect(days.get(tunde)).toMatchObject({
      ranges: [{ rotation_id: tundeRotation, from: OCT_START, to: OCT_END }],
      absent_dates: ["2026-09-28", "2026-10-07"],
      // Rejected stays open (L1), as pending and disputed do.
      open_dates: ["2026-09-29", "2026-09-30", "2026-10-01"],
    });
  });

  it("clips the days at a version's effective_to", async () => {
    const days = await rotationDays();
    expect(days.get(kemi)).toMatchObject({
      ranges: [{ rotation_id: kemiRotation, from: OCT_START, to: "2026-10-04" }],
      absent_dates: ["2026-10-01"],
      open_dates: [],
    });
  });
});

describe("the contract clause (employment lawyer, 4 Dec 2026)", () => {
  it("without it, the run deducts nothing and warns for each day", async () => {
    expect((await rotationRead()).clause_confirmed).toBe(false);
    octRun = (await runMutation(ctxOf(hr, "hr"), createRunSpec, { periodStart: OCT_START })).runId;
    const { data: sources } = await admin
      .from("payslip_sources")
      .select("id")
      .eq("run_id", octRun)
      .eq("source_kind", "rotation_day");
    expect(sources).toEqual([]);
    const { data: slips } = await admin.from("payslips").select("id").eq("run_id", octRun);
    expect(slips!.length).toBe(2);
    const { data: lines } = await admin
      .from("payslip_lines")
      .select("id")
      .in(
        "payslip_id",
        slips!.map((x) => x.id),
      )
      .like("label", "Wage adjustment: unworked days%");
    expect(lines).toEqual([]);
    const { data: anomaly } = await admin
      .from("payroll_anomalies")
      .select("severity, detail")
      .eq("run_id", octRun)
      .eq("worker_id", tunde)
      .eq("code", "rotation_days_not_deducted")
      .single();
    expect(anomaly).toMatchObject({
      severity: "warning",
      detail: { days: 2, dates: ["2026-09-28", "2026-10-07"] },
    });
  });

  it("only the owner or HR confirms it: a finance user is refused, nothing is written", async () => {
    const { error } = await setClause(finance, true);
    expect(error?.code).toBe("42501");
    const { data } = await admin
      .from("payroll_rotation_clause")
      .select("id")
      .eq("organisation_id", owner.orgId);
    expect(data).toEqual([]);
  });

  it("HR confirms it from the cycle's first day, dated and audited with the statement", async () => {
    const { data: id, error } = await setClause(hr, true);
    expect(error).toBeNull();
    const { data: row } = await admin
      .from("payroll_rotation_clause")
      .select("confirmed, effective_from, statement, created_by")
      .eq("id", id!)
      .single();
    expect(row).toEqual({
      confirmed: true,
      effective_from: OCT_START,
      statement:
        "Our contracts or handbook state that unapproved days off on a rotation are deducted at monthly gross × days ÷ rostered working days",
      created_by: hr.id,
    });
    const { data: audit } = await admin
      .from("audit_log")
      .select("action, actor_id")
      .eq("organisation_id", owner.orgId)
      .eq("entity", "payroll_rotation_clause")
      .eq("entity_id", id!);
    expect(audit).toEqual([{ action: "payroll.rotation_clause_confirmed", actor_id: hr.id }]);
    // Insert-only, even for the database owner: a change is a new row.
    await expect(
      db.query("update public.payroll_rotation_clause set confirmed = false where id = $1", [id]),
    ).rejects.toMatchObject({ code: "MLYA5" });
    // A cycle starting before the clause's date still deducts nothing.
    const { data: before } = await hr.client.rpc("payroll_rotation_days", {
      p_organisation_id: owner.orgId,
      p_period_start: "2026-08-20",
      p_worker_ids: [tunde],
    });
    expect((before as { clause_confirmed: boolean }).clause_confirmed).toBe(false);
    expect((await rotationRead()).clause_confirmed).toBe(true);
  });
});

describe("a deducted day is paid once (review H1)", () => {
  it("October deducts the days, each named as a rotation_day source of its lines", async () => {
    await runMutation(ctxOf(hr, "hr"), recalculateRunSpec, { runId: octRun });
    const { data: slip } = await admin
      .from("payslips")
      .select("id")
      .eq("run_id", octRun)
      .eq("worker_id", tunde)
      .single();
    const { data: lines } = await admin
      .from("payslip_lines")
      .select("position, code, label, amount_kobo::text")
      .eq("payslip_id", slip!.id)
      .like("label", "Wage adjustment: unworked days%")
      .order("position");
    expect(lines!.length).toBeGreaterThan(0);
    expect(lines!.every((l) => l.code === "leave_deduction" && BigInt(l.amount_kobo) < 0n)).toBe(
      true,
    );
    expect(lines![0]!.label).toContain("28 Sep, 7 Oct (2 days)");
    const { data: sources } = await admin
      .from("payslip_sources")
      .select("source_kind, source_id, from_date, to_date, line_positions")
      .eq("payslip_id", slip!.id)
      .eq("source_kind", "rotation_day")
      .order("from_date");
    expect(sources!.map((s) => [s.source_id, s.from_date, s.to_date])).toEqual([
      [tundeRotation, "2026-09-28", "2026-09-28"],
      [tundeRotation, "2026-10-07", "2026-10-07"],
    ]);
    for (const s of sources!) {
      expect([...s.line_positions].sort()).toEqual(lines!.map((l) => l.position).sort());
    }
    const { data: anomaly } = await admin
      .from("payroll_anomalies")
      .select("detail")
      .eq("run_id", octRun)
      .eq("worker_id", tunde)
      .eq("code", "rotation_days_deducted")
      .single();
    expect(anomaly!.detail).toMatchObject({
      days: 2,
      dates: ["2026-09-28", "2026-10-07"],
      open_days: 3,
    });
  });

  it("the run's own draft never hides its days; once posted they stay out of other reads", async () => {
    expect((await rotationDays(octRun)).get(tunde)!.absent_dates).toEqual([
      "2026-09-28",
      "2026-10-07",
    ]);
    const { data: anomalies } = await admin
      .from("payroll_anomalies")
      .select("id, severity")
      .eq("run_id", octRun);
    expect(anomalies!.filter((a) => a.severity === "blocking")).toEqual([]);
    const ack = await hr.client.rpc("acknowledge_payroll_anomalies", {
      p_organisation_id: owner.orgId,
      p_run_id: octRun,
      p_anomaly_ids: anomalies!.map((a) => a.id),
    });
    expect(ack.error).toBeNull();
    const sub = await hr.client.rpc("submit_payroll_run", {
      p_organisation_id: owner.orgId,
      p_run_id: octRun,
    });
    expect(sub.error).toBeNull();

    // Review L-e: a rotation set or stopped, or the clause changed, after approval read the run.
    // None of these changes October's days, so the run then approves as it is.
    // Stopped first (to 31 Dec), so the later version doesn't overlap it.
    const stopped = await checkThenApprove(finance, async () => {
      await asOwnerWithTriggersOff(
        `update public.worker_rotations set effective_to = date '2026-12-31',
           updated_at = clock_timestamp()
         where id = $1`,
        [tundeRotation],
      );
    });
    expect(stopped.error?.code).toBe("MLPRF");
    const set = await checkThenApprove(finance, async () => {
      await addRotationFrom(tunde, "2027-01-01");
    });
    expect(set.error?.code).toBe("MLPRF");
    const clause = await checkThenApprove(finance, async () => {
      expect((await setClause(hr, true)).error).toBeNull();
    });
    expect(clause.error?.code).toBe("MLPRF");
    // Slice 12.9 (money review L1): who clocks in, set or moved after the read. Both keep Kemi
    // clocking in, so October is the same and the run then approves as it is.
    const attendance = await checkThenApprove(finance, async () => {
      // As if it had been set for October (a setting never starts in the past).
      await db.query("begin");
      await db.query("set local session_replication_role = replica");
      await db.query(
        "alter table public.attendance_settings disable trigger attendance_settings_stamp",
      );
      await db.query(
        `insert into public.attendance_settings
           (organisation_id, version, scope, worker_id, attendance, effective_from, created_by)
         values ($1, 1, 'worker', $2, 'on', $3, $4)`,
        [owner.orgId, kemi, OCT_START, owner.id],
      );
      await db.query(
        "alter table public.attendance_settings enable always trigger attendance_settings_stamp",
      );
      await db.query("commit");
    });
    expect(attendance.error?.code).toBe("MLPRF");
    const moved = await checkThenApprove(finance, async () => {
      await db.query(
        `insert into private.attendance_moves (organisation_id, moved_on, worker_id, old_category)
         values ($1, $2, $3, 'full_time')`,
        [owner.orgId, OCT_END, kemi],
      );
    });
    expect(moved.error?.code).toBe("MLPRF");
    // Stamped just before the read began, as one committed during it would be: refused too.
    const justBefore = await checkThenApprove(finance, async () => {});
    expect(justBefore.error?.code).toBe("MLPRF");
    await db.query("select pg_sleep(10.5)");
    await runMutation(ctxOf(finance, "finance"), approveRunSpec, { runId: octRun });
    expect((await rotationDays()).get(tunde)!.absent_dates).toEqual([]);
    expect((await rotationDays()).get(kemi)!.absent_dates).toEqual([]);
  });

  it("refuses unpaid leave over a deducted day: it would deduct the day twice", async () => {
    const id = await pendingLeave(tunde, unpaidType, "2026-10-07", "2026-10-07");
    refusedLeave = id;
    const { error } = await decide(id);
    expect(error?.code).toBe("MLTA5");
    expect(error?.message).toContain("payroll adjustment");
    const { data } = await admin.from("leave_requests").select("status").eq("id", id).single();
    expect(data).toEqual({ status: "pending_hr" });
  });

  it("refuses paid leave over a deducted day: the deduction would never be refunded", async () => {
    const id = await pendingLeave(tunde, paidType, "2026-09-28", "2026-09-28");
    const { error } = await decide(id);
    expect(error?.code).toBe("MLTA5");
    expect(error?.message).toContain("unapproved day off on the rotation");
  });

  it("approves leave on a day the run didn't deduct", async () => {
    const id = await pendingLeave(tunde, unpaidType, "2026-10-08", "2026-10-08");
    const { error } = await decide(id);
    expect(error).toBeNull();
  });

  it("the next read names the deducted days and the leave refused over them (review L-a, L-b)", async () => {
    const days = await rotationDays();
    expect(days.get(tunde)).toMatchObject({
      deducted_dates: ["2026-09-28", "2026-10-07"],
      leave_refused_dates: ["2026-09-28", "2026-10-07"],
    });
    expect(days.get(kemi)).toMatchObject({
      deducted_dates: ["2026-10-01"],
      leave_refused_dates: [],
    });
  });

  it("once the run is reversed, its sources are freed and the leave is approved (review L-e)", async () => {
    const reversed = await finance.client.rpc("reverse_payroll_run", {
      p_organisation_id: owner.orgId,
      p_run_id: octRun,
      p_reason: "Wrong cycle",
    });
    expect(reversed.error).toBeNull();
    // The second person approves the reversal run itself (its id comes back from the request).
    const approved = await finance2.client.rpc("approve_payroll_reversal", {
      p_organisation_id: owner.orgId,
      p_run_id: reversed.data!,
    });
    expect(approved.error).toBeNull();
    const { data: sources } = await admin
      .from("payslip_sources")
      .select("stands")
      .eq("run_id", octRun)
      .eq("source_kind", "rotation_day");
    expect(sources!.length).toBeGreaterThan(0);
    expect(sources!.every((x) => x.stands === false)).toBe(true);
    expect((await rotationDays()).get(tunde)).toMatchObject({
      deducted_dates: [],
      leave_refused_dates: [],
    });
    // The request refused before goes through now.
    const { error } = await decide(refusedLeave);
    expect(error).toBeNull();
  });
});
