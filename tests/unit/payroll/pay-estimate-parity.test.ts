/**
 * Slice PE.1 (money review M1, 4 Dec 2026): the worker's pay estimate and the payroll run work out
 * a worker through the same code (`src/lib/payroll/worker-calculation.ts`), so their payslips are
 * identical. Each company below goes through `calculateRun` (with a stand-in database client that
 * answers the run's reads) and each of its workers through `estimatePay` (with the bundle
 * `public.my_pay_estimate_inputs` would give that worker: their own inputs, the capped headcount,
 * their released payslips of the year, the posted runs' pay years). ITF is off on both: it is the
 * employer's levy and the estimate never applies it.
 *
 * - The golden fixture (October 2026, NTA 2025 v1): six monthly workers with declared rent.
 * - The adviser engine (NTA 2025 v2 from 1 July 2026, v1 before): monthly with overtime, a joiner,
 *   a daily worker (exempt under v1's payslips of the year), an hourly worker, declared rent
 *   without proof (the months before v2 keep their relief), earlier payslips of the year, and
 *   leave arrears whose posted run paid in a later year than its period ended.
 * - Money re-review M2: a carried deduction from the posted run before (the run's runHistory
 *   stand-in returns rows), an approved payslip not yet released (one total in the estimate, a
 *   row in the run), a public holiday at a company multiplier, and a rotation worker under a
 *   confirmed contract clause with an unapproved day off.
 * - Money re-review M3 (after LW.1): a leaver whose last day is in the cycle (the final payslip,
 *   so the run kind and end date decide `finalPayslip` the same way), and a carried overpayment
 *   outside the 3-month window (the run's loadCarryLotSlips reads and the estimate's
 *   `carry_slips` replay to the same write-off).
 */
import { randomUUID } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import golden from "../../../fixtures/october-2026-golden.json";
import { addDays } from "@/lib/dates";
import { allocateKobo, parseNairaToKobo } from "@/lib/money";
import { isRotationAdjustmentLabel } from "@/lib/payroll/earnings";
import { estimatePay } from "@/lib/payroll/pay-estimate";
import {
  NTA_2025_V1,
  NTA_2025_V2,
  ruleSetPolicyJson,
  ruleSetRulesJson,
  type RuleSet,
} from "@/lib/payroll/rule-set";

vi.mock("@/server/payroll/bank-checks", () => ({
  checkBankDetails: async () => ({
    byWorker: new Map(),
    shared: [],
    sharedCheck: true,
    fingerprint: {},
  }),
}));
vi.mock("@/server/supabase/admin", () => ({
  createAdminSupabase: () => {
    throw new Error("No secret key in this test");
  },
}));

const { calculateRun } = await import("@/server/payroll/run");

const ORG = "00000000-0000-4000-8000-00000000000f";
const MON_FRI = [1, 2, 3, 4, 5];
const naira = (n: number) => parseNairaToKobo(String(n));

type Row = Record<string, unknown>;

interface Company {
  period: { start: string; end: string; pay_date: string };
  payDay: number;
  ruleSets: Row[];
  workers: Row[];
  /** Per worker: declared rent (kobo text) and NHF number on file. */
  tax: Row[];
  headcount: number;
  leaveArrears: Record<string, Row[]>;
  /** Earlier standing runs of the year and their payslips (all released here). */
  runs: Row[];
  slips: Row[];
  lines: Row[];
  /** Posted regular runs, for the arrears' pay years. */
  posted: Row[];
  /** Public holidays in the cycle and the company's holiday multipliers. */
  holidays?: string[];
  holidayRates?: Row[];
  /** `payroll_rotation_days`' clause and workers. */
  rotation?: { clauseConfirmed: boolean; workers: Row[] };
  /** The run's history read: earlier runs and their payslips' net and carried amounts. */
  history?: { runs: Row[]; slips: Row[] };
  /** What `my_pay_estimate_inputs` works out as each worker's carried deduction (kobo text). */
  carried?: Record<string, string>;
  /**
   * Money re-review M3: the posted payslips loadCarryLotSlips reads (runs, payslips with their
   * traces, lines, adjustment sources, corrections and the overpaid payslips' pay dates).
   */
  lots?: {
    runs: Row[];
    slips: Row[];
    lines: Row[];
    sources: Row[];
    adjustments: Row[];
    overpaid: Row[];
  };
}

function ruleSetRow(id: string, set: RuleSet, from: string, to: string | null): Row {
  return {
    id,
    name: set.name,
    effective_from: from,
    effective_to: to,
    rules: ruleSetRulesJson(set.rules),
    policy: ruleSetPolicyJson(set.policy),
  };
}

function monthlyRate(grossKobo: bigint, from = "2025-01-01"): Row {
  const [basic, housing, transport] = allocateKobo(grossKobo, [5n, 3n, 2n]);
  return {
    id: randomUUID(),
    pay_type: "monthly",
    currency: "NGN",
    basic_kobo: basic!.toString(),
    housing_kobo: housing!.toString(),
    transport_kobo: transport!.toString(),
    other_allowances_kobo: null,
    daily_rate_kobo: null,
    hourly_rate_kobo: null,
    effective_from: from,
    effective_to: null,
  };
}

const rate = (payType: "daily" | "hourly", kobo: string): Row => ({
  ...monthlyRate(0n),
  pay_type: payType,
  basic_kobo: null,
  housing_kobo: null,
  transport_kobo: null,
  daily_rate_kobo: payType === "daily" ? kobo : null,
  hourly_rate_kobo: payType === "hourly" ? kobo : null,
});

function line(date: string, worked: number, ot = 0): Row {
  return {
    id: randomUUID(),
    work_date: date,
    worked_minutes: worked,
    ot_minutes: ot,
    has_shift: true,
    project_id: null,
  };
}

function weekdays(start: string, end: string, n: number): string[] {
  const out: string[] = [];
  for (let d = start; d <= end && out.length < n; d = addDays(d, 1)) {
    const day = new Date(`${d}T00:00:00Z`).getUTCDay();
    if (day >= 1 && day <= 5) out.push(d);
  }
  return out;
}

function workerRow(id: string, over: Row = {}): Row {
  return {
    worker_id: id,
    employment_type: "permanent",
    start_date: "2025-01-06",
    end_date: null,
    status: "active",
    usual_work_days: null,
    statutory: {
      tax_state: "Lagos",
      pfa_name: "A PFA",
      nhf_opt_in: false,
      annual_rent_declared_kobo: "0",
      has_tin: true,
      has_rsa_pin: true,
    },
    pay_rates: [monthlyRate(naira(120_000))],
    shifts: [],
    last_rostered: null,
    lines: [],
    arrears: [],
    no_show_dates: [],
    open_line_count: 0,
    leave: [],
    ...over,
  };
}

function taxWorker(id: string, rentKobo = "0"): Row {
  return {
    worker_id: id,
    has_nhf_number: false,
    rent_declared_kobo: rentKobo,
    first_pay_month: null,
    opening: null,
    reliefs: [],
  };
}

function inputsOf(c: Company, workers: Row[]): Row {
  return {
    version: 1,
    organisation: {
      pay_cycle_start_day: Number(c.period.start.slice(8, 10)),
      pay_day: c.payDay,
      standard_shift_minutes: 480,
      hourly_rate_divisor_days: 20,
      work_days_per_week: 5,
      default_work_days: MON_FRI,
      shifts_enabled: true,
    },
    period: c.period,
    holidays: c.holidays ?? [],
    workers,
  };
}

function taxOf(c: Company, rows: Row[], headcount: number): Row {
  return {
    version: 1,
    headcount,
    itf_turnover_over_50m: null,
    go_live_month: null,
    workers: rows,
  };
}

function correctionsOf(c: Company, ids: readonly string[]): Row {
  return {
    version: 1,
    period: { start: c.period.start, end: c.period.end },
    workers: ids
      .filter((id) => (c.leaveArrears[id] ?? []).length > 0)
      .map((id) => ({ worker_id: id, leave_arrears: c.leaveArrears[id], leave_refunds: [] })),
  };
}

const rotationOf = (c: Company, ids?: readonly string[]) => ({
  version: 1,
  period: { start: c.period.start, end: c.period.end },
  clause_confirmed: c.rotation?.clauseConfirmed ?? false,
  workers: (c.rotation?.workers ?? []).filter((w) => !ids || ids.includes(w.worker_id as string)),
});

/**
 * A stand-in for the signed-in user's Supabase client: each table read answers by its table and
 * selected columns, each definer read by name. Filters are ignored (the rows are this company's).
 */
function client(c: Company) {
  const answer = (table: string, columns: string): Row[] => {
    if (table === "tax_rule_sets") return c.ruleSets;
    if (table === "payroll_holiday_pay_rates") return c.holidayRates ?? [];
    if (table === "payroll_runs" && columns.startsWith("id, kind, status, period_start")) {
      return c.history?.runs ?? [];
    }
    if (table === "payslips" && columns.startsWith("id, run_id, worker_id, net_kobo")) {
      return c.history?.slips ?? [];
    }
    if (table === "payroll_runs" && columns === "id, kind, pay_date, rule_set_id") return c.runs;
    if (table === "payroll_runs" && columns === "period_start, pay_date") return c.posted;
    if (table === "payslips" && columns.startsWith("id, run_id, worker_id, gross_kobo")) {
      return c.slips;
    }
    // loadCarryLotSlips (slice LW.1).
    if (table === "payroll_runs" && columns.startsWith("id, kind, off_cycle_reason")) {
      return c.lots?.runs ?? [];
    }
    if (table === "payslips" && columns.startsWith("id, worker_id, run_id, carried_forward")) {
      return c.lots?.slips ?? [];
    }
    if (table === "payslip_lines" && columns.startsWith("id, payslip_id, position, code")) {
      return c.lots?.lines ?? [];
    }
    if (table === "payslip_sources") return c.lots?.sources ?? [];
    if (table === "payroll_adjustments" && columns.startsWith("id, amount_kobo")) {
      return c.lots?.adjustments ?? [];
    }
    if (table === "payslips" && columns.includes("payroll_runs!payslips_run_fkey")) {
      return c.lots?.overpaid ?? [];
    }
    if (table === "payslip_lines") return c.lines;
    return [];
  };
  const query = (rows: Row[]): Record<string, unknown> => {
    const result = { data: rows, error: null };
    const chain: Record<string, unknown> = new Proxy(
      {},
      {
        get(_t, prop) {
          if (prop === "then") {
            return (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) =>
              Promise.resolve(result).then(ok, bad);
          }
          if (prop === "maybeSingle" || prop === "single") {
            return () => Promise.resolve({ data: rows[0] ?? null, error: null });
          }
          // The next page of a read by id: these few rows are all on the first.
          if (prop === "gt") return (column: string) => (column === "id" ? query([]) : chain);
          return () => chain;
        },
      },
    );
    return chain;
  };
  const ids = c.workers.map((w) => w.worker_id as string);
  const rpcs: Record<string, () => unknown> = {
    payroll_inputs: () => inputsOf(c, c.workers),
    payroll_brought_back: () => [],
    payroll_paid_after_leaving: () => [],
    payroll_leave_corrections: () => correctionsOf(c, ids),
    payroll_rotation_days: () => rotationOf(c),
    payroll_expense_claims: () => [],
    work_rule_versions: () => [],
    payroll_tax_context: () => taxOf(c, c.tax, c.headcount),
  };
  return {
    from: (table: string) => ({ select: (columns: string) => query(answer(table, columns)) }),
    rpc: (name: string) => {
      const fn = rpcs[name];
      if (!fn) throw new Error(`No stand-in for ${name}`);
      return Promise.resolve({ data: fn(), error: null });
    },
  };
}

/** What `public.my_pay_estimate_inputs` gives one worker of the company. */
function bundleFor(c: Company, workerId: string): Row {
  const cap = Math.max(
    3,
    ...c.ruleSets.map((r) => {
      const a = (r.rules as { adviser?: { pension_min_employees?: number } | null }).adviser;
      return a?.pension_min_employees ?? 3;
    }),
  );
  const exemptSets = new Set(
    c.ruleSets
      .filter((r) => (r.rules as { daily_workers_exempt: boolean }).daily_workers_exempt)
      .map((r) => r.id),
  );
  const runs = new Map(c.runs.map((r) => [r.id, r] as const));
  const allSlips = c.slips
    .filter((s) => s.worker_id === workerId)
    .map((s) => {
      const run = runs.get(s.run_id)!;
      const taxable = c.lines
        .filter((l) => l.payslip_id === s.id)
        .reduce((n, l) => n + BigInt(l.amount_kobo as string), 0n);
      return {
        id: s.id,
        pay_date: run.pay_date,
        gross_kobo: s.gross_kobo,
        chargeable_kobo: (
          taxable -
          BigInt(s.pension_employee_kobo as string) -
          BigInt(s.nhf_kobo as string)
        ).toString(),
        paye_kobo: s.paye_kobo,
        exempt: s.employment_type === "daily" && exemptSets.has(run.rule_set_id),
        released: (run.status ?? "released") === "released",
      };
    });
  // Released payslips as rows; approved ones only as one total (security review L4).
  const yearSlips = allSlips
    .filter((y) => y.released)
    .map((y) => {
      const { released, ...row } = y;
      expect(released).toBe(true);
      return row;
    });
  const approved = allSlips.filter((y) => !y.released);
  const counted = approved.filter((y) => !y.exempt);
  const total = (k: "gross_kobo" | "chargeable_kobo" | "paye_kobo") =>
    counted.reduce((n, y) => n + BigInt(y[k] as string), 0n).toString();
  const latest = (rows: typeof approved) =>
    rows
      .map((y) => y.pay_date as string)
      .sort()
      .at(-1) ?? null;
  const arrearsStarts = new Set(
    (c.leaveArrears[workerId] ?? []).map((a) => a.period_start as string),
  );
  return {
    version: 2,
    worker_id: workerId,
    today: c.period.start,
    state: "open",
    period: c.period,
    inputs: inputsOf(
      c,
      c.workers.filter((w) => w.worker_id === workerId),
    ),
    rotation: rotationOf(c, [workerId]),
    corrections: correctionsOf(c, [workerId]),
    tax: taxOf(
      c,
      c.tax.filter((t) => t.worker_id === workerId),
      Math.min(c.headcount, cap),
    ),
    arrears_pay_years: Object.fromEntries(
      c.posted
        .filter((r) => arrearsStarts.has(r.period_start as string))
        .map((r) => [r.period_start, Number((r.pay_date as string).slice(0, 4))]),
    ),
    pending: [],
    pending_arrears_days: 0,
    rule_sets: c.ruleSets,
    holiday_rates: c.holidayRates ?? [],
    year_slips: yearSlips,
    unreleased_ytd: {
      count: counted.length,
      gross_kobo: total("gross_kobo"),
      chargeable_kobo: total("chargeable_kobo"),
      paye_kobo: total("paye_kobo"),
      latest_pay_date: latest(counted),
      latest_exempt_pay_date: latest(approved.filter((y) => y.exempt)),
    },
    carried_kobo: c.carried?.[workerId] ?? "0",
    carry_slips: carrySlipsFor(c, workerId),
  };
}

/**
 * What the migration's `carry_slips` gives the worker: their posted carrying payslips in the carry
 * order, each with what it settled, wrote off and carried, and each correction's carried part
 * (its amount less what its lines took) with the overpaid payslip's pay date. Nothing when
 * nothing is carried. Worked out here from the same rows the run's loader reads.
 */
function carrySlipsFor(c: Company, workerId: string): Row[] {
  if (BigInt(c.carried?.[workerId] ?? "0") <= 0n || !c.lots) return [];
  const lots = c.lots;
  const runs = new Map(lots.runs.map((r) => [r.id, r] as const));
  return lots.slips
    .filter((sl) => sl.worker_id === workerId && runs.has(sl.run_id))
    .sort((a, b) => {
      const ra = runs.get(a.run_id)!;
      const rb = runs.get(b.run_id)!;
      return (
        (ra.period_start as string).localeCompare(rb.period_start as string) ||
        String(ra.approved_at ?? "").localeCompare(String(rb.approved_at ?? ""))
      );
    })
    .map((sl) => {
      const lines = lots.lines.filter((l) => l.payslip_id === sl.id);
      const settled = lines
        .filter((l) => l.code === "carried_deduction")
        .reduce((n, l) => n + BigInt(l.amount_kobo as string), 0n);
      const steps = ((sl.trace as { steps?: Row[] }).steps ?? []).filter(
        (st) => st.step === "carry_window_passed",
      );
      const writtenOff = steps.reduce((n, st) => n + BigInt(st.value_kobo as string), 0n);
      const corrections = lots.sources
        .filter((src) => src.payslip_id === sl.id)
        .flatMap((src) => {
          const a = lots.adjustments.find((x) => x.id === src.source_id);
          const on = lots.overpaid.find((o) => o.id === a?.corrects_payslip_id) as
            { payroll_runs: { pay_date: string } } | undefined;
          if (!a || !on) return [];
          const took = ((src.line_positions as number[] | null) ?? []).reduce((n, pos) => {
            const l = lines.find(
              (x) => x.position === pos && (x.code === "clawback" || x.code === "deduction"),
            );
            const k = l ? BigInt(l.amount_kobo as string) : 0n;
            return n + (k < 0n ? -k : k);
          }, 0n);
          const kobo = BigInt(a.amount_kobo as string) - took;
          return kobo > 0n
            ? [{ overpaid_on: on.payroll_runs.pay_date, kobo: kobo.toString() }]
            : [];
        });
      return {
        settled_kobo: settled.toString(),
        written_off_kobo: writtenOff.toString(),
        carried_forward_kobo: sl.carried_forward_kobo,
        corrections,
      };
    });
}

async function expectParity(c: Company) {
  const run = await calculateRun(
    client(c) as never,
    ORG,
    { runId: null, periodStart: c.period.start, payDate: c.period.pay_date, ruleSetId: null },
    { itfApplies: false },
  );
  expect(run.failed).toEqual([]);
  expect(run.workers).toHaveLength(c.workers.length);
  for (const w of run.workers) {
    const e = estimatePay(bundleFor(c, w.workerId));
    if (e.kind !== "estimate") throw new Error(`Expected an estimate, got ${e.kind}`);
    expect(e.payslip).toEqual(w.payslip);
  }
  return run;
}

const OCT = { start: "2026-09-20", end: "2026-10-19", pay_date: "2026-10-25" };

describe("the golden fixture: the estimate and the run give identical payslips", () => {
  it("for all six workers under NTA 2025 v1", async () => {
    const ids = golden.workers.map(() => randomUUID());
    const c: Company = {
      period: OCT,
      payDay: 25,
      ruleSets: [ruleSetRow(randomUUID(), NTA_2025_V1, "2026-01-01", null)],
      workers: golden.workers.map((g, i) =>
        workerRow(ids[i]!, {
          pay_rates: [monthlyRate(naira(g.gross))],
          statutory: {
            tax_state: "Lagos",
            pfa_name: "A PFA",
            nhf_opt_in: false,
            annual_rent_declared_kobo: naira(g.annual_rent).toString(),
            has_tin: true,
            has_rsa_pin: true,
          },
        }),
      ),
      tax: golden.workers.map((g, i) => taxWorker(ids[i]!, naira(g.annual_rent).toString())),
      headcount: golden.workers.length,
      leaveArrears: {},
      runs: [],
      slips: [],
      lines: [],
      posted: [],
    };
    const run = await expectParity(c);
    // And the run still reproduces the fixture (ITF aside, which never touches take-home).
    for (const [i, g] of golden.workers.entries()) {
      const slip = run.workers.find((w) => w.workerId === ids[i])!.payslip;
      expect(slip.netKobo).toBe(naira(g.net));
      expect(slip.payeKobo).toBe(naira(g.paye));
    }
  });
});

describe("the adviser engine: the estimate and the run give identical payslips", () => {
  const V1_ID = randomUUID();
  const V2_ID = randomUUID();
  const PRIOR_RUN = randomUUID();
  const ids = {
    overtime: randomUUID(),
    joiner: randomUUID(),
    daily: randomUUID(),
    hourly: randomUUID(),
    rent: randomUUID(),
    arrears: randomUUID(),
  };
  const days = weekdays(OCT.start, OCT.end, 12);
  const slip = (workerId: string, employmentType: string, gross: bigint, paye: bigint) => ({
    id: randomUUID(),
    run_id: PRIOR_RUN,
    worker_id: workerId,
    gross_kobo: gross.toString(),
    paye_kobo: paye.toString(),
    pension_employee_kobo: ((gross * 8n) / 100n).toString(),
    nhf_kobo: "0",
    employment_type: employmentType,
  });
  const slips = [
    slip(ids.overtime, "permanent", naira(120_000), naira(5_000)),
    slip(ids.daily, "daily", naira(100_000), 0n),
    slip(ids.rent, "permanent", naira(300_000), naira(30_000)),
  ];
  const c: Company = {
    period: OCT,
    payDay: 25,
    ruleSets: [
      ruleSetRow(V1_ID, NTA_2025_V1, "2026-01-01", "2026-06-30"),
      ruleSetRow(V2_ID, NTA_2025_V2, "2026-07-01", null),
    ],
    workers: [
      workerRow(ids.overtime, {
        lines: days.map((d, i) => line(d, 480, i < 2 ? 90 : 0)),
      }),
      workerRow(ids.joiner, { start_date: "2026-10-05" }),
      workerRow(ids.daily, {
        employment_type: "daily",
        pay_rates: [rate("daily", "500000")],
        lines: days.slice(0, 9).map((d) => line(d, 480)),
      }),
      workerRow(ids.hourly, {
        employment_type: "casual",
        pay_rates: [rate("hourly", "120000")],
        lines: days.slice(0, 6).map((d, i) => line(d, 360, i === 0 ? 45 : 0)),
      }),
      workerRow(ids.rent, {
        pay_rates: [monthlyRate(naira(300_000))],
        statutory: {
          tax_state: "Lagos",
          pfa_name: "A PFA",
          nhf_opt_in: false,
          annual_rent_declared_kobo: naira(600_000).toString(),
          has_tin: true,
          has_rsa_pin: true,
        },
      }),
      workerRow(ids.arrears),
    ],
    tax: [
      taxWorker(ids.overtime),
      taxWorker(ids.joiner),
      taxWorker(ids.daily),
      taxWorker(ids.hourly),
      taxWorker(ids.rent, naira(600_000).toString()),
      taxWorker(ids.arrears),
    ],
    headcount: 6,
    leaveArrears: {
      [ids.arrears]: [
        {
          request_id: randomUUID(),
          type_code: "unpaid",
          counting: "working_days",
          pay_percent: 0,
          pay_below_service: false,
          period_start: "2025-11-20",
          period_end: "2025-12-19",
          from: "2025-12-10",
          to: "2025-12-11",
          rostered_days: 22,
          shifts: [],
        },
      ],
    },
    runs: [{ id: PRIOR_RUN, kind: "regular", pay_date: "2026-05-25", rule_set_id: V1_ID }],
    slips,
    lines: slips.map((s) => ({
      id: randomUUID(),
      payslip_id: s.id,
      amount_kobo: s.gross_kobo,
    })),
    // The November 2025 cycle's run was paid late, in January 2026: its arrears are this year's.
    posted: [{ period_start: "2025-11-20", pay_date: "2026-01-05" }],
  };

  it("for every worker: overtime, a joiner, daily, hourly, rent, the year so far and arrears", async () => {
    const run = await expectParity(c);
    // The arrears went before tax (the posted run's pay year is this tax year).
    const arrears = run.workers.find((w) => w.workerId === ids.arrears)!.payslip;
    expect(arrears.lines.some((l) => l.code === "leave_deduction")).toBe(true);
  });

  it("with fewer employees than pension needs (the capped headcount decides the same)", async () => {
    await expectParity({ ...c, headcount: 2 });
  });
});

describe("the run's history, holidays and rotations (money re-review M2)", () => {
  const V1_ID = randomUUID();
  const V2_ID = randomUUID();
  const PREV_RUN = randomUUID();
  const APPROVED_RUN = randomUUID();
  const ids = {
    holiday: randomUUID(),
    dailyHoliday: randomUUID(),
    rotation: randomUUID(),
    carried: randomUUID(),
    approved: randomUUID(),
  };
  const workerIds = Object.values(ids);
  const days = weekdays(OCT.start, OCT.end, 21);
  // 1 October, Independence Day, a Thursday in the cycle.
  const HOLIDAY = "2026-10-01";
  const approvedSlip = {
    id: randomUUID(),
    run_id: APPROVED_RUN,
    worker_id: ids.approved,
    gross_kobo: naira(120_000).toString(),
    paye_kobo: naira(5_000).toString(),
    pension_employee_kobo: naira(9_600).toString(),
    nhf_kobo: "0",
    employment_type: "permanent",
  };
  const c: Company = {
    period: OCT,
    payDay: 25,
    ruleSets: [
      ruleSetRow(V1_ID, NTA_2025_V1, "2026-01-01", "2026-06-30"),
      ruleSetRow(V2_ID, NTA_2025_V2, "2026-07-01", null),
    ],
    workers: [
      workerRow(ids.holiday, { lines: days.slice(0, 12).map((d) => line(d, 480)) }),
      workerRow(ids.dailyHoliday, {
        employment_type: "daily",
        pay_rates: [rate("daily", "600000")],
        lines: days.slice(0, 10).map((d) => line(d, 480, d === HOLIDAY ? 60 : 0)),
      }),
      // Rostered on every weekday; 6 October is an unapproved day off.
      workerRow(ids.rotation, {
        shifts: days.map((d) => ({ date: d, on_leave: false })),
        last_rostered: days.at(-1),
        lines: days.filter((d) => d !== "2026-10-06").map((d) => line(d, 480)),
      }),
      workerRow(ids.carried),
      workerRow(ids.approved),
    ],
    tax: workerIds.map((id) => taxWorker(id)),
    headcount: 5,
    leaveArrears: {},
    // August's run, approved and not released yet: a row for the run, a total for the estimate.
    runs: [
      {
        id: APPROVED_RUN,
        kind: "regular",
        status: "approved",
        pay_date: "2026-09-25",
        rule_set_id: V2_ID,
      },
    ],
    slips: [approvedSlip],
    lines: [
      { id: randomUUID(), payslip_id: approvedSlip.id, amount_kobo: approvedSlip.gross_kobo },
    ],
    posted: [],
    holidays: [HOLIDAY],
    holidayRates: [{ id: randomUUID(), effective_from: "2026-01-01", multiplier_bps: 20000 }],
    rotation: {
      clauseConfirmed: true,
      workers: [
        {
          worker_id: ids.rotation,
          ranges: [{ rotation_id: randomUUID(), from: OCT.start, to: OCT.end }],
          absent_dates: ["2026-10-06"],
          open_dates: [],
          deducted_dates: [],
          leave_refused_dates: [],
        },
      ],
    },
    // The September cycle's regular run, posted: Carried's payslip carried ₦5,000 forward.
    history: {
      runs: [
        {
          id: PREV_RUN,
          kind: "regular",
          status: "approved",
          period_start: "2026-08-20",
          period_end: "2026-09-19",
          off_cycle_reason: null,
          created_at: "2026-09-21T09:00:00Z",
        },
      ],
      slips: workerIds.map((id) => ({
        run_id: PREV_RUN,
        worker_id: id,
        net_kobo: naira(100_000).toString(),
        expenses_kobo: "0",
        carried_forward_kobo: id === ids.carried ? naira(5_000).toString() : "0",
      })),
    },
    carried: { [ids.carried]: naira(5_000).toString() },
  };

  it("gives identical payslips: carried deduction, approved payslip, holiday, rotation", async () => {
    const run = await expectParity(c);
    const slipOf = (id: string) => run.workers.find((w) => w.workerId === id)!.payslip;
    // Each case did something, so the parity isn't empty.
    expect(slipOf(ids.carried).otherDeductionsKobo).toBeGreaterThan(0n);
    expect(slipOf(ids.dailyHoliday).grossKobo).toBeGreaterThan(naira(60_000));
    expect(slipOf(ids.rotation).lines.some((l) => isRotationAdjustmentLabel(l.label))).toBe(true);
    expect(slipOf(ids.holiday).grossKobo).toBeGreaterThan(naira(120_000));
    expect(slipOf(ids.approved).payeKobo).not.toBe(slipOf(ids.holiday).payeKobo);
  });
});

describe("a leaver and a carried overpayment outside the window (money re-review M3)", () => {
  const V1_ID = randomUUID();
  const V2_ID = randomUUID();
  const PREV_RUN = randomUUID();
  const ids = { leaver: randomUUID(), overdue: randomUUID(), plain: randomUUID() };
  const workerIds = Object.values(ids);
  const days = weekdays(OCT.start, OCT.end, 21);
  const LAST_DAY = "2026-10-09";
  // June's payslip overpaid Overdue; September's regular run deducted ₦3,000 of an ₦6,000
  // correction and carried the other ₦3,000, plus ₦2,000 of a loan, into October.
  const junePayslip = randomUUID();
  const septSlip = randomUUID();
  const correction = randomUUID();
  const c: Company = {
    period: OCT,
    payDay: 25,
    ruleSets: [
      ruleSetRow(V1_ID, NTA_2025_V1, "2026-01-01", "2026-06-30"),
      ruleSetRow(V2_ID, NTA_2025_V2, "2026-07-01", null),
    ],
    workers: [
      workerRow(ids.leaver, {
        end_date: LAST_DAY,
        lines: days.filter((d) => d <= LAST_DAY).map((d) => line(d, 480)),
      }),
      workerRow(ids.overdue, { lines: days.map((d) => line(d, 480)) }),
      workerRow(ids.plain, { lines: days.map((d) => line(d, 480)) }),
    ],
    tax: workerIds.map((id) => taxWorker(id)),
    headcount: 3,
    leaveArrears: {},
    runs: [],
    slips: [],
    lines: [],
    posted: [],
    history: {
      runs: [
        {
          id: PREV_RUN,
          kind: "regular",
          status: "released",
          period_start: "2026-08-20",
          period_end: "2026-09-19",
          off_cycle_reason: null,
          created_at: "2026-09-21T09:00:00Z",
        },
      ],
      slips: workerIds.map((id) => ({
        run_id: PREV_RUN,
        worker_id: id,
        net_kobo: naira(100_000).toString(),
        expenses_kobo: "0",
        carried_forward_kobo:
          id === ids.overdue
            ? naira(5_000).toString()
            : id === ids.leaver
              ? naira(20_000).toString()
              : "0",
      })),
    },
    carried: {
      [ids.overdue]: naira(5_000).toString(),
      [ids.leaver]: naira(20_000).toString(),
    },
    lots: {
      runs: [
        {
          id: PREV_RUN,
          kind: "regular",
          off_cycle_reason: null,
          period_start: "2026-08-20",
          pay_date: "2026-09-25",
          approved_at: "2026-09-22T09:00:00Z",
        },
      ],
      slips: [
        {
          id: septSlip,
          worker_id: ids.overdue,
          run_id: PREV_RUN,
          carried_forward_kobo: naira(5_000).toString(),
          trace: { trace_version: 1, steps: [] },
        },
      ],
      lines: [
        {
          id: randomUUID(),
          payslip_id: septSlip,
          position: 7,
          code: "deduction",
          amount_kobo: naira(3_000).toString(),
        },
      ],
      sources: [
        { id: randomUUID(), payslip_id: septSlip, source_id: correction, line_positions: [7] },
      ],
      adjustments: [
        { id: correction, amount_kobo: naira(6_000).toString(), corrects_payslip_id: junePayslip },
      ],
      overpaid: [{ id: junePayslip, payroll_runs: { pay_date: "2026-06-25" } }],
    },
  };

  it("gives identical payslips: the final payslip and the window's write-off", async () => {
    const run = await expectParity(c);
    const slipOf = (id: string) => run.workers.find((w) => w.workerId === id)!.payslip;
    // The leaver's payslip is the final one (the run kind is regular, the last day in the cycle).
    const cap = slipOf(ids.leaver).trace.find((t) => t.step === "deduction_cap");
    expect(cap?.inputs.final_payslip).toBe("true");
    expect(slipOf(ids.plain).trace.find((t) => t.step === "deduction_cap")).toBeUndefined();
    // June's ₦3,000 is outside the window on 25 October: written off; the loan's ₦2,000 is taken.
    const overdue = slipOf(ids.overdue);
    const passed = overdue.trace.find((t) => t.step === "carry_window_passed");
    expect(passed?.valueKobo).toBe(naira(3_000));
    const carried = overdue.lines.find((l) => l.code === "carried_deduction");
    expect(carried?.amountKobo).toBe(naira(2_000));
  });

  it("and without the lots the run would take the whole carry (the case is not empty)", async () => {
    const run = await expectParity({ ...c, lots: undefined });
    const carried = run.workers
      .find((w) => w.workerId === ids.overdue)!
      .payslip.lines.find((l) => l.code === "carried_deduction");
    expect(carried?.amountKobo).toBe(naira(5_000));
  });
});
