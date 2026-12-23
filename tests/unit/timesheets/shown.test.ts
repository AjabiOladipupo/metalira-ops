import { describe, expect, it } from "vitest";

import { DAYS_A_PART, daysToShow, moreText, shownText } from "@/lib/timesheets/shown";

/** The Timesheets list, 200 days at a time (owner, 23 Dec 2026). */
describe("the days shown", () => {
  it("are whole parts, at least one, whatever the URL says", () => {
    expect(DAYS_A_PART).toBe(200);
    for (const [show, days] of [
      [undefined, 200],
      ["", 200],
      ["0", 200],
      ["-400", 200],
      ["200", 200],
      ["201", 400],
      ["400", 400],
      ["1e9", 200],
      ["9999999", 200],
      ["lots", 200],
      [["400"], 200],
    ] as const) {
      expect(daysToShow(show as string | undefined), String(show)).toBe(days);
    }
  });

  it("say how many of how many, only on a list longer than one part", () => {
    expect(shownText(200, 5000)).toBe("Showing 200 of 5,000 days");
    expect(shownText(412, 412)).toBe("Showing 412 of 412 days");
    expect(shownText(200, 200)).toBeNull();
    expect(shownText(3, 3)).toBeNull();
    expect(moreText(200, 5000)).toBe("Show 200 more");
    expect(moreText(400, 412)).toBe("Show 12 more");
    expect(moreText(412, 412)).toBeNull();
  });
});
