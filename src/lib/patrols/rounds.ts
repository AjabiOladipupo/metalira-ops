/**
 * Patrol rounds (slice L2.11, docs/LIRA.md "L2.11 Patrol rounds and missed patrols"). Pure, so the
 * scoring is unit tested; src/server/workforce/patrol-rounds-data.ts reads the rows.
 *
 * A site's `patrol_schedules` version says which nights it expects rounds (by the weekday a
 * window STARTS on), the window (22:00 to 06:00 crosses midnight; equal start and end is 24
 * hours), a round every N minutes and the grace minutes a scan may be early or late. A night is
 * the date its window starts on, in the company's time zone (Africa/Lagos).
 *
 * Each round is a slot of the window: [start, start + every), the last one cut at the window's
 * end. A scan counts for a round when it is of one of the round's checkpoints and falls between
 * `grace` minutes before the slot starts and `grace` minutes after it ends. Rounds take scans in
 * order, earliest first, and each scan counts once, so a scan in the overlap of two rounds goes
 * to the earlier round if it still needs it.
 *
 * - **done**: every checkpoint of the round scanned; **part done**: some; **missed**: none.
 * - A round is judged only once its slot and grace have passed: before that it is **open**
 *   (started) or **upcoming**, never missed.
 * - Scans marked "to check" (phone time, sent late, away from the site: `scanNeedsReview`) count
 *   as done, and the round is **flagged** so a person looks.
 * - The checkpoints of a round: the version's list, or every active checkpoint, that existed when
 *   the round started and weren't retired by then. A round with none is not scored.
 */

import { addDays, formatDate } from "../dates";
import { formatDays, isoWeekday } from "../headcount";
import { dayBoundsIn, scanNeedsReview } from "../patrols";

export interface PatrolScheduleVersion {
  id: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  /** ISO weekdays of the nights a window starts on, 1 = Monday. */
  daysOfWeek: readonly number[];
  /** "22:00" (seconds are ignored). */
  startTime: string;
  endTime: string;
  everyMinutes: number;
  graceMinutes: number;
  /** Null: every active checkpoint of the site. */
  checkpointIds: readonly string[] | null;
}

export interface RoundCheckpoint {
  id: string;
  name: string;
  sortOrder: number;
  createdAt: string;
  retiredAt: string | null;
}

export interface RoundScan {
  id: string;
  checkpointId: string;
  recordedAt: string;
  flags: readonly string[];
}

export type RoundStatus = "done" | "part" | "missed" | "open" | "upcoming";

export interface PatrolRound {
  /** 1 for the night's first round. */
  index: number;
  startsAt: string;
  endsAt: string;
  /** The slot's end plus grace: a round is judged after this. */
  dueBy: string;
  status: RoundStatus;
  /** The round's checkpoints in round order. */
  expected: { id: string; name: string }[];
  /** Those with a scan that counted, in round order. */
  scanned: { id: string; name: string }[];
  /** Those with no scan that counted, in round order. */
  missing: { id: string; name: string }[];
  /** A scan that counted needs a look (phone time, sent late, away from the site). */
  flagged: boolean;
  /** The scans that counted. */
  scanIds: string[];
}

export interface PatrolNight {
  night: string;
  scheduleId: string;
  rounds: PatrolRound[];
  counts: RoundCounts;
}

export interface RoundCounts {
  done: number;
  part: number;
  missed: number;
  open: number;
  upcoming: number;
  /** Judged rounds (done or part done) with a scan to check. */
  flagged: number;
}

const MINUTE = 60_000;

function clockMinutes(time: string): number {
  const match = /^(\d{1,2}):(\d{2})/.exec(time);
  if (!match) throw new RangeError(`Not a time: ${time}`);
  return Number(match[1]) * 60 + Number(match[2]);
}

/** "22:00". */
export function hhmm(time: string): string {
  const minutes = clockMinutes(time);
  return `${String(Math.trunc(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

/** The window's length in minutes: an end at or before the start is the next day. */
export function windowMinutes(
  version: Pick<PatrolScheduleVersion, "startTime" | "endTime">,
): number {
  const start = clockMinutes(version.startTime);
  const end = clockMinutes(version.endTime);
  return end > start ? end - start : 1440 - (start - end);
}

/** How many rounds a night has. */
export function roundsPerNight(
  version: Pick<PatrolScheduleVersion, "startTime" | "endTime" | "everyMinutes">,
): number {
  return Math.ceil(windowMinutes(version) / version.everyMinutes);
}

/** The version in force on `night`, if that night is one of its days. */
export function versionForNight(
  versions: readonly PatrolScheduleVersion[],
  night: string,
): PatrolScheduleVersion | null {
  const weekday = isoWeekday(night);
  for (const v of versions) {
    if (v.effectiveFrom > night) continue;
    if (v.effectiveTo !== null && v.effectiveTo < night) continue;
    return v.daysOfWeek.includes(weekday) ? v : null;
  }
  return null;
}

/** The night's round slots as instants, in the company's time zone. */
export function roundSlots(
  version: PatrolScheduleVersion,
  night: string,
  timeZone: string,
): { startsAt: number; endsAt: number }[] {
  const dayStart = dayBoundsIn(night, timeZone).start.getTime();
  const windowStart = dayStart + clockMinutes(version.startTime) * MINUTE;
  const windowEnd = windowStart + windowMinutes(version) * MINUTE;
  const slots: { startsAt: number; endsAt: number }[] = [];
  for (let at = windowStart; at < windowEnd; at += version.everyMinutes * MINUTE) {
    slots.push({ startsAt: at, endsAt: Math.min(at + version.everyMinutes * MINUTE, windowEnd) });
  }
  return slots;
}

/** The instants a night's scans can fall between (grace either side). */
export function nightScanBounds(
  version: PatrolScheduleVersion,
  night: string,
  timeZone: string,
): { from: Date; to: Date } {
  const slots = roundSlots(version, night, timeZone);
  const grace = version.graceMinutes * MINUTE;
  return {
    from: new Date(slots[0]!.startsAt - grace),
    to: new Date(slots[slots.length - 1]!.endsAt + grace),
  };
}

function inRound(checkpoint: RoundCheckpoint, at: number): boolean {
  return (
    Date.parse(checkpoint.createdAt) <= at &&
    (checkpoint.retiredAt === null || Date.parse(checkpoint.retiredAt) > at)
  );
}

function ordered(checkpoints: readonly RoundCheckpoint[]): RoundCheckpoint[] {
  return [...checkpoints].sort(
    (a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
  );
}

export function emptyCounts(): RoundCounts {
  return { done: 0, part: 0, missed: 0, open: 0, upcoming: 0, flagged: 0 };
}

/** Adds one night's counts to a total. */
export function addCounts(total: RoundCounts, more: RoundCounts): RoundCounts {
  return {
    done: total.done + more.done,
    part: total.part + more.part,
    missed: total.missed + more.missed,
    open: total.open + more.open,
    upcoming: total.upcoming + more.upcoming,
    flagged: total.flagged + more.flagged,
  };
}

/** Scores one night's rounds against the site's scans. */
export function scoreNight(input: {
  version: PatrolScheduleVersion;
  night: string;
  checkpoints: readonly RoundCheckpoint[];
  scans: readonly RoundScan[];
  timeZone: string;
  now: Date;
}): PatrolNight {
  const { version, night, timeZone } = input;
  const now = input.now.getTime();
  const grace = version.graceMinutes * MINUTE;
  const listed = version.checkpointIds === null ? null : new Set(version.checkpointIds);
  const pool = ordered(input.checkpoints).filter((c) => listed === null || listed.has(c.id));
  const scans = [...input.scans].sort(
    (a, b) => Date.parse(a.recordedAt) - Date.parse(b.recordedAt) || a.id.localeCompare(b.id),
  );
  const used = new Set<string>();
  const rounds: PatrolRound[] = [];
  const counts = emptyCounts();

  for (const slot of roundSlots(version, night, timeZone)) {
    const expected = pool.filter((c) => inRound(c, slot.startsAt));
    if (expected.length === 0) continue;
    const from = slot.startsAt - grace;
    const to = slot.endsAt + grace;
    const scanned: { id: string; name: string }[] = [];
    const missing: { id: string; name: string }[] = [];
    const scanIds: string[] = [];
    let flagged = false;
    for (const checkpoint of expected) {
      const scan = scans.find(
        (s) =>
          !used.has(s.id) &&
          s.checkpointId === checkpoint.id &&
          Date.parse(s.recordedAt) >= from &&
          Date.parse(s.recordedAt) < to,
      );
      if (scan) {
        used.add(scan.id);
        scanIds.push(scan.id);
        scanned.push({ id: checkpoint.id, name: checkpoint.name });
        if (scanNeedsReview({ flags: [...scan.flags] })) flagged = true;
      } else {
        missing.push({ id: checkpoint.id, name: checkpoint.name });
      }
    }
    let status: RoundStatus;
    if (missing.length === 0) status = "done";
    else if (now < slot.startsAt) status = "upcoming";
    else if (now < to) status = "open";
    else status = scanned.length > 0 ? "part" : "missed";

    counts[status] += 1;
    if (flagged && (status === "done" || status === "part")) counts.flagged += 1;
    rounds.push({
      index: rounds.length + 1,
      startsAt: new Date(slot.startsAt).toISOString(),
      endsAt: new Date(slot.endsAt).toISOString(),
      dueBy: new Date(to).toISOString(),
      status,
      expected: expected.map((c) => ({ id: c.id, name: c.name })),
      scanned,
      missing,
      flagged,
      scanIds,
    });
  }
  return { night, scheduleId: version.id, rounds, counts };
}

/**
 * Every night from `from` to `to` (inclusive) with rounds, scored. `scans` may hold any of the
 * site's scans: each night takes those inside its own rounds.
 */
export function scorePatrolNights(input: {
  versions: readonly PatrolScheduleVersion[];
  checkpoints: readonly RoundCheckpoint[];
  scans: readonly RoundScan[];
  from: string;
  to: string;
  timeZone: string;
  now: Date;
}): PatrolNight[] {
  const nights: PatrolNight[] = [];
  for (let night = input.from; night <= input.to; night = addDays(night, 1)) {
    const version = versionForNight(input.versions, night);
    if (!version) continue;
    const scored = scoreNight({ ...input, version, night });
    if (scored.rounds.length > 0) nights.push(scored);
  }
  return nights;
}

/** The instants every night in the range may take scans from, for one read of the scans. */
export function scanRangeFor(
  versions: readonly PatrolScheduleVersion[],
  from: string,
  to: string,
  timeZone: string,
): { from: Date; to: Date } | null {
  let first: number | null = null;
  let last: number | null = null;
  for (let night = from; night <= to; night = addDays(night, 1)) {
    const version = versionForNight(versions, night);
    if (!version) continue;
    const bounds = nightScanBounds(version, night, timeZone);
    first = first === null ? bounds.from.getTime() : Math.min(first, bounds.from.getTime());
    last = last === null ? bounds.to.getTime() : Math.max(last, bounds.to.getTime());
  }
  return first === null || last === null ? null : { from: new Date(first), to: new Date(last) };
}

// ---------------------------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------------------------

export const ROUND_STATUS_LABEL: Readonly<Record<RoundStatus, string>> = {
  done: "Done",
  part: "Part done",
  missed: "Missed",
  open: "In progress",
  upcoming: "Not started",
};

/** "every 2 hours", "every 90 minutes". */
export function formatEvery(minutes: number): string {
  if (minutes % 60 === 0) {
    const hours = minutes / 60;
    return hours === 1 ? "every hour" : `every ${hours} hours`;
  }
  return `every ${minutes} minutes`;
}

/** "22:00 to 06:00", "24 hours from 06:00". */
export function formatWindow(
  version: Pick<PatrolScheduleVersion, "startTime" | "endTime">,
): string {
  if (windowMinutes(version) === 1440) return `24 hours from ${hhmm(version.startTime)}`;
  return `${hhmm(version.startTime)} to ${hhmm(version.endTime)}`;
}

/**
 * "Every 2 hours, 22:00 to 06:00, every day, all checkpoints (4 rounds a night)". `checkpoints`
 * is how many the version lists, when it lists some.
 */
export function formatRoundsRule(
  version: Pick<
    PatrolScheduleVersion,
    "startTime" | "endTime" | "everyMinutes" | "daysOfWeek" | "checkpointIds"
  >,
): string {
  const every = formatEvery(version.everyMinutes);
  const days = formatDays(version.daysOfWeek);
  const which =
    version.checkpointIds === null
      ? "all checkpoints"
      : `${version.checkpointIds.length} ${version.checkpointIds.length === 1 ? "checkpoint" : "checkpoints"}`;
  const rounds = roundsPerNight(version);
  return `${every[0]!.toUpperCase()}${every.slice(1)}, ${formatWindow(version)}, ${days === "Every day" ? "every day" : days}, ${which} (${rounds} ${rounds === 1 ? "round" : "rounds"} a night)`;
}

/** "From 5 Dec 2026", "5 Dec 2026 to 31 Dec 2026". */
export function formatVersionDates(
  version: Pick<PatrolScheduleVersion, "effectiveFrom" | "effectiveTo">,
): string {
  return version.effectiveTo === null
    ? `From ${formatDate(version.effectiveFrom)}`
    : `${formatDate(version.effectiveFrom)} to ${formatDate(version.effectiveTo)}`;
}

/** "3 of 4 rounds done · 1 missed · 1 to check". */
export function formatRoundCounts(counts: RoundCounts): string {
  const judged = counts.done + counts.part + counts.missed;
  const total = judged + counts.open + counts.upcoming;
  const parts = [`${counts.done} of ${total} ${total === 1 ? "round" : "rounds"} done`];
  if (counts.part > 0) parts.push(`${counts.part} part done`);
  if (counts.missed > 0) parts.push(`${counts.missed} missed`);
  if (counts.open + counts.upcoming > 0)
    parts.push(`${counts.open + counts.upcoming} still to come`);
  if (counts.flagged > 0) parts.push(`${counts.flagged} to check`);
  return parts.join(" · ");
}

// ---------------------------------------------------------------------------------------------
// Reading what a person typed (the screen's form and Lira's card share these)
// ---------------------------------------------------------------------------------------------

const DAY_NAMES: readonly (readonly string[])[] = [
  ["mon", "monday", "mondays"],
  ["tue", "tues", "tuesday", "tuesdays"],
  ["wed", "wednesday", "wednesdays"],
  ["thu", "thur", "thurs", "thursday", "thursdays"],
  ["fri", "friday", "fridays"],
  ["sat", "saturday", "saturdays"],
  ["sun", "sunday", "sundays"],
];

/**
 * Weekdays from words or numbers: "every day", "weekdays", "weekends", "Mon-Fri", "Mon, Wed, Fri",
 * "1,3,5". Null when a part isn't understood.
 */
export function parseDays(value: string): number[] | null {
  const text = value.trim().toLowerCase();
  if (!text) return null;
  if (
    ["every day", "everyday", "daily", "all", "all days", "every night", "nightly"].includes(text)
  ) {
    return [1, 2, 3, 4, 5, 6, 7];
  }
  if (["weekdays", "week days", "monday to friday"].includes(text)) return [1, 2, 3, 4, 5];
  if (["weekends", "weekend", "saturday and sunday"].includes(text)) return [6, 7];
  const dayOf = (word: string): number | null => {
    const w = word.trim();
    if (/^[1-7]$/.test(w)) return Number(w);
    const index = DAY_NAMES.findIndex((names) => names.includes(w));
    return index === -1 ? null : index + 1;
  };
  const out = new Set<number>();
  for (const part of text.split(/\s*(?:,|\band\b|&)\s*/)) {
    if (!part) continue;
    const range = /^(.+?)\s*(?:-|–|to)\s*(.+)$/.exec(part);
    if (range) {
      const a = dayOf(range[1]!);
      const b = dayOf(range[2]!);
      if (a === null || b === null) return null;
      for (let d = a; ; d = (d % 7) + 1) {
        out.add(d);
        if (d === b) break;
      }
      continue;
    }
    const d = dayOf(part);
    if (d === null) return null;
    out.add(d);
  }
  return out.size > 0 ? [...out].sort((a, b) => a - b) : null;
}

/** A clock time from "22:00", "2200", "10pm", "6 am", "6:30am". Null when not a time. */
export function parseClock(value: string): string | null {
  const text = value.trim().toLowerCase().replace(/\s+/g, "");
  const match = /^(\d{1,2})(?::|\.)?(\d{2})?(am|pm)?$/.exec(text);
  if (!match) return null;
  let hours = Number(match[1]);
  const minutes = match[2] === undefined ? 0 : Number(match[2]);
  const half = match[3];
  if (half) {
    if (hours < 1 || hours > 12) return null;
    if (half === "pm" && hours !== 12) hours += 12;
    if (half === "am" && hours === 12) hours = 0;
  }
  if (hours > 23 || minutes > 59) return null;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

/** Minutes from "120", "2 hours", "2h", "90 minutes", "1.5 hours", "1 hour 30 minutes". */
export function parseMinutes(value: string): number | null {
  const text = value.trim().toLowerCase();
  if (/^\d+$/.test(text)) return Number(text);
  const match =
    /^(?:(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hour|hours))?\s*(?:(\d+)\s*(?:m|min|mins|minute|minutes))?$/.exec(
      text,
    );
  if (!match || (match[1] === undefined && match[2] === undefined)) return null;
  const minutes = Number(match[1] ?? 0) * 60 + Number(match[2] ?? 0);
  return Number.isInteger(minutes) ? minutes : null;
}
