import { describe, expect, it } from "vitest";

import { addDays } from "@/lib/dates";
import { WORK_RULES_OFF, workRulesOn, type WorkRuleVersion } from "@/lib/work-rules";
import { isNightShift, lengthWarning, restWarnings, type WarnShift } from "@/lib/work-warnings";

const version = (over: Partial<WorkRuleVersion> = {}): WorkRuleVersion => ({
  ...WORK_RULES_OFF,
  id: "v",
  effectiveFrom: "2027-01-01",
  warnRestDay: true,
  capDayMinutes: 480,
  capNightMinutes: 720,
  ...over,
});

const day = (date: string, from = "07:00", to = "19:00", endDate = date): WarnShift => ({
  workerId: "w",
  date,
  startsAt: `${date}T${from}:00+01:00`,
  endsAt: `${endDate}T${to}:00+01:00`,
});
const night = (date: string) => day(date, "18:00", "06:00", addDays(date, 1));

/** `on` shifts then `off` days, repeated. */
const pattern = (make: (d: string) => WarnShift, on: number, off: number, days = 35) =>
  Array.from({ length: days }, (_, i) => i)
    .filter((i) => i % (on + off) < on)
    .map((i) => make(addDays("2027-02-01", i)));

const rest = (shifts: WarnShift[]) => restWarnings([version()], shifts, "2027-02-01", "2027-03-31");

describe("24 hours off in every 7 days", () => {
  it("accepts 6 days on and 1 off, days or nights", () => {
    expect(rest(pattern(day, 6, 1))).toEqual([]);
    expect(rest(pattern(night, 6, 1))).toEqual([]);
  });

  it("warns once for a run of 7 days or nights", () => {
    expect(rest(pattern(day, 7, 1)).length).toBeGreaterThan(0);
    const [first, ...others] = rest(pattern(night, 14, 0, 14));
    expect(first).toMatchObject({ date: "2027-02-07", kind: "rest" });
    expect(others).toEqual([]);
  });

  it("says nothing when the company doesn't ask", () => {
    expect(
      restWarnings(
        [version({ warnRestDay: false })],
        pattern(day, 7, 0, 7),
        "2027-02-01",
        "2027-03-31",
      ),
    ).toEqual([]);
    expect(restWarnings([], pattern(day, 7, 0, 7), "2027-02-01", "2027-03-31")).toEqual([]);
  });
});

describe("shift length", () => {
  it("uses the night limit for night shifts", () => {
    expect(isNightShift(night("2027-02-01").startsAt, night("2027-02-01").endsAt)).toBe(true);
    expect(lengthWarning([version()], night("2027-02-01"))).toBeNull();
    expect(lengthWarning([version()], day("2027-02-01"))?.text).toBe(
      "12 h day shift, over the 8 h limit",
    );
    expect(lengthWarning([version()], day("2027-02-01", "09:00", "17:00"))).toBeNull();
  });

  it("uses the version in force on the day", () => {
    const later = version({ id: "w", effectiveFrom: "2027-03-01", capDayMinutes: null });
    expect(workRulesOn([version(), later], "2027-02-28")?.id).toBe("v");
    expect(lengthWarning([version(), later], day("2027-03-01"))).toBeNull();
    expect(lengthWarning([version()], day("2026-12-31"))).toBeNull();
  });
});
