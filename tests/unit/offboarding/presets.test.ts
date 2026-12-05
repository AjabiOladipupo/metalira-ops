/**
 * Offboarding preset A (slice L2.14): the Labour Act s.11(2) bands, their edges, the notice's end
 * and how a last day meets it. The database's twin (private.offboarding_notice_days) is compared
 * with these in tests/rls/offboarding.test.ts.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  LEAVER_CATEGORIES,
  NOTICE_BANDS,
  OFFBOARDING_ADVISER_NOTE,
  OFFBOARDING_PRESET,
  daysText,
  defaultNoticeOn,
  inLieuByDefault,
  isLeaverCategory,
  noticeBand,
  noticeEndsOn,
  noticeOutcome,
  noticePrefill,
  serviceMonthsOn,
  serviceText,
  noticeDaysWorked,
  unworkedNoticeDays,
} from "@/lib/offboarding/presets";

const UNWORKED_CASES: [string, string, number, number][] = [
  // Notice given on the last day leaves exactly the notice, whatever the roster's week
  // (the count takes no working week: 5-, 6- and 7-day weeks give the same).
  ["2026-12-04", "2026-12-04", 1, 1], // probation notice on a Friday
  ["2026-12-04", "2026-12-04", 5, 5],
  ["2026-12-05", "2026-12-05", 20, 20], // a Saturday
  ["2026-12-06", "2026-12-06", 20, 20], // a Sunday
  ["2026-12-31", "2026-12-31", 20, 20],
  ["2026-12-31", "2026-12-31", 260, 260],
  // 1 day given on a Friday ends on the Monday: worked by a Monday last day.
  ["2026-12-04", "2026-12-05", 1, 1],
  ["2026-12-04", "2026-12-07", 1, 0],
  // 5 Dec (a Saturday) to 31 Dec with 20 days: 19 weekdays worked (7 Dec to 31 Dec), 1 left.
  ["2026-12-05", "2026-12-31", 20, 1],
  // A holiday inside the window is still a notice day (29, 30, 31 Dec and 1 Jan worked).
  ["2026-12-29", "2027-01-02", 20, 17],
  // A last day on or after the notice end leaves nothing.
  ["2026-12-05", "2027-01-05", 20, 0],
  ["2026-12-05", "2027-02-01", 20, 0],
  ["2026-12-05", "2026-12-05", 0, 0],
];

function addDaysIso(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const rules = readFileSync(join(process.cwd(), "docs/RULES_NIGERIA.md"), "utf8");

describe("preset A's bands", () => {
  it("are the docs' table: 1 day, 1 week, 2 weeks, 1 month, with 'under' edges", () => {
    const row = rules
      .split("\n")
      .find((l) => l.startsWith("| Notice by length of continuous service"));
    expect(row).toBeDefined();
    expect(row).toContain(
      "1 day under 3 months; 1 week from 3 months to under 2 years; 2 weeks from 2 years to under 5 years; 1 month from 5 years",
    );
    expect(NOTICE_BANDS.map((b) => [b.fromMonths, b.toMonths, b.notice, b.days])).toEqual([
      [0, 3, "1 day", 1],
      [3, 24, "1 week", 5],
      [24, 60, "2 weeks", 10],
      [60, null, "1 month", 20],
    ]);
  });

  it("cover every month count with no gap or overlap", () => {
    for (let m = 0; m < 200; m += 1) {
      const hits = NOTICE_BANDS.filter(
        (b) => m >= b.fromMonths && (b.toMonths === null || m < b.toMonths),
      );
      expect(hits, String(m)).toHaveLength(1);
      expect(noticeBand(m)).toBe(hits[0]);
    }
  });

  it("is preset A, Labour Act minimum notice, with the adviser line", () => {
    expect(OFFBOARDING_PRESET).toMatchObject({ letter: "A", label: "Labour Act minimum notice" });
    expect(OFFBOARDING_ADVISER_NOTE).toContain("Confirm with an adviser");
  });
});

describe("service months", () => {
  it("counts complete calendar months, clamped to the month's end", () => {
    expect(serviceMonthsOn("2026-01-01", "2026-04-01")).toBe(3);
    expect(serviceMonthsOn("2026-01-01", "2026-03-31")).toBe(2);
    expect(serviceMonthsOn("2026-01-31", "2026-02-28")).toBe(1);
    expect(serviceMonthsOn("2026-01-31", "2026-02-27")).toBe(0);
    expect(serviceMonthsOn("2026-05-10", "2026-05-01")).toBe(0);
    expect(serviceMonthsOn("2020-03-15", "2025-03-15")).toBe(60);
    expect(serviceMonthsOn("2020-03-15", "2025-03-14")).toBe(59);
  });

  // Money review L5 (the database's twin is compared in tests/rls/offboarding.test.ts).
  it("handles a 29 February start and the 24- and 60-month edges", () => {
    expect(serviceMonthsOn("2024-02-29", "2024-05-28")).toBe(2);
    expect(serviceMonthsOn("2024-02-29", "2024-05-29")).toBe(3);
    expect(serviceMonthsOn("2024-02-29", "2025-02-28")).toBe(12);
    expect(serviceMonthsOn("2024-02-29", "2026-02-27")).toBe(23);
    expect(serviceMonthsOn("2024-02-29", "2026-02-28")).toBe(24);
    expect(serviceMonthsOn("2024-02-29", "2029-02-27")).toBe(59);
    expect(serviceMonthsOn("2024-02-29", "2029-02-28")).toBe(60);
    expect(noticePrefill("2024-02-29", "2026-02-27").days).toBe(5);
    expect(noticePrefill("2024-02-29", "2026-02-28").days).toBe(10);
    expect(noticePrefill("2024-02-29", "2029-02-27").days).toBe(10);
    expect(noticePrefill("2024-02-29", "2029-02-28").days).toBe(20);
  });
});

describe("the notice preset A pre-fills", () => {
  it("puts exactly 3 months, 2 years and 5 years in the longer band", () => {
    expect(noticePrefill("2026-01-01", "2026-03-31").days).toBe(1);
    expect(noticePrefill("2026-01-01", "2026-04-01").days).toBe(5);
    expect(noticePrefill("2024-06-10", "2026-06-09").days).toBe(5);
    expect(noticePrefill("2024-06-10", "2026-06-10").days).toBe(10);
    expect(noticePrefill("2021-06-10", "2026-06-09").days).toBe(10);
    expect(noticePrefill("2021-06-10", "2026-06-10").days).toBe(20);
  });

  it("uses the company's probation notice in the first band, between 1 and 30 days", () => {
    expect(noticePrefill("2026-11-01", "2026-12-04").days).toBe(1);
    expect(noticePrefill("2026-11-01", "2026-12-04", 5).days).toBe(5);
    expect(noticePrefill("2026-11-01", "2026-12-04", 0).days).toBe(1);
    expect(noticePrefill("2026-11-01", "2026-12-04", 90).days).toBe(30);
    // Past the first band the probation notice plays no part.
    expect(noticePrefill("2025-11-01", "2026-12-04", 15).days).toBe(5);
  });
});

describe("the end of notice and how the last day meets it", () => {
  // 4 Dec 2026 is a Friday.
  it("counts each 20 days as a month, each 5 as a week, the rest as weekdays", () => {
    expect(noticeEndsOn("2026-12-04", 0)).toBe("2026-12-04");
    expect(noticeEndsOn("2026-12-04", 1)).toBe("2026-12-07");
    expect(noticeEndsOn("2026-12-04", 5)).toBe("2026-12-11");
    expect(noticeEndsOn("2026-12-04", 7)).toBe("2026-12-15");
    expect(noticeEndsOn("2026-12-04", 10)).toBe("2026-12-18");
    expect(noticeEndsOn("2026-12-04", 20)).toBe("2027-01-04");
    expect(noticeEndsOn("2026-12-04", 21)).toBe("2027-01-05");
    expect(noticeEndsOn("2026-12-04", 40)).toBe("2027-02-04");
    expect(noticeEndsOn("2027-01-31", 20)).toBe("2027-02-28");
    expect(noticeEndsOn("2027-01-31", 40)).toBe("2027-03-31");
    expect(() => noticeEndsOn("2026-12-04", -1)).toThrow(RangeError);
    expect(() => noticeEndsOn("2026-12-04", 261)).toThrow(RangeError);
  });

  // Money review L1: a longer notice never ends earlier, from any notice day.
  it("never ends a longer notice before a shorter one (21 never before 20)", () => {
    for (let d = 0; d < 400; d += 1) {
      const on = new Date(Date.UTC(2026, 0, 1 + d)).toISOString().slice(0, 10);
      expect(noticeEndsOn(on, 21) > noticeEndsOn(on, 20), on).toBe(true);
      for (let days = 1; days <= 60; days += 1) {
        expect(noticeEndsOn(on, days) > noticeEndsOn(on, days - 1), `${on} ${days}`).toBe(true);
      }
    }
  });

  // Money review H1 and re-review N-H1: the days in lieu are the notice days not worked by the
  // last day, in the notice's own unit, between 0 and the notice.
  it("counts the notice days left after the last day in notice days", () => {
    expect(noticeEndsOn("2026-12-05", 20)).toBe("2027-01-05");
    for (const [on, last, days, want] of UNWORKED_CASES) {
      expect(unworkedNoticeDays(on, last, days), `${on} ${last} ${days}`).toBe(want);
      expect(noticeDaysWorked(on, last, days)).toBe(days - want);
    }
  });

  it("never leaves more than the notice nor less than 0, and notice on the last day leaves all", () => {
    for (let d = 0; d < 120; d += 1) {
      const on = new Date(Date.UTC(2026, 10, 1 + d)).toISOString().slice(0, 10);
      for (const days of [0, 1, 3, 5, 7, 10, 20, 21, 40]) {
        expect(unworkedNoticeDays(on, on, days)).toBe(days);
        let prev = days;
        for (let k = 1; k <= 70; k += 1) {
          const left = unworkedNoticeDays(on, addDaysIso(on, k), days);
          expect(left).toBeGreaterThanOrEqual(0);
          expect(left).toBeLessThanOrEqual(prev);
          prev = left;
        }
        expect(unworkedNoticeDays(on, noticeEndsOn(on, days), days)).toBe(0);
      }
    }
    // About 75,000 checks: a slow CI runner passed 5 s once (5 Dec 2026). Same checks, more time.
  }, 30_000);

  it("works the notice with no working day left, else pays it in lieu or not as chosen", () => {
    expect(noticeOutcome(5, 0, true)).toBe("worked");
    expect(noticeOutcome(5, 3, true)).toBe("in_lieu");
    expect(noticeOutcome(5, 3, false)).toBe("not_owed");
    expect(noticeOutcome(0, 0, true)).toBe("not_owed");
  });

  // Money review M1: not paid in lieu by default for a resignation or a contract or season end.
  it("pays in lieu by default except for a resignation or a contract or season ending", () => {
    expect(inLieuByDefault("resigned")).toBe(false);
    expect(inLieuByDefault("contract_ended")).toBe(false);
    expect(inLieuByDefault("end_of_season")).toBe(false);
    expect(inLieuByDefault("dismissed")).toBe(true);
    expect(inLieuByDefault("redundancy")).toBe(true);
    expect(inLieuByDefault("other")).toBe(true);
  });

  it("gives notice today, or on the last day once it has passed", () => {
    expect(defaultNoticeOn("2026-12-05", "2026-12-31")).toBe("2026-12-05");
    expect(defaultNoticeOn("2026-12-05", "2026-12-01")).toBe("2026-12-01");
  });
});

describe("the leaving reasons and words", () => {
  it("accepts the six categories only", () => {
    expect(LEAVER_CATEGORIES).toHaveLength(6);
    for (const c of LEAVER_CATEGORIES) expect(isLeaverCategory(c)).toBe(true);
    expect(isLeaverCategory("fired")).toBe(false);
    expect(isLeaverCategory(undefined)).toBe(false);
  });

  it("says service and days in plain words", () => {
    expect(serviceText(0)).toBe("Under a month");
    expect(serviceText(16)).toBe("1 year 4 months");
    expect(serviceText(24)).toBe("2 years");
    expect(daysText(1)).toBe("1 day");
    expect(daysText(5)).toBe("5 days");
  });
});
