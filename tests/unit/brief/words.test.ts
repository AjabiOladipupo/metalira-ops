/** Slice ML.1: what Lira's morning brief says (src/lib/brief.ts). Fixed words, no model. */
import { describe, expect, it } from "vitest";

import {
  BRIEF_LINES,
  BRIEF_NOTE,
  BRIEF_TIMES,
  chatListText,
  greeting,
  managerBrief,
  noBriefText,
  shiftLines,
  someNames,
  workerBrief,
  type BriefOn,
  type ManagerFacts,
  type WorkerFacts,
} from "@/lib/brief";
import { buildDigest } from "@/lib/daily-digest";
import { ALL_CLEAR, buildToday, failedToday } from "@/lib/home/today";
import { bankCutoffText } from "@/lib/payroll/bank-cutoff";

const today = "2026-12-23"; // A Wednesday.
const zone = "Africa/Lagos";
const shift = (date: string, from: string, to: string, siteName = "Apapa Warehouse 1") => ({
  date,
  startsAt: `${date}T${from}:00+01:00`,
  endsAt: `${to < from ? `${date.slice(0, 8)}${String(Number(date.slice(8)) + 1).padStart(2, "0")}` : date}T${to}:00+01:00`,
  siteName,
});
const shifts = (...list: ReturnType<typeof shift>[]) => ({ timeZone: zone, shifts: list });

const nothing = buildToday({});
const manager = (more: Partial<ManagerFacts> = {}) =>
  managerBrief({ today, needs: nothing, ...more });
const worker = (more: Partial<WorkerFacts> = {}) => workerBrief({ today, ...more });
const texts = (b: { lines: { text: string }[] }) => b.lines.map((l) => l.text);

describe("a manager's", () => {
  it("says what Home and the morning email say, in the same words", () => {
    const facts = { leave: 2, timesheets: { days: 9, lastPeriodDays: 0, href: "/app/timesheets" } };
    const home = buildToday(facts);
    const brief = manager({ needs: home });
    expect(brief.headline).toBe("2 things need you today.");
    expect(texts(brief)).toEqual(home.rows.map((r) => r.sentence));
    expect(texts(brief)).toEqual(buildDigest({ home: facts }).rows.map((r) => r.sentence));
    const certExpiring = { expiring: 3, expired: 1 };
    const email = buildDigest({ home: {}, certExpiring }).rows[0]!;
    const line = manager({ certificates: certExpiring }).lines[0]!;
    expect(line).toMatchObject({ title: email.title, text: "1 expired, 3 expiring soon." });
    expect(email.sentence.startsWith(line.text)).toBe(true);
  });

  it("says when worked days have no agreed rate, from Home's own row (slice 13.7)", () => {
    const noRates = { days: 31, clients: 1, ageDays: 40, href: "/app/unbilled#no-rate" };
    const brief = manager({ needs: buildToday({ noRates }) });
    expect(brief.headline).toBe("1 thing needs you today.");
    expect(texts(brief)[0]).toMatch(/^31 days of work for 1 client can't be invoiced/);
  });

  it("is good news only when every one of Home's reads worked", () => {
    expect(manager()).toEqual({ headline: ALL_CLEAR, lines: [], more: 0, unchecked: null });
    const oneFailed = manager({ needs: buildToday({ leave: null }) });
    expect(oneFailed.headline).not.toContain("clear");
    expect(oneFailed.unchecked).toBe("Couldn't check leave just now.");
    const allFailed = manager({ needs: failedToday() });
    expect(allFailed.headline).not.toContain("clear");
    expect(allFailed.unchecked).toBe("Couldn't check what needs you just now.");
    // Good news is never said above a failed check, or above anything else worth knowing.
    expect(manager({ gaps: null }).headline).toBe("Here is what I could check.");
    expect(manager({ attendance: { late: 0, noShow: 1 } }).headline).toBe("Here is your day.");
    expect(manager({ gaps: null, away: null }).unchecked).toBe(
      "Couldn't check leave today, rota just now.",
    );
  });

  it("says who is away by name and never why, late people, gaps and dates close by", () => {
    const brief = manager({
      attendance: { late: 2, noShow: 1 },
      away: { names: ["Ada Obi", "Bola Ade", "Chidi Eze", "Dayo Ojo"], href: "/app/leave" },
      gaps: { open: 3, to: "2026-12-24" },
      bankDay: { payDate: "2026-12-30", last: "2026-12-26" },
    });
    expect(texts(brief)).toEqual([
      "1 no-show and 2 late right now.",
      "3 open shifts today and tomorrow.",
      "4 people on leave today: Ada Obi, Bola Ade and 2 more.",
      "Last safe day to approve bank details for the 30 Dec 2026 pay day: 26 Dec 2026.",
    ]);
    // The checklist's own sentence.
    expect(bankCutoffText(today, "2026-12-30", []).startsWith(texts(brief)[3]!)).toBe(true);
  });

  it("covers the days off that follow, and leaves a far date out", () => {
    expect(texts(manager({ gaps: { open: 1, to: "2026-12-28" } }))).toEqual([
      "1 open shift from today to Mon 28 Dec.",
    ]);
    expect(manager({ bankDay: { payDate: "2027-01-25", last: "2027-01-21" } }).lines).toEqual([]);
    expect(manager({ bankDay: { payDate: "2026-12-25", last: "2026-12-21" } }).lines).toEqual([]);
    expect(manager({ gaps: { open: 0, to: "2026-12-24" } }).lines).toEqual([]);
  });

  it("stays short, says how much more is on Home, and keeps the dates", () => {
    const needs = buildToday({
      payRuns: 1,
      bankChanges: 2,
      leave: 3,
      certificates: 4,
      workerInvites: 5,
      managerInvites: 6,
      overdueTasks: 7,
    });
    const brief = manager({
      needs,
      gaps: { open: 3, to: "2026-12-24" },
      away: { names: ["Ada Obi"], href: "/app/leave" },
    });
    expect(brief.lines).toHaveLength(BRIEF_LINES);
    expect(brief.more).toBe(3);
    expect(brief.headline).toBe("7 things need you today.");
    expect(texts(brief).slice(-2)).toEqual([
      "3 open shifts today and tomorrow.",
      "1 person on leave today: Ada Obi.",
    ]);
  });
});

describe("someone on the phone app", () => {
  it("their shift today and tomorrow's, by the day each starts", () => {
    const facts = shifts(
      shift("2026-12-24", "07:00", "19:00", "Lekki Mall"),
      shift(today, "18:00", "06:00"),
    );
    expect(shiftLines(facts, today, "/m/shifts")).toEqual([
      {
        key: "shift_today",
        title: "Your shift today",
        text: "18:00–06:00 at Apapa Warehouse 1.",
        href: "/m/shifts",
      },
      {
        key: "shift_next",
        title: "Tomorrow",
        text: "07:00–19:00 at Lekki Mall.",
        href: "/m/shifts",
      },
    ]);
  });

  it("never calls last night's shift today's, even when it ended this morning", () => {
    const lastNight = shift("2026-12-22", "18:00", "06:00");
    expect(shiftLines(shifts(lastNight), today, "/m/shifts")).toEqual([]);
    const lines = shiftLines(shifts(lastNight, shift(today, "18:00", "06:00")), today, "/m/shifts");
    expect(lines).toHaveLength(1);
  });

  it("says the next shift with its day when tomorrow is free", () => {
    const [, next] = shiftLines(
      shifts(shift(today, "07:00", "19:00"), shift("2026-12-27", "18:00", "06:00")),
      today,
      "/m/shifts",
    );
    expect(next).toMatchObject({
      title: "Your next shift",
      text: "Sun 27 Dec, 18:00–06:00 at Apapa Warehouse 1.",
    });
  });

  it("says the rest: days, leave, tasks, pay day and notices, each once", () => {
    const brief = worker({
      days: { waiting: 2, rejected: 1 },
      leave: [{ startDate: "2027-01-04", endDate: "2027-01-08", approved: true }],
      crew: 4,
      tasks: { overdue: 1, dueToday: 2 },
      payDay: "2026-12-25",
      unread: 3,
    });
    expect(texts(brief)).toEqual([
      "4 days and leave requests for you to decide.",
      "1 day rejected, 2 days waiting for approval.",
      "Your leave from Mon 4 Jan to Fri 8 Jan was approved.",
      "1 task past the deadline, 2 tasks due today.",
      "Planned for Fri 25 Dec, in 2 days.",
      "3 unread notices.",
    ]);
  });

  it("several requests decided, a refusal, and one day of leave", () => {
    const one = { startDate: "2027-01-04", endDate: "2027-01-04" };
    expect(texts(worker({ leave: [{ ...one, approved: false }] }))).toEqual([
      "Your leave on Mon 4 Jan was declined.",
    ]);
    expect(
      texts(
        worker({
          leave: [
            { ...one, approved: false },
            { ...one, approved: true },
          ],
        }),
      ),
    ).toEqual(["2 leave requests decided: 1 approved, 1 declined."]);
  });

  it("says so when a read failed, and never that nothing is waiting", () => {
    expect(worker({ days: { waiting: 0, rejected: 0 }, unread: 0, payDay: null })).toEqual({
      headline: "Nothing is waiting for you today.",
      lines: [],
      more: 0,
      unchecked: null,
    });
    const failed = worker({ days: null, payDay: "failed" });
    expect(failed.headline).toBe("Here is what I could check.");
    expect(failed.unchecked).toBe("Couldn't check my hours, pay day just now.");
  });
});

describe("around the brief", () => {
  const on: BriefOn = {
    state: "on",
    manager: false,
    today,
    time: "07:00",
    timeZone: "Africa/Lagos",
    working: true,
    ready: true,
    morning: true,
    stopped: false,
    seen: false,
    since: "2026-12-22T06:00:00Z",
    nextOn: "2026-12-24",
    nextDay: "2026-12-24",
  };

  it("says when the next one comes on a day off, or before its time", () => {
    expect(noBriefText(on)).toBeNull();
    expect(noBriefText({ ...on, ready: false })).toBe("Today's brief is ready at 07:00.");
    expect(noBriefText({ ...on, ready: false, working: false, nextOn: "2026-12-28" })).toBe(
      "No brief today: it isn't one of your working days. The next one is Mon 28 Dec at 07:00.",
    );
    expect(chatListText(on)).toBe("Your brief for today is ready");
    expect(chatListText({ ...on, seen: true })).toBe("This morning's brief");
    expect(chatListText({ ...on, ready: false })).toBe("Next brief Thu 24 Dec, 07:00");
    expect(chatListText({ ...on, stopped: true })).toBe("Your morning brief is stopped");
  });

  it("greets by first name, or by none", () => {
    expect(greeting("Ada Obi")).toBe("Good morning, Ada.");
    expect(greeting("Ada Obi", false)).toBe("Hello, Ada.");
    for (const none of [null, "", "  "]) expect(greeting(none)).toBe("Good morning.");
  });

  it("lists names in a readable way", () => {
    expect(someNames(["Ada"])).toBe("Ada");
    expect(someNames(["Ada", "Bola"])).toBe("Ada and Bola");
    expect(someNames(["Ada", "Bola", "Chidi"])).toBe("Ada, Bola and Chidi");
    expect(someNames(["Ada", "Bola", "Chidi", "Dayo"])).toBe("Ada, Bola and 2 more");
  });

  it("offers half hours from 05:00 to 11:00, and never claims that an AI wrote it", () => {
    expect([BRIEF_TIMES[0], BRIEF_TIMES[1], BRIEF_TIMES.at(-1), BRIEF_TIMES.length]).toEqual([
      "05:00",
      "05:30",
      "11:00",
      13,
    ]);
    expect(BRIEF_NOTE).toContain("No AI writes it");
  });
});
