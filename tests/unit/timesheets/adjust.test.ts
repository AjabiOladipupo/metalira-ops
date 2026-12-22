/**
 * Slice TS.1: "Adjust hours" in 24-hour times of day, for one day and in bulk.
 *
 * - Times of day are HH:MM on the company's clock (Africa/Lagos, +01:00), put on the day's own
 *   work date; a clock-out earlier than the clock-in is on the next day (a night shift), and one
 *   equal to it is refused. No AM or PM is ever read.
 * - Hours worked and overtime together are at most 24 hours.
 * - Bulk skips and approval refusals map to plain words; unknown codes fall back safely.
 * - The bulk preview's digest signs what the adjustment is, so a confirm with another reason,
 *   times or approval is refused as changed.
 * - The People filters only narrow the days: with none on, every day shows.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { inboxMessageSchema } from "@/lib/inbox";
import { EMPTY_FILTERS, type PeopleFilters } from "@/lib/people-filters";
import {
  ADJUST_APPROVE_TEXT,
  ADJUST_SKIP_TEXT,
  DAY_MINUTES,
  adjustApproveCode,
  adjustSkipCode,
  clockTimesFor,
  hoursAndMinutes,
  normaliseTimeInput,
  timeOfDayMinutes,
  wallTimeToIso,
  zoneOffsetMinutes,
} from "@/lib/timesheets/adjust";
import { ListChanged, confirmPlan, idSet, previewedSet } from "@/server/identity/bulk-selection";
import type { ScopedPerson } from "@/server/people/people-scope";
import {
  ADJUST_CHUNK,
  adjustInChunks,
  adjustScope,
  bulkAdjustSchema,
  bulkAdjustedNotice,
  parseBulkAdjust,
  previewBulkAdjustSchema,
} from "@/server/workforce/timesheet-adjust";
import { TIMESHEET_DEFAULT_STATUS, filterDaysByPeople } from "@/server/workforce/timesheet-filters";
import { adjustHoursSchema, resolveAdjust } from "@/server/workforce/timesheets";

const LAGOS = "Africa/Lagos";
const A = "a0000000-0000-4000-8000-000000000001";
const B = "b0000000-0000-4000-8000-000000000002";
const LINE = "c0000000-0000-4000-8000-000000000003";
const USER = "d0000000-0000-4000-8000-000000000004";
const ORG = "e0000000-0000-4000-8000-000000000005";

describe("24-hour times of day", () => {
  it("reads HH:MM only, never AM or PM", () => {
    expect(timeOfDayMinutes("00:00")).toBe(0);
    expect(timeOfDayMinutes("06:00")).toBe(360);
    expect(timeOfDayMinutes("23:59")).toBe(1439);
    for (const bad of ["24:00", "6:00", "06:60", "6pm", "06:00 PM", "", "18"]) {
      expect(timeOfDayMinutes(bad), bad).toBeNull();
    }
  });

  it("tidies what was typed into HH:MM where it is clear", () => {
    expect(normaliseTimeInput("7")).toBe("07:00");
    expect(normaliseTimeInput("730")).toBe("07:30");
    expect(normaliseTimeInput("1900")).toBe("19:00");
    expect(normaliseTimeInput("19.00")).toBe("19:00");
    expect(normaliseTimeInput(" 6:05 ")).toBe("06:05");
    // Left as typed for the form to refuse.
    expect(normaliseTimeInput("6pm")).toBe("6pm");
  });

  it("puts a time on the company's clock in Lagos (+01:00, no daylight saving)", () => {
    expect(zoneOffsetMinutes(LAGOS, new Date("2026-11-21T12:00:00Z"))).toBe(60);
    expect(wallTimeToIso("2026-11-21", "18:00", LAGOS)).toBe("2026-11-21T18:00:00+01:00");
    expect(Date.parse(wallTimeToIso("2026-11-21", "00:30", LAGOS))).toBe(
      Date.parse("2026-11-20T23:30:00Z"),
    );
    // Another zone is honoured; an unknown one falls back to Lagos.
    expect(wallTimeToIso("2026-07-01", "09:00", "Europe/London")).toBe("2026-07-01T09:00:00+01:00");
    expect(wallTimeToIso("2026-12-01", "09:00", "Europe/London")).toBe("2026-12-01T09:00:00+00:00");
    expect(wallTimeToIso("2026-11-21", "18:00", "Not/AZone")).toBe("2026-11-21T18:00:00+01:00");
    expect(() => wallTimeToIso("2026-11-21", "6pm", LAGOS)).toThrow(RangeError);
  });

  it("puts a clock-out earlier than the clock-in on the next day (a night shift)", () => {
    expect(clockTimesFor("2026-11-21", "07:00", "19:00", LAGOS)).toEqual({
      inAt: "2026-11-21T07:00:00+01:00",
      outAt: "2026-11-21T19:00:00+01:00",
      outNextDay: false,
      spanMinutes: 720,
    });
    expect(clockTimesFor("2026-11-30", "19:00", "07:00", LAGOS)).toEqual({
      inAt: "2026-11-30T19:00:00+01:00",
      outAt: "2026-12-01T07:00:00+01:00",
      outNextDay: true,
      spanMinutes: 720,
    });
    // The pilot slip: 11:04 in, 06:00 out is the next morning, never the same day with 0 hours.
    expect(clockTimesFor("2026-12-02", "11:04", "06:00", LAGOS)).toMatchObject({
      outAt: "2026-12-03T06:00:00+01:00",
      outNextDay: true,
      spanMinutes: 1136,
    });
    expect(clockTimesFor("2026-11-21", "07:00", "07:00", LAGOS)).toBeNull();
    expect(clockTimesFor("2026-11-21", "7am", "19:00", LAGOS)).toBeNull();
  });
});

describe("hours worked and overtime", () => {
  it("are whole hours and minutes, together at most 24 hours", () => {
    expect(hoursAndMinutes(8, 30)).toBe(510);
    expect(hoursAndMinutes(24, 0)).toBe(DAY_MINUTES);
    expect(hoursAndMinutes(24, 1)).toBeNull();
    expect(hoursAndMinutes(-1, 0)).toBeNull();
    expect(hoursAndMinutes(8, 60)).toBeNull();
    expect(hoursAndMinutes(7.5, 0)).toBeNull();
  });
});

describe("the single Adjust hours form", () => {
  const base = { lineId: LINE, reason: "Gate book shows the times" };

  it("sets both times in one go on the day's own date, next day for a night shift", () => {
    const parsed = adjustHoursSchema.parse({
      ...base,
      kind: "set_clock_times",
      clockIn: "19:00",
      clockOut: "07:00",
    });
    expect(resolveAdjust(parsed, "2026-11-21", LAGOS)).toEqual({
      ...base,
      kind: "set_clock_times",
      inAt: "2026-11-21T19:00:00+01:00",
      outAt: "2026-11-22T07:00:00+01:00",
    });
  });

  it("sets one time on the work date, or the clock-out on the next day when asked", () => {
    const out = adjustHoursSchema.parse({
      ...base,
      kind: "set_clock_out",
      clockOut: "06:00",
      outDay: "next",
    });
    expect(resolveAdjust(out, "2026-12-02", LAGOS)).toMatchObject({
      kind: "set_clock_out",
      correctedAt: "2026-12-03T06:00:00+01:00",
      minutes: null,
    });
    const inOnly = adjustHoursSchema.parse({ ...base, kind: "set_clock_in", clockIn: "07:05" });
    expect(resolveAdjust(inOnly, "2026-12-02", LAGOS)).toMatchObject({
      kind: "set_clock_in",
      correctedAt: "2026-12-02T07:05:00+01:00",
    });
  });

  it("refuses missing or equal times, AM and PM, and more than 24 hours of minutes", () => {
    const refused = [
      { kind: "set_clock_times", clockIn: "07:00" },
      { kind: "set_clock_times", clockIn: "07:00", clockOut: "07:00" },
      { kind: "set_clock_out", clockOut: "6:00 PM" },
      { kind: "set_clock_in" },
      { kind: "set_minutes", minutes: 1000, otMinutes: 500 },
      { kind: "void_punch" },
    ];
    for (const input of refused) {
      expect(adjustHoursSchema.safeParse({ ...base, ...input }).success, input.kind).toBe(false);
    }
    expect(
      adjustHoursSchema.safeParse({ ...base, kind: "set_clock_in", clockIn: "07:00", reason: "" })
        .success,
    ).toBe(false);
  });
});

describe("bulk adjust input", () => {
  const base = { period: "2026-11-21", lineIds: [A, B], reason: "Gate book" };

  it("takes times, or hours and minutes as minutes", () => {
    expect(
      previewBulkAdjustSchema.parse({
        ...base,
        mode: "times",
        clockIn: "19:00",
        clockOut: "07:00",
      }),
    ).toMatchObject({
      mode: "times",
      clockIn: "19:00",
      clockOut: "07:00",
      minutes: null,
      approve: false,
    });
    expect(
      previewBulkAdjustSchema.parse({
        ...base,
        mode: "minutes",
        workedHours: "8",
        workedMins: "30",
        otHours: "1",
        otMins: "0",
        approve: true,
      }),
    ).toMatchObject({ mode: "minutes", minutes: 510, otMinutes: 60, clockIn: null, approve: true });
  });

  it("refuses equal times, more than 24 hours, a bad reason and more than 500 days", () => {
    const bad = [
      { ...base, mode: "times", clockIn: "07:00", clockOut: "07:00" },
      { ...base, mode: "times", clockIn: "07:00" },
      { ...base, mode: "times", clockIn: "7am", clockOut: "19:00" },
      { ...base, mode: "minutes", workedHours: "20", otHours: "5" },
      { ...base, mode: "minutes" },
      { ...base, mode: "minutes", workedHours: "8", reason: "see https://x.example" },
      { ...base, mode: "minutes", workedHours: "8", lineIds: [] },
      {
        ...base,
        mode: "minutes",
        workedHours: "8",
        lineIds: Array.from(
          { length: 501 },
          (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
        ),
      },
    ];
    for (const input of bad) {
      expect(
        previewBulkAdjustSchema.safeParse(input).success,
        JSON.stringify(input).slice(0, 80),
      ).toBe(false);
    }
    // The confirm needs the preview's digest.
    expect(
      bulkAdjustSchema.safeParse({ ...base, mode: "times", clockIn: "07:00", clockOut: "19:00" })
        .success,
    ).toBe(false);
  });
});

describe("bulk adjust results", () => {
  it("maps every skip and approval code to words, unknown codes safely", () => {
    for (const code of Object.keys(ADJUST_SKIP_TEXT)) {
      expect(adjustSkipCode(code)).toBe(code);
    }
    expect(adjustSkipCode("something_new")).toBe("not_found");
    expect(adjustApproveCode(null)).toBeNull();
    expect(adjustApproveCode("running")).toBe("running");
    expect(adjustApproveCode("MLTA9")).toBe("refused");
    expect(ADJUST_APPROVE_TEXT.own).toMatch(/^Corrected, not approved/);
  });

  it("parses the database's answer and keeps the worker ids apart", () => {
    const { run, workers } = parseBulkAdjust({
      dry_run: true,
      done: [
        {
          line_id: A,
          worker_id: USER,
          worker_name: "Ada Obi",
          work_date: "2026-11-21",
          before: { worked_minutes: 0, ot_minutes: 0 },
          after: { worked_minutes: 720, ot_minutes: 0, exceptions: ["corrected"] },
          approved: false,
          approve_code: "running",
          run_in_review: true,
        },
      ],
      skipped: [
        { line_id: B, code: "own", worker_name: "Me", work_date: "2026-11-22" },
        { line_id: LINE, code: "not_found" },
      ],
    });
    expect(run.dryRun).toBe(true);
    expect(run.done[0]).toEqual({
      lineId: A,
      workerName: "Ada Obi",
      workDate: "2026-11-21",
      before: { workedMinutes: 0, otMinutes: 0 },
      after: { workedMinutes: 720, otMinutes: 0, exceptions: ["corrected"] },
      approved: false,
      approveCode: "running",
      runInReview: true,
    });
    expect(JSON.stringify(run)).not.toContain(USER);
    expect(workers.get(A)).toBe(USER);
    expect(run.skipped.map((s) => s.code)).toEqual(["own", "not_found"]);
    expect(run.skipped[1]!.workerName).toBeNull();
  });

  it("tells a worker with several days once, as a valid inbox message", () => {
    const days = Array.from({ length: 12 }, (_, i) => ({
      workDate: `2026-11-${String(21 + (i % 9)).padStart(2, "0")}`,
      workedMinutes: 480,
      otMinutes: i === 0 ? 60 : 0,
    }));
    const notice = bulkAdjustedNotice(days, "Gate book shows 07:00 to 15:00");
    expect(notice.title).toBe("Your hours on 12 days were corrected");
    expect(notice.body).toContain("and 2 more days");
    expect(notice.body).toContain("Reason: Gate book shows 07:00 to 15:00");
    expect(inboxMessageSchema.safeParse(notice).success).toBe(true);
  });

  it("keeps a long notice within the inbox's 1,000 characters (security review L2)", () => {
    const days = Array.from({ length: 14 }, (_, i) => ({
      workDate: `2026-11-${String(21 + i).padStart(2, "0")}`,
      workedMinutes: 725,
      otMinutes: 185,
    }));
    const reason = "Gate book shows the guard stayed on to hand over. "
      .repeat(10)
      .slice(0, 499)
      .concat(".");
    expect(reason).toHaveLength(500);
    const notice = bulkAdjustedNotice(days, reason);
    expect(notice.body.length).toBeLessThanOrEqual(1000);
    expect(inboxMessageSchema.safeParse(notice).success).toBe(true);
    expect(notice.title).toBe("Your hours on 14 days were corrected");
    // The reason is cut, the days listed while they fit and the rest counted.
    expect(notice.body).toContain("Reason: Gate book shows");
    expect(notice.body).toContain("\u2026");
    const listed = notice.body.split("\n").filter((l) => l.endsWith("overtime"));
    const more = /and (\d+) more days/.exec(notice.body);
    expect(more).not.toBeNull();
    expect(listed.length).toBeGreaterThan(0);
    expect(Number(more![1]) + listed.length).toBe(14);
  });

  it("names disputed and needs-review days as corrected but not approved", () => {
    expect(adjustApproveCode("disputed")).toBe("disputed");
    expect(adjustApproveCode("needs_review")).toBe("needs_review");
    expect(ADJUST_APPROVE_TEXT.disputed).toMatch(/^Corrected, not approved: the worker disputes/);
    expect(ADJUST_APPROVE_TEXT.needs_review).toMatch(/^Corrected, not approved/);
    expect(adjustSkipCode("unchanged")).toBe("unchanged");
  });
});

describe("the bulk preview's digest", () => {
  beforeAll(() => {
    // A throwaway 32-byte key: the digest is keyed with a subkey of the personal data key.
    process.env.PII_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");
  });

  const adjustment = {
    mode: "times" as const,
    clockIn: "07:00",
    clockOut: "19:00",
    minutes: null,
    otMinutes: null,
    reason: "Gate book",
    approve: false,
  };

  it("signs what the adjustment is: another reason, time or approval is refused", () => {
    const scope = adjustScope(USER, ORG, adjustment);
    const preview = previewedSet(scope, [A, B], [A]);
    const visible = idSet([A, B]);
    expect(confirmPlan(scope, [A, B], visible, preview.act, preview.digest)).toEqual({
      ids: [A, B],
      act: [A],
      rest: [B],
    });
    for (const changed of [
      { ...adjustment, reason: "Something else" },
      { ...adjustment, clockOut: "20:00" },
      { ...adjustment, approve: true },
    ]) {
      expect(() =>
        confirmPlan(adjustScope(USER, ORG, changed), [A, B], visible, preview.act, preview.digest),
      ).toThrow(ListChanged);
    }
  });
});

describe("timesheet filters", () => {
  const person = (id: string, over: Partial<ScopedPerson> = {}): ScopedPerson => ({
    id,
    name: "Ada Obi",
    firstName: "Ada",
    lastName: "Obi",
    staffId: "MLR-0001",
    departmentId: null,
    departmentName: null,
    departmentPath: [],
    siteIds: [],
    siteNames: [],
    lineManager: "",
    lineManagerName: null,
    jobTitle: "Guard",
    category: null,
    appRole: null,
    payType: null,
    status: "active",
    invited: false,
    employmentType: "permanent",
    startDate: "2025-01-06",
    endDate: null,
    ...over,
  });
  const filters = (over: Partial<PeopleFilters>): PeopleFilters => ({
    ...EMPTY_FILTERS,
    status: TIMESHEET_DEFAULT_STATUS,
    ...over,
  });
  const days = [{ workerId: A }, { workerId: B }, { workerId: LINE }];
  const people = [
    person(A),
    person(B, { jobTitle: "Cleaner", status: "ended", staffId: "MLR-0002" }),
  ];

  it("shows every day, even one whose worker isn't a readable person, with no filter on", () => {
    expect(filterDaysByPeople(days, people, filters({}))).toEqual(days);
  });

  it("keeps the days of everyone under the department chosen (slice 12.6)", () => {
    const top = { id: LINE, name: "Operations" };
    const team = [
      person(A, { departmentId: B, departmentPath: [top, { id: B, name: "Warehouse" }] }),
      person(B, { departmentId: LINE, departmentPath: [top] }),
    ];
    const narrowed = (dept: string) =>
      filterDaysByPeople(days, team, filters({ dept })).map((d) => d.workerId);
    expect(narrowed(LINE)).toEqual([A, B]);
    expect(narrowed(B)).toEqual([A]);
  });

  it("narrows by any filter, and by status only when asked", () => {
    expect(filterDaysByPeople(days, people, filters({ title: "cleaner" }))).toEqual([
      { workerId: B },
    ]);
    expect(filterDaysByPeople(days, people, filters({ q: "MLR-0001" }))).toEqual([{ workerId: A }]);
    expect(filterDaysByPeople(days, people, filters({ status: "ended" }))).toEqual([
      { workerId: B },
    ]);
  });
});

describe("bulk adjust in chunks (Claude default under the owner's delegation, 5 Dec 2026)", () => {
  const ids = Array.from(
    { length: 250 },
    (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
  );
  /** A fake database: adjusts even-numbered days, skips odd ones as unchanged. */
  const answer = (chunk: string[]) => ({
    run: {
      dryRun: false,
      done: chunk
        .filter((_, i) => i % 2 === 0)
        .map((lineId) => ({
          lineId,
          workerName: "Ada Obi",
          workDate: "2026-11-21",
          before: { workedMinutes: 0, otMinutes: 0 },
          after: { workedMinutes: 720, otMinutes: 0, exceptions: [] },
          approved: false,
          approveCode: null,
          runInReview: false,
        })),
      skipped: chunk
        .filter((_, i) => i % 2 === 1)
        .map((lineId) => ({
          lineId,
          code: "unchanged" as const,
          workerName: "Ada Obi",
          workDate: "2026-11-21",
        })),
    },
    workers: new Map(chunk.map((lineId) => [lineId, `worker-of-${lineId}`])),
  });

  it("sends at most 100 days a call, in order, and joins the answers", async () => {
    const calls: string[][] = [];
    const joined = await adjustInChunks(ids, false, async (chunk) => {
      calls.push(chunk);
      return answer(chunk);
    });
    expect(ADJUST_CHUNK).toBe(100);
    expect(calls.map((c) => c.length)).toEqual([100, 100, 50]);
    expect(calls.flat()).toEqual(ids);
    expect(joined.failure).toBeNull();
    expect(joined.notDone).toEqual([]);
    expect(joined.run.done).toHaveLength(125);
    expect(joined.run.skipped).toHaveLength(125);
    expect([...joined.run.done, ...joined.run.skipped].map((d) => d.lineId).sort()).toEqual(
      [...ids].sort(),
    );
    expect(joined.workers.size).toBe(250);
    expect(joined.run.done.map((d) => d.lineId)).toEqual(ids.filter((_, i) => i % 2 === 0));
  });

  it("stops at a failed chunk: earlier days kept, the rest not done", async () => {
    const boom = new Error("statement timeout");
    let call = 0;
    const joined = await adjustInChunks(ids, false, async (chunk) => {
      call += 1;
      if (call === 2) throw boom;
      return answer(chunk);
    });
    expect(call).toBe(2);
    expect(joined.failure).toBe(boom);
    expect(joined.notDone).toEqual(ids.slice(100));
    expect(joined.run.done.map((d) => d.lineId)).toEqual(
      ids.slice(0, 100).filter((_, i) => i % 2 === 0),
    );
    expect(joined.workers.size).toBe(100);
  });

  it("asks nothing for no days", async () => {
    let called = false;
    const joined = await adjustInChunks([], true, async (chunk) => {
      called = true;
      return answer(chunk);
    });
    expect(called).toBe(false);
    expect(joined.run).toEqual({ dryRun: true, done: [], skipped: [] });
  });
});
