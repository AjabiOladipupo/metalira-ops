import { describe, expect, it } from "vitest";

import {
  dayFilterCount,
  dayFilterParams,
  filterDaysByDay,
  parseDayFilters,
  periodQuery,
} from "@/lib/timesheet-day-filters";

const period = { start: "2026-11-20", end: "2026-12-19" };
const day = (id: string, workDate: string, status: string, worked = 480, ot = 0) => ({
  id,
  workDate,
  status,
  workedMinutes: worked,
  otMinutes: ot,
});
const days = [
  day("a", "2026-11-20", "approved", 600, 30),
  day("b", "2026-12-01", "pending", 630),
  day("c", "2026-12-01", "disputed"),
  day("d", "2026-12-07", "rejected"),
  day("e", "2026-12-19", "approved", 240),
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
      hoursFrom: "",
      hoursTo: "",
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

  it("pending includes disputed; approved and rejected only those; anything else is any", () => {
    expect(ids(parseDayFilters({ day: "pending" }, period))).toEqual(["b", "c"]);
    expect(ids(parseDayFilters({ day: "approved" }, period))).toEqual(["a", "e"]);
    // Slice TS.3: Rejected finds the days bulk reopen now takes too.
    expect(ids(parseDayFilters({ day: "rejected" }, period))).toEqual(["d"]);
    expect(dayFilterParams(parseDayFilters({ day: "rejected" }, period)).toString()).toBe(
      "day=rejected",
    );
    expect(ids(parseDayFilters({ day: "disputed" }, period))).toHaveLength(5);
    expect(ids(parseDayFilters({ day: "junk" }, period))).toHaveLength(5);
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

describe("approved hours filter (TS.3)", () => {
  it("reads hours with decimals, 0 to 24, and drops anything else", () => {
    expect(parseDayFilters({ hfrom: "4", hto: "10.5" }, period)).toMatchObject({
      hoursFrom: "4",
      hoursTo: "10.5",
    });
    expect(parseDayFilters({ hfrom: "08.50", hto: ".25" }, period)).toMatchObject({
      hoursFrom: "0.25",
      hoursTo: "8.5",
    });
    for (const bad of ["-1", "25", "abc", "4.125", "1e1", "", " "]) {
      expect(parseDayFilters({ hfrom: bad }, period).hoursFrom, bad).toBe("");
    }
    expect(parseDayFilters({ hfrom: "24", hto: "0" }, period)).toMatchObject({
      hoursFrom: "0",
      hoursTo: "24",
    });
  });

  it("approved hours are worked plus overtime, both bounds included", () => {
    // a: 10 h 30 min (600 + 30), e: 4 h.
    expect(ids(parseDayFilters({ hfrom: "4", hto: "10.5" }, period))).toEqual(["a", "e"]);
    expect(ids(parseDayFilters({ hfrom: "10.5" }, period))).toEqual(["a"]);
    expect(ids(parseDayFilters({ hto: "4" }, period))).toEqual(["e"]);
    expect(ids(parseDayFilters({ hfrom: "4.01", hto: "10.49" }, period))).toEqual([]);
  });

  it("hides pending, disputed and rejected days once a range is set", () => {
    // b is pending with 10 h 30 min: it has no approved hours, so it is hidden.
    expect(ids(parseDayFilters({ hfrom: "0" }, period))).toEqual(["a", "e"]);
    expect(ids(parseDayFilters({ hfrom: "0", day: "pending" }, period))).toEqual([]);
    // A rejected day has no approved hours: Rejected with a range set shows nothing.
    expect(ids(parseDayFilters({ hfrom: "0", day: "rejected" }, period))).toEqual([]);
  });

  it("combines with dates and counts as one filter in the URL", () => {
    const f = parseDayFilters({ from: "2026-12-01", hfrom: "3", hto: "5" }, period);
    expect(ids(f)).toEqual(["e"]);
    expect(dayFilterCount(f)).toBe(2);
    expect(dayFilterParams(f).toString()).toBe("from=2026-12-01&hfrom=3&hto=5");
  });

  it("a new period keeps the hours", () => {
    expect(periodQuery("2026-10-20", "from=2026-12-01&hfrom=3")).toBe("period=2026-10-20&hfrom=3");
  });
});
