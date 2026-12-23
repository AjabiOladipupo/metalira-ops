/**
 * Slice L2.19: the pure rotation model (src/lib/roster/rotation.ts): cycles, expansion across
 * month and year ends, anchors before and after the window, nights, the plan's skips, the pins
 * and the roster grid's badges.
 */
import { describe, expect, it } from "vitest";

import { addDays } from "@/lib/dates";
import {
  codeOn,
  cycleSummary,
  DEFAULT_ROTATION_PRESET,
  expandRotation,
  needsNightPost,
  parseCycle,
  planFingerprint,
  planRotations,
  rotationBadgesFor,
  SKIP_TEXT,
  ROTATION_PRESETS,
  type PlanState,
  type RotationVersion,
} from "@/lib/roster/rotation";

const POST = "post-day";
const NIGHT = "post-night";

function version(over: Partial<RotationVersion> = {}): RotationVersion {
  return {
    id: "v1",
    workerId: "w1",
    patternId: "p1",
    patternName: "5 on, 2 off",
    cycle: "DDDDDOO",
    postId: POST,
    nightPostId: null,
    anchorDate: "2026-12-07",
    effectiveFrom: "2026-12-07",
    effectiveTo: null,
    ...over,
  };
}

describe("cycles", () => {
  it("defaults to 5 on, 2 off (owner decision 13)", () => {
    expect(DEFAULT_ROTATION_PRESET).toMatchObject({ name: "5 on, 2 off", cycle: "DDDDDOO" });
    expect(ROTATION_PRESETS[0]).toBe(DEFAULT_ROTATION_PRESET);
    for (const p of ROTATION_PRESETS) expect(parseCycle(p.cycle), p.name).not.toBeNull();
  });

  it("accepts D, N and O up to 84 days with at least one day on", () => {
    expect(parseCycle("dddd doo")).toEqual(["D", "D", "D", "D", "D", "O", "O"]);
    expect(parseCycle("D".repeat(84))).toHaveLength(84);
    expect(parseCycle("D".repeat(85))).toBeNull();
    expect(parseCycle("OOOO")).toBeNull();
    expect(parseCycle("DDX")).toBeNull();
    expect(parseCycle("")).toBeNull();
  });

  it("summarises a cycle", () => {
    expect(cycleSummary("DDDDDOO")).toBe("5 on, 2 off · 7-day cycle");
    expect(cycleSummary("DDDDNNNNOOOO")).toBe("4 days, 4 nights, 4 off · 12-day cycle");
    expect(needsNightPost("DDDDNNNNOOOO")).toBe(true);
    expect(needsNightPost("NNNNOOO")).toBe(false);
    expect(needsNightPost("DDDDDOO")).toBe(false);
  });
});

describe("codeOn", () => {
  it("repeats the cycle from its anchor, across a month and a year end", () => {
    const anchor = "2026-12-28";
    const codes = Array.from({ length: 14 }, (_, i) =>
      codeOn("DDDDDOO", anchor, addDays(anchor, i)),
    ).join("");
    expect(codes).toBe("DDDDDOODDDDDOO");
    // 1 Jan 2027 is day 5 (D); 2 and 3 Jan are off.
    expect(codeOn("DDDDDOO", anchor, "2027-01-01")).toBe("D");
    expect(codeOn("DDDDDOO", anchor, "2027-01-02")).toBe("O");
    expect(codeOn("DDDDDOO", anchor, "2027-01-03")).toBe("O");
  });

  it("counts back before the anchor", () => {
    // The day before the anchor is the cycle's last day (O); 7 days before is day 1 again.
    expect(codeOn("DDDDDOO", "2026-12-07", "2026-12-06")).toBe("O");
    expect(codeOn("DDDDDOO", "2026-12-07", "2026-11-30")).toBe("D");
    expect(codeOn("DDDDDOO", "2026-12-07", "2026-12-05")).toBe("O");
    expect(codeOn("DDDDDOO", "2026-12-07", "2026-12-04")).toBe("D");
  });

  it("keeps a long cycle in step over months", () => {
    const cycle = `${"D".repeat(28)}${"O".repeat(28)}`;
    expect(codeOn(cycle, "2026-01-01", "2026-01-28")).toBe("D");
    expect(codeOn(cycle, "2026-01-01", "2026-01-29")).toBe("O");
    expect(codeOn(cycle, "2026-01-01", "2026-02-26")).toBe("D"); // day 57 = day 1
  });
});

describe("expandRotation", () => {
  it("keeps to the version's dates and the window", () => {
    const v = version({ effectiveFrom: "2026-12-09", effectiveTo: "2026-12-12" });
    const days = expandRotation(v, "2026-12-07", "2026-12-20");
    expect(days.map((d) => d.date)).toEqual([
      "2026-12-09",
      "2026-12-10",
      "2026-12-11",
      "2026-12-12",
    ]);
    // Anchor 7 Dec: 9 to 11 Dec are D, 12 Dec is O.
    expect(days.map((d) => d.code).join("")).toBe("DDDO");
    expect(days[3]!.postId).toBeNull();
  });

  it("puts nights on the night post and nights-only patterns on the post", () => {
    const mixed = version({ cycle: "DDNNOO", nightPostId: NIGHT });
    const days = expandRotation(mixed, "2026-12-07", "2026-12-12");
    expect(days.map((d) => d.postId)).toEqual([POST, POST, NIGHT, NIGHT, null, null]);
    const nights = version({ cycle: "NNO" });
    expect(expandRotation(nights, "2026-12-07", "2026-12-09").map((d) => d.postId)).toEqual([
      POST,
      POST,
      null,
    ]);
  });

  it("is empty for a version that ended before the window", () => {
    expect(
      expandRotation(version({ effectiveTo: "2026-12-06" }), "2026-12-07", "2026-12-20"),
    ).toEqual([]);
  });
});

const FROM = "2026-12-07";

function postDays(
  days: number,
  over: { required?: number; assigned?: Record<string, string[]> } = {},
) {
  return Array.from({ length: days }, (_, i) => {
    const date = addDays(FROM, i);
    return {
      postId: POST,
      siteId: "s1",
      date,
      startsAt: `${date}T05:00:00.000Z`,
      endsAt: `${date}T17:00:00.000Z`,
      required: over.required ?? 2,
      assigned: over.assigned?.[date] ?? [],
    };
  });
}

function state(over: Partial<PlanState> = {}): PlanState {
  return {
    from: FROM,
    to: addDays(FROM, 13),
    versions: [version()],
    workers: [{ id: "w1", name: "Bisi Ade", startDate: "2025-01-06", endDate: null, ended: false }],
    postDays: postDays(14),
    booked: [],
    leave: [],
    ...over,
  };
}

describe("planRotations", () => {
  it("plans 10 shifts in two weeks of 5 on, 2 off", () => {
    const [plan] = planRotations(state());
    expect(plan).toMatchObject({ key: "r1", workerId: "w1", patternName: "5 on, 2 off" });
    expect(plan!.shifts).toHaveLength(10);
    expect(plan!.shifts.map((s) => s.date)).not.toContain("2026-12-12");
    expect(plan!.skipped).toEqual([]);
  });

  it("plans nothing on days they don't clock in, and says so (slice 12.9)", () => {
    const [plan] = planRotations(
      state({
        attendanceOff: [
          { workerId: "w1", startDate: addDays(FROM, 7), endDate: addDays(FROM, 13) },
          { workerId: "someone-else", startDate: FROM, endDate: addDays(FROM, 13) },
        ],
      }),
    );
    expect(plan!.shifts).toHaveLength(5);
    expect(plan!.shifts.every((s) => s.date < addDays(FROM, 7))).toBe(true);
    expect(plan!.skipped.map((s) => s.reason)).toEqual(Array(5).fill("no_clock_in"));
  });

  it("leaves the viewer's own shifts out with the reason, and plans everyone else's (12.8d)", () => {
    const [plan] = planRotations(state({ ownWorkerIds: ["w1"] }));
    expect(plan!.shifts).toEqual([]);
    expect(plan!.skipped).toHaveLength(10);
    expect(new Set(plan!.skipped.map((s) => s.reason))).toEqual(new Set(["own"]));
    expect(SKIP_TEXT.own).toBe("your own shifts, so someone else adds them");
    expect(planRotations(state({ ownWorkerIds: ["w2"] }))[0]!.shifts).toHaveLength(10);
  });

  it("skips approved leave, and never plans it", () => {
    const [plan] = planRotations(
      state({ leave: [{ workerId: "w1", startDate: "2026-12-08", endDate: "2026-12-09" }] }),
    );
    expect(plan!.shifts).toHaveLength(8);
    expect(plan!.skipped).toEqual([
      { postId: POST, date: "2026-12-08", reason: "on_leave" },
      { postId: POST, date: "2026-12-09", reason: "on_leave" },
    ]);
  });

  it("skips a day the post isn't staffed and a full shift", () => {
    const pds = postDays(14, { required: 1, assigned: { "2026-12-10": ["w9"] } }).filter(
      (p) => p.date !== "2026-12-07",
    );
    const [plan] = planRotations(state({ postDays: pds }));
    expect(plan!.skipped).toEqual([
      { postId: POST, date: "2026-12-07", reason: "not_staffed" },
      { postId: POST, date: "2026-12-10", reason: "full" },
    ]);
  });

  it("counts days already on the rota and never plans them twice", () => {
    const [plan] = planRotations(
      state({ postDays: postDays(14, { assigned: { "2026-12-07": ["w1"] } }) }),
    );
    expect(plan!.already).toBe(1);
    expect(plan!.shifts).toHaveLength(9);
  });

  it("skips an overlapping shift the worker already has elsewhere", () => {
    const [plan] = planRotations(
      state({
        booked: [
          {
            workerId: "w1",
            date: "2026-12-08",
            startsAt: "2026-12-08T10:00:00.000Z",
            endsAt: "2026-12-08T20:00:00.000Z",
            postId: "elsewhere",
          },
        ],
      }),
    );
    expect(plan!.skipped).toEqual([{ postId: POST, date: "2026-12-08", reason: "overlap" }]);
  });

  it("skips days after a leaver's last day and before a joiner's first", () => {
    const [plan] = planRotations(
      state({
        workers: [
          {
            id: "w1",
            name: "Bisi Ade",
            startDate: "2026-12-08",
            endDate: "2026-12-10",
            ended: false,
          },
        ],
      }),
    );
    expect(plan!.shifts.map((s) => s.date)).toEqual(["2026-12-08", "2026-12-09", "2026-12-10"]);
    expect(plan!.skipped.every((s) => s.reason === "not_employed")).toBe(true);
    expect(plan!.skipped).toHaveLength(7);
  });

  it("never fills one place twice across two workers' rotations", () => {
    const plans = planRotations(
      state({
        postDays: postDays(14, { required: 1 }),
        versions: [version(), version({ id: "v2", workerId: "w2" })],
        workers: [
          { id: "w1", name: "Bisi Ade", startDate: "2025-01-06", endDate: null, ended: false },
          { id: "w2", name: "Musa Bello", startDate: "2025-01-06", endDate: null, ended: false },
        ],
      }),
    );
    expect(plans.map((p) => p.key)).toEqual(["r1", "r2"]);
    expect(plans[0]!.shifts).toHaveLength(10);
    expect(plans[1]!.shifts).toHaveLength(0);
    expect(plans[1]!.skipped.every((s) => s.reason === "full")).toBe(true);
  });

  it("gives no row to a worker with nothing to add or skip", () => {
    expect(planRotations(state({ versions: [version({ effectiveTo: "2026-12-01" })] }))).toEqual(
      [],
    );
  });

  it("pins everything a row shows", () => {
    const [a] = planRotations(state());
    const [b] = planRotations(
      state({ leave: [{ workerId: "w1", startDate: "2026-12-08", endDate: "2026-12-08" }] }),
    );
    expect(planFingerprint(a!)).not.toBe(planFingerprint(b!));
    const [again] = planRotations(state());
    expect(planFingerprint(again!)).toBe(planFingerprint(a!));
  });
});

describe("rotationBadgesFor", () => {
  it("names the pattern on each covered day, and marks an off day", () => {
    const byWorker = new Map([["w1", [version()]]]);
    const badges = rotationBadgesFor(
      [
        { id: "a1", workerId: "w1", date: "2026-12-07" },
        { id: "a2", workerId: "w1", date: "2026-12-12" },
        { id: "a3", workerId: "w1", date: "2026-12-06" },
        { id: "a4", workerId: "w2", date: "2026-12-07" },
      ],
      byWorker,
    );
    expect(badges).toEqual({ a1: "5 on, 2 off", a2: "5 on, 2 off · off day" });
  });
});
