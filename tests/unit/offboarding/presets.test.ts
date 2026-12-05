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
  isLeaverCategory,
  noticeBand,
  noticeEndsOn,
  noticeOutcome,
  noticePrefill,
  serviceMonthsOn,
  serviceText,
} from "@/lib/offboarding/presets";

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
  it("counts 5 days as a week and 20 as a calendar month", () => {
    expect(noticeEndsOn("2026-12-04", 0)).toBe("2026-12-04");
    expect(noticeEndsOn("2026-12-04", 1)).toBe("2026-12-05");
    expect(noticeEndsOn("2026-12-04", 5)).toBe("2026-12-11");
    expect(noticeEndsOn("2026-12-04", 10)).toBe("2026-12-18");
    expect(noticeEndsOn("2026-12-04", 20)).toBe("2027-01-04");
    expect(noticeEndsOn("2027-01-31", 20)).toBe("2027-02-28");
    expect(noticeEndsOn("2026-12-04", 7)).toBe("2026-12-13");
    expect(() => noticeEndsOn("2026-12-04", -1)).toThrow(RangeError);
    expect(() => noticeEndsOn("2026-12-04", 261)).toThrow(RangeError);
  });

  it("works the notice on or after its end, else pays it in lieu; 0 days is none owed", () => {
    expect(noticeOutcome("2026-12-11", "2026-12-04", 5)).toBe("worked");
    expect(noticeOutcome("2026-12-31", "2026-12-04", 5)).toBe("worked");
    expect(noticeOutcome("2026-12-10", "2026-12-04", 5)).toBe("in_lieu");
    expect(noticeOutcome("2026-12-04", "2026-12-04", 0)).toBe("not_owed");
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
