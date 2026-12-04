import { describe, expect, it } from "vitest";

import {
  formatEvery,
  formatRoundCounts,
  formatRoundsRule,
  formatWindow,
  parseClock,
  parseDays,
  parseMinutes,
  roundSlots,
  roundsPerNight,
  scanRangeFor,
  scoreNight,
  scorePatrolNights,
  versionForNight,
  type PatrolScheduleVersion,
  type RoundCheckpoint,
  type RoundScan,
} from "@/lib/patrols/rounds";

const TZ = "Africa/Lagos";

/** 4 Dec 2026 is a Friday. Lagos is UTC+1 all year. */
const NIGHT = "2026-12-04";

const night: PatrolScheduleVersion = {
  id: "v1",
  effectiveFrom: "2026-12-01",
  effectiveTo: null,
  daysOfWeek: [1, 2, 3, 4, 5, 6, 7],
  startTime: "22:00:00",
  endTime: "06:00:00",
  everyMinutes: 120,
  graceMinutes: 15,
  checkpointIds: null,
};

const cps: RoundCheckpoint[] = [
  { id: "a", name: "Gate A", sortOrder: 0, createdAt: "2026-11-01T00:00:00Z", retiredAt: null },
  {
    id: "b",
    name: "Water tower",
    sortOrder: 1,
    createdAt: "2026-11-01T00:00:00Z",
    retiredAt: null,
  },
  { id: "c", name: "Back fence", sortOrder: 2, createdAt: "2026-11-01T00:00:00Z", retiredAt: null },
];

let seq = 0;
/** A scan at a Lagos clock time: `day` and "HH:MM". */
function scan(checkpointId: string, day: string, time: string, flags: string[] = []): RoundScan {
  seq += 1;
  const utc = new Date(Date.parse(`${day}T${time}:00+01:00`)).toISOString();
  return { id: `s${String(seq).padStart(3, "0")}`, checkpointId, recordedAt: utc, flags };
}

/** All three checkpoints scanned at `time` (and a minute apart). */
function fullRound(day: string, hour: number, minute = 5): RoundScan[] {
  return ["a", "b", "c"].map((id, i) =>
    scan(id, day, `${String(hour).padStart(2, "0")}:${String(minute + i).padStart(2, "0")}`),
  );
}

const LATER = new Date("2026-12-06T12:00:00Z");

describe("round slots", () => {
  it("cuts a 22:00 to 06:00 window into 4 two-hour rounds that cross midnight", () => {
    const slots = roundSlots(night, NIGHT, TZ);
    expect(slots).toHaveLength(4);
    expect(new Date(slots[0]!.startsAt).toISOString()).toBe("2026-12-04T21:00:00.000Z");
    expect(new Date(slots[1]!.startsAt).toISOString()).toBe("2026-12-04T23:00:00.000Z");
    // The third round starts at 02:00 Lagos on the next calendar day.
    expect(new Date(slots[2]!.startsAt).toISOString()).toBe("2026-12-05T01:00:00.000Z");
    expect(new Date(slots[3]!.endsAt).toISOString()).toBe("2026-12-05T05:00:00.000Z");
    expect(roundsPerNight(night)).toBe(4);
  });

  it("cuts the last round at the window's end", () => {
    const v = { ...night, endTime: "05:30" };
    const slots = roundSlots(v, NIGHT, TZ);
    expect(slots).toHaveLength(4);
    expect(slots[3]!.endsAt - slots[3]!.startsAt).toBe(90 * 60_000);
  });

  it("treats an equal start and end as 24 hours", () => {
    const v = { ...night, startTime: "06:00", endTime: "06:00", everyMinutes: 360 };
    expect(roundsPerNight(v)).toBe(4);
    expect(formatWindow(v)).toBe("24 hours from 06:00");
  });

  it("finds the version in force by the night the window starts", () => {
    const v2: PatrolScheduleVersion = { ...night, id: "v2", effectiveFrom: "2026-12-10" };
    const v1 = { ...night, effectiveTo: "2026-12-09" };
    expect(versionForNight([v1, v2], "2026-12-09")?.id).toBe("v1");
    expect(versionForNight([v1, v2], "2026-12-10")?.id).toBe("v2");
    expect(versionForNight([v1, v2], "2026-11-30")).toBeNull();
    const weekdays = { ...night, daysOfWeek: [1, 2, 3, 4, 5] };
    // 5 Dec 2026 is a Saturday: no rounds that night.
    expect(versionForNight([weekdays], "2026-12-05")).toBeNull();
    expect(versionForNight([weekdays], "2026-12-04")?.id).toBe("v1");
  });
});

describe("scoring a night", () => {
  it("marks rounds done, part done and missed, across midnight", () => {
    const scans = [
      ...fullRound(NIGHT, 22),
      // Second round: only Gate A and Water tower.
      scan("a", NIGHT, "23:58"),
      scan("b", "2026-12-05", "00:40"),
      // Third round: nothing. Fourth: all three after midnight.
      ...fullRound("2026-12-05", 4, 20),
    ];
    const result = scoreNight({
      version: night,
      night: NIGHT,
      checkpoints: cps,
      scans,
      timeZone: TZ,
      now: LATER,
    });
    expect(result.rounds.map((r) => r.status)).toEqual(["done", "part", "missed", "done"]);
    expect(result.rounds[1]!.missing.map((m) => m.name)).toEqual(["Back fence"]);
    expect(result.rounds[2]!.missing.map((m) => m.name)).toEqual([
      "Gate A",
      "Water tower",
      "Back fence",
    ]);
    expect(result.counts).toMatchObject({ done: 2, part: 1, missed: 1, open: 0, upcoming: 0 });
    expect(formatRoundCounts(result.counts)).toBe("2 of 4 rounds done · 1 part done · 1 missed");
  });

  it("counts a scan within the grace minutes, early or late, and not after", () => {
    const scans = [
      // 21:50 is 10 minutes early for the 22:00 round (grace 15).
      scan("a", NIGHT, "21:50"),
      scan("b", NIGHT, "23:00"),
      // 00:10 is 10 minutes after the first round ends: still inside grace.
      scan("c", "2026-12-05", "00:10"),
    ];
    const result = scoreNight({
      version: night,
      night: NIGHT,
      checkpoints: cps,
      scans,
      timeZone: TZ,
      now: LATER,
    });
    expect(result.rounds[0]!.status).toBe("done");

    const tooLate = [
      scan("a", NIGHT, "22:10"),
      scan("b", NIGHT, "22:20"),
      scan("c", "2026-12-05", "00:20"),
    ];
    const late = scoreNight({
      version: night,
      night: NIGHT,
      checkpoints: cps,
      scans: tooLate,
      timeZone: TZ,
      now: LATER,
    });
    expect(late.rounds[0]!.status).toBe("part");
    // The 00:20 scan of Back fence counts for the second round instead.
    expect(late.rounds[1]!.scanned.map((s) => s.name)).toEqual(["Back fence"]);

    const noGrace = { ...night, graceMinutes: 0 };
    const strict = scoreNight({
      version: noGrace,
      night: NIGHT,
      checkpoints: cps,
      scans,
      timeZone: TZ,
      now: LATER,
    });
    expect(strict.rounds[0]!.status).toBe("part");
  });

  it("counts each scan once: an overlap scan goes to the earlier round that still needs it", () => {
    const scans = [
      scan("a", NIGHT, "22:05"),
      scan("b", NIGHT, "22:06"),
      // 23:55 is inside both the first round (late grace) and the second (early grace).
      scan("c", NIGHT, "23:55"),
    ];
    const result = scoreNight({
      version: night,
      night: NIGHT,
      checkpoints: cps,
      scans,
      timeZone: TZ,
      now: LATER,
    });
    expect(result.rounds[0]!.status).toBe("done");
    expect(result.rounds[1]!.status).toBe("missed");
  });

  it("counts scans marked to check (phone time) as done, and flags the round", () => {
    const scans = [
      scan("a", NIGHT, "22:05", ["time_unverified"]),
      scan("b", NIGHT, "22:06", ["delayed"]),
      scan("c", NIGHT, "22:07"),
    ];
    const result = scoreNight({
      version: night,
      night: NIGHT,
      checkpoints: cps,
      scans,
      timeZone: TZ,
      now: LATER,
    });
    expect(result.rounds[0]!.status).toBe("done");
    expect(result.rounds[0]!.flagged).toBe(true);
    expect(result.counts.flagged).toBe(1);
    expect(formatRoundCounts(result.counts)).toContain("1 to check");
  });

  it("never calls a round missed before its time and grace have passed", () => {
    // 01:30 Lagos after the night: round 1 has passed, round 2 is running, rounds 3 and 4 haven't started.
    const now = new Date("2026-12-05T00:30:00Z");
    const result = scoreNight({
      version: night,
      night: NIGHT,
      checkpoints: cps,
      scans: [],
      timeZone: TZ,
      now,
    });
    expect(result.rounds.map((r) => r.status)).toEqual(["missed", "open", "upcoming", "upcoming"]);
    // Round 1's grace ends at 00:15: at 00:05 it isn't judged yet.
    const early = scoreNight({
      version: night,
      night: NIGHT,
      checkpoints: cps,
      scans: [],
      timeZone: TZ,
      now: new Date("2026-12-04T23:05:00Z"),
    });
    expect(early.rounds[0]!.status).toBe("open");
  });

  it("expects only the listed checkpoints, and those in place when the round started", () => {
    const listed = { ...night, checkpointIds: ["a", "c"] };
    const result = scoreNight({
      version: listed,
      night: NIGHT,
      checkpoints: cps,
      scans: [scan("a", NIGHT, "22:01"), scan("c", NIGHT, "22:03")],
      timeZone: TZ,
      now: LATER,
    });
    expect(result.rounds[0]!.expected.map((e) => e.name)).toEqual(["Gate A", "Back fence"]);
    expect(result.rounds[0]!.status).toBe("done");

    const changing: RoundCheckpoint[] = [
      cps[0]!,
      // Retired at 23:30: expected in round 1 only.
      { ...cps[1]!, retiredAt: "2026-12-04T22:30:00Z" },
      // Added at 01:00: expected from round 3.
      { ...cps[2]!, createdAt: "2026-12-05T00:00:00Z" },
    ];
    const scored = scoreNight({
      version: night,
      night: NIGHT,
      checkpoints: changing,
      scans: [],
      timeZone: TZ,
      now: LATER,
    });
    expect(scored.rounds.map((r) => r.expected.map((e) => e.id).join(""))).toEqual([
      "ab",
      "a",
      "ac",
      "ac",
    ]);
  });
});

describe("nights in a range", () => {
  it("ignores scans before a version starts and nights outside its days", () => {
    const fromDec3: PatrolScheduleVersion = { ...night, effectiveFrom: "2026-12-03" };
    const scans = [
      ...fullRound("2026-12-01", 22),
      ...fullRound("2026-12-02", 22),
      ...fullRound("2026-12-03", 22),
    ];
    const nights = scorePatrolNights({
      versions: [fromDec3],
      checkpoints: cps,
      scans,
      from: "2026-12-01",
      to: "2026-12-03",
      timeZone: TZ,
      now: LATER,
    });
    // The 1 and 2 Dec scans were before rounds were set: no rounds, so nothing missed or done.
    expect(nights.map((n) => n.night)).toEqual(["2026-12-03"]);
    expect(nights[0]!.rounds[0]!.status).toBe("done");
    expect(nights[0]!.counts.missed).toBe(3);
  });

  it("reads the scans once for the whole range, grace included", () => {
    const range = scanRangeFor([night], "2026-12-04", "2026-12-05", TZ)!;
    expect(range.from.toISOString()).toBe("2026-12-04T20:45:00.000Z");
    expect(range.to.toISOString()).toBe("2026-12-06T05:15:00.000Z");
    expect(scanRangeFor([night], "2026-11-01", "2026-11-02", TZ)).toBeNull();
  });
});

describe("words", () => {
  it("describes the rule", () => {
    expect(formatRoundsRule(night)).toBe(
      "Every 2 hours, 22:00 to 06:00, every day, all checkpoints (4 rounds a night)",
    );
    expect(
      formatRoundsRule({
        ...night,
        daysOfWeek: [1, 2, 3, 4, 5],
        checkpointIds: ["a"],
        everyMinutes: 90,
      }),
    ).toBe("Every 90 minutes, 22:00 to 06:00, Mon–Fri, 1 checkpoint (6 rounds a night)");
    expect(formatEvery(60)).toBe("every hour");
  });

  it("reads days, times and minutes as people type them", () => {
    expect(parseDays("every day")).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(parseDays("weekdays")).toEqual([1, 2, 3, 4, 5]);
    expect(parseDays("Mon-Fri")).toEqual([1, 2, 3, 4, 5]);
    expect(parseDays("Fri to Mon")).toEqual([1, 5, 6, 7]);
    expect(parseDays("Mon, Wed and Fri")).toEqual([1, 3, 5]);
    expect(parseDays("1,3,5")).toEqual([1, 3, 5]);
    expect(parseDays("someday")).toBeNull();
    expect(parseClock("22:00")).toBe("22:00");
    expect(parseClock("10pm")).toBe("22:00");
    expect(parseClock("6 am")).toBe("06:00");
    expect(parseClock("12am")).toBe("00:00");
    expect(parseClock("2200")).toBe("22:00");
    expect(parseClock("25:00")).toBeNull();
    expect(parseMinutes("2 hours")).toBe(120);
    expect(parseMinutes("90 minutes")).toBe(90);
    expect(parseMinutes("1.5 hours")).toBe(90);
    expect(parseMinutes("1 hour 30 minutes")).toBe(90);
    expect(parseMinutes("120")).toBe(120);
    expect(parseMinutes("soon")).toBeNull();
  });
});
