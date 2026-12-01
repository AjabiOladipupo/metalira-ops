/**
 * Slice 6.0: billing periods (docs/PHASE_6.md decision 3, open questions 3 and 4's defaults):
 * monthly, weekly (Monday to Sunday) and fortnightly (14 days from go-live) across a month end,
 * clamped to the go-live and end dates; on_completion; "Bill to today"; proration.
 */
import { describe, expect, it } from "vitest";

import {
  billingPeriods,
  daysInMonth,
  monthSlices,
  periodContaining,
  prorateMonth,
  prorateMonthSlice,
  type BillingContract,
} from "@/lib/billing/periods";

const contract = (over: Partial<BillingContract>): BillingContract => ({
  billingFrequency: "monthly",
  goLiveDate: "2026-09-14",
  endDate: null,
  ...over,
});

describe("billingPeriods", () => {
  it("monthly: calendar months from the go-live date, only those that have ended", () => {
    expect(billingPeriods(contract({}), "2026-11-15")).toEqual([
      { from: "2026-09-14", to: "2026-09-30" },
      { from: "2026-10-01", to: "2026-10-31" },
    ]);
  });

  it("weekly: Monday to Sunday across a month end, the first week clamped to go-live", () => {
    // 28 Oct 2026 is a Wednesday.
    const periods = billingPeriods(
      contract({ billingFrequency: "weekly", goLiveDate: "2026-10-28" }),
      "2026-11-15",
    );
    expect(periods).toEqual([
      { from: "2026-10-28", to: "2026-11-01" },
      { from: "2026-11-02", to: "2026-11-08" },
      { from: "2026-11-09", to: "2026-11-15" },
    ]);
  });

  it("fortnightly: 14-day periods counted from the go-live date, across a month end", () => {
    const periods = billingPeriods(
      contract({ billingFrequency: "fortnightly", goLiveDate: "2026-10-22" }),
      "2026-11-30",
    );
    expect(periods).toEqual([
      { from: "2026-10-22", to: "2026-11-04" },
      { from: "2026-11-05", to: "2026-11-18" },
    ]);
  });

  it("clamps the last period to the end date, which counts as ended once it has passed", () => {
    const c = contract({
      billingFrequency: "fortnightly",
      goLiveDate: "2026-10-22",
      endDate: "2026-11-10",
    });
    expect(billingPeriods(c, "2026-11-09")).toEqual([{ from: "2026-10-22", to: "2026-11-04" }]);
    expect(billingPeriods(c, "2026-12-31")).toEqual([
      { from: "2026-10-22", to: "2026-11-04" },
      { from: "2026-11-05", to: "2026-11-10" },
    ]);
  });

  it("on_completion: one span from go-live to the cut-off; a draft contract has none", () => {
    expect(billingPeriods(contract({ billingFrequency: "on_completion" }), "2026-10-31")).toEqual([
      { from: "2026-09-14", to: "2026-10-31" },
    ]);
    expect(billingPeriods(contract({ goLiveDate: null }), "2026-10-31")).toEqual([]);
    expect(billingPeriods(contract({}), "2026-09-01")).toEqual([]);
  });

  it("periodContaining gives the running period for 'Bill to today'", () => {
    expect(periodContaining(contract({}), "2026-11-15")).toEqual({
      from: "2026-11-01",
      to: "2026-11-30",
    });
    expect(
      periodContaining(
        contract({ billingFrequency: "fortnightly", goLiveDate: "2026-10-22" }),
        "2026-11-20",
      ),
    ).toEqual({ from: "2026-11-19", to: "2026-12-02" });
    expect(periodContaining(contract({ endDate: "2026-11-10" }), "2026-11-11")).toBeNull();
  });
});

describe("prorateMonth", () => {
  it("rate × days billed ÷ days in the month, rounded half up once", () => {
    expect(prorateMonth(39_600_000n, 18, 31)).toBe(22_993_548n);
    expect(prorateMonth(39_600_000n, 31, 31)).toBe(39_600_000n);
    expect(prorateMonth(100n, 1, 30)).toBe(3n); // 3.33 → 3
    expect(prorateMonth(45n, 1, 30)).toBe(2n); // 1.5 → 2
    expect(() => prorateMonth(1n, 32, 31)).toThrow();
    expect(() => prorateMonth(1n, 1, 27)).toThrow();
  });

  it("prorates slices on cumulative days, so weekly slices of a month add up to the rate", () => {
    // 1 kobo over 30 days split 15/15 would round to 1 + 1 = 2 on its own; cumulative gives 0 + 1.
    expect(prorateMonthSlice(1n, 1, 15, 30) + prorateMonthSlice(1n, 16, 30, 30)).toBe(1n);
    const rate = 39_600_001n;
    const weeks = [
      [1, 4],
      [5, 11],
      [12, 18],
      [19, 25],
      [26, 31],
    ] as const;
    const sum = weeks.reduce((acc, [a, b]) => acc + prorateMonthSlice(rate, a, b, 31), 0n);
    expect(sum).toBe(rate);
    expect(prorateMonthSlice(rate, 1, 18, 31)).toBe(prorateMonth(rate, 18, 31));
  });

  it("knows the length of each month and slices a period by month", () => {
    expect([
      daysInMonth("2026-02-10"),
      daysInMonth("2028-02-01"),
      daysInMonth("2026-10-31"),
    ]).toEqual([28, 29, 31]);
    expect(monthSlices({ from: "2026-10-22", to: "2026-11-04" })).toEqual([
      { from: "2026-10-22", to: "2026-10-31" },
      { from: "2026-11-01", to: "2026-11-04" },
    ]);
  });
});
