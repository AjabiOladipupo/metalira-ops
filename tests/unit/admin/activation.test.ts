/**
 * Slice 11.15: the activation maths of the admin portal (src/lib/admin/activation.ts): days from
 * sign-up in Lagos calendar days, the eligibility rule for the funnel windows and the percentages.
 */
import { describe, expect, it } from "vitest";

import {
  companyActivation,
  daysBetween,
  daysLabel,
  daysToMilestone,
  funnel,
  lagosDate,
  percentOf,
  type CohortInput,
  type CompanyActivationInput,
} from "@/lib/admin/activation";

describe("Lagos days", () => {
  it("moves the date on at 23:00 UTC, which is midnight in Lagos", () => {
    expect(lagosDate("2026-10-07T22:59:59Z")).toBe("2026-10-07");
    expect(lagosDate("2026-10-07T23:00:00Z")).toBe("2026-10-08");
  });

  it("counts whole calendar days, across a month and a leap day", () => {
    expect(daysBetween("2026-10-06", "2026-10-06")).toBe(0);
    expect(daysBetween("2026-10-31", "2026-11-02")).toBe(2);
    expect(daysBetween("2028-02-28", "2028-03-01")).toBe(2);
    expect(daysBetween("2026-12-21", "2026-12-20")).toBe(-1);
  });

  it("is days in the calendar, not 24-hour blocks", () => {
    // 23:30 UTC on the 7th is 00:30 on the 8th in Lagos; 10:00 UTC on the 8th is the same day.
    expect(daysToMilestone("2026-10-07T23:30:00Z", "2026-10-08T10:00:00Z")).toBe(0);
    // 10:00 on the 6th to 09:00 on the 7th is under 24 hours but one calendar day.
    expect(daysToMilestone("2026-10-06T10:00:00Z", "2026-10-07T09:00:00Z")).toBe(1);
  });

  it("has no day below 0 and none for a step that has not happened", () => {
    expect(daysToMilestone("2026-10-06T10:00:00Z", "2026-10-05T10:00:00Z")).toBe(0);
    expect(daysToMilestone("2026-10-06T10:00:00Z", null)).toBeNull();
  });

  it("says days in plain words", () => {
    expect(daysLabel(null)).toBe("Not yet");
    expect(daysLabel(0)).toBe("Same day");
    expect(daysLabel(1)).toBe("1 day");
    expect(daysLabel(12)).toBe("12 days");
  });
});

describe("one company", () => {
  const input: CompanyActivationInput = {
    today: "2026-12-21",
    signed_up_at: "2026-10-06T10:00:00Z",
    first_site_at: "2026-10-09T10:00:00Z",
    first_roster_at: "2026-10-11T10:00:00Z",
    first_clock_in_at: "2026-10-15T10:00:00Z",
    first_invoice_at: "2026-10-26T10:00:00Z",
    first_payroll_at: null,
  };

  it("gives the days to each step, in the order the app suggests", () => {
    const a = companyActivation(input);
    expect(a.rows.map((r) => [r.key, r.days])).toEqual([
      ["first_site", 3],
      ["first_roster", 5],
      ["first_clock_in", 9],
      ["first_invoice", 20],
      ["first_payroll", null],
    ]);
    expect(a.reached).toBe(4);
    expect(a.next?.key).toBe("first_payroll");
    expect(a.ageDays).toBe(76);
  });

  it("has no next step once all five are reached", () => {
    const a = companyActivation({ ...input, first_payroll_at: "2026-11-15T10:00:00Z" });
    expect(a.reached).toBe(5);
    expect(a.next).toBeNull();
  });

  it("a brand new company has nothing reached and is 0 days old", () => {
    const a = companyActivation({
      today: "2026-12-21",
      signed_up_at: "2026-12-21T08:00:00Z",
      first_site_at: null,
      first_roster_at: null,
      first_clock_in_at: null,
      first_invoice_at: null,
      first_payroll_at: null,
    });
    expect(a.ageDays).toBe(0);
    expect(a.reached).toBe(0);
    expect(a.next?.key).toBe("first_site");
  });
});

describe("percentages", () => {
  it("rounds half up and has none for an empty group", () => {
    expect(percentOf(1, 2)).toBe(50);
    expect(percentOf(1, 3)).toBe(33);
    expect(percentOf(2, 3)).toBe(67);
    expect(percentOf(1, 8)).toBe(13); // 12.5
    expect(percentOf(0, 5)).toBe(0);
    expect(percentOf(5, 5)).toBe(100);
    expect(percentOf(0, 0)).toBeNull();
  });
});

describe("the funnel", () => {
  const zero = {
    first_site: 0,
    first_roster: 0,
    first_clock_in: 0,
    first_invoice: 0,
    first_payroll: 0,
  };
  const cohorts: CohortInput[] = [
    {
      month: "2026-10-01",
      signed_up: 2,
      ever: {
        first_site: 2,
        first_roster: 1,
        first_clock_in: 1,
        first_invoice: 1,
        first_payroll: 1,
      },
      windows: {
        "7": { eligible: 2, ...zero, first_site: 1, first_roster: 1 },
        "14": { eligible: 2, ...zero, first_site: 2, first_roster: 1, first_clock_in: 1 },
        "30": {
          eligible: 2,
          ...zero,
          first_site: 2,
          first_roster: 1,
          first_clock_in: 1,
          first_invoice: 1,
        },
      },
    },
    { month: "2026-09-01", signed_up: 0, ever: zero, windows: {} },
    {
      month: "2026-12-01",
      signed_up: 1,
      ever: zero,
      windows: {
        "7": { eligible: 0, ...zero },
        "14": { eligible: 0, ...zero },
        "30": { eligible: 0, ...zero },
      },
    },
  ];

  it("lists the newest month first and works each window's percentage out of eligible companies", () => {
    const { months } = funnel(cohorts);
    expect(months.map((m) => m.month)).toEqual(["2026-12-01", "2026-10-01", "2026-09-01"]);
    const oct = months[1]!;
    expect(oct.signedUp).toBe(2);
    const w7 = oct.windows.find((w) => w.window === 7)!;
    expect(w7.eligible).toBe(2);
    expect(w7.cells.first_site).toEqual({ reached: 1, percent: 50 });
    expect(w7.cells.first_clock_in).toEqual({ reached: 0, percent: 0 });
    expect(oct.windows.find((w) => w.window === 30)!.cells.first_invoice).toEqual({
      reached: 1,
      percent: 50,
    });
  });

  it("shows no percentage for a month nobody is old enough in, or with no sign-ups", () => {
    const { months } = funnel(cohorts);
    const dec = months[0]!;
    expect(dec.signedUp).toBe(1);
    expect(dec.windows.every((w) => w.eligible === 0)).toBe(true);
    expect(dec.windows[0]!.cells.first_site.percent).toBeNull();
    const sep = months[2]!;
    expect(sep.windows.map((w) => w.eligible)).toEqual([0, 0, 0]);
  });

  it("adds the months up into an all-months row from the counts, not from the percentages", () => {
    const more: CohortInput[] = [
      ...cohorts,
      {
        month: "2026-11-01",
        signed_up: 3,
        ever: { ...zero, first_site: 3 },
        windows: { "7": { eligible: 3, ...zero, first_site: 2 } },
      },
    ];
    const { total } = funnel(more);
    expect(total.signedUp).toBe(6);
    expect(total.ever.first_site).toBe(5);
    const w7 = total.windows.find((w) => w.window === 7)!;
    expect(w7.eligible).toBe(5);
    expect(w7.cells.first_site).toEqual({ reached: 3, percent: 60 });
    // November gave no 14 or 30 day counts, so they stay on October's two companies.
    expect(total.windows.find((w) => w.window === 30)!.eligible).toBe(2);
  });
});
