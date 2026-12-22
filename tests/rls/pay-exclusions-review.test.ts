/**
 * Slice 12.4 "People not paid through payroll", the review's rules (docs/PHASE_12.md "Review fixes"),
 * against the real database with the real engine:
 * - late days follow what the posted run did, never today's versions or pay calendar: a cycle that
 *   left someone out is never arrears, one they were paid here in stays owed, and only a missed-worker
 *   run pays a returned cycle;
 * - a return is named, with why and by whom, and an unpaid returned cycle is said on every run;
 * - back on a draft made without them, they get their loan instalment and reversed-run items;
 * - who counts as having changed a run; a custom role that hides Payroll; a super admin;
 * - everyone else's payslips are the same to the kobo; two connections can't cross.
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runMutation } from "@/server/identity/mutate";
import {
  loadBroughtBack,
  loadLeftOut,
  loadPayExclusionView,
  previewPayExclusion,
} from "@/server/payroll/pay-exclusions";
import {
  approveRunSpec,
  createOffCycleRunSpec,
  createRunSpec,
  previewApprove,
  previewSubmit,
  recalculateRunSpec,
  submitRunSpec,
} from "@/server/payroll/runs";
import type { Database } from "@/types/db";

import { giveBankDetails, releaseThroughBankFile } from "./helpers/payout";
import { addPayrollWorker } from "./helpers/payroll";
import {
  adminClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  liveClaims,
  loadLocalEnv,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

type Role = Database["public"]["Enums"]["membership_role"];

let admin: Client;
let db: pg.Client;
/** Three pay cycles from the 20th: two finished ones and the current one. */
let first: { start: string; end: string };
let second: { start: string; end: string };
let current: { start: string; end: string };

interface Co {
  owner: TenantUser;
  hr: TestUser;
  finance: TestUser;
}

function shift(date: string, months: number, days = 0): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1 + months, d + days)).toISOString().slice(0, 10);
}
const cycleFrom = (start: string) => ({ start, end: shift(start, 1, -1) });
const code = (r: { error: { code: string } | null }) => r.error?.code ?? null;
const ctxOf = (user: TestUser, role: Role, orgId: string) => ({
  supabase: user.client,
  userId: user.id,
  organisationId: orgId,
  role,
});

async function company(tag: string): Promise<Co> {
  const owner = await createTenantUser(`pxr-${tag}`, `Exclusion Review ${tag}`);
  const hr = await createTestUser(`pxr-${tag}-hr`);
  const finance = await createTestUser(`pxr-${tag}-fin`);
  for (const [user, role] of [
    [hr, "hr"],
    [finance, "finance"],
  ] as const) {
    const made = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: user.id,
      role,
    });
    expect(made.error).toBeNull();
  }
  return { owner, hr, finance };
}

const exclude = (
  co: Co,
  by: TestUser,
  workerId: string,
  from: string,
  excluded = true,
  reason = "Paid by the head office",
) =>
  by.client.rpc("set_worker_pay_exclusion", {
    p_organisation_id: co.owner.orgId,
    p_worker_id: workerId,
    p_excluded: excluded,
    p_effective_from: from,
    p_reason: reason,
    p_dry_run: false,
  });

const preview = (co: Co, workerId: string, from: string, excluded: boolean) =>
  previewPayExclusion(ctxOf(co.hr, "hr", co.owner.orgId), {
    workerId,
    excluded,
    effectiveFrom: from,
    reason: "Moved",
  });

async function monthly(co: Co, firstName: string, extra: Record<string, unknown> = {}) {
  const { workerId } = await addPayrollWorker(admin, co.owner.orgId, {
    first_name: firstName,
    ...extra,
  });
  await giveBankDetails(admin, co.owner.orgId, workerId);
  return workerId;
}

async function daily(co: Co, firstName: string): Promise<string> {
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: co.owner.orgId,
      staff_id: `PXR-${firstName}`,
      first_name: firstName,
      last_name: "Okoro",
      employment_type: "permanent",
      start_date: "2025-01-06",
      tax_state: "Lagos",
    })
    .select("id")
    .single();
  expect(error).toBeNull();
  const rate = await admin.from("pay_rates").insert({
    organisation_id: co.owner.orgId,
    worker_id: data!.id,
    pay_type: "daily",
    daily_rate_kobo: 1_000_000,
    effective_from: "2025-01-06",
  } as never);
  expect(rate.error).toBeNull();
  await giveBankDetails(admin, co.owner.orgId, data!.id);
  return data!.id;
}

/** As the table's owner with triggers off: for states other slices' own tests reach. */
async function asReplica(run: () => Promise<void>) {
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    await run();
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

const approvedDay = (co: Co, workerId: string, date: string) =>
  asReplica(async () => {
    await db.query(
      `insert into public.timesheets (organisation_id, worker_id, period_start, period_end)
       values ($1, $2, private.timesheet_period_start($3::date, 20),
               private.timesheet_period_end(private.timesheet_period_start($3::date, 20)))
       on conflict (organisation_id, worker_id, period_start) do nothing`,
      [co.owner.orgId, workerId, date],
    );
    await db.query(
      `insert into public.timesheet_lines (id, organisation_id, timesheet_id, worker_id, work_date,
         no_shift_punch_id, scheduled_minutes, worked_minutes, ot_minutes, status, exceptions)
       select gen_random_uuid(), $1, t.id, $2, $3::date, gen_random_uuid(), 0, 480, 0, 'pending', '{}'
       from public.timesheets t
       where t.organisation_id = $1 and t.worker_id = $2
         and t.period_start = private.timesheet_period_start($3::date, 20)`,
      [co.owner.orgId, workerId, date],
    );
    // A day of a posted cycle may still be approved late (it becomes arrears), as here.
    await db.query(
      `update public.timesheet_lines set status = 'approved'
       where organisation_id = $1 and worker_id = $2 and work_date = $3`,
      [co.owner.orgId, workerId, date],
    );
  });

const create = async (co: Co, start: string) =>
  (await runMutation(ctxOf(co.hr, "hr", co.owner.orgId), createRunSpec, { periodStart: start }))
    .runId;
const recalculate = (co: Co, runId: string) =>
  runMutation(ctxOf(co.hr, "hr", co.owner.orgId), recalculateRunSpec, { runId });

async function submit(co: Co, runId: string) {
  const { data } = await admin
    .from("payroll_anomalies")
    .select("id, severity")
    .eq("run_id", runId)
    .is("acknowledged_at", null);
  expect(data!.filter((a) => a.severity === "blocking")).toEqual([]);
  if (data!.length > 0) {
    const ack = await co.hr.client.rpc("acknowledge_payroll_anomalies", {
      p_organisation_id: co.owner.orgId,
      p_run_id: runId,
      p_anomaly_ids: data!.map((a) => a.id),
    });
    expect(ack.error).toBeNull();
  }
  await runMutation(ctxOf(co.hr, "hr", co.owner.orgId), submitRunSpec, { runId });
}
const approve = (co: Co, runId: string) =>
  runMutation(ctxOf(co.finance, "finance", co.owner.orgId), approveRunSpec, { runId });
async function post(co: Co, start: string): Promise<string> {
  const runId = await create(co, start);
  await submit(co, runId);
  await approve(co, runId);
  return runId;
}

async function slip(runId: string, workerId: string) {
  const { data } = await admin
    .from("payslips")
    .select("gross_kobo::text")
    .eq("run_id", runId)
    .eq("worker_id", workerId)
    .maybeSingle();
  return (data as unknown as { gross_kobo: string } | null)?.gross_kobo ?? null;
}

async function anomaly(runId: string, name: string) {
  const { data } = await admin
    .from("payroll_anomalies")
    .select("worker_id, severity, detail")
    .eq("run_id", runId)
    .eq("code", name);
  return data!;
}

async function arrears(co: Co, start: string, workerId: string): Promise<string[]> {
  const { data, error } = await co.hr.client.rpc("payroll_inputs", {
    p_organisation_id: co.owner.orgId,
    p_period_start: start,
  });
  expect(error).toBeNull();
  const doc = data as unknown as {
    workers: { worker_id: string; arrears: { work_date: string }[] }[];
  };
  return (doc.workers.find((w) => w.worker_id === workerId)?.arrears ?? []).map((a) => a.work_date);
}

async function touchers(co: Co, runId: string): Promise<string[]> {
  const { rows } = await db.query<{ t: string[] }>(
    "select private.payroll_run_touchers($1, $2)::text[] as t",
    [co.owner.orgId, runId],
  );
  return rows[0]!.t;
}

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
  current = cycleFrom(rows[0]!.s);
  second = cycleFrom(shift(current.start, -1));
  first = cycleFrom(shift(current.start, -2));
});

afterAll(async () => {
  await db?.end();
});

describe("late days follow what the posted run did", () => {
  let co: Co;
  let chidi = "";
  let bisi = "";
  let secondRun = "";
  let currentRun = "";
  const day = (c: { start: string }, n: number) => shift(c.start, 0, n);

  beforeAll(async () => {
    co = await company("days");
    chidi = await daily(co, "Chidi");
    bisi = await monthly(co, "Bisi");
    await approvedDay(co, chidi, day(first, 1));
    await post(co, first.start);
    // Approved late, after the first cycle was paid: owed here.
    await approvedDay(co, chidi, day(first, 2));
  });

  it("says those days stay owed here, before they stop and on the run", async () => {
    const p = await preview(co, chidi, second.start, true);
    expect(p.summary).toContain("1 day from earlier pay cycles is still owed here");
    expect(p.summary).toContain("Don't pay it outside");
    expect(p.summary).not.toContain("1 day still owed from earlier pay cycles: pay these yourself");
    expect(p.changes).toContainEqual({ label: "Still owed here", after: "1 day" });
    expect((await exclude(co, co.hr, chidi, second.start)).error).toBeNull();
    // Worked and approved while paid elsewhere, a week into the cycle.
    await approvedDay(co, chidi, day(second, 7));
    secondRun = await create(co, second.start);
    expect(await slip(secondRun, chidi)).toBeNull();
    expect(await anomaly(secondRun, "not_paid_here_has_days")).toEqual([
      {
        worker_id: chidi,
        severity: "warning",
        detail: { approved_days: 1, leave_days: 0, earlier_days: 1 },
      },
    ]);
    await submit(co, secondRun);
    await approve(co, secondRun);
    const { data: kept } = await admin
      .from("audit_log")
      .select("after")
      .eq("entity_id", secondRun)
      .eq("action", "payroll.run_left_out");
    const left = await loadLeftOut(co.finance.client, co.owner.orgId, second.start, secondRun);
    const people = (kept![0]!.after as { people: { worker_id: string }[] }).people;
    expect(people.map((x) => x.worker_id)).toEqual(left.map((x) => x.workerId));
  });

  it("pays them on return, and never the days settled outside", async () => {
    const p = await preview(co, chidi, current.start, false);
    expect(p.changes).toContainEqual({ label: "Paid on the next run", after: "1 day" });
    expect(p.changes).toContainEqual({ label: "Stays unpaid here", after: "1 day" });
    expect(p.changes.map((c) => c.label)).not.toContain("Needs a missed-worker run");
    expect((await exclude(co, co.hr, chidi, current.start, false, "Moved back")).error).toBeNull();
    expect(await arrears(co, current.start, chidi)).toEqual([day(first, 2)]);
  });

  it("whatever the pay calendar says today", async () => {
    // From the 1st: a day in the left-out cycle now belongs to a month that started before it.
    const start = `${shift(current.start, 1).slice(0, 7)}-01`;
    const set = (d: number) =>
      asReplica(async () => {
        await db.query("update public.organisations set pay_cycle_start_day = $2 where id = $1", [
          co.owner.orgId,
          d,
        ]);
      });
    await set(1);
    try {
      expect(await arrears(co, start, chidi)).toEqual([day(first, 2)]);
    } finally {
      await set(20);
    }
  });

  it("a backdated return names the cycle a missed-worker run must pay, and turns nothing into arrears", async () => {
    const p = await preview(co, chidi, second.start, false);
    expect(p.summary).toContain("only a missed-worker run does");
    expect(p.changes.map((c) => c.label)).toContain("Needs a missed-worker run");
    expect(
      (await exclude(co, co.hr, chidi, second.start, false, "Never moved after all")).error,
    ).toBeNull();
    expect(await arrears(co, current.start, chidi)).toEqual([day(first, 2)]);

    currentRun = await create(co, current.start);
    // The late day from the first cycle, and nothing of the second.
    expect(await slip(currentRun, chidi)).toBe("1000000");
    expect(await anomaly(currentRun, "paid_here_again")).toEqual([
      {
        worker_id: chidi,
        severity: "warning",
        detail: { since: second.start, missed: [`${second.start}/${second.end}/1`] },
      },
    ]);
    const back = await loadBroughtBack(
      co.finance.client,
      co.owner.orgId,
      current.start,
      currentRun,
    );
    expect(back).toMatchObject([
      {
        workerId: chidi,
        since: second.start,
        reason: "Never moved after all",
        sinceLast: true,
        missed: [{ start: second.start, end: second.end, days: 1 }],
        owedDays: 1,
      },
    ]);
    const label = `Paid here again: Chidi Okoro (PXR-Chidi)`;
    const s = await previewSubmit(ctxOf(co.hr, "hr", co.owner.orgId), { runId: currentRun });
    expect(s.summary).toContain("1 person paid here again");
    expect(s.changes.find((c) => c.label === label)?.after).toContain("Never moved after all");
    await submit(co, currentRun);
    const a = await previewApprove(ctxOf(co.finance, "finance", co.owner.orgId), {
      runId: currentRun,
    } as never);
    expect(a.changes.find((c) => c.label === label)?.after).toContain("missed-worker run");
    // A Lira card gets one short row, without the reason.
    expect(JSON.stringify(a.cardChanges)).not.toContain("Never moved after all");
    expect(a.cardChanges!.every((c) => c.after.length <= 200)).toBe(true);
    await approve(co, currentRun);
    expect(await slip(currentRun, bisi)).toBe("12000000");
  });

  it("goes on reminding HR until the missed-worker run is approved, then late days are normal", async () => {
    const next = shift(current.start, 1);
    const remind = async () =>
      (await loadBroughtBack(co.hr.client, co.owner.orgId, next, null)).map((x) => [
        x.workerId,
        x.sinceLast,
        x.missed.length,
      ]);
    expect(await remind()).toEqual([[chidi, false, 1]]);
    // A later day in that cycle still isn't arrears.
    await approvedDay(co, chidi, day(second, 8));
    expect(await arrears(co, next, chidi)).toEqual([]);

    const missed = await runMutation(ctxOf(co.hr, "hr", co.owner.orgId), createOffCycleRunSpec, {
      periodStart: second.start,
      reason: "missed_worker",
      workerIds: [chidi],
      payDate: current.end,
      note: "Left out by mistake",
    } as never);
    expect(await slip(missed.runId, chidi)).toBe("2000000");
    expect(await remind()).toEqual([[chidi, false, 1]]);
    await submit(co, missed.runId);
    await approve(co, missed.runId);
    expect(await remind()).toEqual([]);
    await approvedDay(co, chidi, day(second, 9));
    expect(await arrears(co, next, chidi)).toEqual([day(second, 9)]);
    // Every day was paid once: two payslips of the first and current runs, one of two days here.
    const { rows } = await db.query<{ n: number; d: number }>(
      `select count(*)::int as n, count(distinct source_id)::int as d from public.payslip_sources
       where organisation_id = $1 and worker_id = $2 and source_kind = 'timesheet_line' and stands`,
      [co.owner.orgId, chidi],
    );
    expect(rows[0]).toEqual({ n: 4, d: 4 });
  });

  it("a new stop says which planned return it cancels", async () => {
    const co2 = await company("plan");
    const w = await monthly(co2, "Planned");
    expect((await exclude(co2, co2.hr, w, current.start)).error).toBeNull();
    const later = shift(current.start, 3);
    expect((await exclude(co2, co2.hr, w, later, false)).error).toBeNull();
    const p = await preview(co2, w, shift(current.start, 1), true);
    expect(p.summary).toContain("This cancels the planned return from");
    const early = await preview(co2, w, shift(current.start, 1), false);
    expect(early.changes.map((c) => c.label)).not.toContain("Cancels");
    // The page offers a return from each cycle they're out in, and only those.
    const view = await loadPayExclusionView(co2.hr.client, co2.owner.orgId, w, current.start);
    expect(view.outCycles.map((c) => c.start)).toEqual(
      [0, 1, 2].map((n) => shift(current.start, n)),
    );
    expect((await exclude(co2, co2.hr, w, shift(current.start, -9))).error).toBeNull();
    const far = await loadPayExclusionView(co2.hr.client, co2.owner.orgId, w, current.start);
    expect(far.outCycles[0]!.start).toBe(shift(current.start, -9));
    expect(far.outCycles.at(-1)!.start).toBe(shift(current.start, 12));
  });

  it("an off-cycle run that holds them refuses a start", async () => {
    const co3 = await company("held");
    const w = await monthly(co3, "Held");
    await post(co3, first.start);
    const off = await co3.hr.client.rpc("create_off_cycle_run", {
      p_organisation_id: co3.owner.orgId,
      p_period_start: second.start,
      p_pay_date: second.end,
      p_reason: "one_off",
      p_note: "A bonus",
      p_worker_ids: [w],
    });
    expect(off.error).toBeNull();
    expect(code(await exclude(co3, co3.hr, w, second.start))).toBe("MLNP5");
  });
});

describe("back on a draft made without them", () => {
  it("they get the reversed run's items and the next instalment, once", async () => {
    const co = await company("items");
    const musa = await monthly(co, "Musa");
    const ngozi = await monthly(co, "Ngozi");
    const add = async (
      runId: string,
      workerId: string,
      over: Record<string, unknown> = {},
    ): Promise<void> => {
      const r = await co.hr.client.rpc("add_payroll_adjustment", {
        p_organisation_id: co.owner.orgId,
        p_run_id: runId,
        p_worker_id: workerId,
        p_kind: "deduction",
        p_label: "Loan",
        p_amount_kobo: "500000",
        p_reason: "Staff loan",
        p_pensionable: false,
        p_taxable: false,
        p_instalments: 3,
        p_deduction_basis: "loan_or_advance",
        ...over,
      } as never);
      expect(r.error).toBeNull();
    };
    const itemsOn = async (runId: string, workerId: string) =>
      (
        await admin
          .from("payroll_adjustments")
          .select("label, instalment_number, instalment_count, created_by")
          .eq("run_id", runId)
          .eq("worker_id", workerId)
          .order("label")
      ).data!;

    const one = await create(co, first.start);
    await add(one, musa);
    await add(one, ngozi);
    await recalculate(co, one);
    await submit(co, one);
    await approve(co, one);

    // Ngozi is out of the second cycle from the start; Musa has a bonus on a run then reversed.
    expect((await exclude(co, co.hr, ngozi, second.start)).error).toBeNull();
    const two = await create(co, second.start);
    await add(two, musa, {
      p_kind: "earning",
      p_label: "Bonus",
      p_taxable: true,
      p_instalments: 1,
      p_deduction_basis: undefined,
    });
    await recalculate(co, two);
    await submit(co, two);
    await approve(co, two);
    const reversed = await co.owner.client.rpc("reverse_payroll_run", {
      p_organisation_id: co.owner.orgId,
      p_run_id: two,
      p_reason: "Wrong pay date",
    });
    expect(reversed.error).toBeNull();
    const agreed = await co.finance.client.rpc("approve_payroll_reversal", {
      p_organisation_id: co.owner.orgId,
      p_run_id: reversed.data as unknown as string,
    });
    expect(agreed.error).toBeNull();
    expect((await exclude(co, co.hr, musa, second.start)).error).toBeNull();
    const again = await create(co, second.start);
    expect(await itemsOn(again, musa)).toEqual([]);
    expect(await itemsOn(again, ngozi)).toEqual([]);

    const p = await preview(co, musa, second.start, false);
    expect(p.summary).toContain("2 items go back onto the draft run");
    for (const w of [musa, ngozi]) {
      expect((await exclude(co, co.owner, w, second.start, false)).error).toBeNull();
    }
    expect(await itemsOn(again, musa)).toEqual([
      { label: "Bonus", instalment_number: 1, instalment_count: 1, created_by: co.owner.id },
      { label: "Loan", instalment_number: 2, instalment_count: 3, created_by: co.owner.id },
    ]);
    expect(await itemsOn(again, ngozi)).toEqual([
      { label: "Loan", instalment_number: 2, instalment_count: 3, created_by: co.owner.id },
    ]);
    await recalculate(co, again);
    expect(await slip(again, musa)).toBe("12500000");
    expect(await anomaly(again, "recurring_not_carried")).toEqual([]);
  });
});

describe("PAYE after months paid elsewhere in the middle of the tax year", () => {
  it("is a warning on the run, and an opening balance is refused", async () => {
    const co = await company("paye");
    const w = await monthly(co, "Emeka");
    await monthly(co, "Ada");
    const { data: pays } = await co.hr.client.rpc("payroll_period", {
      p_organisation_id: co.owner.orgId,
      p_date: current.start,
    });
    // Three cycles paid in one calendar year, the last of them this one or up to 2 back.
    const paid = (n: number) => shift(pays![0]!.pay_date, n).slice(0, 4);
    const back = [0, 1, 2].find((n) => paid(-n) === paid(-n - 2))!;
    const at = (n: number) => shift(current.start, n - 2 - back);
    await post(co, at(0));
    expect((await exclude(co, co.hr, w, at(1))).error).toBeNull();
    await post(co, at(1));
    expect((await exclude(co, co.hr, w, at(2), false)).error).toBeNull();
    const run = await create(co, at(2));
    const gap = cycleFrom(at(1));
    expect(await anomaly(run, "paye_gap_outside")).toEqual([
      { worker_id: w, severity: "warning", detail: { gap: [`${gap.start}/${gap.end}`] } },
    ]);
    const opening = await co.hr.client.rpc("record_payroll_opening_balance", {
      p_organisation_id: co.owner.orgId,
      p_worker_id: w,
      p_tax_year: Number(paid(-back)),
      p_as_of_month: `${shift(pays![0]!.pay_date, -back - 1).slice(0, 7)}-01`,
      p_gross_kobo: "12000000",
      p_chargeable_kobo: "11000000",
      p_paye_kobo: "1000000",
      p_pension_kobo: "960000",
      p_reason: "Paid by the head office",
    } as never);
    expect(opening.error?.code).toBe("MLYA3");
  });
});

describe("who counts as having changed a run", () => {
  it("each author since the last approved run that listed the person, and nobody after approval", async () => {
    const co = await company("touch");
    const w = await monthly(co, "Musa");
    await monthly(co, "Ada");
    // Not employed until the second cycle: the first run never listed them.
    const later = await monthly(co, "Later");
    await asReplica(async () => {
      await db.query("update public.workers set start_date = $2 where id = $1", [
        later,
        second.start,
      ]);
    });
    expect((await exclude(co, co.owner, later, first.start)).error).toBeNull();
    const one = await post(co, first.start);
    expect(await touchers(co, one)).toContain(co.owner.id);
    // A second author's return over the owner's stop: both count, not only the newest.
    const w2 = await monthly(co, "Two");
    expect((await exclude(co, co.owner, w2, second.start)).error).toBeNull();
    expect((await exclude(co, co.hr, w2, second.start, false)).error).toBeNull();
    const two = await create(co, second.start);
    // The first run was approved after the owner's word about Later, but never listed them.
    expect(await touchers(co, two)).toContain(co.owner.id);
    await submit(co, two);
    await expect(
      runMutation(ctxOf(co.owner, "owner", co.owner.orgId), approveRunSpec, { runId: two }),
    ).rejects.toThrow();
    await approve(co, two);
    // The second listed Later and Two, so the owner is clear of the next one until they change it.
    const three = await create(co, current.start);
    expect(await touchers(co, three)).not.toContain(co.owner.id);
    // Someone who only writes a return after a run is approved never changed that run.
    const extra = await createTestUser("pxr-touch-hr2");
    await insertMembership(admin, {
      organisation_id: co.owner.orgId,
      user_id: extra.id,
      role: "hr",
    });
    expect((await exclude(co, co.hr, w, current.start)).error).toBeNull();
    expect((await exclude(co, extra, later, second.start, false)).error).toBeNull();
    expect(await touchers(co, two)).not.toContain(extra.id);
    expect(await touchers(co, three)).toContain(extra.id);
  });

  it("one owner and one Finance person can still finish a run", async () => {
    const owner = await createTenantUser("pxr-small", "Exclusion Small Co");
    const finance = await createTestUser("pxr-small-fin");
    await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: finance.id,
      role: "finance",
    });
    // The owner does HR's part.
    const co: Co = { owner, hr: owner, finance };
    const w = await monthly(co, "Musa");
    await monthly(co, "Ada");
    expect((await exclude(co, owner, w, first.start)).error).toBeNull();
    expect((await exclude(co, owner, w, first.start, false)).error).toBeNull();
    expect((await exclude(co, owner, w, first.start)).error).toBeNull();
    const asOwner = ctxOf(owner, "owner", owner.orgId);
    const { runId } = await runMutation(asOwner, createRunSpec, { periodStart: first.start });
    const { data } = await admin.from("payroll_anomalies").select("id").eq("run_id", runId);
    if (data!.length > 0) {
      await owner.client.rpc("acknowledge_payroll_anomalies", {
        p_organisation_id: owner.orgId,
        p_run_id: runId,
        p_anomaly_ids: data!.map((a) => a.id),
      });
    }
    await runMutation(asOwner, submitRunSpec, { runId });
    const finishable = async () =>
      (
        await owner.client.rpc("payroll_run_finishable", {
          p_organisation_id: owner.orgId,
          p_run_id: runId,
        })
      ).data;
    expect(await finishable()).toBe("yes");
    await approve(co, runId);
    expect(await finishable()).toBe("yes");
    await releaseThroughBankFile(admin, owner, runId, finance);
    const { data: done } = await admin
      .from("payroll_runs")
      .select("status")
      .eq("id", runId)
      .single();
    expect(done!.status).toBe("released");
  });

  it("a super admin may set one; a custom role that hides Payroll neither sets nor reads them", async () => {
    const co = await company("roles");
    const w = await monthly(co, "Musa");
    const join = async (user: TestUser, role: Role, customRoleId?: string) => {
      const { data: token, error } = await co.owner.client.rpc("create_membership_invite", {
        p_organisation_id: co.owner.orgId,
        p_email: user.email,
        p_role: role,
        ...(customRoleId ? { p_custom_role_id: customRoleId } : {}),
      });
      expect(error).toBeNull();
      const ok = await user.client.rpc("accept_membership_invite", { p_token: token! });
      expect(ok.error).toBeNull();
    };
    const boss = await createTestUser("pxr-roles-super");
    await join(boss, "super_admin");
    expect((await exclude(co, boss, w, first.start)).error).toBeNull();

    const role = await co.owner.client.rpc("create_custom_role", {
      p_organisation_id: co.owner.orgId,
      p_name: "People only",
      p_packs: ["hr"],
      p_areas: ["people"],
    });
    expect(role.error).toBeNull();
    const plain = await createTestUser("pxr-roles-custom");
    const roleId = role.data as unknown as { id?: string } | string as { id?: string } | string;
    await join(plain, "custom", typeof roleId === "string" ? roleId : roleId.id);
    expect(code(await exclude(co, plain, w, first.start, false))).toBe("MLAR1");
    const rows = async (c: Client) =>
      (await c.from("worker_pay_exclusions").select("id").eq("organisation_id", co.owner.orgId))
        .data?.length ?? 0;
    expect(await rows(co.hr.client)).toBe(1);
    expect(await rows(plain.client)).toBe(0);
    for (const fn of ["payroll_left_out", "payroll_brought_back"] as const) {
      const args = { p_organisation_id: co.owner.orgId, p_period_start: first.start };
      expect((await plain.client.rpc(fn, args)).error?.code).toBe("MLAR1");
      expect((await co.finance.client.rpc(fn, args)).error).toBeNull();
    }
  });
});

describe("everyone else", () => {
  it("is paid the same to the kobo when someone is left out", async () => {
    const co = await company("same");
    const people = [await monthly(co, "Ada"), await monthly(co, "Bisi"), await daily(co, "Dayo")];
    for (let i = 0; i < 6; i++) people.push(await monthly(co, `Staff${i}`));
    const out = await monthly(co, "Musa");
    await approvedDay(co, people[2]!, shift(first.start, 0, 1));
    const run = await create(co, first.start);
    const slips = async () =>
      (
        await db.query(
          `select to_jsonb(s) - 'id' - 'created_at' - 'updated_at' as slip,
             (select jsonb_agg(to_jsonb(l) - 'id' - 'payslip_id' - 'created_at' order by l.position)
              from public.payslip_lines l where l.payslip_id = s.id) as lines
           from public.payslips s where s.run_id = $1 and s.worker_id = any ($2)
           order by s.worker_id`,
          [run, people],
        )
      ).rows;
    const before = await slips();
    expect(before).toHaveLength(people.length);
    expect((await exclude(co, co.hr, out, first.start)).error).toBeNull();
    await recalculate(co, run);
    expect(await slip(run, out)).toBeNull();
    expect(await slips()).toEqual(before);
  });
});

describe("two connections", () => {
  let co: Co;
  let w = "";
  let run = "";
  let one: pg.Client;

  /** `sql` on a connection of its own, signed in as `user`, inside an open transaction. */
  async function begin(user: TestUser) {
    await one.query("begin");
    const claims = await liveClaims(one, { sub: user.id, role: "authenticated" });
    await one.query("select set_config('request.jwt.claims', $1, true)", [claims]);
    await one.query("set local role authenticated");
  }
  const settled = async (p: PromiseLike<unknown>) => {
    let done = false;
    void Promise.resolve(p).then(() => (done = true));
    await new Promise((r) => setTimeout(r, 700));
    return done;
  };

  beforeAll(async () => {
    one = await pgClient();
    co = await company("race");
    w = await monthly(co, "Musa");
    await monthly(co, "Ada");
    run = await create(co, first.start);
    const { data } = await admin.from("payroll_anomalies").select("id").eq("run_id", run);
    await co.hr.client.rpc("acknowledge_payroll_anomalies", {
      p_organisation_id: co.owner.orgId,
      p_run_id: run,
      p_anomaly_ids: data!.map((a) => a.id),
    });
  });
  afterAll(async () => {
    await one?.end();
  });

  it("a submit waits for a change being written, and is then refused", async () => {
    await begin(co.hr);
    await one.query(
      "select public.set_worker_pay_exclusion($1, $2, true, $3, 'Paid by the head office')",
      [co.owner.orgId, w, first.start],
    );
    const submitting = Promise.resolve(
      co.hr.client.rpc("submit_payroll_run", { p_organisation_id: co.owner.orgId, p_run_id: run }),
    );
    expect(await settled(submitting)).toBe(false);
    await one.query("commit");
    expect((await submitting).error?.code).toBe("MLPRD");
  });

  it("a change waits for a submit being written, and is then refused", async () => {
    await recalculate(co, run);
    const { data } = await admin
      .from("payroll_anomalies")
      .select("id")
      .eq("run_id", run)
      .is("acknowledged_at", null);
    if (data!.length > 0) {
      await co.hr.client.rpc("acknowledge_payroll_anomalies", {
        p_organisation_id: co.owner.orgId,
        p_run_id: run,
        p_anomaly_ids: data!.map((a) => a.id),
      });
    }
    await begin(co.hr);
    await one.query("select public.submit_payroll_run($1, $2)", [co.owner.orgId, run]);
    const changing = Promise.resolve(exclude(co, co.owner, w, first.start, false));
    expect(await settled(changing)).toBe(false);
    await one.query("commit");
    expect(code(await changing)).toBe("MLNP3");
    // And a start for someone else finds it submitted too.
    expect(code(await exclude(co, co.owner, w, first.start))).toBe("MLNP3");
  });
});
