/**
 * Slice HO.2 (office rosters): an office worker rostered on office shifts is paid as before.
 * Office shifts reach payroll through timesheet_lines like any shift (hasShift true), and the
 * worker's calendar on office days stays their usual days (owner decision 7: roster-based office
 * pay is a later slice). So Mon to Fri office shifts pay the same payslip as Mon to Fri no-shift
 * clock-ins, overtime on them is paid, and a sixth shift in a week is off-day work.
 */
import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import { sumKobo } from "@/lib/money";
import type { EarningLine } from "@/lib/payroll/earning-lines";
import {
  computeEarnings,
  POLICY_DEFAULTS,
  type EarningsWorker,
  type PayPolicy,
} from "@/lib/payroll/earnings";
import type { PayRateInput } from "@/lib/payroll/inputs";

const OCT = { start: "2026-09-20", end: "2026-10-19" };
const MON_FRI = [1, 2, 3, 4, 5];
const POLICY: PayPolicy = {
  standardShiftMinutes: 480,
  hourlyRateDivisorDays: 20,
  workDaysPerWeek: 5,
  ...POLICY_DEFAULTS,
};

const rate: PayRateInput = {
  id: randomUUID(),
  payType: "monthly",
  basic: 6_000_000n,
  housing: 3_600_000n,
  transport: 2_400_000n,
  otherAllowances: 0n,
  dailyRate: 0n,
  hourlyRate: 0n,
  effectiveFrom: "2025-01-01",
  effectiveTo: null,
};

/** Mapped to Head office for the whole cycle (its site of record is an office). */
const AT_OFFICE = [{ from: OCT.start, to: OCT.end }];

function worker(over: Partial<EarningsWorker> = {}): EarningsWorker {
  return {
    workerId: randomUUID(),
    employmentType: "permanent",
    startDate: "2025-01-06",
    endDate: null,
    usualWorkDays: null,
    payRates: [rate],
    shifts: [],
    lastRostered: null,
    lines: [],
    arrears: [],
    leave: [],
    noShowDates: [],
    openLineCount: 0,
    officeDays: AT_OFFICE,
    ...over,
  };
}

const run = (w: EarningsWorker) =>
  computeEarnings({ period: OCT, holidays: [], defaultWorkDays: MON_FRI, worker: w }, POLICY);
const total = (lines: EarningLine[]) => sumKobo(lines.map((l) => l.amountKobo));

// Mon 5 Oct to Fri 9 Oct: a week of Front desk shifts at Head office.
const WEEK = ["2026-10-05", "2026-10-06", "2026-10-07", "2026-10-08", "2026-10-09"];

const line = (workDate: string, hasShift: boolean, otMinutes = 0) => ({
  id: randomUUID(),
  workDate,
  workedMinutes: 480,
  otMinutes,
  hasShift,
  projectId: null,
});

function rostered(dates: readonly string[], otMinutes = 0) {
  return {
    lines: dates.map((d) => line(d, true, otMinutes)),
    shifts: dates.map((date) => ({ date, onLeave: false })),
    lastRostered: dates[dates.length - 1] ?? null,
  };
}

describe("an office worker on Mon to Fri office shifts", () => {
  it("gets the same payslip as with the no-shift clock-in", () => {
    const onShifts = run(worker(rostered(WEEK)));
    const noShift = run(worker({ lines: WEEK.map((d) => line(d, false)) }));
    expect(total(onShifts.lines)).toBe(12_000_000n);
    expect(total(onShifts.lines)).toBe(total(noShift.lines));
    expect(onShifts.lines.some((l) => l.code === "off_day" || l.code === "arrears")).toBe(false);
  });

  it("keeps the usual days as the calendar: the weekdays without a shift are still working days", () => {
    // Only Monday and Tuesday rostered; the rest of the cycle's weekdays stay working days, so
    // the salary isn't prorated and nothing is deducted.
    const r = run(worker(rostered(WEEK.slice(0, 2))));
    expect(total(r.lines)).toBe(12_000_000n);
    expect(r.lines.some((l) => l.code === "leave_deduction")).toBe(false);
  });

  it("pays overtime worked on an office shift", () => {
    const r = run(worker(rostered(WEEK, 60)));
    const overtime = r.lines.filter((l) => l.code === "overtime");
    expect(overtime).toHaveLength(1);
    expect(overtime[0]!.amountKobo).toBeGreaterThan(0n);
    expect(total(r.lines)).toBeGreaterThan(12_000_000n);
  });

  it("pays a sixth shift in the week (Saturday) as off-day work", () => {
    const r = run(worker(rostered([...WEEK, "2026-10-10"])));
    expect(r.lines.filter((l) => l.code === "off_day")).toHaveLength(1);
    expect(total(r.lines)).toBeGreaterThan(12_000_000n);
  });
});
