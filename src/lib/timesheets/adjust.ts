/**
 * "Adjust hours" in 24-hour times of day (slice TS.1). Pure and browser-safe, shared by the
 * single correction form, the bulk adjust and the unit tests.
 *
 * A time of day is typed as HH:MM (00:00 to 23:59) on the company's clock and applied on the
 * day's own work date. A clock-out earlier than the clock-in is on the next day (a night shift);
 * one equal to the clock-in is refused. The database checks again: a clock-out at or before the
 * clock-in is refused (MLTS5), whichever side is corrected. No money.
 */

import { addDays } from "@/lib/dates";

/** "07:00", "19:30", "00:05". Never "7:00 pm". */
export const TIME_OF_DAY = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Minutes after midnight for "HH:MM", or null when it isn't a 24-hour time. */
export function timeOfDayMinutes(value: string): number | null {
  if (!TIME_OF_DAY.test(value)) return null;
  const [h, m] = value.split(":").map(Number);
  return h! * 60 + m!;
}

/**
 * What a person typed, tidied into HH:MM where it is clear: "7" and "07" are 07:00, "730" is
 * 07:30, "1900" and "19.00" are 19:00. Anything else is returned as typed (trimmed), for the
 * form to refuse. Never reads AM or PM: a 24-hour clock only.
 */
export function normaliseTimeInput(value: string): string {
  const v = value.trim();
  let match = /^(\d{1,2})$/.exec(v);
  if (match) return `${match[1]!.padStart(2, "0")}:00`;
  match = /^(\d{1,2})[:.](\d{2})$/.exec(v);
  if (match) return `${match[1]!.padStart(2, "0")}:${match[2]}`;
  match = /^(\d{1,2})(\d{2})$/.exec(v);
  if (match) return `${match[1]!.padStart(2, "0")}:${match[2]}`;
  return v;
}

/** The zone's UTC offset in minutes at an instant ("Africa/Lagos" is +60). */
export function zoneOffsetMinutes(timeZone: string, at: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(at);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? "0");
  const wall = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    get("hour") % 24,
    get("minute"),
    get("second"),
  );
  return Math.round((wall - Math.floor(at.getTime() / 1000) * 1000) / 60_000);
}

function offsetText(minutes: number): string {
  const sign = minutes < 0 ? "-" : "+";
  const abs = Math.abs(minutes);
  return `${sign}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
}

/**
 * "2026-11-21" at "18:00" on the company's clock as an ISO timestamp with the zone's offset
 * ("2026-11-21T18:00:00+01:00"). An unknown zone falls back to Lagos, as the screens do.
 */
export function wallTimeToIso(date: string, time: string, timeZone: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || timeOfDayMinutes(time) === null) {
    throw new RangeError("Give a date and a 24-hour time");
  }
  const naive = Date.parse(`${date}T${time}:00Z`);
  const offset = (zone: string) => {
    // Twice, so a wall time near a daylight-saving change lands on the right side.
    const first = zoneOffsetMinutes(zone, new Date(naive));
    return zoneOffsetMinutes(zone, new Date(naive - first * 60_000));
  };
  let minutes: number;
  try {
    minutes = offset(timeZone);
  } catch {
    minutes = offset("Africa/Lagos");
  }
  return `${date}T${time}:00${offsetText(minutes)}`;
}

export interface ClockTimes {
  inAt: string;
  outAt: string;
  /** The clock-out falls on the day after the work date (a night shift). */
  outNextDay: boolean;
  /** Minutes from clock-in to clock-out. */
  spanMinutes: number;
}

/**
 * The clock-in and clock-out for one day, from two times of day: the clock-in on the work date,
 * the clock-out on the same date, or the next one when it is earlier than the clock-in. Null when
 * either isn't a 24-hour time or the two are equal.
 */
export function clockTimesFor(
  workDate: string,
  clockIn: string,
  clockOut: string,
  timeZone: string,
): ClockTimes | null {
  const inMin = timeOfDayMinutes(clockIn);
  const outMin = timeOfDayMinutes(clockOut);
  if (inMin === null || outMin === null || inMin === outMin) return null;
  const outNextDay = outMin < inMin;
  const inAt = wallTimeToIso(workDate, clockIn, timeZone);
  const outAt = wallTimeToIso(outNextDay ? addDays(workDate, 1) : workDate, clockOut, timeZone);
  return {
    inAt,
    outAt,
    outNextDay,
    spanMinutes: Math.round((Date.parse(outAt) - Date.parse(inAt)) / 60_000),
  };
}

/** A day is at most 24 hours: worked and overtime minutes together. */
export const DAY_MINUTES = 1440;

/** Hours and minutes as minutes, or null when either is out of range. */
export function hoursAndMinutes(hours: number, minutes: number): number | null {
  if (!Number.isInteger(hours) || !Number.isInteger(minutes)) return null;
  if (hours < 0 || hours > 24 || minutes < 0 || minutes > 59) return null;
  const total = hours * 60 + minutes;
  return total <= DAY_MINUTES ? total : null;
}

/** Why bulk adjust skipped a day (public.bulk_adjust_timesheet_lines' codes). */
export type AdjustSkipCode =
  | "not_found"
  | "own"
  | "not_yours"
  | "decided"
  | "posted"
  | "running"
  | "minutes_set"
  | "unchanged"
  | "out_of_range"
  | "out_before_in"
  | "too_long";

export const ADJUST_SKIP_TEXT: Record<AdjustSkipCode, string> = {
  not_found: "Not in your list any more",
  own: "Your own day",
  not_yours: "Doesn't report to you",
  decided: "Already decided: reopen it to adjust it",
  posted: "In a posted pay period",
  running: "Shift hasn't finished",
  minutes_set: "Its hours were set as minutes: set hours worked instead",
  unchanged: "Already has these hours",
  out_of_range: "Those times are too far from the shift, or in the future",
  out_before_in: "The clock-out would be before the clock-in",
  too_long: "Would make the day longer than 24 hours",
};

const SKIP_CODES = Object.keys(ADJUST_SKIP_TEXT) as AdjustSkipCode[];

export function adjustSkipCode(value: unknown): AdjustSkipCode {
  return SKIP_CODES.find((c) => c === value) ?? "not_found";
}

/** Why a corrected day wasn't approved with "Also approve these days". */
export type AdjustApproveCode =
  | "disputed"
  | "needs_review"
  | "own"
  | "not_yours"
  | "decided"
  | "running"
  | "changed"
  | "not_found"
  | "refused";

export const ADJUST_APPROVE_TEXT: Record<AdjustApproveCode, string> = {
  disputed: "Corrected, not approved: the worker disputes this day, open it to decide",
  needs_review: "Corrected, not approved: the day needs a look, open it to decide",
  own: "Corrected, not approved: your own day",
  not_yours: "Corrected, not approved: not yours to decide",
  decided: "Corrected, not approved: already decided",
  running: "Corrected, not approved: shift hasn't finished",
  changed: "Corrected, not approved: the day changed, check it again",
  not_found: "Corrected, not approved: the day no longer counts",
  refused: "Corrected, not approved: open the day to decide",
};

const APPROVE_CODES = Object.keys(ADJUST_APPROVE_TEXT) as AdjustApproveCode[];

export function adjustApproveCode(value: unknown): AdjustApproveCode | null {
  if (value === null || value === undefined) return null;
  return APPROVE_CODES.find((c) => c === value) ?? "refused";
}
