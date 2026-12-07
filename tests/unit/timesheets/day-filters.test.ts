import { describe, expect, it } from "vitest";

import {
  dayFilterCount,
  dayFilterParams,
  filterDaysByDay,
  parseDayFilters,
  periodQuery,
} from "@/lib/timesheet-day-filters";

const period = { start: "2026-11-20", end: "2026-12-19" };
const days = [
  { id: "a", workDate: "2026-11-20", status: "approved" },
  { id: "b", workDate: "2026-12-01", status: "pending" },
  { id: "c", workDate: "2026-12-01", status: "disputed" },
  { id: "d", workDate: "2026-12-07", status: "rejected" },
  { id: "e", workDate: "2026-12-19", status: "approved" },
];
const ids = (f: ReturnType<typeof parseDayFilters>) => filterDaysByDay(days, f).map((d) => d.id);

describe("timesheet day filters (TS.2)", () => {
  it("keeps every day with no filter", () => {
    const f = parseDayFilters({}, period);
    expect(ids(f)).toEqual(["a", "b", "c", "d", "e"]);
    expect(dayFilterCount(f)).toBe(0);
  });

  it("filters by dates, both edges included", () => {
    const f = parseDayFilters({ from: "2026-12-01", to: "2026-12-07" }, period);
    expect(ids(f)).toEqual(["b", "c", "d"]);
    expect(dayFilterCount(f)).toBe(1);
  });

  it("one day", () => {
    expect(ids(parseDayFilters({ from: "2026-12-01", to: "2026-12-01" }, period))).toEqual([
      "b",
      "c",
    ]);
  });

  it("keeps dates inside the period, swaps a reversed range and drops bad dates", () => {
    expect(parseDayFilters({ from: "2026-01-01", to: "2027-01-01" }, period)).toEqual({
      from: "",
      to: "",
      day: "",
    });
    expect(parseDayFilters({ from: "2026-12-07", to: "2026-12-01" }, period)).toMatchObject({
      from: "2026-12-01",
      to: "2026-12-07",
    });
    expect(parseDayFilters({ from: "2026-02-31", to: "junk" }, period)).toMatchObject({
      from: "",
      to: "",
    });
  });

  it("pending includes disputed; approved only approved; anything else is any", () => {
    expect(ids(parseDayFilters({ day: "pending" }, period))).toEqual(["b", "c"]);
    expect(ids(parseDayFilters({ day: "approved" }, period))).toEqual(["a", "e"]);
    expect(ids(parseDayFilters({ day: "rejected" }, period))).toHaveLength(5);
  });

  it("combines dates and status, and writes them to the URL", () => {
    const f = parseDayFilters({ from: "2026-12-01", day: "pending" }, period);
    expect(ids(f)).toEqual(["b", "c"]);
    expect(dayFilterCount(f)).toBe(2);
    expect(dayFilterParams(f).toString()).toBe("from=2026-12-01&day=pending");
  });

  it("a new period keeps the other filters but drops the dates", () => {
    expect(periodQuery("2026-10-20", "site=s1&from=2026-12-01&to=2026-12-07&day=approved")).toBe(
      "period=2026-10-20&site=s1&day=approved",
    );
    expect(periodQuery("2026-10-20", "")).toBe("period=2026-10-20");
  });
});
