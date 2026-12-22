/** Slice 13.10: the attendance figures on /app/timesheets. */
import { describe, expect, it } from "vitest";

import {
  NOTHING_KNOWN,
  attendanceFigures,
  attendanceSentence,
  datesBetween,
  notMissedText,
  quickRanges,
  type AttendanceDay,
  type NotMissed,
} from "@/lib/timesheets/dashboard";

let n = 0;
const day = (over: Partial<AttendanceDay> = {}): AttendanceDay => ({
  id: `l${++n}`,
  workerId: "w1",
  workDate: "2026-12-10",
  siteId: "apapa",
  siteName: "Apapa Warehouse 3",
  status: "pending",
  workedMinutes: 0,
  otMinutes: 0,
  exceptions: [],
  canDecide: true,
  inPunch: null,
  outPunch: null,
  ...over,
});
const worked = (over: Partial<AttendanceDay> = {}) =>
  day({ inPunch: {}, outPunch: {}, workedMinutes: 720, ...over });
const noShow = (over: Partial<AttendanceDay> = {}) => day({ exceptions: ["no_show"], ...over });

const figures = (days: AttendanceDay[], why: NotMissed = NOTHING_KNOWN, mineOnly = false) =>
  attendanceFigures(days, { from: "2026-12-09", to: "2026-12-11", why, mineOnly });

describe("present, late and missed", () => {
  it("counts a late day as present, and a shift with no clock-in as missed", () => {
    const { total } = figures([worked(), worked({ exceptions: ["late"] }), noShow()]);
    expect(total).toEqual({ days: 3, present: 2, late: 1, missed: 1, waiting: 3 });
  });

  it("keeps a missed shift missed whatever was decided", () => {
    for (const status of ["pending", "approved", "rejected", "disputed"]) {
      expect(figures([noShow({ status })]).total.missed).toBe(1);
    }
  });

  it("counts neither for a shift that has only just started, or one set to no hours", () => {
    const { total } = figures([day(), day({ exceptions: ["corrected"] })]);
    expect(total).toMatchObject({ days: 2, present: 0, missed: 0 });
  });

  it("counts hours set by a correction, a running shift and a lone clock-out as present", () => {
    const { total } = figures([
      day({ workedMinutes: 480, exceptions: ["corrected"] }),
      day({ inPunch: {} }),
      day({ outPunch: {}, exceptions: ["no_show", "out_without_in"] }),
      day({ exceptions: ["no_clock_out", "corrected"] }),
    ]);
    expect(total).toMatchObject({ present: 4, missed: 0 });
  });
});

describe("who isn't missed", () => {
  const span = { workerId: "w1", from: "2026-12-10", to: "2026-12-10" };

  it("leaves out approved leave, public holidays and people who don't clock in, by reason", () => {
    const f = figures(
      [
        noShow(),
        noShow({ workerId: "w2" }),
        noShow({ workerId: "w3", workDate: "2026-12-11" }),
        noShow({ workerId: "w4", workDate: "2026-12-09" }),
      ],
      {
        leave: [span],
        off: [{ workerId: "w2", from: "2026-12-01", to: "2026-12-31" }],
        holidays: new Set(["2026-12-11"]),
      },
    );
    expect(f.total.missed).toBe(1);
    expect(f.notMissed).toEqual({ leave: 1, holiday: 1, off: 1 });
    expect(f.byDay.map((d) => d.missed)).toEqual([1, 0, 0]);
  });

  it("only on the dates and for the person it covers, and never hides a day worked", () => {
    const why = { ...NOTHING_KNOWN, leave: [span], off: [span] };
    const f = figures(
      [noShow({ workDate: "2026-12-11" }), noShow({ workerId: "w2" }), worked()],
      why,
    );
    expect(f.total).toMatchObject({ missed: 2, present: 1 });
    expect(f.notMissed).toEqual({ leave: 0, holiday: 0, off: 0 });
  });

  it("counts one shift once when two reasons cover it", () => {
    const f = figures([noShow()], { leave: [span], off: [span], holidays: new Set([span.from]) });
    expect(f.notMissed).toEqual({ leave: 1, holiday: 0, off: 0 });
    expect(notMissedText(f.notMissed)).toBe(
      "Shifts with no clock-in that aren't counted as missed: 1 for people on approved leave.",
    );
    expect(notMissedText({ leave: 0, holiday: 0, off: 0 })).toBeNull();
  });
});

describe("one set of days", () => {
  it("adds up by day and by site to the total, with days nobody was on at zero", () => {
    const days = [
      worked(),
      worked({ workDate: "2026-12-11", siteId: "ikeja", exceptions: ["late"], status: "approved" }),
      noShow({ siteId: "ikeja" }),
      worked({ siteId: null, siteName: null, exceptions: ["no_shift"] }),
    ];
    const f = figures(days);
    for (const rows of [f.byDay, f.bySite]) {
      for (const key of ["days", "present", "late", "missed", "waiting"] as const) {
        expect(rows.reduce((sum, r) => sum + r[key], 0)).toBe(f.total[key]);
      }
    }
    expect(f.byDay.map((d) => d.present)).toEqual([0, 2, 1]);
    expect(f.bySite.map((s) => s.key)).toEqual(["ikeja", "apapa", "none"]);
  });

  it("counts as waiting only the days the reader decides, for roles that decide", () => {
    const days = [worked(), worked({ canDecide: false }), worked({ status: "disputed" })];
    expect(figures(days, NOTHING_KNOWN, true).total.waiting).toBe(2);
    expect(figures(days).total.waiting).toBe(3);
  });
});

describe("words and dates", () => {
  const c = { days: 45, waiting: 0 };
  it.each([
    [
      { present: 42, late: 3, missed: 2 },
      "42 days worked, 3 of them started late, and 2 shifts missed",
    ],
    [{ present: 1, late: 1, missed: 0 }, "1 day worked, started late, and no shifts missed"],
    [{ present: 5, late: 0, missed: 1 }, "5 days worked, none started late, and 1 shift missed"],
    [{ present: 0, late: 0, missed: 0 }, "0 days worked and no shifts missed"],
  ])("says %o", (counts, text) => {
    expect(attendanceSentence({ ...c, ...counts })).toBe(text);
  });

  it("lists dates across a month end, and none when the end comes first", () => {
    expect(datesBetween("2026-11-29", "2026-12-02")).toEqual([
      "2026-11-29",
      "2026-11-30",
      "2026-12-01",
      "2026-12-02",
    ]);
    expect(datesBetween("2026-12-02", "2026-12-01")).toEqual([]);
  });

  it("offers only the quick ranges that fit inside the pay period", () => {
    const period = { start: "2026-12-20", end: "2027-01-19" };
    expect(quickRanges(period, "2026-12-20").map((r) => r.id)).toEqual(["today"]);
    expect(quickRanges(period, "2026-12-21").map((r) => r.id)).toEqual(["today", "yesterday"]);
    expect(quickRanges(period, "2026-12-26")).toContainEqual({
      id: "week",
      label: "Last 7 days",
      from: "2026-12-20",
      to: "2026-12-26",
    });
  });
});
