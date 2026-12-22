/**
 * Slice 8.8 third review M-C: project labour on the payroll engine's own sources, end to end.
 *
 * October's run is calculated by the real engine (`createRunSpec` runs the server engine as HR),
 * approved by Finance (`approveRunSpec`) and released through the bank file, for a monthly, a
 * daily and an hourly worker with approved days (a rostered shift day for the monthly worker,
 * whose ordinary day the engine names as no source, and days with no shift). No source is made by
 * hand: the payslips' `timesheet_line` sources are the ones the engine saved.
 *
 * - The released employer cost equals what the paid days share out to projects and untagged
 *   days, plus the payslips not linked to any day, to the kobo; the project page's labour is
 *   that share.
 * - October is first reversed (asked by Finance, approved by the owner) and run again: nothing
 *   released counts while it is reversed, and the re-run is what counts (final review L3).
 * - Then a monthly worker's rostered day and overtime day, a daily worker's day and an hourly
 *   worker's day, still pending at October's run, are approved late. The monthly days join
 *   October's payslip (the salary covered the rostered day); the daily and hourly days wait (no
 *   payslip paid them, final review M1) until November's run, which sources them as arrears, is
 *   released, and then count there as tagged cost; the overtime day moves to November's arrears
 *   source too. The invariant holds at every step, and an earlier month's read (September, which
 *   holds October's run but not November's) is the same before and after November's release
 *   (final review L2).
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runMutation } from "@/server/identity/mutate";
import { approveRunSpec, createRunSpec } from "@/server/payroll/runs";
import { toProjectBudget } from "@/server/projects/budget";
import { saveProjectSpec } from "@/server/projects/projects";
import type { Database } from "@/types/db";

import {
  download,
  giveBankDetails,
  makeBatch,
  payAll,
  release,
  type PlanRow,
} from "./helpers/payout";
import { giveRuleSetV1 } from "./helpers/payroll";
import { expectTotalsMatchBudgets } from "./helpers/project-totals";
import {
  adminClient,
  createTenantUser,
  useAdvancedProjectTools,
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
const NOV_START = "2026-10-20";

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let hr: TestUser;
let finance: TestUser;
let project = "";
let site = "";
let monthly = "";
let daily = "";
let hourly = "";
let monthlyLate = "";
let monthlyOtLate = "";
let dailyLate = "";
let hourlyLate = "";
let octRun = "";

const ctxOf = (user: TestUser, role: Role) => ({
  supabase: user.client,
  userId: user.id,
  organisationId: owner.orgId,
  role,
});

async function asReplica<T>(body: () => Promise<T>): Promise<T> {
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    const out = await body();
    await db.query("commit");
    return out;
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

async function addWorker(first: string, rate: Record<string, number | null>): Promise<string> {
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: owner.orgId,
      staff_id: `PL-${randomUUID().slice(0, 6)}`,
      first_name: first,
      last_name: "Labour",
      employment_type: "permanent",
      start_date: "2025-01-06",
      tax_state: "Lagos",
    })
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  const made = await admin.from("pay_rates").insert({
    organisation_id: owner.orgId,
    worker_id: data.id,
    effective_from: "2025-01-06",
    ...rate,
  } as never);
  if (made.error) throw new Error(made.error.message);
  await giveBankDetails(admin, owner.orgId, data.id);
  await asReplica(() =>
    db.query(
      `insert into public.timesheets (organisation_id, worker_id, period_start, period_end)
       values ($1, $2, $3, $4)`,
      [owner.orgId, data.id, OCT_START, OCT_END],
    ),
  );
  return data.id;
}

/** A day (pending or approved), on a rostered shift or not, tagged to the project or not. */
async function addDay(
  workerId: string,
  date: string,
  minutes: number,
  options: { shift?: boolean; ot?: number; tagged: boolean; status: "pending" | "approved" },
): Promise<string> {
  return asReplica(async () => {
    const line = randomUUID();
    let shift: string | null = null;
    let assignment: string | null = null;
    let postId: string | null = null;
    if (options.shift) {
      const contract = randomUUID();
      const post = randomUUID();
      postId = post;
      shift = randomUUID();
      assignment = randomUUID();
      const starts = `${date}T07:00:00+01:00`;
      const ends = `${date}T15:00:00+01:00`;
      await db.query(
        `insert into public.contracts (id, organisation_id, client_id, reference, name, type,
           start_date, vat_applies, status)
         values ($1, $2, $3, $4, 'Guarding', 'manned_post', '2025-01-01', false, 'active')`,
        [contract, owner.orgId, randomUUID(), `PL-${contract.slice(0, 8)}`],
      );
      await db.query(
        `insert into public.posts (id, organisation_id, contract_id, site_id, name, role, band,
           unit, opened_on)
         values ($1, $2, $3, $4, $5, 'Guard', 'Day', 'shift', $6)`,
        [post, owner.orgId, contract, site, `Gate ${post.slice(0, 6)}`, date],
      );
      await db.query(
        `insert into public.shifts (id, organisation_id, post_id, contract_id, site_id,
           shift_date, starts_at, ends_at, required_count)
         values ($1, $2, $3, $4, $5, $6, $7, $8, 1)`,
        [shift, owner.orgId, post, contract, site, date, starts, ends],
      );
      await db.query(
        `insert into public.shift_assignments (id, organisation_id, shift_id, site_id,
           shift_date, worker_id, starts_at, ends_at, status)
         values ($1, $2, $3, $4, $5, $6, $7, $8, 'assigned')`,
        [assignment, owner.orgId, shift, site, date, workerId, starts, ends],
      );
    }
    await db.query(
      `insert into public.timesheet_lines (id, organisation_id, timesheet_id, worker_id,
         work_date, no_shift_punch_id, shift_id, shift_assignment_id, post_id, site_id, scheduled_minutes,
         worked_minutes, ot_minutes, status, exceptions)
       select $1, $2, t.id, $3, $4, case when $5::uuid is null then gen_random_uuid() end, $5,
         $6, $10, $7, case when $5::uuid is null then 0 else $8 end, $8, $11, 'pending', '{}'
       from public.timesheets t where t.organisation_id = $2 and t.worker_id = $3
         and t.period_start = $9`,
      [
        line,
        owner.orgId,
        workerId,
        date,
        shift,
        assignment,
        site,
        minutes,
        OCT_START,
        postId,
        options.ot ?? 0,
      ],
    );
    if (options.status === "approved") await approve(line);
    if (options.tagged) await tag(line, workerId, date, minutes + (options.ot ?? 0));
    return line;
  });
}

/** Approves a day as the screen does: its decision, then its status (inside asReplica). */
async function approve(line: string) {
  await db.query(
    `insert into public.timesheet_decisions (organisation_id, line_id, worker_id, decision,
       actor_id, scheduled_minutes, worked_minutes, late_minutes, early_minutes, ot_minutes,
       exceptions, needs_review)
     select organisation_id, id, worker_id, 'approved', $2, scheduled_minutes, worked_minutes,
       late_minutes, early_minutes, ot_minutes, exceptions, needs_review
     from public.timesheet_lines where id = $1`,
    [line, owner.id],
  );
  await db.query(
    "update public.timesheet_lines set status = 'approved', decided_at = now() where id = $1",
    [line],
  );
}

/** The day's approved Work Unit, tagged to the project. */
async function tag(line: string, workerId: string, date: string, minutes: number) {
  await db.query(
    `insert into public.work_units (organisation_id, contract_id, site_id, post_id, shift_id,
       timesheet_line_id, worker_id, kind, work_date, unit, quantity_minutes, ot_minutes,
       contract_type, billable, approved_decision_id, project_id)
     values ($1, $2, $3, $4, $5, $6, $7, 'shift_post', $8, 'shift', $9, 0, 'manned_post', true,
       $10, $11)`,
    [
      owner.orgId,
      randomUUID(),
      site,
      randomUUID(),
      randomUUID(),
      line,
      workerId,
      date,
      minutes,
      randomUUID(),
      project,
    ],
  );
}

/** Acknowledges the run's warnings, submits it as HR and approves it as Finance. */
async function submitAndApprove(runId: string) {
  const { data: anomalies } = await admin
    .from("payroll_anomalies")
    .select("id, severity")
    .eq("run_id", runId);
  expect(anomalies!.filter((a) => a.severity === "blocking")).toEqual([]);
  if (anomalies!.length > 0) {
    const ack = await hr.client.rpc("acknowledge_payroll_anomalies", {
      p_organisation_id: owner.orgId,
      p_run_id: runId,
      p_anomaly_ids: anomalies!.map((a) => a.id),
    });
    expect(ack.error).toBeNull();
  }
  const sub = await hr.client.rpc("submit_payroll_run", {
    p_organisation_id: owner.orgId,
    p_run_id: runId,
  });
  expect(sub.error).toBeNull();
  await runMutation(ctxOf(finance, "finance"), approveRunSpec, { runId });
}

/** submitAndApprove, then the bank file and the release. */
async function postAndRelease(runId: string) {
  await submitAndApprove(runId);
  // The bank file pays every payslip with net pay; one with ₦0 (an hourly worker with no day in
  // November) is left out with "nothing to pay", as the server's file does.
  const made = await makeBatch(admin, owner.client, owner.orgId, runId, {
    items: (plan: PlanRow[]) =>
      payAll(plan).map((item, i) =>
        plan[i]!.net_kobo === "0"
          ? {
              ...item,
              status: "left_out",
              left_out_reason: "nothing_to_pay",
              bank_name: null,
              bank_code: null,
              account_name: null,
              bank_account_last4: null,
              bank_detail_change_id: null,
              amount_kobo: null,
            }
          : item,
      ),
  });
  expect(made.error).toBeNull();
  expect((await download(owner.client, owner.orgId, made.batchId)).error).toBeNull();
  expect((await release(finance.client, owner.orgId, runId, made.batchId)).error).toBeNull();
}

/**
 * The released employer cost against what the paid days share out (each payslip split once by
 * project, as the budget read), plus what isn't linked to any day; and this project's part.
 */
async function invariant() {
  const { rows } = await db.query<{
    total: string;
    tagged: string;
    untagged: string;
    unlinked: string;
    mine: string;
  }>(
    `with pd as (select * from private.payslip_paid_days($1, date '2999-12-31')),
     slips as (select distinct payslip_id, cost_kobo from pd where basis <> 'none'),
     alloc as (
       select u.pid, u.part
       from slips s
       cross join lateral (
         select array_agg(k.pid order by k.pid is null, k.pid::text collate "C") as pids,
           array_agg(k.m order by k.pid is null, k.pid::text collate "C") as ms
         from (
           select pd.project_id as pid, sum(pd.minutes)::bigint as m
           from pd where pd.payslip_id = s.payslip_id and pd.basis <> 'none'
           group by pd.project_id
         ) k
       ) a
       cross join lateral unnest(a.pids, private.allocate_kobo(s.cost_kobo, a.ms)) as u(pid, part)
     )
     select
       (select coalesce(sum(p.employer_cost_kobo), 0) from public.payslips p
         join public.payroll_runs r on r.id = p.run_id
         where p.organisation_id = $1 and r.status = 'released'
           and r.kind in ('regular', 'off_cycle'))::text as total,
       (select coalesce(sum(part), 0) from alloc where pid is not null)::text as tagged,
       (select coalesce(sum(part), 0) from alloc where pid is null)::text as untagged,
       (select coalesce(sum(cost_kobo), 0) from pd where basis = 'none')::text as unlinked,
       (select coalesce(sum(part), 0) from alloc where pid = $2)::text as mine`,
    [owner.orgId, project],
  );
  const r = rows[0]!;
  return {
    total: BigInt(r.total),
    tagged: BigInt(r.tagged),
    untagged: BigInt(r.untagged),
    unlinked: BigInt(r.unlinked),
    mine: BigInt(r.mine),
  };
}

async function budget(asOf?: string) {
  const { data, error } = await owner.client.rpc("project_budget", {
    p_organisation_id: owner.orgId,
    p_project_id: project,
    ...(asOf ? { p_as_of: asOf } : {}),
  });
  expect(error).toBeNull();
  return toProjectBudget(data);
}

/** Which released payslips' paid days include a line, and the project each counts it on. */
async function paidBy(line: string) {
  const { rows } = await db.query<{ run_id: string; basis: string; project_id: string | null }>(
    `select run_id::text, basis, project_id::text from private.payslip_paid_days($1, date '2999-12-31')
     where line_id = $2 and basis = 'own'`,
    [owner.orgId, line],
  );
  return rows;
}

/** The invariant to the kobo, and the page's labour equal to this project's part. */
async function checkInvariant() {
  // Slice 13.13: every project read at once says the same at every step (a reversal, late days).
  expect(await expectTotalsMatchBudgets(owner.client, db, owner.orgId)).toBeGreaterThan(0);
  const r = await invariant();
  expect(r.tagged + r.untagged + r.unlinked).toBe(r.total);
  expect((await budget()).actual.labourKobo).toBe(r.mine);
  return r;
}

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("ple-owner", "Project Labour Engine Org");
  // Slice PJ.S: these tests use Advanced project tools.
  await useAdvancedProjectTools(owner.orgId);
  await giveRuleSetV1(admin, owner.orgId);
  hr = await createTestUser("ple-hr", "Oluwaseun Adeyemi");
  finance = await createTestUser("ple-fin", "Adaeze Okafor");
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
  ({ id: project } = await runMutation(ctxOf(owner, "owner"), saveProjectSpec, {
    name: "Engine refit",
    projectType: "internal",
    kind: "physical",
    status: "active",
  }));
  site = randomUUID();
  await asReplica(async () => {
    await db.query(
      `insert into public.sites (id, organisation_id, client_id, kind, name)
       values ($1, $2, $3, 'client', 'Engine Site')`,
      [site, owner.orgId, randomUUID()],
    );
  });

  monthly = await addWorker("Musa", {
    pay_type: "monthly" as never,
    basic_kobo: 6_000_000,
    housing_kobo: 3_600_000,
    transport_kobo: 2_400_000,
    other_allowances_kobo: 0,
  } as never);
  daily = await addWorker("Bisi", {
    pay_type: "daily" as never,
    daily_rate_kobo: 1_000_000,
  } as never);
  hourly = await addWorker("Kola", {
    pay_type: "hourly" as never,
    hourly_rate_kobo: 150_000,
  } as never);

  // The monthly worker: a rostered day on the project (the engine names no source for it) and a
  // day with no shift (the engine names it on the salary line); one rostered day still pending.
  await addDay(monthly, "2026-10-08", 480, { shift: true, tagged: true, status: "approved" });
  await addDay(monthly, "2026-10-06", 480, { tagged: false, status: "approved" });
  monthlyLate = await addDay(monthly, "2026-10-09", 480, {
    shift: true,
    tagged: true,
    status: "pending",
  });
  // A rostered day with 2 hours' overtime, still pending (final review L3).
  monthlyOtLate = await addDay(monthly, "2026-10-12", 480, {
    shift: true,
    ot: 120,
    tagged: true,
    status: "pending",
  });
  // The daily worker: two paid days (one on the project) and one still pending.
  await addDay(daily, "2026-10-05", 480, { tagged: true, status: "approved" });
  await addDay(daily, "2026-10-07", 480, { tagged: false, status: "approved" });
  dailyLate = await addDay(daily, "2026-10-09", 480, { tagged: true, status: "pending" });
  // The hourly worker: one day on the project and one still pending (final review L3).
  await addDay(hourly, "2026-10-06", 300, { tagged: true, status: "approved" });
  hourlyLate = await addDay(hourly, "2026-10-09", 240, { tagged: true, status: "pending" });
}, 300_000);

afterAll(async () => {
  await db?.end();
});

describe("project labour on the engine's own sources (third review M-C)", () => {
  it("counts nothing of a reversed run, then the re-run (final review L3)", async () => {
    const first = await runMutation(ctxOf(hr, "hr"), createRunSpec, { periodStart: OCT_START });
    expect(first.calculated).toBe(true);
    await submitAndApprove(first.runId);
    const reversed = await finance.client.rpc("reverse_payroll_run", {
      p_organisation_id: owner.orgId,
      p_run_id: first.runId,
      p_reason: "Wrong cycle",
    });
    expect(reversed.error).toBeNull();
    const approved = await owner.client.rpc("approve_payroll_reversal", {
      p_organisation_id: owner.orgId,
      p_run_id: reversed.data!,
    });
    expect(approved.error).toBeNull();

    // Nothing released: no naira, every tagged approved minute waits.
    const r = await checkInvariant();
    expect(r.total).toBe(0n);
    expect(r.mine).toBe(0n);
    const view = await budget();
    expect(view.actual.labourKobo).toBe(0n);
    expect(view.actual.labourMinutesWaiting).toBe(480 + 480 + 300);
  });

  it("shares October's released cost out to the kobo", async () => {
    const oct = await runMutation(ctxOf(hr, "hr"), createRunSpec, { periodStart: OCT_START });
    expect(oct.calculated).toBe(true);
    octRun = oct.runId;
    await postAndRelease(octRun);

    // The engine named the daily and hourly days, not the monthly worker's rostered day.
    const { rows: sources } = await db.query<{ n: string }>(
      `select count(*)::text as n from public.payslip_sources
       where run_id = $1 and source_kind = 'timesheet_line' and stands`,
      [octRun],
    );
    expect(Number(sources[0]!.n)).toBeGreaterThan(0);

    await expectTotalsMatchBudgets(owner.client, db, owner.orgId);
    const r = await invariant();
    expect(r.total).toBeGreaterThan(0n);
    expect(r.tagged + r.untagged + r.unlinked).toBe(r.total);
    expect(r.unlinked).toBe(0n);
    const view = await budget();
    expect(view.actual.labourKobo).toBe(r.mine);
    expect(view.actual.labourKobo! > 0n).toBe(true);
    expect(view.actual.labourMinutesWaiting).toBe(0);
  });

  it("keeps it to the kobo when days are approved late, and nothing waits after November", async () => {
    const before = await invariant();
    await asReplica(async () => {
      await approve(monthlyLate);
      await approve(monthlyOtLate);
      await approve(dailyLate);
      await approve(hourlyLate);
    });
    // The monthly worker's late days join October's payslip (the salary covered the rostered
    // day). The daily and hourly workers' late days are paid by no payslip yet (final review
    // M1): October's payslips don't take them, so they wait and add no naira.
    expect((await paidBy(monthlyLate)).map((x) => x.run_id)).toEqual([octRun]);
    expect((await paidBy(monthlyOtLate)).map((x) => x.run_id)).toEqual([octRun]);
    expect(await paidBy(dailyLate)).toEqual([]);
    expect(await paidBy(hourlyLate)).toEqual([]);
    let r = await checkInvariant();
    expect(r.total).toBe(before.total);
    expect((await budget()).actual.labourMinutesWaiting).toBe(480 + 240);
    // September's read holds October's run (its period starts 20 September), not November's.
    const september = await budget("2026-09-01");

    const nov = await runMutation(ctxOf(hr, "hr"), createRunSpec, { periodStart: NOV_START });
    expect(nov.calculated).toBe(true);
    await postAndRelease(nov.runId);

    // November's run paid the daily and hourly workers' late days and the overtime as arrears
    // (the engine's own sources), so they now count there as tagged cost; the monthly rostered
    // day stays with October.
    for (const line of [dailyLate, hourlyLate, monthlyOtLate]) {
      expect(await paidBy(line)).toEqual([
        { run_id: nov.runId, basis: "own", project_id: project },
      ]);
    }
    expect((await paidBy(monthlyLate)).map((x) => x.run_id)).toEqual([octRun]);
    r = await checkInvariant();
    expect(r.total).toBeGreaterThan(before.total);
    expect(r.mine).toBeGreaterThan(before.mine);
    expect((await budget()).actual.labourMinutesWaiting).toBe(0);

    // Final review L2: a later run never changes an earlier month's read.
    const septemberAfter = await budget("2026-09-01");
    expect(septemberAfter.actual.labourKobo).toBe(september.actual.labourKobo);
    expect(septemberAfter.actual.labourMinutesWaiting).toBe(september.actual.labourMinutesWaiting);
  });
});
