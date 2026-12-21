import type { PayRuleEffectView } from "@/lib/payroll/rule-effect";

/**
 * What a different late grace period would do to days already worked (slice 11.12, Phase 11 R17).
 * Pure and isomorphic; no money here. The timesheet rule (private.timesheet_line_compute,
 * mirrored by `computeLine` in src/lib/timesheets/minutes.ts):
 *
 * - a clock-in more than the grace period after the shift starts is late: the day counts from
 *   the clock-in, so the minutes between the start and the clock-in are not worked;
 * - a clock-in within the grace period counts from the rostered start.
 *
 * Days already approved are never rebuilt when the setting changes (only waiting days are), so
 * this answers "what would last period have looked like with this setting". It works from what a
 * day stores: the clock-in minus the rostered start (the delay), the worked minutes it holds and
 * whether it carries the `late` flag. The no-show time is not here on purpose: a day with no
 * clock-in is a no-show whatever the time says once the day is over; the time only decides when
 * the live board starts showing it, so it never changes a past day or its pay.
 */

export interface AttendanceDay {
  /** The timesheet line's id (the payroll engine's day id). */
  id: string;
  workerId: string;
  status: string;
  /** The line carries the `late` flag as stored. */
  wasLate: boolean;
  /** Worked minutes as stored (after any correction). */
  workedMinutes: number;
  /**
   * Whole minutes from the rostered start to the clock-in (negative when early); null when the
   * day can't be judged: no clock-in, no shift, or its minutes were set by a correction.
   */
  delayMinutes: number | null;
}

export interface AttendanceDayEffect {
  id: string;
  workerId: string;
  status: string;
  lateNow: boolean;
  lateProposed: boolean;
  /** Worked minutes with today's grace period, and with the proposed one. */
  workedNow: number;
  workedProposed: number;
}

const clampDay = (n: number) => Math.min(Math.max(n, 0), 1440);

/**
 * One day under today's grace period and the proposed one. Null when the day can't be judged.
 *
 * Worked minutes: a day with a clock-out and pay minutes held `end - start`, with `start` the
 * clock-in when late and the rostered start otherwise, so the minutes with no lateness at all are
 * `stored + the delay it lost`. Each grace period then takes the delay off again when the
 * clock-in is beyond it. A day holding 0 minutes may have no clock-out at all, so its minutes
 * are left as stored (only its flag can change).
 */
export function dayUnderGrace(
  day: AttendanceDay,
  graceNowMinutes: number,
  graceProposedMinutes: number,
): AttendanceDayEffect | null {
  const delay = day.delayMinutes;
  if (delay === null) return null;
  const lost = (grace: number) => (delay > grace ? delay : 0);
  const storedLost = day.wasLate && delay > 0 ? delay : 0;
  const known = day.workedMinutes > 0;
  const base = day.workedMinutes + storedLost;
  return {
    id: day.id,
    workerId: day.workerId,
    status: day.status,
    lateNow: delay > graceNowMinutes,
    lateProposed: delay > graceProposedMinutes,
    workedNow: known ? clampDay(base - lost(graceNowMinutes)) : day.workedMinutes,
    workedProposed: known ? clampDay(base - lost(graceProposedMinutes)) : day.workedMinutes,
  };
}

export interface AttendanceEffect {
  /** Days that could be judged. */
  judged: number;
  /** Days that would stop counting as late, and days that would start to. */
  noLongerLate: number;
  newlyLate: number;
  /** People with at least one such day. */
  peopleWithFlagChange: number;
  /** Total worked minutes today and with the proposed grace period, over judged days. */
  workedNow: number;
  workedProposed: number;
  /** Worked minutes by day id, for the engine: only days whose minutes differ from stored. */
  nowMinutes: Map<string, number>;
  proposedMinutes: Map<string, number>;
}

/** Every day's effect and the totals the screen and the engine need. */
export function attendanceEffect(
  days: readonly AttendanceDay[],
  graceNowMinutes: number,
  graceProposedMinutes: number,
): AttendanceEffect {
  const out: AttendanceEffect = {
    judged: 0,
    noLongerLate: 0,
    newlyLate: 0,
    peopleWithFlagChange: 0,
    workedNow: 0,
    workedProposed: 0,
    nowMinutes: new Map(),
    proposedMinutes: new Map(),
  };
  const flagged = new Set<string>();
  for (const day of days) {
    const e = dayUnderGrace(day, graceNowMinutes, graceProposedMinutes);
    if (!e) continue;
    out.judged += 1;
    out.workedNow += e.workedNow;
    out.workedProposed += e.workedProposed;
    if (e.lateNow && !e.lateProposed) out.noLongerLate += 1;
    if (!e.lateNow && e.lateProposed) out.newlyLate += 1;
    if (e.lateNow !== e.lateProposed) flagged.add(e.workerId);
    if (e.workedNow !== day.workedMinutes) out.nowMinutes.set(e.id, e.workedNow);
    if (e.workedProposed !== day.workedMinutes) out.proposedMinutes.set(e.id, e.workedProposed);
  }
  out.peopleWithFlagChange = flagged.size;
  return out;
}

const days = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;
const people = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;

/** The sentence about flags: which days would be called late or not. Plain, numbers first. */
export function flagSentence(
  effect: Pick<AttendanceEffect, "noLongerLate" | "newlyLate" | "peopleWithFlagChange" | "judged">,
  period: string,
): string {
  const { noLongerLate, newlyLate } = effect;
  if (noLongerLate === 0 && newlyLate === 0) {
    return `No day in ${period} would change between late and on time (${days(effect.judged)} checked).`;
  }
  const parts: string[] = [];
  if (noLongerLate > 0) parts.push(`${days(noLongerLate)} would no longer count as late`);
  if (newlyLate > 0) parts.push(`${days(newlyLate)} would count as late`);
  return `With this setting, in ${period}, ${parts.join(" and ")} (${people(effect.peopleWithFlagChange)}).`;
}

/** Said when the no-show time changes: it never reaches a past day or its pay. */
export const NO_SHOW_NOTE =
  "The no-show time only decides when a missing clock-in first shows as a no-show on the live board. A day with no clock-in is a no-show whatever the time, so it never changes a day already worked or its pay.";

/** Said when pay doesn't move but flags do (the engine's answer, never a guess). */
export const NO_PAY_EFFECT =
  "No effect on pay; changes which days are flagged. A late day is flagged for a person to check, never deducted.";

/** Said to a role that doesn't show the Timesheets area: no day is read, so none is claimed. */
export const NO_TIMESHEETS_NOTE = "You can't see timesheets, so the effect on days can't be shown.";

/** What the attendance preview shows: sentences about flags, then the engine's answer on pay. */
export interface AttendanceEffectView {
  sentences: string[];
  /** The engine's answer on pay; null when nothing could change it. */
  pay: PayRuleEffectView | null;
}
