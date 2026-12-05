/**
 * Slice PE.1 (owner, 4 Dec 2026): the worker's pay estimate, "Pay so far this cycle". The payroll
 * engine works it out from what `public.my_pay_estimate_inputs` returns (the run's own reads for
 * the worker alone), counting approved days and overtime only, with the days still waiting for
 * approval shown apart.
 *
 * The October 2026 cycle runs Sunday 20 Sep to Monday 19 Oct 2026 (paid 25 Oct); with Monday to
 * Friday days it has 21 rostered days. The monthly worker is the golden fixture's Musa Ibrahim:
 * ₦120,000 a month (₦60,000 basic, ₦36,000 housing, ₦24,000 transport), so the normal hourly rate
 * is ₦120,000 ÷ 160 = ₦750 (1,250 kobo a minute).
 */
import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import golden from "../../../fixtures/october-2026-golden.json";
import { addDays } from "@/lib/dates";
import { parseNairaToKobo, roundHalfUp } from "@/lib/money";
import { estimatePay, type PayEstimate, type PayEstimateRaw } from "@/lib/payroll/pay-estimate";
import {
  NTA_2025_V1,
  NTA_2025_V1_EFFECTIVE_FROM,
  ruleSetPolicyJson,
  ruleSetRulesJson,
} from "@/lib/payroll/rule-set";
import { codeOn } from "@/lib/roster/rotation";

const OCT = { start: "2026-09-20", end: "2026-10-19", pay_date: "2026-10-25" };
const MON_FRI = [1, 2, 3, 4, 5];
const WORKER = "00000000-0000-4000-8000-000000000001";
const ROT_ID = "00000000-0000-4000-8000-0000000000aa";
const kobo = (naira: number) => parseNairaToKobo(String(naira));

type RawRate = Record<string, unknown>;

function monthlyRate(over: RawRate = {}): RawRate {
  return {
    id: randomUUID(),
    pay_type: "monthly",
    currency: "NGN",
    basic_kobo: "6000000",
    housing_kobo: "3600000",
    transport_kobo: "2400000",
    other_allowances_kobo: null,
    daily_rate_kobo: null,
    hourly_rate_kobo: null,
    effective_from: "2025-01-01",
    effective_to: null,
    ...over,
  };
}

const dailyRate = (kobo: string) =>
  monthlyRate({
    pay_type: "daily",
    basic_kobo: null,
    housing_kobo: null,
    transport_kobo: null,
    daily_rate_kobo: kobo,
  });

const hourlyRate = (kobo: string) =>
  monthlyRate({
    pay_type: "hourly",
    basic_kobo: null,
    housing_kobo: null,
    transport_kobo: null,
    hourly_rate_kobo: kobo,
  });

function line(date: string, worked: number, ot = 0) {
  return {
    id: randomUUID(),
    work_date: date,
    worked_minutes: worked,
    ot_minutes: ot,
    has_shift: true,
    project_id: null,
  };
}

/** Weekdays (Mon to Fri) of the cycle from `from`, at most `n`. */
function weekdays(n: number, from = OCT.start): string[] {
  const out: string[] = [];
  for (let d = from; d <= OCT.end && out.length < n; d = addDays(d, 1)) {
    const day = new Date(`${d}T00:00:00Z`).getUTCDay();
    if (day >= 1 && day <= 5) out.push(d);
  }
  return out;
}

interface Build {
  worker?: Record<string, unknown>;
  pending?: ReturnType<typeof line>[];
  rotation?: Record<string, unknown>;
  rentKobo?: string;
  ruleSets?: PayEstimateRaw["rule_sets"];
  period?: typeof OCT;
  payDay?: number;
  leaveArrears?: Record<string, unknown>[];
  arrearsPayYears?: Record<string, number>;
  pendingArrearsDays?: number;
  yearSlips?: PayEstimateRaw["year_slips"];
  unreleased?: Partial<PayEstimateRaw["unreleased_ytd"]>;
  /** The company's headcount as the read caps it (3 by default: pension applies). */
  headcount?: number;
}

function bundle(b: Build = {}): PayEstimateRaw {
  const worker = {
    worker_id: WORKER,
    employment_type: "permanent",
    start_date: "2025-01-06",
    end_date: null,
    status: "active",
    usual_work_days: null,
    statutory: {
      tax_state: "Lagos",
      pfa_name: "A PFA",
      nhf_opt_in: false,
      annual_rent_declared_kobo: b.rentKobo ?? "0",
      has_tin: true,
      has_rsa_pin: true,
    },
    pay_rates: [monthlyRate()],
    shifts: [],
    last_rostered: null,
    lines: [],
    arrears: [],
    no_show_dates: [],
    open_line_count: b.pending?.length ?? 0,
    leave: [],
    ...b.worker,
  };
  const period = b.period ?? OCT;
  return {
    version: 2,
    worker_id: WORKER,
    today: "2026-10-10",
    state: "open",
    period,
    inputs: {
      version: 1,
      organisation: {
        pay_cycle_start_day: 20,
        pay_day: b.payDay ?? 25,
        standard_shift_minutes: 480,
        hourly_rate_divisor_days: 20,
        work_days_per_week: 5,
        default_work_days: MON_FRI,
        shifts_enabled: true,
      },
      period,
      holidays: [],
      workers: [worker],
    },
    rotation: {
      version: 1,
      period: { start: period.start, end: period.end },
      clause_confirmed: b.rotation?.clause_confirmed ?? false,
      workers: b.rotation
        ? [
            {
              worker_id: WORKER,
              ranges: [{ rotation_id: ROT_ID, from: OCT.start, to: OCT.end }],
              absent_dates: [],
              open_dates: [],
              deducted_dates: [],
              leave_refused_dates: [],
              ...(b.rotation.worker as object),
            },
          ]
        : [],
    },
    corrections: {
      version: 1,
      period: { start: period.start, end: period.end },
      workers: b.leaveArrears
        ? [{ worker_id: WORKER, leave_arrears: b.leaveArrears, leave_refunds: [] }]
        : [],
    },
    tax: {
      version: 1,
      headcount: b.headcount ?? 3,
      itf_turnover_over_50m: null,
      go_live_month: null,
      workers: [
        {
          worker_id: WORKER,
          has_nhf_number: false,
          rent_declared_kobo: b.rentKobo ?? "0",
          first_pay_month: null,
          opening: null,
          reliefs: [],
        },
      ],
    },
    arrears_pay_years: b.arrearsPayYears ?? {},
    pending: b.pending ?? [],
    pending_arrears_days: b.pendingArrearsDays ?? 0,
    rule_sets: b.ruleSets ?? [],
    holiday_rates: [],
    year_slips: b.yearSlips ?? [],
    unreleased_ytd: {
      count: 0,
      gross_kobo: "0",
      chargeable_kobo: "0",
      paye_kobo: "0",
      latest_pay_date: null,
      latest_exempt_pay_date: null,
      ...b.unreleased,
    },
    carried_kobo: "0",
    carry_slips: [],
  };
}

function estimate(b: Build = {}) {
  const e = estimatePay(bundle(b));
  if (e.kind !== "estimate") throw new Error(`Expected an estimate, got ${e.kind}`);
  return e;
}

const V1 = [
  {
    id: "00000000-0000-4000-8000-0000000000b1",
    name: NTA_2025_V1.name,
    effective_from: NTA_2025_V1_EFFECTIVE_FROM,
    effective_to: null,
    rules: ruleSetRulesJson(NTA_2025_V1.rules),
    policy: ruleSetPolicyJson(NTA_2025_V1.policy),
  },
];

function takenOut(e: Extract<PayEstimate, { kind: "estimate" }>) {
  return e.payeKobo + e.pensionKobo + e.nhfKobo + e.otherDeductionsKobo;
}

describe("monthly workers", () => {
  it("reproduces the golden fixture's Musa Ibrahim under NTA 2025 v1 (full cycle, as the run)", () => {
    const musa = golden.workers.find((w) => w.name === "Musa Ibrahim")!;
    const e = estimate({ ruleSets: V1, rentKobo: kobo(musa.annual_rent).toString() });
    expect(e.payType).toBe("monthly");
    expect(e.grossKobo).toBe(kobo(musa.gross));
    expect(e.payeKobo).toBe(kobo(musa.paye));
    expect(e.pensionKobo).toBe(kobo(musa.pension_employee));
    expect(e.netKobo).toBe(kobo(musa.net));
    expect(e.earned.map((l) => l.amountKobo)).toEqual([6_000_000n, 3_600_000n, 2_400_000n]);
  });

  it("adds approved overtime at the hourly rate (₦750 an hour, 1.0x)", () => {
    const days = weekdays(10);
    const lines = days.map((d, i) => line(d, 480, i === 0 ? 120 : 0));
    const e = estimate({ worker: { lines } });
    expect(e.grossKobo).toBe(12_000_000n + 150_000n);
    expect(e.approvedDays).toBe(10);
    expect(e.overtimeMinutes).toBe(120);
    expect(e.netKobo).toBe(e.grossKobo - takenOut(e));
  });

  it("prorates a joiner mid-cycle by rostered days, as the run (11 of 21)", () => {
    const e = estimate({ worker: { start_date: "2026-10-05" } });
    expect(e.grossKobo).toBe(roundHalfUp(12_000_000n * 11n, 21n));
    expect(e.grossKobo).toBe(6_285_714n);
  });

  it("shows days waiting apart: a monthly worker's pending day adds only its overtime", () => {
    const e = estimate({ pending: [line(weekdays(1)[0]!, 480, 60)] });
    expect(e.grossKobo).toBe(12_000_000n);
    expect(e.pending.days).toBe(1);
    expect(e.pending.grossKobo).toBe(75_000n);
    expect(e.pending.netKobo).toBeGreaterThan(0n);
    expect(e.pending.netKobo).toBeLessThanOrEqual(75_000n);
  });
});

describe("daily and hourly workers", () => {
  it("pays approved days x the daily rate and shows pending days apart", () => {
    const days = weekdays(12);
    const e = estimate({
      worker: {
        employment_type: "casual",
        pay_rates: [dailyRate("500000")],
        lines: days.slice(0, 10).map((d) => line(d, 480)),
      },
      pending: days.slice(10).map((d) => line(d, 480)),
    });
    expect(e.payType).toBe("daily");
    expect(e.approvedDays).toBe(10);
    expect(e.grossKobo).toBe(5_000_000n);
    expect(e.pending.days).toBe(2);
    expect(e.pending.grossKobo).toBe(1_000_000n);
    expect(e.netKobo).toBe(e.grossKobo - takenOut(e));
  });

  it("never counts a day still waiting in gross", () => {
    const days = weekdays(3);
    const e = estimate({
      worker: { pay_rates: [dailyRate("500000")], lines: [line(days[0]!, 480)] },
      pending: [line(days[1]!, 480), line(days[2]!, 0)],
    });
    expect(e.grossKobo).toBe(500_000n);
    // A pending no-show (0 minutes) is a day waiting that adds nothing.
    expect(e.pending.days).toBe(2);
    expect(e.pending.grossKobo).toBe(500_000n);
  });

  it("pays approved minutes x the hourly rate, overtime included", () => {
    const days = weekdays(4);
    const e = estimate({
      worker: {
        pay_rates: [hourlyRate("100000")],
        lines: days.map((d, i) => line(d, 360, i === 0 ? 30 : 0)),
      },
    });
    expect(e.payType).toBe("hourly");
    // 4 x 6 h = 24 h at ₦1,000, plus 30 min overtime at ₦1,000 an hour (1.0x).
    expect(e.grossKobo).toBe(2_400_000n + 50_000n);
    expect(e.overtimeMinutes).toBe(30);
  });
});

describe("plain states", () => {
  it("says so when no pay version is in force in the cycle", () => {
    expect(estimatePay(bundle({ worker: { pay_rates: [] } })).kind).toBe("no_pay_rate");
    const ended = monthlyRate({ effective_to: "2026-08-31" });
    expect(estimatePay(bundle({ worker: { pay_rates: [ended] } })).kind).toBe("no_pay_rate");
  });

  it("points to the payslip once it is released, and says a final pay is being prepared", () => {
    const closed = (state: "released" | "preparing") => ({
      version: 2,
      worker_id: WORKER,
      today: "2026-10-10",
      state,
      period: OCT,
    });
    expect(estimatePay(closed("released"))).toEqual({
      kind: "released",
      period: { start: OCT.start, end: OCT.end, payDate: OCT.pay_date },
    });
    expect(estimatePay(closed("preparing")).kind).toBe("preparing");
  });

  it("picks the latest pay version by start date, whatever the order (money review L7)", () => {
    const old = monthlyRate({ effective_from: "2025-01-01", effective_to: "2026-09-30" });
    const raise = monthlyRate({
      effective_from: "2026-10-01",
      basic_kobo: "7000000",
      housing_kobo: "4200000",
      transport_kobo: "2800000",
    });
    const a = estimate({ worker: { pay_rates: [raise, old] } });
    const b = estimate({ worker: { pay_rates: [old, raise] } });
    expect(a.payType).toBe("monthly");
    expect(a.grossKobo).toBe(b.grossKobo);
  });

  it("refuses a bundle of the wrong shape", () => {
    expect(() => estimatePay({ version: 2 })).toThrow();
  });
});

describe("a rotation's unapproved days off (L2.19)", () => {
  const CYCLE = "DDDDDOO";
  const WORKING = Array.from({ length: 30 }, (_, i) => addDays(OCT.start, i)).filter(
    (d) => codeOn(CYCLE, OCT.start, d) === "D",
  );
  const absent = ["2026-09-28", "2026-10-07"];
  const onRotation = (clause: boolean) => ({
    worker: {
      shifts: WORKING.map((date) => ({ date, on_leave: false })),
      last_rostered: OCT.end,
    },
    rotation: { clause_confirmed: clause, worker: { absent_dates: absent } },
  });

  it("deducts monthly gross x 2 ÷ 22 when the contract clause is confirmed", () => {
    const e = estimate(onRotation(true));
    expect(e.grossKobo).toBe(12_000_000n - roundHalfUp(12_000_000n * 2n, 22n));
  });

  it("deducts nothing without the clause, as the run", () => {
    const e = estimate(onRotation(false));
    expect(e.grossKobo).toBe(12_000_000n);
  });
});

describe("leave arrears and the tax year (money review M2)", () => {
  // Pay day 15 comes before the cycle's start day 20: the December cycle (20 Dec 2026 to 19 Jan
  // 2027) is paid on 15 Jan 2027. Leave decided late for the November cycle (20 Nov to 19 Dec
  // 2026), whose run was paid late, on 5 Jan 2027, falls in the 2027 tax year by that run's pay
  // date, not the period end's 2026.
  const DEC = { start: "2026-12-20", end: "2027-01-19", pay_date: "2027-01-15" };
  const arrears = {
    request_id: randomUUID(),
    type_code: "unpaid",
    counting: "working_days",
    pay_percent: 0,
    pay_below_service: false,
    period_start: "2026-11-20",
    period_end: "2026-12-19",
    from: "2026-12-10",
    to: "2026-12-11",
    rostered_days: 22,
    shifts: [],
  };
  const run = (years: Record<string, number>) =>
    estimate({ period: DEC, payDay: 15, leaveArrears: [arrears], arrearsPayYears: years });

  it("recovers before tax when the posted run paid in this tax year", () => {
    const e = run({ "2026-11-20": 2027 });
    const late = e.payslip.lines.filter((l) => l.code === "leave_deduction");
    expect(late.length).toBeGreaterThan(0);
    expect(e.grossKobo).toBe(12_000_000n - roundHalfUp(12_000_000n * 2n, 22n));
  });

  it("falls back to the period end's year without it: after tax, gross untouched", () => {
    const e = run({});
    expect(e.payslip.lines.some((l) => l.code === "leave_deduction")).toBe(false);
    expect(e.grossKobo).toBe(12_000_000n);
    expect(e.otherDeductionsKobo).toBe(roundHalfUp(12_000_000n * 2n, 22n));
  });
});

describe("the year so far (security review L4)", () => {
  const slip = (id: string, payDate: string) => ({
    id,
    pay_date: payDate,
    gross_kobo: "12000000",
    chargeable_kobo: "11040000",
    paye_kobo: "800000",
    exempt: false,
  });
  const a = slip("00000000-0000-4000-8000-0000000000c1", "2026-08-25");
  const b = slip("00000000-0000-4000-8000-0000000000c2", "2026-09-25");

  it("counts an approved payslip not yet released only inside the total, as the run counts it", () => {
    const rows = estimate({ yearSlips: [a, b] });
    const total = estimate({
      yearSlips: [a],
      unreleased: {
        count: 1,
        gross_kobo: b.gross_kobo,
        chargeable_kobo: b.chargeable_kobo,
        paye_kobo: b.paye_kobo,
        latest_pay_date: b.pay_date,
      },
    });
    expect(total.payeKobo).toBe(rows.payeKobo);
    expect(total.payslip.trace).toEqual(rows.payslip.trace);
  });

  it("counts earlier cycles' waiting days apart, not in the figure", () => {
    const e = estimate({ pendingArrearsDays: 2 });
    expect(e.pending.arrearsDays).toBe(2);
    expect(e.pending.days).toBe(0);
    expect(e.grossKobo).toBe(12_000_000n);
  });
});
