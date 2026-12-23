// Slice 12.8: the cycle "Prepare a run" opens on, and the late ones it says (review L1).
import { describe, expect, it } from "vitest";

import { latePeriodsText, startingPeriod } from "@/lib/payroll/period-choice";

const cycle = (value: string, payDate: string) => ({ value, payDate });
const JAN = cycle("2026-12-20", "2027-01-25");
const DEC = cycle("2026-11-20", "2026-12-25");
const NOV = cycle("2026-10-20", "2026-11-25");
const OCT = cycle("2026-09-20", "2026-10-25");

describe("startingPeriod", () => {
  it("is the one with the next pay day, on the pay day too", () => {
    expect(startingPeriod([JAN, DEC, NOV], "2026-12-23")).toBe(DEC);
    expect(startingPeriod([JAN, DEC, NOV], "2026-12-25")).toBe(DEC);
    expect(startingPeriod([JAN, DEC, NOV], "2026-12-26")).toBe(JAN);
    expect(startingPeriod([JAN, NOV], "2026-12-23")).toBe(JAN);
  });

  it("is the newest when every pay day has passed, and nothing with no cycle", () => {
    expect(startingPeriod([NOV, OCT], "2026-12-23")).toBe(NOV);
    expect(startingPeriod([], "2026-12-23")).toBeUndefined();
  });
});

describe("latePeriodsText", () => {
  it("names a late cycle once the company has released a run", () => {
    expect(latePeriodsText([JAN, DEC], "2026-12-28", [NOV.value])).toBe(
      "The cycle paid on 25 Dec 2026 has no run yet.",
    );
    expect(latePeriodsText([JAN, DEC, NOV], "2026-12-28", [OCT.value])).toBe(
      "The cycles paid on 25 Nov 2026 and 25 Dec 2026 have no run yet.",
    );
  });

  it("says nothing for a company with no released run, for cycles before its first, or on pay day", () => {
    expect(latePeriodsText([JAN, DEC, NOV], "2026-12-28", [])).toBeNull();
    expect(latePeriodsText([JAN, NOV, OCT], "2026-12-23", [DEC.value])).toBeNull();
    expect(latePeriodsText([JAN, DEC], "2026-12-25", [NOV.value])).toBeNull();
  });
});
