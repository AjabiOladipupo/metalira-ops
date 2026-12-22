/**
 * Slice 12.10: leave days with no shift planned (src/lib/leave/no-shift.ts). "Steady" and its
 * edges, the order of the rules, and what is left out. The database's twin is compared with this one
 * over generated cases in tests/rls/leave-no-shift.test.ts.
 *
 * October 2026: Mondays are 5, 12, 19 and 26 October; 28 September is a Monday too.
 */
import { describe, expect, it } from "vitest";

import { addDays } from "@/lib/dates";
import { leaveDaysWithoutShift, type NoShiftInput } from "@/lib/leave/no-shift";

const MON_FRI = [1, 2, 3, 4, 5];
const TUE_SAT = [2, 3, 4, 5, 6];
const dow = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay() || 7;

/** The days from `from` to `to` on these weekdays, less the leave. */
function roster(from: string, to: string, days: number[], leave?: { from: string; to: string }) {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1))
    if (days.includes(dow(d)) && !(leave && d >= leave.from && d <= leave.to)) out.push(d);
  return out;
}

const LEAVE = { from: "2026-10-06", to: "2026-10-10" };

function ask(over: Partial<NoShiftInput> = {}) {
  const leave = over.asked ?? [LEAVE];
  return leaveDaysWithoutShift({
    from: "2026-09-20",
    to: "2026-10-19",
    asked: leave,
    leave,
    shifts: roster("2026-09-01", "2026-11-14", TUE_SAT, leave[0]),
    holidays: [],
    skip: [],
    rotationOn: [],
    rotationOff: [],
    answeredOn: [],
    answeredOff: [],
    usual: MON_FRI,
    perWeek: 5,
    startDate: "2025-01-06",
    endDate: null,
    ...over,
  });
}

const working = (days: { date: string; working: boolean }[]) =>
  days.filter((d) => d.working).map((d) => d.date);
const hows = (days: { how: string }[]) => [...new Set(days.map((d) => d.how))].sort();

describe("a steady week", () => {
  it("counts the weekdays they work, not their usual days", () => {
    const days = ask();
    expect(hows(days)).toEqual(["weekly"]);
    expect(working(days)).toEqual(roster("2026-10-06", "2026-10-10", TUE_SAT));
  });

  it("says a day they never work was a day off", () => {
    const leave = { from: "2026-10-04", to: "2026-10-10" }; // Sunday to Saturday
    const days = ask({
      asked: [leave],
      shifts: roster("2026-09-01", "2026-11-14", TUE_SAT, leave),
    });
    expect(days).toHaveLength(7);
    expect(working(days)).toEqual(roster("2026-10-06", "2026-10-10", TUE_SAT));
  });

  it("needs 2 whole weeks and 10 days: 1 week that disagrees with their usual days is unclear", () => {
    const shifts = roster("2026-10-12", "2026-10-17", TUE_SAT); // one week, after the leave
    const days = ask({ asked: [LEAVE], shifts: ["2026-10-05", ...shifts] });
    expect(hows(days)).toEqual(["unclear"]);
    expect(working(days)).toEqual([]);
  });

  it("falls back on the usual days when there is too little and it agrees with them", () => {
    const shifts = roster("2026-10-12", "2026-10-16", MON_FRI);
    const days = ask({ shifts: ["2026-10-05", ...shifts] });
    expect(hows(days)).toEqual(["usual"]);
    // Monday of that week was already planned; 4 more make the company's 5.
    expect(working(days)).toEqual(roster("2026-10-06", "2026-10-09", MON_FRI));
  });

  it("isn't steady when one day differs", () => {
    const shifts = roster("2026-09-01", "2026-11-14", TUE_SAT, LEAVE).filter(
      (d) => d !== "2026-10-21",
    );
    expect(hows(ask({ shifts }))).toEqual(["unclear"]);
  });

  it("looks only at the 4 nearest weeks each side", () => {
    // 5 weeks before the leave a day was missed; the nearest 4 agree.
    const shifts = roster("2026-08-01", "2026-11-14", TUE_SAT, LEAVE).filter(
      (d) => d !== "2026-09-02",
    );
    expect(hows(ask({ shifts }))).toEqual(["weekly"]);
    expect(hows(ask({ shifts: shifts.filter((d) => d !== "2026-09-09") }))).toEqual(["unclear"]);
  });

  it("skips weeks another leave, an office day or a day without clocking in touches", () => {
    const other = { from: "2026-10-20", to: "2026-10-22" };
    const shifts = roster("2026-09-01", "2026-11-14", TUE_SAT, LEAVE).filter(
      (d) => d < other.from || d > other.to,
    );
    expect(hows(ask({ shifts }))).toEqual(["unclear"]);
    expect(hows(ask({ shifts, leave: [LEAVE, other] }))).toEqual(["weekly"]);
    expect(hows(ask({ shifts, skip: [other] }))).toEqual(["weekly"]);
  });

  it("takes public holidays out of the test, and counts one the week works as a working day", () => {
    const shifts = roster("2026-09-01", "2026-11-14", TUE_SAT, LEAVE).filter(
      (d) => d !== "2026-10-01",
    );
    const holidays = ["2026-10-01", "2026-10-07"];
    const days = ask({ shifts, holidays });
    expect(hows(days)).toEqual(["weekly"]);
    // The engine and the count leave a holiday out of the leave's days themselves.
    expect(working(days)).toContain("2026-10-07");
  });

  it("starts at their first shift, so a joiner's empty weeks before it say nothing", () => {
    const leave = { from: "2026-10-13", to: "2026-10-17" };
    const shifts = roster("2026-10-06", "2026-11-14", TUE_SAT, leave);
    const days = ask({ asked: [leave], shifts, startDate: "2026-10-05" });
    expect(hows(days)).toEqual(["weekly"]);
    expect(working(days)).toHaveLength(5);
  });

  it("knows a week of more days than the company works, and keeps to it", () => {
    const six = [1, 2, 3, 4, 5, 6];
    const leave = { from: "2026-10-05", to: "2026-10-11" };
    const days = ask({ asked: [leave], shifts: roster("2026-09-01", "2026-11-14", six, leave) });
    expect(working(days)).toHaveLength(6);
  });

  it("counts shifts already planned in the week before it adds days", () => {
    // Usual days, 5 a week, and 3 extra shifts planned on Monday, Tuesday and Sunday around Wed-Sat.
    const leave = { from: "2026-10-07", to: "2026-10-10" };
    const shifts = [
      "2026-10-05",
      "2026-10-06",
      "2026-10-11",
      ...roster("2026-10-12", "2026-10-16", MON_FRI),
    ];
    const days = ask({ asked: [leave], shifts, leave: [leave] });
    expect(hows(days)).toEqual(["usual"]);
    expect(working(days)).toEqual(["2026-10-07", "2026-10-08"]);
  });
});

describe("a changing week", () => {
  // 4 on, 4 off from 1 September.
  const cycle = (from: string, to: string) => {
    const out: string[] = [];
    for (let d = "2026-09-01", i = 0; d <= to; d = addDays(d, 1), i += 1)
      if (i % 8 < 4 && d >= from) out.push(d);
    return out;
  };
  const leave = { from: "2026-10-06", to: "2026-10-13" };
  const shifts = cycle("2026-09-01", "2026-11-14").filter((d) => d < leave.from || d > leave.to);

  it("is never guessed", () => {
    const days = ask({ asked: [leave], shifts });
    expect(days).toHaveLength(8);
    expect(hows(days)).toEqual(["unclear"]);
    expect(working(days)).toEqual([]);
  });

  it("follows the recorded rotation, with no weekly limit", () => {
    const on = cycle(leave.from, leave.to);
    const all = roster(leave.from, leave.to, [1, 2, 3, 4, 5, 6, 7]);
    const days = ask({
      asked: [leave],
      shifts,
      perWeek: 2,
      rotationOn: on,
      rotationOff: all.filter((d) => !on.includes(d)),
    });
    expect(hows(days)).toEqual(["rotation"]);
    expect(working(days)).toEqual(on);
    expect(on).toHaveLength(4);
  });

  it("takes payroll's answer over everything, day by day", () => {
    const days = ask({
      asked: [leave],
      shifts,
      rotationOn: ["2026-10-06"],
      answeredOn: ["2026-10-07", "2026-10-08"],
      answeredOff: ["2026-10-06"],
    });
    expect(days.find((d) => d.date === "2026-10-06")).toEqual({
      date: "2026-10-06",
      how: "answer",
      working: false,
    });
    expect(working(days)).toEqual(["2026-10-07", "2026-10-08"]);
    expect(days.find((d) => d.date === "2026-10-09")!.how).toBe("unclear");
  });

  it("asks about a public holiday too: it counts among the cycle's working days", () => {
    const days = ask({ asked: [leave], shifts, holidays: ["2026-10-08"] });
    expect(days.find((d) => d.date === "2026-10-08")!.how).toBe("unclear");
  });

  describe("after their last shift", () => {
    const before = cycle("2026-09-01", "2026-10-03"); // on until 28 September, off to 2 October, on 3

    it("asks when the leave starts on or before it, or straight after a run of days off", () => {
      const late = { from: "2026-10-04", to: "2026-10-13" };
      expect(hows(ask({ asked: [late], shifts: before }))).toEqual(["unclear"]);
      expect(ask({ asked: [late], shifts: before })).toHaveLength(10);
      // Off for 4 days at a time before, so 4 days between still follow on; 5 don't.
      const gap = (n: number) => ({ from: addDays("2026-10-04", n), to: "2026-10-13" });
      expect(hows(ask({ asked: [gap(4)], shifts: before }))).toEqual(["unclear"]);
      expect(ask({ asked: [gap(5)], shifts: before })).toEqual([]);
      // A public holiday or other leave between them doesn't count.
      expect(hows(ask({ asked: [gap(5)], shifts: before, holidays: ["2026-10-05"] }))).toEqual([
        "unclear",
      ]);
      const other = { from: "2026-10-05", to: "2026-10-05" };
      expect(hows(ask({ asked: [gap(5)], leave: [gap(5), other], shifts: before }))).toEqual([
        "unclear",
      ]);
      expect(ask({ asked: [gap(2)], shifts: before, skip: [other] })).toEqual([]);
    });
  });
});

describe("what is left out", () => {
  it("nothing for someone never rostered", () => {
    expect(ask({ shifts: [] })).toEqual([]);
  });

  it("days before a shift inside the leave: it was planned round", () => {
    const shifts = [...roster("2026-09-01", "2026-11-14", TUE_SAT, LEAVE), "2026-10-08"];
    expect(ask({ shifts }).map((d) => d.date)).toEqual(["2026-10-09", "2026-10-10"]);
  });

  it("office days, days without clocking in, and days outside their employment", () => {
    expect(ask({ skip: [{ from: "2026-10-06", to: "2026-10-08" }] }).map((d) => d.date)).toEqual([
      "2026-10-09",
      "2026-10-10",
    ]);
    expect(ask({ endDate: "2026-10-07" }).map((d) => d.date)).toEqual(["2026-10-06", "2026-10-07"]);
  });

  it("days outside the cycle asked about, with the week's limit counted over the whole week", () => {
    const leave = { from: "2026-10-19", to: "2026-10-25" };
    const usual = [1, 2, 3, 4, 5];
    const shifts = [...roster("2026-10-12", "2026-10-16", MON_FRI), "2026-10-26"];
    const first = ask({ asked: [leave], shifts, usual, perWeek: 3 });
    const second = ask({
      asked: [leave],
      shifts,
      usual,
      perWeek: 3,
      from: "2026-10-20",
      to: "2026-11-19",
    });
    expect(first.map((d) => d.date)).toEqual(["2026-10-19"]);
    expect(working([...first, ...second])).toHaveLength(3);
  });
});

describe("after their last shift", () => {
  const before = roster("2026-09-01", "2026-10-03", TUE_SAT); // ends Saturday 3 October

  it("a steady week answers when the leave follows straight on", () => {
    const leave = { from: "2026-10-06", to: "2026-10-10" }; // Tuesday: Sunday and Monday are off
    const days = ask({ asked: [leave], shifts: before });
    expect(hows(days)).toEqual(["weekly"]);
    expect(working(days)).toHaveLength(5);
  });

  it("nothing when a working day lies between: the usual days already count", () => {
    const leave = { from: "2026-10-07", to: "2026-10-10" };
    expect(ask({ asked: [leave], shifts: before })).toEqual([]);
  });

  it("asks when their week isn't steady and the leave follows straight on", () => {
    const shifts = before.filter((d) => d !== "2026-09-17");
    const days = ask({ shifts });
    expect(hows(days)).toEqual(["unclear"]);
    expect(days).toHaveLength(5);
    // Days they were due to work lie between: the usual days already count.
    expect(ask({ asked: [{ from: "2026-10-13", to: "2026-10-17" }], shifts })).toEqual([]);
  });

  it("a rotation answers from the day after their last shift", () => {
    const leave = { from: "2026-10-04", to: "2026-10-06" };
    const days = ask({
      asked: [leave],
      shifts: before.filter((d) => d !== "2026-09-17"),
      rotationOn: ["2026-10-04", "2026-10-06"],
      rotationOff: ["2026-10-05"],
    });
    expect(hows(days)).toEqual(["rotation"]);
    expect(working(days)).toEqual(["2026-10-04", "2026-10-06"]);
  });
});
