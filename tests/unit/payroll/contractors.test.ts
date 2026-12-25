import { describe, expect, it } from "vitest";

import { rateText, whtDueDate } from "@/lib/contractors";

describe("contractor withholding tax words and dates", () => {
  it("is due on the 21st of the next month, across a year end", () => {
    expect(whtDueDate("2026-11")).toBe("2026-12-21");
    expect(whtDueDate("2026-12")).toBe("2027-01-21");
  });

  it("writes rates from basis points", () => {
    expect([rateText(500), rateText(250), rateText(2000)]).toEqual(["5%", "2.5%", "20%"]);
  });
});
