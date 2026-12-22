// Slice 13.1: the last safe day to approve a worker's bank details before a pay day.
import { describe, expect, it } from "vitest";

import { bankCutoffText, bankFileDay, lastSafeBankDay } from "@/lib/payroll/bank-cutoff";

const PAY = "2026-12-25";
const HOUR = 3_600_000;

describe("the last safe day for bank details", () => {
  it("is the last day whose every hour, plus 72, falls before pay day begins", () => {
    const last = lastSafeBankDay(PAY, []);
    expect(last).toBe("2026-12-21");
    const payDayStarts = Date.parse(`${PAY}T00:00:00Z`);
    expect(Date.parse(`${last}T23:59:59Z`) + 72 * HOUR).toBeLessThan(payDayStarts);
    // Late on the next day is already too late.
    expect(Date.parse("2026-12-22T23:59:59Z") + 72 * HOUR).toBeGreaterThan(payDayStarts);
  });

  it("crosses a month and a year", () => {
    expect(lastSafeBankDay("2027-01-04", [])).toBe("2026-12-31");
  });

  it("says the day while there is time, and that it is today on the day", () => {
    expect(bankCutoffText("2026-12-10", PAY, [])).toBe(
      "Last safe day to approve bank details for the 25 Dec 2026 pay day: 21 Dec 2026. A second person approves, then they wait 72 hours. Make the bank file on pay day, or approve at least 4 days before you make it.",
    );
    expect(bankCutoffText("2026-12-21", PAY, [])).toBe(
      "Today is the last safe day to approve bank details for the 25 Dec 2026 pay day. A second person approves, then they wait 72 hours. Make the bank file on pay day, or approve at least 4 days before you make it.",
    );
  });

  it("says plainly that the day has passed, and what still works", () => {
    expect(bankCutoffText("2026-12-22", PAY, [])).toBe(
      "The last safe day to approve bank details for the 25 Dec 2026 pay day was 21 Dec 2026. Details approved now can be used from this same time on 25 Dec 2026, pay day itself. Make the bank file after that; pay may arrive late.",
    );
    expect(bankCutoffText("2026-12-23", PAY, [])).toBe(
      "The last safe day to approve bank details for the 25 Dec 2026 pay day was 21 Dec 2026. Details approved today can't be used until 26 Dec 2026, after pay day. Those people can be left out of the bank file and paid separately once their details are ready.",
    );
    expect(bankCutoffText(PAY, PAY, [])).toMatch(/after pay day/);
  });

  it("once the pay day has gone, says when details approved today can be used", () => {
    expect(bankCutoffText("2026-12-21", "2026-12-18", [])).toBe(
      "Pay day was 18 Dec 2026. Details approved today can be used from 24 Dec 2026.",
    );
    expect(bankCutoffText("2026-12-26", PAY, [PAY])).toBe(
      "Pay day was 25 Dec 2026. Details approved today can be used from 29 Dec 2026.",
    );
  });

  it("counts from the last working day before a weekend or company-holiday pay day", () => {
    expect(bankFileDay("2027-01-02", [])).toBe("2027-01-01"); // Saturday
    expect(bankFileDay("2027-01-02", ["2027-01-01"])).toBe("2026-12-31");
    expect(bankFileDay("2027-01-03", [])).toBe("2027-01-01"); // Sunday
    expect(bankFileDay("2026-12-28", ["2026-12-25", "2026-12-28"])).toBe("2026-12-24");
    expect(bankCutoffText("2026-12-10", PAY, [PAY])).toBe(
      "Last safe day to approve bank details for the 25 Dec 2026 pay day: 20 Dec 2026. Pay day is a weekend or a holiday, so this counts from 24 Dec 2026, the last working day before it. A second person approves, then they wait 72 hours. Make the bank file on 24 Dec 2026, or approve at least 4 days before you make it.",
    );
    expect(bankCutoffText("2026-12-21", PAY, [PAY])).toContain(
      "can be used from this same time on 24 Dec 2026. Make the bank file after that; pay may arrive late.",
    );
    expect(bankCutoffText("2026-12-22", PAY, [PAY])).toContain(
      "can't be used until 25 Dec 2026, after that working day.",
    );
  });
});
