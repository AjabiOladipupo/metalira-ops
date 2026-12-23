/**
 * Slice 12.8, the wave's money check: unpaid leave approved after a missed-worker or final-pay run paid
 * its cycle (docs/PHASE_12.md), against the real database with the real engine.
 * - it comes off the next run exactly as it does for someone the regular run paid;
 * - never twice: not again on a later run, not when either run is reversed and made again;
 * - leave such a run knew stays frozen and is never looked at again;
 * - leave decided before payroll did this by itself is only named, once; a deduction somebody added for
 *   that payslip is named too (12.8c);
 * - someone who has left is named on the next run; the worker's estimate reads the same;
 * - a cycle marked settled outside is "not paid here" on the worker's estimate.
 * Everyone is on ₦200,000 a month with 20 shifts a cycle, so 5 days of unpaid leave are ₦50,000.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addDays } from "@/lib/dates";
import { runMutation } from "@/server/identity/mutate";
import {
  approveRunSpec,
  createOffCycleRunSpec,
  createRunSpec,
  recalculateRunSpec,
  submitRunSpec,
} from "@/server/payroll/runs";
import type { Database } from "@/types/db";

import { giveBankDetails } from "./helpers/payout";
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
let site: string;
let unpaid: string;
/** Two finished pay cycles and the current one. */
let A: { start: string; end: string };
let B: { start: string; end: string };
let C: { start: string; end: string };

const month = (date: string, n: number) => {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1 + n, d)).toISOString().slice(0, 10);
};
const cycle = (start: string) => ({ start, end: addDays(month(start, 1), -1) });
const org = () => owner.orgId;
const ctx = (user: TestUser, role: Role) => ({
  supabase: user.client,
  userId: user.id,
  organisationId: org(),
  role,
});

async function raw(sql: string, params: unknown[]) {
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

const leaveDays = () => Array.from({ length: 5 }, (_, i) => addDays(A.start, 15 + i));

/** A run released at a time in the past, which its guards never let the app write. */
async function releasedAt(runId: string, at: Date) {
  await db.query("begin");
  try {
    const { rows } = await db.query<{ name: string; how: string }>(
      `select tgname as name, tgenabled as how from pg_trigger
       where tgrelid = 'public.payroll_runs'::regclass and not tgisinternal and tgenabled <> 'D'`,
    );
    await db.query("alter table public.payroll_runs disable trigger user");
    await db.query(
      `update public.payroll_runs set status = 'released', approved_at = $2, released_at = $2, released_by = $3
       where id = $1`,
      [runId, at, finance.id],
    );
    for (const { name, how } of rows) {
      await db.query(
        `alter table public.payroll_runs enable ${how === "A" ? "always " : how === "R" ? "replica " : ""}trigger ${name}`,
      );
    }
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

async function person(firstName: string, start = "2025-01-06", gap = false) {
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: org(),
      staff_id: `LL-${randomUUID().slice(0, 8)}`,
      first_name: firstName,
      last_name: "Ibrahim",
      employment_type: "permanent",
      start_date: start,
      tax_state: "Lagos",
    })
    .select("id")
    .single();
  expect(error).toBeNull();
  const id = data!.id;
  const rate = await admin.from("pay_rates").insert({
    organisation_id: org(),
    worker_id: id,
    pay_type: "monthly",
    basic_kobo: 10_000_000,
    housing_kobo: 6_000_000,
    transport_kobo: 4_000_000,
    other_allowances_kobo: 0,
    effective_from: start,
  });
  expect(rate.error).toBeNull();
  await giveBankDetails(admin, org(), id);
  await raw(
    `insert into public.worker_assignments (organisation_id, worker_id, site_id, effective_from)
     values ($1, $2, $3, $4)`,
    [org(), id, site, start],
  );
  // The first 20 days of each cycle; with a gap, nothing planned on the days leave() names.
  const days = [A, B, C]
    .flatMap((c) => Array.from({ length: 20 }, (_, i) => addDays(c.start, i)))
    .filter((d) => !gap || !leaveDays().includes(d));
  await raw(
    `insert into public.shift_assignments (organisation_id, shift_id, site_id, shift_date, worker_id,
       starts_at, ends_at, status, assigned_at)
     select $1, gen_random_uuid(), $2, d, $3, d + time '08:00', d + time '17:00', 'assigned',
       $5::date - 30
     from unnest($4::date[]) d`,
    [org(), site, id, days, A.start],
  );
  return id;
}

/** Unpaid leave on five of cycle A's working days, approved now (or then). */
async function leave(workerId: string, decidedAt = new Date().toISOString()) {
  const id = randomUUID();
  await raw(
    `insert into public.leave_requests (id, organisation_id, worker_id, leave_type_id, leave_year,
       start_date, end_date, days, status, decided_at)
     values ($1, $2, $3, $4, extract(year from $5::date), $5, $6, 5, 'approved', $7)`,
    [id, org(), workerId, unpaid, addDays(A.start, 15), addDays(A.start, 19), decidedAt],
  );
  await raw(
    `insert into public.leave_request_pay (request_id, organisation_id, pay_percent, pay_below_service)
     values ($1, $2, 0, false)`,
    [id, org()],
  );
  return id;
}

async function exclude(workerId: string, from: string, excluded: boolean) {
  const { error } = await hr.client.rpc("set_worker_pay_exclusion", {
    p_organisation_id: org(),
    p_worker_id: workerId,
    p_excluded: excluded,
    p_effective_from: from,
    p_reason: "Paid by the head office",
    p_dry_run: false,
  });
  expect(error).toBeNull();
}

const prepare = async (start: string) =>
  (await runMutation(ctx(hr, "hr"), createRunSpec, { periodStart: start })).runId;

const offCycle = async (
  workerIds: string[],
  payDate: string,
  reason: "missed_worker" | "final_pay" = "missed_worker",
) =>
  (
    await runMutation(ctx(hr, "hr"), createOffCycleRunSpec, {
      periodStart: A.start,
      reason,
      workerIds,
      payDate,
      note: "Left out by mistake",
    } as never)
  ).runId;

async function post(runId: string) {
  const { data } = await admin
    .from("payroll_anomalies")
    .select("id, severity")
    .eq("run_id", runId)
    .is("acknowledged_at", null);
  expect(data!.filter((a) => a.severity === "blocking")).toEqual([]);
  if (data!.length > 0) {
    const ack = await hr.client.rpc("acknowledge_payroll_anomalies", {
      p_organisation_id: org(),
      p_run_id: runId,
      p_anomaly_ids: data!.map((a) => a.id),
    });
    expect(ack.error).toBeNull();
  }
  await runMutation(ctx(hr, "hr"), submitRunSpec, { runId });
  await runMutation(ctx(finance, "finance"), approveRunSpec, { runId });
  return runId;
}

async function reverse(runId: string) {
  const asked = await owner.client.rpc("reverse_payroll_run", {
    p_organisation_id: org(),
    p_run_id: runId,
    p_reason: "Wrong bank",
  });
  expect(asked.error).toBeNull();
  const agreed = await finance.client.rpc("approve_payroll_reversal", {
    p_organisation_id: org(),
    p_run_id: asked.data as unknown as string,
  });
  expect(agreed.error).toBeNull();
}

/** The payslip's figures and lines, without its ids. */
async function slip(runId: string, workerId: string) {
  const { rows } = await db.query(
    `select s.gross_kobo::text as gross, s.net_kobo::text as net, s.paye_kobo::text as paye,
       s.pension_employee_kobo::text as pension, s.rostered_days,
       (select jsonb_agg(jsonb_build_array(l.code, l.label, l.amount_kobo) order by l.position)
        from public.payslip_lines l where l.payslip_id = s.id) as lines
     from public.payslips s where s.run_id = $1 and s.worker_id = $2 and s.sign = 1`,
    [runId, workerId],
  );
  return rows[0] as { gross: string; net: string; lines: [string, string, number][] };
}

/** What standing payslips took for a leave, in kobo; null when none looked at it. */
async function taken(request: string) {
  const { rows } = await db.query<{ kobo: string | null }>(
    "select private.leave_taken_kobo($1, $2, '2000-01-01', '2100-01-01', null)::text as kobo",
    [org(), request],
  );
  return rows[0]!.kobo;
}

type Corrections = {
  workers: {
    worker_id: string;
    leave_arrears: { request_id: string; pay_date?: string }[];
    leave_refunds: { request_id: string }[];
    leave_by_hand?: { request_id: string; older: boolean; corrected: boolean }[];
  }[];
};
async function waiting(start: string) {
  const { data, error } = await hr.client.rpc("payroll_leave_corrections", {
    p_organisation_id: org(),
    p_period_start: start,
  });
  expect(error).toBeNull();
  return (data as unknown as Corrections).workers.flatMap((w) => [
    ...w.leave_arrears.map((a) => ({ take: a.request_id, payDate: a.pay_date })),
    ...w.leave_refunds.map((a) => ({ refund: a.request_id })),
  ]);
}

const payDateOf = async (runId: string) =>
  (await admin.from("payroll_runs").select("pay_date").eq("id", runId).single()).data!.pay_date;

const cancel = (request: string) =>
  db.query(
    "update public.leave_requests set status = 'cancelled', cancelled_at = now() where id = $1",
    [request],
  );

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  admin = adminClient();
  db = await pgClient();
  const { rows } = await db.query<{ s: string }>(
    "select private.timesheet_period_start((now() at time zone 'Africa/Lagos')::date, 20)::text as s",
  );
  C = cycle(rows[0]!.s);
  B = cycle(month(C.start, -1));
  A = cycle(month(C.start, -2));
});

afterAll(async () => {
  await db?.end();
});

async function company(tag: string) {
  owner = await createTenantUser(`lloc-${tag}`, `Late Leave ${tag}`);
  hr = await createTestUser(`lloc-${tag}-hr`);
  finance = await createTestUser(`lloc-${tag}-fin`);
  for (const [user, role] of [
    [hr, "hr"],
    [finance, "finance"],
  ] as const) {
    const made = await insertMembership(admin, {
      organisation_id: org(),
      user_id: user.id,
      role,
    });
    expect(made.error).toBeNull();
  }
  const client = randomUUID();
  site = randomUUID();
  unpaid = randomUUID();
  await raw(
    "insert into public.clients (id, organisation_id, name) values ($1, $2, 'Harbour Freight')",
    [client, org()],
  );
  await raw(
    `insert into public.sites (id, organisation_id, client_id, kind, name)
     values ($1, $2, $3, 'client', 'North Gate')`,
    [site, org(), client],
  );
  await raw(
    `insert into public.leave_types (id, organisation_id, code, name, counting, paid)
     values ($1, $2, 'custom_unpaid', 'Unpaid leave', 'working_days', false)`,
    [unpaid, org()],
  );
}

describe("unpaid leave approved after a missed-worker run paid its cycle", () => {
  let regular: string;
  let missed: string;
  let knew: string;
  let runA: string;
  let missedRun: string;
  let payDate: string;
  let runB: string;
  let regularLeave: string;
  let missedLeave: string;
  let knewLeave: string;

  beforeAll(async () => {
    await company("missed");
    regular = await person("Bola");
    missed = await person("Musa");
    knew = await person("Sade");
    for (const id of [missed, knew]) await exclude(id, A.start, true);
    runA = await post(await prepare(A.start));
    for (const id of [missed, knew]) await exclude(id, A.start, false);
    // Leave the missed-worker run knows about comes off there.
    knewLeave = await leave(knew);
    payDate = await payDateOf(runA);
    missedRun = await post(await offCycle([missed, knew], payDate));
  });

  it("comes off the next run, to the kobo as for someone the regular run paid", async () => {
    expect((await slip(runA, regular)).gross).toBe("20000000");
    expect(await slip(missedRun, missed)).toMatchObject({ gross: "20000000", rostered_days: 20 });
    expect((await slip(missedRun, knew)).gross).toBe("15000000");

    regularLeave = await leave(regular);
    missedLeave = await leave(missed);
    // Only a run that wasn't the regular one says its own pay date: what the regular one reads is as before.
    expect(await waiting(B.start)).toEqual(
      expect.arrayContaining([
        { take: regularLeave, payDate: undefined },
        { take: missedLeave, payDate },
      ]),
    );
    expect(await waiting(B.start)).toHaveLength(2);

    runB = await post(await prepare(B.start));
    expect(await taken(regularLeave)).toBe("5000000");
    expect(await taken(missedLeave)).toBe("5000000");
    expect(await taken(knewLeave)).toBe("5000000");
    const mine = await slip(runB, missed);
    expect(mine).toEqual(await slip(runB, regular));
    expect(JSON.stringify(mine.lines)).toContain("approved after posting");
    // The one whose leave the missed-worker run took is paid in full.
    expect((await slip(runB, knew)).gross).toBe("20000000");
  });

  it("once: not on the run after", async () => {
    expect(await waiting(C.start)).toEqual([]);
  });

  it("once: the run that took it reversed and made again", async () => {
    await reverse(runB);
    expect(await taken(missedLeave)).toBeNull();
    runB = await post(await prepare(B.start));
    expect(await taken(missedLeave)).toBe("5000000");
    expect(await slip(runB, missed)).toEqual(await slip(runB, regular));
    expect(await waiting(C.start)).toEqual([]);
  });

  it("once: the missed-worker run reversed and made again", async () => {
    // Not while a posted later run took leave back from its cycle.
    const early = await owner.client.rpc("reverse_payroll_run", {
      p_organisation_id: org(),
      p_run_id: missedRun,
      p_reason: "Wrong bank",
    });
    expect(early.error?.code).toBe("MLFX1");
    await reverse(runB);
    // The later run is a draft that already takes it, so the new missed-worker run pays the whole cycle.
    runB = await prepare(B.start);
    await reverse(missedRun);
    missedRun = await post(await offCycle([missed, knew], payDate));
    expect((await slip(missedRun, missed)).gross).toBe("20000000");
    expect((await slip(missedRun, knew)).gross).toBe("15000000");
    await runMutation(ctx(hr, "hr"), recalculateRunSpec, { runId: runB });
    await post(runB);
    expect(await taken(missedLeave)).toBe("5000000");
    expect(await taken(knewLeave)).toBe("5000000");
    expect(await slip(runB, missed)).toEqual(await slip(runB, regular));
    expect(await waiting(C.start)).toEqual([]);
  });

  it("cancelled, the later run gives back what it took; what the missed-worker run took stays frozen", async () => {
    await expect(cancel(knewLeave)).rejects.toMatchObject({ code: "MLTA5" });
    await cancel(regularLeave);
    await cancel(missedLeave);
    expect(await waiting(C.start)).toHaveLength(2);
    const runC = await prepare(C.start);
    const mine = await slip(runC, missed);
    expect(mine.lines.filter(([code]) => code === "leave_refund")).not.toHaveLength(0);
    const back = mine.lines
      .filter(([code]) => code === "leave_refund")
      .reduce((n, [, , kobo]) => n + kobo, 0);
    expect(back).toBe(5_000_000);
    expect(mine).toEqual(await slip(runC, regular));
  });
});

describe("the others it touches", () => {
  it("days with no shift in such a cycle are asked about, answered and taken as after a regular run", async () => {
    await company("gap");
    const regular = await person("Bola", undefined, true);
    const missed = await person("Musa", undefined, true);
    await exclude(missed, A.start, true);
    const runA = await post(await prepare(A.start));
    await exclude(missed, A.start, false);
    await post(await offCycle([missed], await payDateOf(runA)));
    const requests = [await leave(regular), await leave(missed)] as const;
    const runB = await prepare(B.start);
    const listed = await hr.client.rpc("payroll_leave_days", {
      p_organisation_id: org(),
      p_run_id: runB,
    });
    expect(listed.error).toBeNull();
    const rows = listed.data as unknown as {
      request_id: string;
      days: { how: string; can_answer: boolean }[];
    }[];
    for (const request of requests) {
      const days = rows.find((r) => r.request_id === request)!.days;
      expect(days).toHaveLength(5);
      expect(days.every((d) => d.how === "unclear" && d.can_answer)).toBe(true);
      const ask = {
        p_organisation_id: org(),
        p_request_id: request,
        p_days: leaveDays(),
        p_working: leaveDays(),
        p_reason: "They were due to work",
        p_run_id: runB,
      };
      const shown = await hr.client.rpc("answer_leave_days", { ...ask, p_dry_run: true });
      expect(shown.error).toBeNull();
      expect(shown.data).toMatchObject({ arrears: [{ request_id: request }] });
      expect((await hr.client.rpc("answer_leave_days", ask)).error).toBeNull();
    }
    await runMutation(ctx(hr, "hr"), recalculateRunSpec, { runId: runB });
    // The cycle's 15 shifts and these 5 days: 5 of 20.
    expect(await taken(requests[1])).toBe("5000000");
    expect(await slip(runB, missed)).toEqual(await slip(runB, regular));
  });

  it("someone paid by a final-pay run and gone is named on the next run", async () => {
    await company("final");
    await person("Bola");
    const gone = await person("Efe");
    await exclude(gone, A.start, true);
    const runA = await post(await prepare(A.start));
    await exclude(gone, A.start, false);
    await raw("update public.workers set end_date = $2, status = 'ended' where id = $1", [
      gone,
      A.end,
    ]);
    await post(await offCycle([gone], await payDateOf(runA), "final_pay"));
    expect(await waiting(B.start)).toEqual([]);
    const request = await leave(gone);
    expect(await waiting(B.start)).toEqual([{ take: request, payDate: await payDateOf(runA) }]);
    const runB = await prepare(B.start);
    const { data } = await admin
      .from("payroll_anomalies")
      .select("worker_id, severity, detail")
      .eq("run_id", runB)
      .eq("code", "leave_correction_pending");
    expect(data).toEqual([
      {
        worker_id: gone,
        severity: "warning",
        detail: { arrears: 1, refunds: 0, final_pay: true, requests: [request] },
      },
    ]);
    // Asked once.
    await post(runB);
    const runC = await prepare(C.start);
    const again = await admin
      .from("payroll_anomalies")
      .select("id")
      .eq("run_id", runC)
      .eq("code", "leave_correction_pending");
    expect(again.data).toEqual([]);
  });

  it("leave decided before payroll did this by itself is named once and never taken", async () => {
    await company("older");
    await person("Bola");
    const [missed, both] = [await person("Musa"), await person("Sade")];
    for (const id of [missed, both]) await exclude(id, A.start, true);
    const runA = await post(await prepare(A.start));
    for (const id of [missed, both]) await exclude(id, A.start, false);
    const payDate = await payDateOf(runA);
    const missedRun = await post(await offCycle([missed, both], payDate));
    // As if that run was approved two days before payroll began to do this, Musa's leave the day before it,
    // and Sade's now.
    const { rows: from } = await db.query<{ run: Date; leave: Date }>(
      `select private.late_leave_from() - interval '2 days' as run,
         private.late_leave_from() - interval '1 day' as leave`,
    );
    await releasedAt(missedRun, from[0]!.run);
    const older = await leave(missed, from[0]!.leave.toISOString());
    const newer = await leave(both);
    const { rows: slips } = await db.query<{ id: string }>(
      "select id from public.payslips where run_id = $1 and worker_id = $2",
      [missedRun, both],
    );
    let runB = await prepare(B.start);
    expect(await taken(older)).toBeNull();
    expect((await slip(runB, missed)).gross).toBe("20000000");
    expect(await taken(newer)).toBe("5000000");
    const named = async (run: string) =>
      (
        await db.query<{ worker_id: string; severity: string; detail: Record<string, unknown> }>(
          `select worker_id, severity, detail from public.payroll_anomalies
             where run_id = $1 and code = 'leave_by_hand' order by detail ->> 'older' desc`,
          [run],
        )
      ).rows;
    const olderOne = {
      worker_id: missed,
      severity: "warning",
      detail: {
        request_id: older,
        period_start: A.start,
        period_end: A.end,
        from: leaveDays()[0],
        to: leaveDays()[4],
        older: true,
        corrected: false,
      },
    };
    expect(await named(runB)).toEqual([olderOne]);
    // No answer about its days is offered: it would change nothing.
    const { rows: states } = await db.query<{ state: string }>(
      "select distinct state from private.leave_answer_days($1, $2)",
      [org(), older],
    );
    expect(states.filter((s) => s.state === "open")).toEqual([]);

    // Somebody takes the newer leave off by hand too, on this very run.
    const ofCompany = { p_organisation_id: org() };
    const fixed = await hr.client.rpc("add_payroll_correction", {
      ...ofCompany,
      p_run_id: runB,
      p_payslip_id: slips[0]!.id,
      p_kind: "deduction",
      p_label: "Leave in the earlier cycle",
      p_amount_kobo: "5000000",
      p_pensionable: false,
      p_reason: "Unpaid leave not taken off",
    });
    expect(fixed.error).toBeNull();
    await runMutation(ctx(hr, "hr"), recalculateRunSpec, { runId: runB });
    const says = await named(runB);
    expect(says).toHaveLength(2);
    expect(says[1]).toMatchObject({
      worker_id: both,
      detail: {
        request_id: newer,
        older: false,
        corrected: true,
        correction_kobo: "5000000",
        correction_runs: [`${B.start}/${B.end}`],
      },
    });
    const undone = await hr.client.rpc("remove_payroll_adjustment", {
      ...ofCompany,
      p_adjustment_id: fixed.data as unknown as string,
      p_reason: "Payroll takes it back by itself",
    });
    expect(undone.error).toBeNull();
    await runMutation(ctx(hr, "hr"), recalculateRunSpec, { runId: runB });
    expect(await named(runB)).toEqual([olderOne]);
    await post(runB);
    // Asked once; and again if that run is reversed.
    expect(await named(await prepare(C.start))).toEqual([]);
    await reverse(runB);
    runB = await prepare(B.start);
    expect(await named(runB)).toEqual([olderOne]);
  });

  it("late days settled outside never hide a cycle a payslip here pays (12.8c)", async () => {
    await company("latedays");
    await person("Bola");
    const id = await person("Ada", C.start);
    const phone = await createTestUser("lloc-latedays-phone");
    const made = await insertMembership(admin, {
      organisation_id: org(),
      user_id: phone.id,
      role: "worker",
      worker_id: id,
    });
    expect(made.error).toBeNull();
    await post(await prepare(C.start));
    await raw(
      `insert into public.worker_pay_settlements (organisation_id, worker_id, days, reason, created_by)
       values ($1, $2, $3::date[], 'Overtime paid in cash', $4)`,
      [org(), id, [C.start], hr.id],
    );
    const { data, error } = await phone.client.rpc("my_pay_estimate_inputs", {
      p_organisation_id: org(),
    });
    expect(error).toBeNull();
    expect((data as { state: string }).state).toBe("open");
  });

  it("the worker's estimate says a cycle marked settled outside isn't paid here", async () => {
    await company("settled");
    await person("Bola");
    // Joined this cycle, so the estimate is always this cycle's.
    const id = await person("Ada", C.start);
    const phone = await createTestUser("lloc-settled-phone");
    const made = await insertMembership(admin, {
      organisation_id: org(),
      user_id: phone.id,
      role: "worker",
      worker_id: id,
    });
    expect(made.error).toBeNull();
    await exclude(id, C.start, true);
    const run = await post(await prepare(C.start));
    await exclude(id, C.start, false);
    const state = async () => {
      const { data, error } = await phone.client.rpc("my_pay_estimate_inputs", {
        p_organisation_id: org(),
      });
      expect(error).toBeNull();
      return (data as { state: string }).state;
    };
    // A missed-worker run can still pay it.
    expect(await state()).toBe("open");
    const settled = await hr.client.rpc("settle_worker_pay", {
      p_organisation_id: org(),
      p_worker_id: id,
      p_reason: "Paid in cash",
      p_run_id: run,
    });
    expect(settled.error).toBeNull();
    expect(await state()).toBe("not_paid_here");
  });
});
