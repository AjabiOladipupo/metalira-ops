// Slice 13.1: the last safe day to approve a worker's bank details before a pay day.
import { describe, expect, it } from "vitest";

import { bankCutoffText, lastSafeBankDay } from "@/lib/payroll/bank-cutoff";

const PAY = "2026-12-25";
const HOUR = 3_600_000;

describe("the last safe day for bank details", () => {
  it("is the last day whose every hour, plus 72, falls before pay day begins", () => {
    const last = lastSafeBankDay(PAY);
    expect(last).toBe("2026-12-21");
    const payDayStarts = Date.parse(`${PAY}T00:00:00Z`);
    expect(Date.parse(`${last}T23:59:59Z`) + 72 * HOUR).toBeLessThan(payDayStarts);
    // Late on the next day is already too late.
    expect(Date.parse("2026-12-22T23:59:59Z") + 72 * HOUR).toBeGreaterThan(payDayStarts);
  });

  it("crosses a month and a year", () => {
    expect(lastSafeBankDay("2027-01-02")).toBe("2026-12-29");
  });

  it("says the day while there is time, and that it is today on the day", () => {
    expect(bankCutoffText("2026-12-10", PAY)).toBe(
      "Last safe day to approve bank details for the 25 Dec 2026 pay day: 21 Dec 2026. A second person approves, then they wait 72 hours.",
    );
    expect(bankCutoffText("2026-12-21", PAY)).toMatch(/^Today is the last safe day/);
  });

  it("says plainly that the day has passed, and what still works", () => {
    expect(bankCutoffText("2026-12-22", PAY)).toBe(
      "The last safe day to approve bank details for the 25 Dec 2026 pay day was 21 Dec 2026. Details approved today can be used 72 hours later, during pay day itself: make the bank file after that.",
    );
    expect(bankCutoffText("2026-12-23", PAY)).toBe(
      "The last safe day to approve bank details for the 25 Dec 2026 pay day was 21 Dec 2026. Details approved today can't be used until 26 Dec 2026, after pay day. Those people can be left out of the bank file and paid separately once their details are ready.",
    );
    expect(bankCutoffText(PAY, PAY)).toMatch(/after pay day/);
  });

  it("says nothing once the pay day has gone", () => {
    expect(bankCutoffText("2026-12-26", PAY)).toBeNull();
  });
});
