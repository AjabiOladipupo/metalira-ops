import { buildDigest } from "@/lib/daily-digest";
import { addDays } from "@/lib/dates";
import { ALL_CLEAR, daysToGo, isAllClear, type TodayList } from "@/lib/home/today";
import { lastSafeBankDayText } from "@/lib/payroll/bank-cutoff";
import { formatShiftHours, formatShortDay } from "@/lib/roster";

/**
 * Lira's morning brief (slice ML.1, docs/PHASE_14.md "What ML.1 built"): the switch, and the brief's
 * own words. Pure, no I/O. No AI model writes any of it: fixed sentences over facts the app already
 * counts under the person's own access (src/server/brief/). A fact left out isn't theirs to see;
 * `null` is a read that failed, which is said and never counted as nothing. Never pay, a bank or
 * personal number, a phone number, an address or a reason for leave.
 */

export const BRIEF_MODES = ["off", "managers", "everyone"] as const;
export type BriefMode = (typeof BRIEF_MODES)[number];

export function isBriefMode(value: unknown): value is BriefMode {
  return typeof value === "string" && (BRIEF_MODES as readonly string[]).includes(value);
}

export const BRIEF_MODE_LABELS: Record<BriefMode, string> = {
  off: "Off",
  managers: "Managers only",
  everyone: "Everyone",
};

export const BRIEF_MODE_HINTS: Record<BriefMode, string> = {
  off: "Nobody gets a morning brief.",
  managers: "What needs them today, who is away, gaps on the rota and dates close by.",
  everyone:
    "Managers, and people on the phone app: their shift, days waiting for approval, leave decided, tasks and pay day.",
};

/** Every half hour from 05:00 to 11:00, as the database allows. */
export const BRIEF_TIMES: readonly string[] = Array.from({ length: 13 }, (_, i) => {
  const minutes = 5 * 60 + i * 30;
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${minutes % 60 === 0 ? "00" : "30"}`;
});
export const DEFAULT_BRIEF_TIME = "07:00";

/** One person's brief today, as the database answers (`morning_brief_state`). */
export type BriefState =
  | { state: "off" | "paused" | "held" }
  | {
      state: "on";
      manager: boolean;
      today: string;
      /** When the company's brief is ready, "07:00". */
      time: string;
      timeZone: string;
      /** Today is one of their working days. */
      working: boolean;
      ready: boolean;
      /** Before noon there now: a night worker may open it in the evening. */
      morning: boolean;
      stopped: boolean;
      /** They opened or dismissed today's. */
      seen: boolean;
      /** When their last brief before today's was ready. */
      since: string;
      /** The next day one comes, today included while it is early. */
      nextOn: string | null;
      /** Their next working day after today. */
      nextDay: string | null;
    };
export type BriefOn = Extract<BriefState, { state: "on" }>;

export interface BriefLine {
  key: string;
  title: string;
  text: string;
  href: string;
}

export interface Brief {
  headline: string;
  lines: BriefLine[];
  /** Things on Home that didn't fit, or 0. */
  more: number;
  /** What couldn't be read just now, in one sentence. */
  unchecked: string | null;
}

/** What a switch says when it was pressed. */
export type BriefActionResult = { ok: true } | { ok: false; message: string };

/** A brief stays short: about this many lines. */
export const BRIEF_LINES = 6;
/** How near pay day, or the last safe day for bank details, is before a brief says so. */
export const BRIEF_DATE_DAYS = 3;
/** How far ahead "Next shift" looks. */
export const BRIEF_SHIFT_DAYS = 14;

const n = (count: number) => count.toLocaleString("en-NG");
const plural = (count: number, one: string, many = `${one}s`) =>
  `${n(count)} ${count === 1 ? one : many}`;

export function greeting(name: string | null | undefined, morning = true): string {
  const first = name?.trim().split(/\s+/)[0];
  const hello = morning ? "Good morning" : "Hello";
  return first ? `${hello}, ${first}.` : `${hello}.`;
}

/** "Ada Obi, Musa Bello and 3 more". */
export function someNames(names: readonly string[], shown = 2): string {
  const rest = names.length - shown;
  if (rest <= 0) return names.length === 2 ? names.join(" and ") : (names[0] ?? "");
  if (rest === 1 && shown > 0) return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return `${names.slice(0, shown).join(", ")} and ${n(rest)} more`;
}

function couldntRead(titles: readonly string[], everything = false): string | null {
  if (everything) return "Couldn't check what needs you just now.";
  if (titles.length === 0) return null;
  return `Couldn't check ${titles.map((t) => t.toLowerCase()).join(", ")} just now.`;
}

/** A shift as a brief needs it. */
export interface BriefShift {
  date: string;
  startsAt: string;
  endsAt: string;
  siteName: string;
}

export interface ShiftFacts {
  shifts: readonly BriefShift[];
  timeZone: string;
}

const where = (s: BriefShift, timeZone: string) =>
  `${formatShiftHours(s.startsAt, s.endsAt, timeZone)} at ${s.siteName}`;

/**
 * Today's shift and the next one, by the day each starts: a shift that ends this morning is
 * yesterday's and isn't said. With tomorrow free, the next one says its day.
 */
export function shiftLines(facts: ShiftFacts, today: string, href: string): BriefLine[] {
  const { timeZone } = facts;
  const ordered = [...facts.shifts].sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  const mine = ordered.filter((s) => s.date === today);
  const next = ordered.find((s) => s.date > today);
  const lines: BriefLine[] = [];
  if (mine[0]) {
    const others = mine.length - 1;
    lines.push({
      key: "shift_today",
      title: "Your shift today",
      text: `${where(mine[0], timeZone)}${others > 0 ? `, and ${plural(others, "more shift", "more shifts")}` : ""}.`,
      href,
    });
  }
  if (next) {
    const tomorrow = next.date === addDays(today, 1);
    const also = ordered.filter((s) => s.date === next.date).length - 1;
    lines.push({
      key: "shift_next",
      title: tomorrow ? "Tomorrow" : "Your next shift",
      text: `${tomorrow ? "" : `${formatShortDay(next.date)}, `}${where(next, timeZone)}${
        also > 0 ? `, and ${plural(also, "more shift", "more shifts")}` : ""
      }.`,
      href,
    });
  }
  return lines;
}

// ---------------------------------------------------------------------------
// Managers
// ---------------------------------------------------------------------------

export interface ManagerFacts {
  today: string;
  /** Home's own list: the same rows and the same sentences. */
  needs: TodayList;
  /** The manager's own shifts, when their login is linked to their employee record. */
  shifts?: ShiftFacts | null;
  attendance?: { late: number; noShow: number } | null;
  /** People on approved leave today, by name; never why. */
  away?: { names: string[]; href: string } | null;
  /** Places on the rota nobody fills yet, from today to `to`. */
  gaps?: { open: number; to: string } | null;
  bankDay?: { payDate: string; last: string } | null;
  certificates?: { expiring: number; expired: number } | null;
}

const MANAGER_TITLES = {
  shifts: "Your shifts",
  attendance: "Attendance",
  away: "Leave today",
  gaps: "Rota",
  bankDay: "Bank details",
  certificates: "Certificates to renew",
} as const;

export function managerBrief(f: ManagerFacts): Brief {
  const failed = (Object.keys(MANAGER_TITLES) as (keyof typeof MANAGER_TITLES)[])
    .filter((key) => f[key] === null)
    .map((key) => MANAGER_TITLES[key]);

  const rest: BriefLine[] = [];
  const add = (key: keyof typeof MANAGER_TITLES, text: string, href: string) =>
    rest.push({ key, title: MANAGER_TITLES[key], text, href });

  if (f.attendance && f.attendance.late + f.attendance.noShow > 0) {
    const { late, noShow } = f.attendance;
    const parts = [
      noShow > 0 ? plural(noShow, "no-show") : null,
      late > 0 ? `${n(late)} late` : null,
    ].filter((p) => p !== null);
    add("attendance", `${parts.join(" and ")} right now.`, "/app/attendance");
  }
  if (f.gaps && f.gaps.open > 0) {
    const until =
      f.gaps.to <= addDays(f.today, 1)
        ? "today and tomorrow"
        : `from today to ${formatShortDay(f.gaps.to)}`;
    add("gaps", `${plural(f.gaps.open, "open shift")} ${until}.`, "/app/roster");
  }
  if (f.away && f.away.names.length > 0) {
    add(
      "away",
      `${plural(f.away.names.length, "person", "people")} on leave today: ${someNames(f.away.names)}.`,
      f.away.href,
    );
  }
  if (f.bankDay && f.bankDay.last >= f.today) {
    if (f.bankDay.last <= addDays(f.today, BRIEF_DATE_DAYS)) {
      add(
        "bankDay",
        lastSafeBankDayText(f.today, f.bankDay.payDate, f.bankDay.last),
        "/app/people/approvals",
      );
    }
  }
  if (f.certificates) {
    // The morning email's own row, so the two never use different words.
    const row = buildDigest({ home: {}, certExpiring: f.certificates }).rows[0];
    if (row) add("certificates", `${row.sentence.split(". ")[0]}.`, row.action.href);
  }

  const own = f.shifts ? shiftLines(f.shifts, f.today, "/app/my-time").slice(0, 1) : [];
  const room = Math.max(2, BRIEF_LINES - rest.length - own.length);
  const needs = f.needs.rows.slice(0, room);
  const total = f.needs.rows.length;
  const lines = [
    ...own,
    ...needs.map((r) => ({
      key: `need_${r.key}`,
      title: r.title,
      text: r.sentence,
      href: r.action.href,
    })),
    ...rest,
  ];
  return {
    headline:
      total > 0
        ? `${plural(total, "thing needs", "things need")} you today.`
        : !isAllClear(f.needs) || failed.length > 0
          ? "Here is what I could check."
          : lines.length > 0
            ? "Here is your day."
            : ALL_CLEAR,
    lines,
    more: total - needs.length,
    unchecked: couldntRead(
      [...f.needs.unavailable.map((u) => u.title), ...failed],
      f.needs.failed === true,
    ),
  };
}

// ---------------------------------------------------------------------------
// People on the phone app
// ---------------------------------------------------------------------------

export interface WorkerFacts {
  today: string;
  /** Left out for someone who doesn't clock in, and with the company's Shifts off. */
  shifts?: ShiftFacts | null;
  days?: { waiting: number; rejected: number } | null;
  /** Their own requests decided since their last brief. */
  leave?: { startDate: string; endDate: string; approved: boolean }[] | null;
  /** A crew supervisor's days and leave to decide. */
  crew?: number | null;
  tasks?: { overdue: number; dueToday: number } | null;
  payDay?: string | null | "failed";
  unread?: number | null;
}

const WORKER_TITLES = {
  shifts: "Your shifts",
  days: "My hours",
  leave: "Leave",
  crew: "Approvals",
  tasks: "My tasks",
  unread: "Notices",
} as const;

const span = (from: string, to: string) =>
  from === to
    ? `on ${formatShortDay(from)}`
    : `from ${formatShortDay(from)} to ${formatShortDay(to)}`;

export function workerBrief(f: WorkerFacts): Brief {
  const failed: string[] = (Object.keys(WORKER_TITLES) as (keyof typeof WORKER_TITLES)[])
    .filter((key) => f[key] === null)
    .map((key) => WORKER_TITLES[key]);
  if (f.payDay === "failed") failed.push("Pay day");

  const lines: BriefLine[] = f.shifts ? shiftLines(f.shifts, f.today, "/m/shifts") : [];
  const add = (key: keyof typeof WORKER_TITLES, text: string, href: string) =>
    lines.push({ key, title: WORKER_TITLES[key], text, href });

  if (f.crew)
    add(
      "crew",
      `${plural(f.crew, "day or leave request", "days and leave requests")} for you to decide.`,
      "/m/team",
    );
  if (f.days && f.days.waiting + f.days.rejected > 0) {
    const { waiting, rejected } = f.days;
    const parts = [
      rejected > 0 ? `${plural(rejected, "day")} rejected` : null,
      waiting > 0 ? `${plural(waiting, "day")} waiting for approval` : null,
    ].filter((p) => p !== null);
    add("days", `${parts.join(", ")}.`, "/m/hours");
  }
  if (f.leave?.length === 1) {
    const [r] = f.leave;
    add(
      "leave",
      `Your leave ${span(r!.startDate, r!.endDate)} was ${r!.approved ? "approved" : "declined"}.`,
      "/m/leave",
    );
  } else if (f.leave && f.leave.length > 1) {
    const yes = f.leave.filter((r) => r.approved).length;
    const no = f.leave.length - yes;
    const parts = [yes > 0 ? `${n(yes)} approved` : null, no > 0 ? `${n(no)} declined` : null];
    add(
      "leave",
      `${n(f.leave.length)} leave requests decided: ${parts.filter(Boolean).join(", ")}.`,
      "/m/leave",
    );
  }
  if (f.tasks && f.tasks.overdue + f.tasks.dueToday > 0) {
    const { overdue, dueToday } = f.tasks;
    const parts = [
      overdue > 0 ? `${plural(overdue, "task")} past the deadline` : null,
      dueToday > 0 ? `${plural(dueToday, "task")} due today` : null,
    ].filter((p) => p !== null);
    add("tasks", `${parts.join(", ")}.`, "/m/tasks");
  }
  if (f.payDay && f.payDay !== "failed") {
    lines.push({
      key: "payDay",
      title: "Pay day",
      text: `Planned for ${formatShortDay(f.payDay)}, ${daysToGo(f.today, f.payDay)}.`,
      href: "/m/payslips",
    });
  }
  if (f.unread) add("unread", `${plural(f.unread, "unread notice")}.`, "/m/inbox");

  return {
    headline:
      lines.length > 0
        ? "Here is your day."
        : failed.length > 0
          ? "Here is what I could check."
          : "Nothing is waiting for you today.",
    lines: lines.slice(0, BRIEF_LINES + 1),
    more: 0,
    unchecked: couldntRead(failed),
  };
}

// ---------------------------------------------------------------------------
// Around the brief
// ---------------------------------------------------------------------------

/** What the page says when there is no brief to read now, or null when there is one. */
export function noBriefText(s: BriefOn): string | null {
  if (s.ready) return null;
  if (s.working) return `Today's brief is ready at ${s.time}.`;
  return s.nextOn
    ? `No brief today: it isn't one of your working days. The next one is ${formatShortDay(s.nextOn)} at ${s.time}.`
    : `No brief today: it isn't one of your working days. They come at ${s.time} on the days you work.`;
}

/** Under Lira's name at the top of the chat list. */
export function chatListText(s: BriefOn): string {
  if (s.stopped) return "Your morning brief is stopped";
  if (s.ready) return s.seen ? "This morning's brief" : "Your brief for today is ready";
  return s.nextOn
    ? `Next brief ${formatShortDay(s.nextOn)}, ${s.time}`
    : `Your brief comes at ${s.time}`;
}

/** Why nobody has one, for someone who opens the page anyway. */
export function briefOffText(state: Exclude<BriefState["state"], "on">): string {
  switch (state) {
    case "paused":
      return "The morning brief is paused by Metalira support.";
    case "held":
      return "The morning brief is paused while the company's account is on hold.";
    default:
      return "The morning brief is off. An owner turns it on in Settings, App and features.";
  }
}

/** Beside the switch (review L7). */
export const BRIEF_SWITCH_NOTE =
  "Stopping or starting it shows in your company's activity log. Reading it doesn't.";

/** Always under the brief: nobody should think an AI read their records to write it. */
export const BRIEF_NOTE =
  "Lira's brief is put together by the app from your company's records, with fixed sentences. No AI writes it, and nothing in it is sent to an AI service.";
