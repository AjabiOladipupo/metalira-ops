import { describe, expect, it } from "vitest";

import {
  addMonths,
  chooseFirstMonth,
  gapOf,
  gapWords,
  monthName,
  shortSentences,
  type HeadcountLine,
} from "@/lib/headcount-plan";

const line = (
  months: [string, number | null, number][],
  jobTitle: string | null,
): HeadcountLine => ({
  siteId: "s",
  departmentId: null,
  jobTitle,
  place: "Ikeja",
  months: months.map(([month, planned, actual]) => ({ month, planned, actual })),
  changes: [],
});

describe("headcount plan (slice 5.3a)", () => {
  it("moves across years and keeps the asked month in range", () => {
    expect(addMonths("2026-11-01", 3)).toBe("2027-02-01");
    expect(addMonths("2027-01-01", -1)).toBe("2026-12-01");
    expect(monthName("2027-03-01")).toBe("March 2027");
    expect(chooseFirstMonth("2027-03", "2026-12-01")).toBe("2027-03-01");
    for (const bad of ["", "2027-13", "2024-01", "2031-01", "nonsense"]) {
      expect(chooseFirstMonth(bad, "2026-12-01"), bad).toBe("2026-12-01");
    }
  });

  it("says who is short, over or as planned", () => {
    expect(gapWords(gapOf({ planned: 12, actual: 9 }))).toBe("3 short");
    expect(gapWords(gapOf({ planned: 9, actual: 10 }))).toBe("1 over");
    expect(gapWords(gapOf({ planned: 0, actual: 0 }))).toBe("As planned");
    expect(gapWords(gapOf({ planned: null, actual: 4 }))).toBe("No plan");
  });

  it("names the first month short from this one on, never a month gone by", () => {
    expect(
      shortSentences(
        [
          line(
            [
              ["2026-12-01", 9, 9],
              ["2027-03-01", 12, 9],
              ["2027-04-01", 14, 9],
            ],
            "Cashier",
          ),
        ],
        "2026-12-01",
      ),
    ).toEqual(["3 short in Ikeja (Cashier) from March 2027"]);
    expect(
      shortSentences(
        [
          line(
            [
              ["2026-11-01", 5, 1],
              ["2026-12-01", 5, 3],
            ],
            null,
          ),
        ],
        "2026-12-01",
      ),
    ).toEqual(["2 short in Ikeja now"]);
    expect(shortSentences([line([["2026-12-01", 3, 3]], null)], "2026-12-01")).toEqual([]);
    expect(shortSentences([line([["2027-03-01", 4, 1]], null)], "2026-12-01")).toEqual([
      "3 short in Ikeja in March 2027",
    ]);
  });
});
