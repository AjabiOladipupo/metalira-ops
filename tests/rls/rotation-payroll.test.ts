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
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runMutation } from "@/server/identity/mutate";
import { approveRunSpec, createRunSpec } from "@/server/payroll/runs";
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

async function rotationDays(runId?: string) {
  const { data, error } = await hr.client.rpc("payroll_rotation_days", {
    p_organisation_id: owner.orgId,
    p_period_start: OCT_START,
    p_worker_ids: [tunde, kemi],
    ...(runId ? { p_run_id: runId } : {}),
  });
  expect(error).toBeNull();
  const workers = (
    data as {
      workers: {
        worker_id: string;
        ranges: { rotation_id: string; from: string; to: string }[];
        absent_dates: string[];
        open_dates: string[];
      }[];
    }
  ).workers;
  return new Map(workers.map((w) => [w.worker_id, w]));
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

  const pattern = await admin
    .from("rotation_patterns")
    .insert({ organisation_id: owner.orgId, name: "5 on, 2 off", cycle: "DDDDDOO" })
    .select("id")
    .single();
  expect(pattern.error).toBeNull();

  tunde = await addWorker("Tunde", "Bakare");
  kemi = await addWorker("Kemi", "Lawal");
  tundeRotation = await addRotation(tunde, pattern.data!.id, null);
  kemiRotation = await addRotation(kemi, pattern.data!.id, "2026-10-04");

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

describe("a deducted day is paid once (review H1)", () => {
  it("October deducts the days, each named as a rotation_day source of its lines", async () => {
    octRun = (await runMutation(ctxOf(hr, "hr"), createRunSpec, { periodStart: OCT_START })).runId;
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
      .like("label", "Unapproved days off on the rotation%")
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
    await runMutation(ctxOf(finance, "finance"), approveRunSpec, { runId: octRun });
    expect((await rotationDays()).get(tunde)!.absent_dates).toEqual([]);
    expect((await rotationDays()).get(kemi)!.absent_dates).toEqual([]);
  });

  it("refuses unpaid leave over a deducted day: it would deduct the day twice", async () => {
    const id = await pendingLeave(tunde, unpaidType, "2026-10-07", "2026-10-07");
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
});
