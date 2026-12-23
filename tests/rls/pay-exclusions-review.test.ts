/**
 * Slice 12.4 "People not paid through payroll", the review's rules (docs/PHASE_12.md "Review fixes"),
 * against the real database with the real engine:
 * - late days follow what the posted run did, never today's versions or pay calendar: a cycle that
 *   left someone out is never arrears, one they were paid here in stays owed, and only a missed-worker
 *   run pays a returned cycle;
 * - a return is named, with why and by whom, and an unpaid returned cycle is said on every run;
 * - back on a draft made without them, they get their loan instalment and reversed-run items;
 * - pay settled outside is one insert-only record; until then nothing owed or missed drops off;
 * - who counts as having changed a run; a custom role that hides Payroll; a super admin;
 * - everyone else's payslips are the same to the kobo; two connections can't cross.
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ALL_MODULES_ON } from "@/lib/modules";
import { findCapability } from "@/server/capabilities/registry";
import { runMutation } from "@/server/identity/mutate";
import { proposeCard } from "@/server/lira/cards";
import type { LiraToolContext } from "@/server/lira/tools";
import {
  loadBroughtBack,
  loadLeftOut,
  loadPayExclusionView,
  paySettlementSpec,
  previewPaySettlement,
  previewPayExclusion,
  SETTLED_FOR_MODEL,
} from "@/server/payroll/pay-exclusions";
import { previewReverse } from "@/server/payroll/reversal";
import { calculateRun, saveCalculation } from "@/server/payroll/run";
import { loadRun } from "@/server/payroll/run-data";
import {
  approveRunSpec,
  createOffCycleRunSpec,
  createRunSpec,
  previewApprove,
  previewCreateOffCycleRun,
  previewCreateRun,
  previewSubmit,
  recalculateRunSpec,
  submitRunSpec,
  targetOf,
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
    noApproverKnown: false,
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

const approvedDay = (co: Co, workerId: string, date: string, overtime = 0) =>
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
       select gen_random_uuid(), $1, t.id, $2, $3::date, gen_random_uuid(), 0, 480, $4, 'pending', '{}'
       from public.timesheets t
       where t.organisation_id = $1 and t.worker_id = $2
         and t.period_start = private.timesheet_period_start($3::date, 20)`,
      [co.owner.orgId, workerId, date, overtime],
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
    expect(p.changes.map((c) => c.label)).not.toContain("Still to pay or settle");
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
    expect(p.summary).toContain("pay it on a missed-worker run");
    expect(p.changes.map((c) => c.label)).toContain("Still to pay or settle");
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
        detail: {
          since: second.start,
          excluded: false,
          missed: [`${second.start}/${second.end}/1`],
          old_days: 0,
          settled: 0,
        },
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
        missed: [{ start: second.start, end: second.end, days: 1, canRun: true }],
        owedDays: 1,
      },
    ]);
    const label = `Paid here again: Chidi Okoro (PXR-Chidi)`;
    const s = await previewSubmit(ctxOf(co.hr, "hr", co.owner.orgId), { runId: currentRun });
    expect(s.summary).toContain("1 person paid outside Metalira before");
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

    const offCycle = {
      periodStart: second.start,
      reason: "missed_worker",
      workerIds: [chidi],
      payDate: current.end,
      note: "Left out by mistake",
    } as never;
    // Whoever prepares and approves it sees that the approved run left them out, by whom and why.
    const label = "Was paid outside in this cycle: Chidi Okoro (PXR-Chidi)";
    const says = "left them out as paid outside Metalira: Paid by the head office. Set by";
    const before = await previewCreateOffCycleRun(ctxOf(co.hr, "hr", co.owner.orgId), offCycle);
    expect(before.changes.find((c) => c.label === label)?.after).toContain(says);
    const missed = await runMutation(
      ctxOf(co.hr, "hr", co.owner.orgId),
      createOffCycleRunSpec,
      offCycle,
    );
    expect(await slip(missed.runId, chidi)).toBe("2000000");
    expect(await anomaly(missed.runId, "was_paid_outside")).toMatchObject([
      {
        worker_id: chidi,
        severity: "warning",
        detail: {
          cycle: [`${second.start}/${second.end}`],
          reason: "Paid by the head office",
        },
      },
    ]);
    expect(await remind()).toEqual([[chidi, false, 1]]);
    await submit(co, missed.runId);
    const agreed = await previewApprove(ctxOf(co.finance, "finance", co.owner.orgId), {
      runId: missed.runId,
    } as never);
    expect(agreed.changes.find((c) => c.label === label)?.after).toContain(says);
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
  it("only those who changed what the last approved run did, and nobody after approval", async () => {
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
    // The first run is no concern of someone who starts later.
    expect(await touchers(co, one)).not.toContain(co.owner.id);
    // A stop taken back before any run: nobody decided anything about who is paid.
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
    // Who has pay marked settled outside: named to payroll readers only.
    const back = await createTestUser("pxr-roles-admin");
    await join(back, "admin");
    const cycle = {
      p_organisation_id: co.owner.orgId,
      p_start: first.start,
      p_end: first.end,
    };
    expect((await plain.client.rpc("pay_settled_people", cycle)).error?.code).toBe("MLAR1");
    expect((await back.client.rpc("pay_settled_people", cycle)).error?.code).toBe("42501");
    expect((await co.finance.client.rpc("pay_settled_people", cycle)).error).toBeNull();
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

describe("settled outside", () => {
  let co: Co;
  let chidi = "";
  let secondRun = "";
  const day = (c: { start: string }, n: number) => shift(c.start, 0, n);
  const settle = (
    by: TestUser,
    what: Record<string, unknown>,
    over: Record<string, unknown> = {},
  ) =>
    by.client.rpc("settle_worker_pay", {
      p_organisation_id: co.owner.orgId,
      p_worker_id: chidi,
      p_reason: "Paid in cash",
      ...what,
      ...over,
    } as never);
  const open = async () =>
    (
      await co.hr.client.rpc("worker_pay_open", {
        p_organisation_id: co.owner.orgId,
        p_worker_id: chidi,
      })
    ).data as unknown as { missed: { run_id: string; can_run: boolean }[]; owed: string[] };
  const listed = async (runId: string | null = null) =>
    (await loadBroughtBack(co.finance.client, co.owner.orgId, current.start, runId)).find(
      (p) => p.workerId === chidi,
    );
  const asHr = () => ctxOf(co.hr, "hr" as Role, co.owner.orgId);

  beforeAll(async () => {
    co = await company("settle");
    chidi = await daily(co, "Chidi");
    await monthly(co, "Bisi");
    await approvedDay(co, chidi, day(first, 1));
    await post(co, first.start);
    // Approved late: owed here.
    await approvedDay(co, chidi, day(first, 2));
    await approvedDay(co, chidi, day(first, 3));
    expect((await exclude(co, co.hr, chidi, second.start)).error).toBeNull();
    await approvedDay(co, chidi, day(second, 7));
    secondRun = await post(co, second.start);
  });

  it("only the same people write it, with a plain reason, for what is really open", async () => {
    const days = { p_days: [day(first, 2)] };
    expect(code(await settle(co.finance, days))).toBe("42501");
    expect(code(await settle(co.hr, days, { p_reason: "Paid\u202Ein cash" }))).toBe("MLNP2");
    expect(code(await settle(co.hr, days, { p_reason: "To 0123456789" }))).toBe("MLNP2");
    expect(code(await settle(co.hr, {}))).toBe("22023");
    expect(code(await settle(co.hr, { ...days, p_run_id: secondRun }))).toBe("22023");
    // Already paid; worked in the cycle paid outside; never worked.
    for (const d of [day(first, 1), day(second, 7), day(first, 9)]) {
      expect(code(await settle(co.hr, { p_days: [d] }))).toBe("MLNP8");
    }
    // Paid outside in it as it stands: nothing is waiting.
    expect(code(await settle(co.hr, { p_run_id: secondRun }))).toBe("MLNP8");
    await db.query("begin");
    try {
      const claims = await liveClaims(db, { sub: co.hr.id, role: "authenticated" });
      await db.query("select set_config('request.jwt.claims', $1, true)", [claims]);
      // The header a Lira card's own request carries.
      await db.query("select set_config('request.headers', $1, true)", [
        JSON.stringify({ "x-metalira-lira-card": co.owner.orgId }),
      ]);
      await expect(
        db.query("select public.settle_worker_pay($1, $2, 'Paid in cash', null, $3::date[])", [
          co.owner.orgId,
          chidi,
          [day(first, 2)],
        ]),
      ).rejects.toMatchObject({ code: "MLNP0" });
    } finally {
      await db.query("rollback");
    }
    // Their own record.
    const own = await asReplicaMembership(chidi);
    expect(code(await settle(co.hr, days))).toBe("MLPOW");
    await own();
    expect((await open()).owed).toEqual([day(first, 2), day(first, 3)]);
  });

  /** Links HR's login to a record for a moment. */
  async function asReplicaMembership(workerId: string) {
    const set = (id: string | null) =>
      asReplica(async () => {
        await db.query(
          "update public.memberships set worker_id = $3 where organisation_id = $1 and user_id = $2",
          [co.owner.orgId, co.hr.id, id],
        );
      });
    await set(workerId);
    return () => set(null);
  }

  it("a settled day is never paid here, and shows on nobody's list again", async () => {
    const data = {
      workerId: chidi,
      days: [day(first, 2)],
      reason: "Paid in cash",
      noApproverKnown: false,
    };
    const p = await previewPaySettlement(asHr(), data as never);
    expect(p.summary).toContain("1 day owed here was settled outside Metalira for Chidi Okoro");
    expect(p.mustTick).toBeUndefined();
    await runMutation(asHr(), paySettlementSpec, {
      workerId: chidi,
      days: day(first, 2),
      reason: "Paid in cash",
    } as never);
    expect((await open()).owed).toEqual([day(first, 3)]);
    expect(code(await settle(co.hr, { p_days: [day(first, 2)] }))).toBe("MLNP8");
    const { data: log } = await admin
      .from("audit_log")
      .select("actor_id, reason")
      .eq("organisation_id", co.owner.orgId)
      .eq("action", "payroll.settlement_recorded");
    expect(log).toEqual([{ actor_id: co.hr.id, reason: "Paid in cash" }]);
    for (const sql of [
      "update public.worker_pay_settlements set reason = 'Other' where organisation_id = $1",
      "delete from public.worker_pay_settlements where organisation_id = $1",
    ]) {
      await expect(db.query(sql, [co.owner.orgId])).rejects.toMatchObject({ code: "MLNP1" });
    }
  });

  it("a second stop never silences a cycle still waiting", async () => {
    expect((await exclude(co, co.hr, chidi, second.start, false, "Back")).error).toBeNull();
    expect((await open()).missed).toMatchObject([{ run_id: secondRun, can_run: true }]);
    const p = await preview(co, chidi, current.start, true);
    expect(p.changes.map((c) => c.label)).toContain("Still to pay or settle");
    expect((await exclude(co, co.hr, chidi, current.start)).error).toBeNull();
    expect(await listed()).toMatchObject({ excluded: true, missed: [{ days: 1, canRun: true }] });
    const run = await create(co, current.start);
    expect(await slip(run, chidi)).toBeNull();
    expect(await anomaly(run, "paid_here_again")).toMatchObject([
      { worker_id: chidi, detail: { excluded: true, missed: [`${second.start}/${second.end}/1`] } },
    ]);
  });

  it("a settled cycle stops the reminders and refuses a missed-worker run, until undone", async () => {
    const missed = {
      periodStart: second.start,
      reason: "missed_worker",
      workerIds: [chidi],
      payDate: current.end,
      note: "Left out by mistake",
    } as never;
    // Not while a run already holds them for it.
    const { runId } = await runMutation(asHr(), createOffCycleRunSpec, missed);
    expect(code(await settle(co.hr, { p_run_id: secondRun }))).toBe("MLNP5");
    const gone = await co.hr.client.rpc("discard_off_cycle_run", {
      p_organisation_id: co.owner.orgId,
      p_run_id: runId,
      p_reason: "Paid outside after all",
    });
    expect(gone.error).toBeNull();
    expect((await settle(co.hr, { p_run_id: secondRun })).error).toBeNull();
    expect((await open()).missed).toEqual([]);
    await expect(previewCreateOffCycleRun(asHr(), missed)).rejects.toThrow(/settled outside/);
    const refused = await co.hr.client.rpc("create_off_cycle_run", {
      p_organisation_id: co.owner.orgId,
      p_period_start: second.start,
      p_pay_date: current.end,
      p_reason: "missed_worker",
      p_note: "Left out by mistake",
      p_worker_ids: [chidi],
    });
    expect(refused.error?.code).toBe("MLNP9");

    // The next run names it to the approver, with why and by whom.
    const { data: draft } = await admin
      .from("payroll_runs")
      .select("id, needs_recalculation")
      .eq("organisation_id", co.owner.orgId)
      .eq("status", "draft")
      .eq("kind", "regular")
      .single();
    expect(draft!.needs_recalculation).toBe(true);
    await recalculate(co, draft!.id);
    const says = await previewSubmit(asHr(), { runId: draft!.id });
    expect(says.changes.find((c) => c.label.includes("Chidi"))?.after).toBeDefined();
    expect((await listed(draft!.id))?.settled).toMatchObject([
      { undone: false, days: 1, reason: "Paid in cash" },
      { undone: false, cycle: { start: second.start, end: second.end }, reason: "Paid in cash" },
    ]);
    expect(await touchers(co, draft!.id)).toContain(co.hr.id);

    const { data: made } = await co.hr.client
      .from("worker_pay_settlements")
      .select("id, run_id")
      .eq("organisation_id", co.owner.orgId);
    const cycleRecord = made!.find((m) => m.run_id === secondRun)!.id;
    expect((await settle(co.hr, { p_undoes: cycleRecord })).error).toBeNull();
    expect(code(await settle(co.hr, { p_undoes: cycleRecord }))).toBe("MLNP8");
    expect((await open()).missed).toMatchObject([{ run_id: secondRun }]);
    // The day's own record is untouched: once back, only the other late day is paid.
    expect(
      (await exclude(co, co.hr, chidi, current.start, false, "Back for good")).error,
    ).toBeNull();
    expect(await arrears(co, current.start, chidi)).toEqual([day(first, 3)]);
    const view = await loadPayExclusionView(co.hr.client, co.owner.orgId, chidi, current.start);
    expect(view.missed).toHaveLength(1);
    expect(view.settlements.map((t) => [t.undone, t.undoes !== null])).toEqual([
      [false, true],
      [true, false],
      [false, false],
    ]);

    // A change after the figures were worked out refuses the submit.
    await recalculate(co, draft!.id);
    expect((await settle(co.hr, { p_run_id: secondRun })).error).toBeNull();
    await expect(submit(co, draft!.id)).rejects.toThrow();
    await recalculate(co, draft!.id);
    await submit(co, draft!.id);
    // And nothing is written while someone is deciding.
    expect(code(await settle(co.hr, { p_days: [day(first, 3)] }))).toBe("MLNP3");
    await approve(co, draft!.id);
    // Said once: the next run is quiet about what the last one named.
    const next = shift(current.start, 1);
    expect(await loadBroughtBack(co.hr.client, co.owner.orgId, next, null)).toEqual([]);
  });

  it("a missed-worker run that is reversed puts the cycle back on the list, and can be made again", async () => {
    const co2 = await company("again");
    const w = await daily(co2, "Rekiya");
    await monthly(co2, "Bisi");
    expect((await exclude(co2, co2.hr, w, second.start)).error).toBeNull();
    await approvedDay(co2, w, day(second, 4));
    await post(co2, second.start);
    expect((await exclude(co2, co2.hr, w, second.start, false)).error).toBeNull();
    const make = async () => {
      const { runId } = await runMutation(
        ctxOf(co2.hr, "hr", co2.owner.orgId),
        createOffCycleRunSpec,
        {
          periodStart: second.start,
          reason: "missed_worker",
          workerIds: [w],
          payDate: current.end,
          note: "Left out by mistake",
        } as never,
      );
      await submit(co2, runId);
      await approve(co2, runId);
      return runId;
    };
    const waiting = async () =>
      (await loadBroughtBack(co2.hr.client, co2.owner.orgId, current.start, null)).map((p) =>
        p.missed.map((m) => m.canRun),
      );
    const one = await make();
    // Still named on the next run as back since the last one, with nothing waiting.
    expect(await waiting()).toEqual([[]]);
    const reversed = await co2.owner.client.rpc("reverse_payroll_run", {
      p_organisation_id: co2.owner.orgId,
      p_run_id: one,
      p_reason: "Wrong bank",
    });
    expect(reversed.error).toBeNull();
    const agreed = await co2.finance.client.rpc("approve_payroll_reversal", {
      p_organisation_id: co2.owner.orgId,
      p_run_id: reversed.data as unknown as string,
    });
    expect(agreed.error).toBeNull();
    expect(await waiting()).toEqual([[true]]);
    expect(await slip(await make(), w)).toBe("1000000");
    expect(await waiting()).toEqual([[]]);
  });

  it("after the pay calendar moves, a cycle is still returned and settled, never dropped", async () => {
    const co7 = await company("moved");
    const w = await monthly(co7, "Moved");
    await monthly(co7, "Bisi");
    expect((await exclude(co7, co7.hr, w, second.start)).error).toBeNull();
    const left = await post(co7, second.start);
    await asReplica(async () => {
      await db.query("update public.organisations set pay_cycle_start_day = 10 where id = $1", [
        co7.owner.orgId,
      ]);
    });
    const p = await preview(co7, w, second.start, false);
    expect(p.summary).toContain("A missed-worker run can't pay it any more");
    expect((await exclude(co7, co7.hr, w, second.start, false)).error).toBeNull();
    const view = await loadPayExclusionView(co7.hr.client, co7.owner.orgId, w, current.start);
    expect(view.missed).toMatchObject([{ runId: left, canRun: false }]);
    const done = await co7.hr.client.rpc("settle_worker_pay", {
      p_organisation_id: co7.owner.orgId,
      p_worker_id: w,
      p_reason: "Paid as a one-off",
      p_run_id: left,
    });
    expect(done.error).toBeNull();
    const after = await loadPayExclusionView(co7.hr.client, co7.owner.orgId, w, current.start);
    expect(after.missed).toEqual([]);
  });

  it("names a leaver who comes back only for days still owed", async () => {
    const co3 = await company("leaver");
    const w = await daily(co3, "Femi");
    await monthly(co3, "Bisi");
    await approvedDay(co3, w, day(first, 1));
    await post(co3, first.start);
    await approvedDay(co3, w, day(first, 2));
    expect((await exclude(co3, co3.hr, w, second.start)).error).toBeNull();
    await post(co3, second.start);
    await asReplica(async () => {
      await db.query("update public.workers set end_date = $2 where id = $1", [w, second.end]);
    });
    expect((await exclude(co3, co3.hr, w, current.start, false, "Owed days")).error).toBeNull();
    const run = await create(co3, current.start);
    expect(await slip(run, w)).toBe("1000000");
    expect(
      await loadBroughtBack(co3.finance.client, co3.owner.orgId, current.start, run),
    ).toMatchObject([{ workerId: w, sinceLast: true, owedDays: 1, reason: "Owed days" }]);
  });

  it("counts a monthly worker's late overtime as owed, and only that", async () => {
    const co4 = await company("ot");
    const w = await monthly(co4, "Ngozi");
    await monthly(co4, "Bisi");
    await post(co4, first.start);
    await approvedDay(co4, w, day(first, 2));
    await approvedDay(co4, w, day(first, 3), 60);
    const p = await preview(co4, w, second.start, true);
    expect(p.changes).toContainEqual({ label: "Still owed here", after: "1 day" });
  });

  it("keeps days no run reaches any more on the list, and settles them", async () => {
    const co5 = await company("old");
    const w = await daily(co5, "Old");
    await monthly(co5, "Bisi");
    // A cycle of 14 months ago, and a day of it approved late.
    const old = shift(current.start, -14);
    // No payroll rules go back that far, so the run is a copy written by the table's owner.
    await post(co5, first.start);
    await asReplica(async () => {
      await db.query("alter table public.payroll_runs disable trigger payroll_runs_guard");
      await db.query(
        `insert into public.payroll_runs
         select (jsonb_populate_record(r, jsonb_build_object('id', gen_random_uuid(),
           'period_start', $2::date, 'period_end', $3::date, 'pay_date', $3::date,
           'approved_at', $3::date, 'reference', null))).*
         from public.payroll_runs r where r.organisation_id = $1 limit 1`,
        [co5.owner.orgId, old, shift(old, 1, -1)],
      );
      await db.query("alter table public.payroll_runs enable always trigger payroll_runs_guard");
    });
    expect((await exclude(co5, co5.hr, w, second.start)).error).toBeNull();
    expect((await exclude(co5, co5.hr, w, second.start, false)).error).toBeNull();
    await approvedDay(co5, w, shift(old, 0, 3));
    const list = async () =>
      (await loadBroughtBack(co5.hr.client, co5.owner.orgId, current.start, null)).map((x) => [
        x.workerId,
        x.owedDays,
        x.oldDays,
      ]);
    expect(await list()).toEqual([[w, 0, 1]]);
    expect(await arrears(co5, current.start, w)).toEqual([]);
    const done = await co5.hr.client.rpc("settle_worker_pay", {
      p_organisation_id: co5.owner.orgId,
      p_worker_id: w,
      p_reason: "Paid as a one-off",
      p_days: [shift(old, 0, 3)],
    });
    expect(done.error).toBeNull();
    expect(await list()).toEqual([[w, 0, 0]]);
  });

  it("two approved cycles that overlap: the earlier one's days aren't counted again", async () => {
    const co6 = await company("overlap");
    const w = await daily(co6, "Dayo");
    await monthly(co6, "Bisi");
    await approvedDay(co6, w, day(first, 25));
    await approvedDay(co6, w, day(second, 5));
    await post(co6, first.start);
    // The calendar moved to the 10th: that cycle starts inside the first one.
    const start = shift(first.start, 0, 20);
    const { rows } = await db.query<{ n: number; all: number }>(
      `select private.pay_days_approved($1, $2, $3, $4) as n,
         private.pay_days_approved($1, $2, $5, $4) as all`,
      [co6.owner.orgId, w, start, second.end, first.start],
    );
    expect(rows[0]).toEqual({ n: 1, all: 2 });
  });
});

describe("a run over pay already marked settled outside", () => {
  const settle = (co: Co, by: TestUser, w: string, what: Record<string, unknown>) =>
    by.client.rpc("settle_worker_pay", {
      p_organisation_id: co.owner.orgId,
      p_worker_id: w,
      p_reason: "Paid in cash",
      ...what,
    } as never);
  const undo = async (co: Co, by: TestUser, w: string, date?: string) => {
    const { data } = await admin
      .from("worker_pay_settlements")
      .select("id, days")
      .eq("worker_id", w)
      .is("undoes", null);
    const [one, ...others] = data!.filter((t) => !date || t.days?.includes(date));
    expect(others).toEqual([]);
    expect((await settle(co, by, w, { p_undoes: one!.id })).error).toBeNull();
  };
  /** What Lira's model is told when HR asks for a card. */
  const liraSays = async (co: Co, name: string, input: Record<string, unknown>) => {
    const out = await proposeCard(
      {
        supabase: co.hr.client as LiraToolContext["supabase"],
        userId: co.hr.id,
        organisationId: co.owner.orgId,
        role: "hr",
        modules: ALL_MODULES_ON,
      } as LiraToolContext,
      findCapability(name)!,
      input,
      {
        issue: async () => ({ ok: true, id: "00000000-0000-4000-8000-0000000000c1" }),
        take: async () => ({ ok: false, reason: "not_found" }),
        finish: async () => {},
      },
    );
    return out.ok ? "a card" : out.refusal;
  };
  const reverse = async (co: Co, runId: string) => {
    const asked = await co.owner.client.rpc("reverse_payroll_run", {
      p_organisation_id: co.owner.orgId,
      p_run_id: runId,
      p_reason: "Wrong bank",
    });
    expect(asked.error).toBeNull();
    const agreed = await co.finance.client.rpc("approve_payroll_reversal", {
      p_organisation_id: co.owner.orgId,
      p_run_id: asked.data as unknown as string,
    });
    expect(agreed.error).toBeNull();
  };
  const missedRun = (w: string) =>
    ({
      periodStart: second.start,
      reason: "missed_worker",
      workerIds: [w],
      payDate: current.end,
      note: "Left out by mistake",
    }) as never;
  const hrOf = (co: Co) => ctxOf(co.hr, "hr", co.owner.orgId);
  const asOwner = (co: Co, runId: string) =>
    runMutation(ctxOf(co.owner, "owner", co.owner.orgId), approveRunSpec, { runId });
  const status = async (runId: string) =>
    (await admin.from("payroll_runs").select("status").eq("id", runId).single()).data!.status;

  it("a settled day: the regular run reversed and made again refuses them by name", async () => {
    const co = await company("again-day");
    const w = await daily(co, "Pone");
    await monthly(co, "Bisi");
    await approvedDay(co, w, shift(first.start, 0, 1));
    const run = await post(co, first.start);
    await approvedDay(co, w, shift(first.start, 0, 2));
    expect((await exclude(co, co.hr, w, second.start)).error).toBeNull();
    expect((await settle(co, co.hr, w, { p_days: [shift(first.start, 0, 2)] })).error).toBeNull();
    const asks = await previewReverse(ctxOf(co.finance, "finance", co.owner.orgId), {
      runId: run,
      reason: "Wrong bank",
      notUploaded: false,
    } as never);
    expect(asks.summary).toContain("Pone Okoro has pay marked as settled outside");
    await reverse(co, run);

    const named =
      /Pone Okoro .*settled outside.*Stop paying them here.*Pay them here again.*undo the settled record/;
    await expect(
      previewCreateRun(hrOf(co), { periodStart: first.start, payDate: null }),
    ).rejects.toThrow(named);
    await expect(create(co, first.start)).rejects.toThrow(named);
    // Lira's model is told without the name.
    expect(await liraSays(co, "payroll.create_run", { periodStart: first.start })).toBe(
      SETTLED_FOR_MODEL,
    );
    // Made some other way: the recalculation says it too, and the database refuses on its own.
    const made = await co.hr.client.rpc("create_payroll_run", {
      p_organisation_id: co.owner.orgId,
      p_period_start: first.start,
    });
    expect(made.error).toBeNull();
    const again = made.data as unknown as string;
    await expect(recalculate(co, again)).rejects.toThrow(named);
    const facts = await loadRun(co.hr.client, co.owner.orgId, again);
    const calc = await calculateRun(co.hr.client, co.owner.orgId, targetOf(facts!));
    await expect(saveCalculation(co.owner.orgId, again, co.hr.id, calc)).rejects.toMatchObject({
      code: "MLNP9",
    });

    // Paid outside: left out of the cycle, and the run is worked out without them.
    expect((await exclude(co, co.hr, w, first.start)).error).toBeNull();
    await recalculate(co, again);
    expect(await slip(again, w)).toBeNull();
    // Not paid outside: undone, and both days are paid once. Who undid it can't approve.
    expect((await exclude(co, co.hr, w, first.start, false)).error).toBeNull();
    await expect(recalculate(co, again)).rejects.toThrow(named);
    await undo(co, co.owner, w);
    await recalculate(co, again);
    expect(await slip(again, w)).toBe("2000000");
    expect(await touchers(co, again)).toContain(co.owner.id);
    await submit(co, again);
    await expect(asOwner(co, again)).rejects.toThrow();
    await approve(co, again);
    expect(await status(again)).toBe("approved");
  });

  it("a settled day: a missed-worker run for its cycle refuses them until undone", async () => {
    const co = await company("missed-day");
    const w = await daily(co, "Ptwo");
    await monthly(co, "Bisi");
    await post(co, second.start);
    await approvedDay(co, w, shift(second.start, 0, 1));
    expect((await exclude(co, co.hr, w, current.start)).error).toBeNull();
    expect((await settle(co, co.hr, w, { p_days: [shift(second.start, 0, 1)] })).error).toBeNull();
    await expect(previewCreateOffCycleRun(hrOf(co), missedRun(w))).rejects.toThrow(
      /Ptwo Okoro .*settled outside.*leave them off this run/,
    );
    const refused = await co.hr.client.rpc("create_off_cycle_run", {
      p_organisation_id: co.owner.orgId,
      p_period_start: second.start,
      p_pay_date: current.end,
      p_reason: "missed_worker",
      p_note: "Left out by mistake",
      p_worker_ids: [w],
    });
    expect(refused.error?.code).toBe("MLNP9");
    // A final-pay card for the same cycle: Lira's model is told without the name.
    const leaves = (date: string | null) =>
      asReplica(async () => {
        await db.query("update public.workers set end_date = $2 where id = $1", [w, date]);
      });
    await leaves(second.end);
    expect(await liraSays(co, "payroll.create_off_cycle_run", { people: "Ptwo Okoro" })).toBe(
      SETTLED_FOR_MODEL,
    );
    await leaves(null);
    await undo(co, co.owner, w);
    const { runId } = await runMutation(hrOf(co), createOffCycleRunSpec, missedRun(w));
    expect(await slip(runId, w)).toBe("1000000");
    expect(await anomaly(runId, "paid_here_again")).toMatchObject([
      { worker_id: w, detail: { settled: 2 } },
    ]);
    await submit(co, runId);
    await expect(asOwner(co, runId)).rejects.toThrow();
    // A record written between the figures and the decision is refused by the database too.
    await approvedDay(co, w, shift(second.start, 0, 5));
    await asReplica(async () => {
      await db.query(
        `insert into public.worker_pay_settlements (organisation_id, worker_id, days, reason, created_by)
         values ($1, $2, $3::date[], 'Paid in cash', $4)`,
        [co.owner.orgId, w, [shift(second.start, 0, 5)], co.hr.id],
      );
    });
    await expect(
      db.query(
        "update public.payroll_runs set status = 'approved', approved_at = now(), approved_by = $2 where id = $1",
        [runId, co.finance.id],
      ),
    ).rejects.toMatchObject({ code: "MLPRF" });
  });

  it("the only approver is warned before an undo leaves the run nobody can approve", async () => {
    const co = await company("sole");
    const w = await daily(co, "Psix");
    await monthly(co, "Bisi");
    const late = shift(first.start, 0, 2);
    await approvedDay(co, w, shift(first.start, 0, 1));
    const run = await post(co, first.start);
    await approvedDay(co, w, late);
    expect((await exclude(co, co.hr, w, second.start)).error).toBeNull();
    expect((await settle(co, co.hr, w, { p_days: [late] })).error).toBeNull();
    await reverse(co, run);
    // One owner and one HR person are left; only the owner approves.
    await asReplica(async () => {
      await db.query("delete from public.memberships where organisation_id = $1 and user_id = $2", [
        co.owner.orgId,
        co.finance.id,
      ]);
    });
    const { data } = await admin
      .from("worker_pay_settlements")
      .select("id")
      .eq("worker_id", w)
      .single();
    const ask = {
      workerId: w,
      days: [],
      undoes: data!.id,
      reason: "Not paid after all",
      noApproverKnown: false,
    } as never;
    // HR may: the owner can still approve.
    expect((await previewPaySettlement(hrOf(co), ask)).mustTick).toBeUndefined();
    const p = await previewPaySettlement(ctxOf(co.owner, "owner", co.owner.orgId), ask);
    expect(p.mustTick?.name).toBe("noApproverKnown");
    const what = { p_undoes: data!.id };
    expect(code(await settle(co, co.owner, w, what))).toBe("MLNPA");
    expect((await settle(co, co.hr, w, what)).error).toBeNull();
    const again = await create(co, first.start);
    expect(await slip(again, w)).toBe("2000000");
    await submit(co, again);
    await asOwner(co, again);
    expect(await status(again)).toBe("approved");
  });

  it("warns about each cycle an undo blocks, whatever another cycle already is (12.8)", async () => {
    const co = await company("sole-two");
    const w = await daily(co, "Pseven");
    await monthly(co, "Bisi");
    await post(co, first.start);
    await post(co, second.start);
    const early = [shift(first.start, 0, 1), shift(first.start, 0, 2)];
    const late = shift(second.start, 0, 1);
    for (const d of [...early, late]) await approvedDay(co, w, d);
    expect((await exclude(co, co.hr, w, current.start)).error).toBeNull();
    expect((await settle(co, co.hr, w, { p_days: [early[0]] })).error).toBeNull();
    expect((await settle(co, co.hr, w, { p_days: [early[1], late] })).error).toBeNull();
    await asReplica(async () => {
      await db.query("delete from public.memberships where organisation_id = $1 and user_id = $2", [
        co.owner.orgId,
        co.finance.id,
      ]);
    });
    const { data } = await admin
      .from("worker_pay_settlements")
      .select("id, days")
      .eq("worker_id", w);
    const record = (d: string) => data!.find((r) => r.days!.includes(d))!.id;
    // The owner, the only approver left, knowingly blocks the first cycle.
    const one = { p_undoes: record(early[0]!) };
    expect(code(await settle(co, co.owner, w, one))).toBe("MLNPA");
    expect((await settle(co, co.owner, w, { ...one, p_no_approver_known: true })).error).toBeNull();
    // The next undo touches that cycle and a second one, which it would block too: said again.
    const two = { p_undoes: record(late) };
    const asked = await settle(co, co.owner, w, { ...two, p_dry_run: true });
    expect(asked.data).toMatchObject({ no_approver: true });
    expect(code(await settle(co, co.owner, w, two))).toBe("MLNPA");
    // HR's undo blocks nothing new: the owner can still approve the second cycle.
    expect((await settle(co, co.hr, w, two)).error).toBeNull();
  });

  it("two days undone by two people: neither can approve", async () => {
    const co = await company("two-undo");
    const w = await daily(co, "Pfive");
    await monthly(co, "Bisi");
    await post(co, second.start);
    const days = [shift(second.start, 0, 1), shift(second.start, 0, 2)];
    for (const d of days) await approvedDay(co, w, d);
    expect((await exclude(co, co.hr, w, current.start)).error).toBeNull();
    for (const d of days) expect((await settle(co, co.hr, w, { p_days: [d] })).error).toBeNull();
    await undo(co, co.owner, w, days[0]);
    await undo(co, co.hr, w, days[1]);
    const { runId } = await runMutation(hrOf(co), createOffCycleRunSpec, missedRun(w));
    expect(await touchers(co, runId)).toEqual(expect.arrayContaining([co.owner.id, co.hr.id]));
    await submit(co, runId);
    await expect(asOwner(co, runId)).rejects.toThrow();
    await approve(co, runId);
    expect(await status(runId)).toBe("approved");
  });

  it("a cycle settled, then undone: the missed-worker run says so, and who undid it can't approve", async () => {
    const co = await company("undone");
    const w = await daily(co, "Pthree");
    await monthly(co, "Bisi");
    expect((await exclude(co, co.hr, w, second.start)).error).toBeNull();
    await approvedDay(co, w, shift(second.start, 0, 4));
    const left = await post(co, second.start);
    expect((await exclude(co, co.hr, w, second.start, false)).error).toBeNull();
    expect((await settle(co, co.hr, w, { p_run_id: left })).error).toBeNull();
    await undo(co, co.owner, w);
    const { runId } = await runMutation(hrOf(co), createOffCycleRunSpec, missedRun(w));
    expect(await touchers(co, runId)).toContain(co.owner.id);
    expect(await anomaly(runId, "was_paid_outside")).toMatchObject([
      { worker_id: w, detail: { settled: 2 } },
    ]);
    await submit(co, runId);
    await expect(asOwner(co, runId)).rejects.toThrow();
    const says = await previewApprove(ctxOf(co.finance, "finance", co.owner.orgId), { runId });
    const row = says.changes.find((c) => c.label.includes("Pthree"))?.after;
    expect(row).toContain("Marked settled outside");
    expect(row).toContain("No longer marked settled");
    await approve(co, runId);
    expect(await status(runId)).toBe("approved");
  });

  it("a settled cycle whose run is reversed: left out again, or undone", async () => {
    const co = await company("again-cycle");
    const w = await daily(co, "Pfour");
    await monthly(co, "Bisi");
    expect((await exclude(co, co.hr, w, second.start)).error).toBeNull();
    await approvedDay(co, w, shift(second.start, 0, 4));
    const left = await post(co, second.start);
    expect((await exclude(co, co.hr, w, second.start, false)).error).toBeNull();
    expect((await settle(co, co.hr, w, { p_run_id: left })).error).toBeNull();
    await reverse(co, left);
    await expect(create(co, second.start)).rejects.toThrow(/Pfour Okoro .*settled outside/);
    expect((await exclude(co, co.hr, w, second.start)).error).toBeNull();
    const again = await create(co, second.start);
    expect(await slip(again, w)).toBeNull();
    expect((await exclude(co, co.hr, w, second.start, false)).error).toBeNull();
    await undo(co, co.owner, w);
    await recalculate(co, again);
    expect(await slip(again, w)).toBe("1000000");
  });

  it("only payroll readers see who", async () => {
    const co = await company("who");
    const outsider = await company("who-else");
    const r = await outsider.hr.client.rpc("pay_settled_people", {
      p_organisation_id: co.owner.orgId,
      p_start: first.start,
      p_end: first.end,
    });
    expect(r.error?.code).toBe("42501");
  });
});

describe("the approved run's list", () => {
  it("comes from the versions as they stood, whatever anyone writes in the audit log", async () => {
    const co = await company("forge");
    const w = await monthly(co, "Musa");
    await monthly(co, "Ada");
    expect((await exclude(co, co.hr, w, first.start)).error).toBeNull();
    const run = await post(co, first.start);
    for (const action of [
      "payroll.run_left_out",
      "payroll.exclusion_set",
      "payroll.settlement_recorded",
    ]) {
      const forged = await co.hr.client.rpc("log_audit", {
        p_organisation_id: co.owner.orgId,
        p_action: action,
        p_entity: "payroll_runs",
        p_entity_id: run,
        p_after: { people: [] },
      } as never);
      expect(forged.error).not.toBeNull();
      expect(forged.error!.code).not.toBe("PGRST202");
    }
    // Even a row that did get in changes nothing.
    await asReplica(async () => {
      await db.query(
        `insert into public.audit_log (organisation_id, action, entity, entity_id, after)
         values ($1, 'payroll.run_left_out', 'payroll_runs', $2, '{"people": "x"}')`,
        [co.owner.orgId, run],
      );
    });
    // Nor does a return written later.
    expect((await exclude(co, co.hr, w, first.start, false)).error).toBeNull();
    const left = await loadLeftOut(co.finance.client, co.owner.orgId, first.start, run);
    expect(left.map((p) => [p.workerId, p.reason])).toEqual([[w, "Paid by the head office"]]);
    // Nor a later day, or a leaving date corrected to before the cycle: it is kept on the run.
    await approvedDay(co, w, shift(first.start, 0, 3));
    await asReplica(async () => {
      await db.query("update public.workers set start_date = $2, end_date = $3 where id = $1", [
        w,
        shift(first.start, -3),
        shift(first.start, -1),
      ]);
    });
    expect(await loadLeftOut(co.finance.client, co.owner.orgId, first.start, run)).toEqual(left);
    await expect(
      db.query("update public.payroll_runs set left_out = null where id = $1", [run]),
    ).rejects.toMatchObject({ code: "MLPRD" });
  });
});

describe("when everyone who could approve has changed who is paid", () => {
  /** Prepares as one person and approves as another, whatever their other roles. */
  async function finish(co: Co, runId: string, by: TestUser, role: Role) {
    await submit(co, runId);
    await runMutation(ctxOf(by, role, co.owner.orgId), approveRunSpec, { runId });
  }

  it("two owners are warned, and taking a change back lets the other approve", async () => {
    const owner = await createTenantUser("pxr-two", "Exclusion Two Owners");
    const second = await createTestUser("pxr-two-b");
    await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: second.id,
      role: "owner",
    });
    const co: Co = { owner, hr: owner, finance: second };
    const a = await monthly(co, "Musa");
    const b = await monthly(co, "Bisi");
    await monthly(co, "Ada");
    expect((await exclude(co, owner, a, first.start)).error).toBeNull();
    const ask = {
      workerId: b,
      excluded: true,
      effectiveFrom: first.start,
      reason: "Paid by the head office",
      noApproverKnown: false,
    };
    const p = await previewPayExclusion(ctxOf(second, "owner", owner.orgId), ask);
    expect(p.mustTick?.name).toBe("noApproverKnown");
    expect(code(await exclude(co, second, b, first.start))).toBe("MLNPA");
    const known = await second.client.rpc("set_worker_pay_exclusion", {
      p_organisation_id: owner.orgId,
      p_worker_id: b,
      p_excluded: true,
      p_effective_from: first.start,
      p_reason: "Paid by the head office",
      p_dry_run: false,
      p_no_approver_known: true,
    });
    expect(known.error).toBeNull();
    const run = await create(co, first.start);
    expect((await touchers(co, run)).sort()).toEqual([owner.id, second.id].sort());
    // The way out: the second owner takes theirs back, and the first makes it instead.
    expect((await exclude(co, second, b, first.start, false, "Asked for it")).error).toBeNull();
    expect((await exclude(co, owner, b, first.start)).error).toBeNull();
    expect(await touchers(co, run)).toEqual([owner.id]);
    await recalculate(co, run);
    await finish(co, run, second, "owner");
    const { data } = await admin.from("payroll_runs").select("status").eq("id", run).single();
    expect(data!.status).toBe("approved");
  });

  it("an owner and a Finance person who was HR finish a run the same way", async () => {
    const owner = await createTenantUser("pxr-was", "Exclusion Was HR");
    const finance = await createTestUser("pxr-was-fin");
    await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: finance.id,
      role: "hr",
    });
    const co: Co = { owner, hr: owner, finance };
    const w = await monthly(co, "Musa");
    await monthly(co, "Ada");
    // Written as HR, before they moved to Finance.
    expect((await exclude(co, finance, w, first.start)).error).toBeNull();
    await asReplica(async () => {
      await db.query(
        `update public.memberships set role = 'finance', packs = '{finance}'
         where organisation_id = $1 and user_id = $2`,
        [owner.orgId, finance.id],
      );
    });
    const run = await create(co, first.start);
    expect(await touchers(co, run)).toContain(finance.id);
    expect((await exclude(co, owner, w, first.start, false, "Written again")).error).toBeNull();
    expect(await touchers(co, run)).not.toContain(finance.id);
    expect((await exclude(co, owner, w, first.start)).error).toBeNull();
    expect(await touchers(co, run)).toEqual([owner.id]);
    await recalculate(co, run);
    await finish(co, run, finance, "finance");
    expect(await slip(run, w)).toBeNull();
  });
});
