/**
 * Slice L2.4: the pure payroll checks behind Lira's reads (docs/LIRA.md decisions 14, 15, 16 and
 * 23). Inputs go through the real `parsePayrollInputs`, so the shapes are the database's. Every
 * result is a count, a flag or the engine's own figure; nothing here adds money up.
 */
import { describe, expect, it } from "vitest";

import {
  MINIMUM_WAGE_DAYS_A_MONTH,
  MINIMUM_WAGE_HOURS_A_WEEK,
  belowMinimumWage,
  floorPerDayKobo,
  floorPerHourKobo,
  headcountChange,
  minimumWageCheck,
  payrollReadiness,
  rateForPeriod,
  sharedAccountCounts,
  totalsChange,
  workersBelowFloor,
  zeroApprovedDays,
  type WorkerRecordFacts,
} from "@/lib/payroll/checks";
import { parsePayrollInputs } from "@/lib/payroll/inputs";
import type { RunTotals } from "@/lib/payroll/run";

const PERIOD = { start: "2026-11-20", end: "2026-12-19", pay_date: "2026-12-25" };
let n = 0;
const id = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;

type Raw = Record<string, unknown>;

function rate(over: Raw = {}): Raw {
  return {
    id: id(),
    pay_type: "monthly",
    currency: "NGN",
    basic_kobo: "4000000",
    housing_kobo: "2000000",
    transport_kobo: "1000000",
    other_allowances_kobo: "0",
    daily_rate_kobo: null,
    hourly_rate_kobo: null,
    effective_from: "2026-01-01",
    effective_to: null,
    ...over,
  };
}

function line(date: string): Raw {
  return {
    id: id(),
    work_date: date,
    worked_minutes: 480,
    ot_minutes: 0,
    has_shift: true,
    project_id: null,
  };
}

function worker(over: Raw = {}, statutory: Raw = {}): Raw {
  return {
    worker_id: id(),
    employment_type: "permanent",
    start_date: "2025-01-06",
    end_date: null,
    status: "active",
    usual_work_days: null,
    statutory: {
      tax_state: "Lagos",
      pfa_name: "A PFA",
      nhf_opt_in: false,
      annual_rent_declared_kobo: null,
      has_tin: true,
      has_rsa_pin: true,
      ...statutory,
    },
    pay_rates: [rate()],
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

/** One parsed pay version of a pay type, for `belowMinimumWage` (slice LW.1). */
function rateOf(payType: "daily" | "hourly", kobo: bigint) {
  const raw =
    payType === "daily"
      ? rate({ pay_type: "daily", daily_rate_kobo: kobo.toString(), basic_kobo: null })
      : rate({ pay_type: "hourly", hourly_rate_kobo: kobo.toString(), basic_kobo: null });
  return inputs([worker({ pay_rates: [raw] })]).workers[0]!.payRates[0]!;
}

function inputs(workers: Raw[], shiftsEnabled = true) {
  return parsePayrollInputs({
    version: 1,
    organisation: {
      pay_cycle_start_day: 20,
      pay_day: 25,
      standard_shift_minutes: 480,
      hourly_rate_divisor_days: 22,
      work_days_per_week: 5,
      default_work_days: [1, 2, 3, 4, 5],
      shifts_enabled: shiftsEnabled,
    },
    period: PERIOD,
    holidays: [],
    workers,
  });
}

describe("rateForPeriod", () => {
  const p = { start: PERIOD.start, end: PERIOD.end };
  it("takes the version in force on the last day, else the latest overlapping", () => {
    const parsed = inputs([
      worker({
        pay_rates: [
          rate({ effective_from: "2026-01-01", effective_to: "2026-11-30", basic_kobo: "1" }),
          rate({ effective_from: "2026-12-01", basic_kobo: "2" }),
        ],
      }),
      worker({
        end_date: "2026-12-05",
        pay_rates: [rate({ effective_from: "2026-01-01", effective_to: "2026-12-05" })],
      }),
      worker({ pay_rates: [rate({ effective_from: "2027-01-01" })] }),
    ]);
    expect(rateForPeriod(parsed.workers[0]!.payRates, p)?.basic).toBe(2n);
    expect(rateForPeriod(parsed.workers[1]!.payRates, p)?.effectiveTo).toBe("2026-12-05");
    expect(rateForPeriod(parsed.workers[2]!.payRates, p)).toBeNull();
  });
});

describe("payrollReadiness (decision 14)", () => {
  it("counts every gap, joiners, leavers and open days, and never hides a missing record", () => {
    const a = worker({ open_line_count: 3 });
    const b = worker({ pay_rates: [], start_date: "2026-11-25" }, { has_tin: false });
    const c = worker({ end_date: "2026-12-10", open_line_count: 1 }, { has_rsa_pin: false });
    const d = worker(); // not returned by the workers read: counts as missing both
    const parsed = inputs([a, b, c, d]);
    const facts = new Map<string, WorkerRecordFacts>([
      [a.worker_id as string, { bankOnFile: true, hasLineManager: true }],
      [b.worker_id as string, { bankOnFile: false, hasLineManager: true }],
      [c.worker_id as string, { bankOnFile: true, hasLineManager: false }],
    ]);
    const r = payrollReadiness(parsed, facts, null, { blocking: 1, warnings: 2 });
    expect(r).toEqual({
      periodStart: "2026-11-20",
      periodEnd: "2026-12-19",
      payDate: "2026-12-25",
      payDateFrom: "period_default",
      workers: 4,
      timesheetDaysPending: 4,
      workersMissingBankDetails: 2,
      workersMissingPayRate: 1,
      workersMissingRsaPin: 1,
      workersMissingTin: 1,
      workersWithoutLineManager: 2,
      joiners: 1,
      leavers: 1,
      run: null,
      // No run yet: anomalies are only found when a run is worked out.
      anomaliesOpen: null,
    });
  });

  it("gives the run's open anomalies once a run exists", () => {
    const r = payrollReadiness(
      inputs([]),
      new Map(),
      { status: "draft", needsRecalculation: true, payDate: "2026-12-24" },
      { blocking: 0, warnings: 5 },
    );
    expect(r.run).toEqual({ status: "draft", needsRecalculation: true });
    // The run's pay date, not the period's default (money review M1).
    expect(r).toMatchObject({ payDate: "2026-12-24", payDateFrom: "run" });
    expect(r.anomaliesOpen).toEqual({ blocking: 0, warnings: 5 });
  });

  it("carries no names, ids or numbers", () => {
    const parsed = inputs([worker()]);
    const json = JSON.stringify(payrollReadiness(parsed, new Map(), null, null));
    expect(json).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}/);
  });
});

describe("minimumWageCheck (decision 15)", () => {
  const ruleSet = {
    title: "NTA 2025 v2",
    effectiveFrom: "2026-01-01",
    saved: true,
    adviserConfirmed: true,
    sourceNote: "National Minimum Wage (Amendment) Act 2024",
    sourceNoteMissing: false,
  };
  const FLOOR = 7_000_000n; // ₦70,000, as the rule set would hold it (never hard-coded in Lira)

  it("compares full monthly pay on the version in force at the period end with the floor", () => {
    const parsed = inputs([
      worker(), // ₦70,000 exactly: at the floor, not below
      worker({ pay_rates: [rate({ basic_kobo: "3999999" })] }), // ₦69,999.99: below
      worker({
        pay_rates: [
          rate({ effective_to: "2026-11-30", basic_kobo: "1000000" }),
          rate({ effective_from: "2026-12-01" }),
        ],
      }), // raised in the period: the version on the last day counts
      worker({
        pay_rates: [rate({ pay_type: "daily", daily_rate_kobo: "300000", basic_kobo: null })],
      }),
      worker({ pay_rates: [] }),
    ]);
    const r = minimumWageCheck(parsed, ruleSet, FLOOR);
    // Slice LW.1 (the employment lawyer's answer 8): the daily worker is compared too, ₦3,000 a
    // day × 22 = ₦66,000 < ₦70,000, so below.
    expect(r).toMatchObject({
      floorMonthlyKobo: FLOOR,
      floorPerDayKobo: 318_182n,
      floorPerHourKobo: 40_385n,
      workers: 5,
      monthlyCompared: 3,
      monthlyBelowFloor: 1,
      monthlyAtOrAboveFloor: 2,
      dailyCompared: 1,
      dailyBelowFloor: 1,
      hourlyCompared: 0,
      hourlyBelowFloor: 0,
      dailyOrHourlyNotCompared: 0,
      noPayRate: 1,
      ruleSet,
    });
    expect(r.basis).toMatch(/floor ÷ 22 working days/);
    expect(r.basisStatus).toMatch(/^Confirmed by the employment lawyer/);
    expect(r).toMatchObject({ payDate: "2026-12-25", payDateFrom: "period_default" });
  });

  it("reports the run's pay date when one is given", () => {
    const r = minimumWageCheck(inputs([worker()]), ruleSet, FLOOR, {
      date: "2027-01-04",
      from: "run",
    });
    expect(r).toMatchObject({ payDate: "2027-01-04", payDateFrom: "run" });
  });

  it("follows whatever floor the rule set holds", () => {
    const parsed = inputs([worker()]);
    expect(minimumWageCheck(parsed, ruleSet, 7_000_001n).monthlyBelowFloor).toBe(1);
    expect(minimumWageCheck(parsed, ruleSet, 5_000_000n).monthlyBelowFloor).toBe(0);
  });

  it("prorates the floor for daily workers on 22 days a month, exactly (slice LW.1)", () => {
    const daily = (kobo: string) =>
      worker({ pay_rates: [rate({ pay_type: "daily", daily_rate_kobo: kobo, basic_kobo: null })] });
    // ₦70,000 ÷ 22 = ₦3,181.8181...: ₦3,181.81 a day is below, ₦3,181.82 is not.
    const r = minimumWageCheck(inputs([daily("318181"), daily("318182")]), ruleSet, FLOOR);
    expect(r).toMatchObject({ dailyCompared: 2, dailyBelowFloor: 1 });
    expect(belowMinimumWage(rateOf("daily", 318_181n), FLOOR)).toBe(true);
    expect(belowMinimumWage(rateOf("daily", 318_182n), FLOOR)).toBe(false);
  });

  it("prorates the floor for hourly workers on 40 hours a week, exactly (slice LW.1)", () => {
    // ₦70,000 × 12 ÷ 2,080 = ₦403.846...: ₦403.84 an hour is below, ₦403.85 is not.
    expect(belowMinimumWage(rateOf("hourly", 40_384n), FLOOR)).toBe(true);
    expect(belowMinimumWage(rateOf("hourly", 40_385n), FLOOR)).toBe(false);
    const hourly = (kobo: string) =>
      worker({
        pay_rates: [rate({ pay_type: "hourly", hourly_rate_kobo: kobo, basic_kobo: null })],
      });
    const parsed = inputs([hourly("40384"), hourly("50000"), worker()]);
    const r = minimumWageCheck(parsed, ruleSet, FLOOR);
    expect(r).toMatchObject({ hourlyCompared: 2, hourlyBelowFloor: 1, monthlyCompared: 1 });
    // Monthly first, then daily, then hourly; only the hourly worker below is listed.
    expect(workersBelowFloor(parsed, FLOOR)).toEqual([
      { workerId: parsed.workers[0]!.workerId, payType: "hourly", rateKobo: 40_384n },
    ]);
    expect(floorPerHourKobo(FLOOR)).toBe(40_385n);
    expect(floorPerDayKobo(FLOOR)).toBe(318_182n);
    expect(MINIMUM_WAGE_DAYS_A_MONTH).toBe(22);
    expect(MINIMUM_WAGE_HOURS_A_WEEK).toBe(40);
  });

  it("compares nothing when the rule set has no floor", () => {
    const r = minimumWageCheck(inputs([worker(), worker()]), ruleSet, null);
    expect(r.floorMonthlyKobo).toBeNull();
    expect(r.monthlyCompared).toBe(0);
    expect(r.monthlyBelowFloor).toBe(0);
    expect(r.dailyOrHourlyNotCompared).toBe(0);
  });
});

describe("integrity counts (decision 16)", () => {
  it("counts workers and accounts shared, from numbers compared in memory", () => {
    const numbers = new Map([
      ["w1", "0123456789"],
      ["w2", "0123456789"],
      ["w3", "0123456789"],
      ["w4", "9876543210"],
      ["w5", "9876543210"],
      ["w6", "1111111111"],
    ]);
    expect(sharedAccountCounts(numbers, 2, 1)).toEqual({
      workers: 5,
      accounts: 2,
      noBankDetails: 2,
      unreadable: 1,
    });
    expect(sharedAccountCounts(new Map(), 0, 0)).toEqual({
      workers: 0,
      accounts: 0,
      noBankDetails: 0,
      unreadable: 0,
    });
  });

  it("counts paid workers with no approved day inside the period", () => {
    const a = worker({ lines: [line("2026-11-21")] });
    const b = worker({ lines: [] });
    const c = worker({ lines: [] });
    const parsed = inputs([a, b, c]);
    const ids = [a, b, c].map((w) => w.worker_id as string);
    expect(zeroApprovedDays(ids, parsed.workers, parsed.period)).toBe(2);
    // A worker paid but missing from the inputs has no approved day either.
    expect(zeroApprovedDays([...ids, "missing"], parsed.workers, parsed.period)).toBe(3);
    // Slice 12.9: someone who doesn't clock in all cycle has no timesheet days to miss; someone
    // off for part of it still should have some.
    const off = (from: string) =>
      zeroApprovedDays(
        ids,
        parsed.workers.map((w) =>
          w.workerId === ids[1] ? { ...w, attendanceOff: [{ from, to: "2100-12-31" }] } : w,
        ),
        parsed.period,
      );
    expect(off(parsed.period.start)).toBe(1);
    expect(off(parsed.period.end)).toBe(2);
  });
});

describe("variance (decision 23)", () => {
  const totals = (over: Partial<RunTotals>): RunTotals => ({
    grossKobo: 0n,
    payeKobo: 0n,
    pensionEmployeeKobo: 0n,
    pensionEmployerKobo: 0n,
    nhfKobo: 0n,
    otherDeductionsKobo: 0n,
    netKobo: 0n,
    nsitfKobo: 0n,
    itfKobo: 0n,
    employerCostKobo: 0n,
    carriedForwardKobo: 0n,
    workerCount: 0,
    ...over,
  });

  it("passes the saved totals through with the engine's percent change", () => {
    const c = totalsChange(
      totals({ grossKobo: 1_000_000_00n, netKobo: 800_000_00n }),
      totals({ grossKobo: 1_100_000_00n, netKobo: 790_000_00n }),
    );
    expect(c.gross).toEqual({ beforeKobo: 1_000_000_00n, afterKobo: 1_100_000_00n, percent: 10 });
    expect(c.net.percent).toBe(-1);
    expect(c.paye).toEqual({ beforeKobo: 0n, afterKobo: 0n, percent: 0 });
    expect(Object.keys(c)).toEqual([
      "gross",
      "paye",
      "pensionEmployee",
      "housingFund",
      "otherDeductions",
      "net",
      "pensionEmployer",
      "nsitf",
      "itf",
      "employerCost",
    ]);
  });

  it("counts who joined and left between two runs", () => {
    expect(headcountChange(["a", "b", "c"], ["b", "c", "d", "e"])).toEqual({
      before: 3,
      after: 4,
      joined: 2,
      left: 1,
      inBoth: 2,
    });
  });
});
