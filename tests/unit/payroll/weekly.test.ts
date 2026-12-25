import { describe, expect, it } from "vitest";

import type { YearSlip } from "@/lib/payroll/ytd";
import { weeklyYearToDateFor, type TaxWorker } from "@/lib/payroll/ytd";

const slip = (payDate: string, extra: Partial<YearSlip> = {}): YearSlip => ({
  payslipId: payDate,
  payDate,
  grossKobo: 30_000_000n,
  chargeableKobo: 27_600_000n,
  payeKobo: 4_000_000n,
  weekly: true,
  week: payDate,
  ...extra,
});
const args = (payDate: string, slips: YearSlip[], worker: TaxWorker | null = null) => ({
  payDate,
  startDate: "2025-01-06",
  firstPayMonth: null,
  worker,
  slips,
  week: payDate,
});

describe("weekly year to date (slice 3.9)", () => {
  it("counts the distinct weeks paid this year", () => {
    expect(weeklyYearToDateFor(args("2027-01-08", [])).monthsElapsed).toBe(1);
    const third = weeklyYearToDateFor(args("2027-01-22", [slip("2027-01-08"), slip("2027-01-15")]));
    expect(third).toMatchObject({ weekly: true, monthsElapsed: 3, payslips: 2 });
    expect(third.payeKobo).toBe(8_000_000n);
  });

  it("counts a week run again once, a week unpaid not at all, and stops at 52", () => {
    const late = slip("2027-01-20", { week: "2027-01-04" });
    const again = weeklyYearToDateFor(args("2027-02-19", [slip("2027-01-04"), late]));
    expect(again.monthsElapsed).toBe(2);
    const year = Array.from({ length: 53 }, (_, i) => slip("2027-06-04", { week: `w${i}` }));
    expect(weeklyYearToDateFor(args("2027-12-31", year)).monthsElapsed).toBe(52);
  });

  it("refuses a year partly paid by the month", () => {
    const monthly = slip("2027-01-28", { weekly: false });
    expect(() => weeklyYearToDateFor(args("2027-02-05", [monthly]))).toThrow(/from 1 January/);
  });
});
