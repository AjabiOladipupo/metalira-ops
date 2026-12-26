import { describe, expect, it } from "vitest";

import {
  CONTRACTOR_SERVICES,
  possibleDuplicate,
  rateText,
  sameName,
  SERVICE_LABELS,
  whtDueDate,
} from "@/lib/contractors";

describe("contractor withholding tax words and dates", () => {
  it("is due on the 21st of the next month, across a year end", () => {
    expect(whtDueDate("2026-11")).toBe("2026-12-21");
    expect(whtDueDate("2026-12")).toBe("2027-01-21");
  });

  it("offers goods apart from construction and other services", () => {
    expect(CONTRACTOR_SERVICES).toContain("goods");
    expect(SERVICE_LABELS.other).toBe("Construction or other services");
  });

  it("writes rates from basis points", () => {
    expect([rateText(500), rateText(250), rateText(2000)]).toEqual(["5%", "2.5%", "20%"]);
  });
});

describe("warnings for the person approving", () => {
  const base = {
    id: "a",
    contractor_id: "c",
    gross_kobo: 100,
    pay_on: "2026-12-01",
    description: "Audit work",
  };

  it("finds a repeat by amount with the same date or the same words", () => {
    expect(possibleDuplicate(base, [base])).toBeUndefined();
    expect(possibleDuplicate(base, [{ ...base, id: "b", description: "Other" }])?.id).toBe("b");
    expect(possibleDuplicate(base, [{ ...base, id: "b", pay_on: "2027-01-01" }])?.id).toBe("b");
    expect(possibleDuplicate(base, [{ ...base, id: "b", gross_kobo: 101 }])).toBeUndefined();
    expect(possibleDuplicate(base, [{ ...base, id: "b", contractor_id: "d" }])).toBeUndefined();
  });

  it("matches names in either order, not on one shared word", () => {
    expect(sameName("Ada Obi", "OBI, Ada Chioma")).toBe(true);
    expect(sameName("Ada Obi", "Ada Ade")).toBe(false);
    expect(sameName("Obi", "Ada Obi")).toBe(false);
  });
});
