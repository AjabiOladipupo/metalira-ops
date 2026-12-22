/**
 * Slice 13.10: the attendance figures on /app/timesheets (docs/PHASE_13.md "Dashboards"). Pure and
 * browser-safe: one set of days, the ones the reader may see after the filters, feeds the sentence,
 * the cards, both charts and the table, so they always add up. Days only, never pay.
 *
 * A day here is a timesheet line: one shift, or one clock-in with no shift. A night shift is one
 * day, on the date it starts (`workDate`).
 *
 * - Present: clocked in or out, or hours were set for it. Late days are present days.
 * - Missed: a shift with the "No-show" flag. It is a flag to check, not a decision: approving or
 *   rejecting the day never changes it. Someone on approved leave, on a public holiday or who
 *   doesn't clock in (slice 12.9) that day is never missed; those are counted apart, by reason.
 * - Neither: a shift that has only just started, or one set to no hours by a correction.
 */

export type NotMissedReason = "leave" | "holiday" | "off";

export interface AttendanceDay {
  id: string;
  workerId: string;
  workDate: string;
  siteId: string | null;
  siteName: string | null;
  status: string;
  workedMinutes: number;
  otMinutes: number;
  exceptions: readonly string[];
  canDecide: boolean;
  inPunch: unknown;
  outPunch: unknown;
}

export interface Span {
  workerId: string;
  from: string;
  to: string;
}

/** Why a shift with no clock-in isn't missed. Leave wins over a holiday, a holiday over "off". */
export interface NotMissed {
  leave: readonly Span[];
  holidays: ReadonlySet<string>;
  off: readonly Span[];
}

export const NOTHING_KNOWN: NotMissed = { leave: [], holidays: new Set(), off: [] };

/** Flags that only a clock-in or clock-out can raise. */
const CLOCKED = ["late", "early_out", "overtime", "no_clock_out", "out_without_in"];

export function isPresent(day: AttendanceDay): boolean {
  return (
    day.inPunch !== null ||
    day.outPunch !== null ||
    day.workedMinutes > 0 ||
    day.otMinutes > 0 ||
    day.exceptions.some((e) => CLOCKED.includes(e))
  );
}

/** No clock-in for the shift, whatever the reason. */
export function hasNoClockIn(day: AttendanceDay): boolean {
  return !isPresent(day) && day.exceptions.includes("no_show");
}

export function isWaiting(day: Pick<AttendanceDay, "status">): boolean {
  return day.status === "pending" || day.status === "disputed";
}

const covers = (spans: readonly Span[], day: AttendanceDay) =>
  spans.some((s) => s.workerId === day.workerId && s.from <= day.workDate && day.workDate <= s.to);

export function notMissedReason(day: AttendanceDay, why: NotMissed): NotMissedReason | null {
  if (covers(why.leave, day)) return "leave";
  if (why.holidays.has(day.workDate)) return "holiday";
  return covers(why.off, day) ? "off" : null;
}

export interface AttendanceCounts {
  days: number;
  present: number;
  late: number;
  missed: number;
  waiting: number;
}

export interface SiteCounts extends AttendanceCounts {
  /** The site's id, or "none". */
  key: string;
}

export interface AttendanceFigures {
  total: AttendanceCounts;
  /** Every date from the first to the last asked for, days with nobody on included. */
  byDay: (AttendanceCounts & { date: string })[];
  /** Most missed first, then most days. */
  bySite: SiteCounts[];
  /** Shifts with no clock-in that aren't missed. */
  notMissed: Record<NotMissedReason, number>;
}

export const NO_SITE = "none";

const zero = (): AttendanceCounts => ({ days: 0, present: 0, late: 0, missed: 0, waiting: 0 });

/** Every date from `from` to `to`; none when `to` is earlier. */
export function datesBetween(from: string, to: string): string[] {
  const out: string[] = [];
  const at = new Date(`${from}T00:00:00Z`);
  for (;;) {
    const iso = at.toISOString().slice(0, 10);
    if (iso > to) return out;
    out.push(iso);
    at.setUTCDate(at.getUTCDate() + 1);
  }
}

export function attendanceFigures(
  days: readonly AttendanceDay[],
  options: {
    from: string;
    /** The last date to draw; never later than today. */
    to: string;
    why: NotMissed;
    /** Count only the days the reader decides as waiting (roles that decide). */
    mineOnly: boolean;
  },
): AttendanceFigures {
  const total = zero();
  const byDate = new Map(datesBetween(options.from, options.to).map((date) => [date, zero()]));
  const bySite = new Map<string, AttendanceCounts>();
  const notMissed: AttendanceFigures["notMissed"] = { leave: 0, holiday: 0, off: 0 };
  for (const day of days) {
    const key = day.siteId ?? NO_SITE;
    const site = bySite.get(key) ?? zero();
    bySite.set(key, site);
    const present = isPresent(day);
    const late = day.exceptions.includes("late");
    let missed = hasNoClockIn(day);
    if (missed) {
      const reason = notMissedReason(day, options.why);
      if (reason) {
        notMissed[reason] += 1;
        missed = false;
      }
    }
    const waiting = isWaiting(day) && (!options.mineOnly || day.canDecide);
    for (const counts of [total, byDate.get(day.workDate), site]) {
      if (!counts) continue;
      counts.days += 1;
      if (present) counts.present += 1;
      if (late) counts.late += 1;
      if (missed) counts.missed += 1;
      if (waiting) counts.waiting += 1;
    }
  }
  return {
    total,
    byDay: [...byDate].map(([date, counts]) => ({ date, ...counts })),
    bySite: [...bySite]
      .map(([key, counts]) => ({ key, ...counts }))
      .sort((a, b) => b.missed - a.missed || b.days - a.days || (a.key < b.key ? -1 : 1)),
    notMissed,
  };
}

const plural = (n: number, one: string, many: string) =>
  `${n.toLocaleString("en-NG")} ${n === 1 ? one : many}`;

/** "42 days worked, 3 of them started late, and 2 shifts missed". */
export function attendanceSentence(c: AttendanceCounts): string {
  const worked = `${plural(c.present, "day", "days")} worked`;
  const late =
    c.late === 0
      ? c.present > 0
        ? "none started late"
        : null
      : c.present === 1
        ? "started late"
        : `${c.late.toLocaleString("en-NG")} of them started late`;
  const missed =
    c.missed === 0 ? "no shifts missed" : `${plural(c.missed, "shift", "shifts")} missed`;
  return late ? `${worked}, ${late}, and ${missed}` : `${worked} and ${missed}`;
}

/** "Not counted as missed: 2 shifts on a public holiday and 1 on approved leave." */
export function notMissedText(n: AttendanceFigures["notMissed"]): string | null {
  const parts = [
    n.leave > 0 ? `${n.leave} for people on approved leave` : null,
    n.holiday > 0 ? `${n.holiday} on a public holiday` : null,
    n.off > 0 ? `${n.off} for people who don't clock in` : null,
  ].filter((p): p is string => p !== null);
  if (parts.length === 0) return null;
  const list =
    parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
  return `Shifts with no clock-in that aren't counted as missed: ${list}.`;
}

/** Quick date ranges inside a pay period, newest first. */
export function quickRanges(
  period: { start: string; end: string },
  today: string,
): { id: string; label: string; from: string; to: string }[] {
  const back = (n: number) => {
    const d = new Date(`${today}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - n);
    return d.toISOString().slice(0, 10);
  };
  return [
    { id: "today", label: "Today", from: today, to: today },
    { id: "yesterday", label: "Yesterday", from: back(1), to: back(1) },
    { id: "week", label: "Last 7 days", from: back(6), to: today },
  ].filter((r) => r.from >= period.start && r.to <= period.end);
}
