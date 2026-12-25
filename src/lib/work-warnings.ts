import { lagosToday, formatDate } from "@/lib/dates";
import { formatMinutes } from "@/lib/timesheets/minutes";
import { workRulesOn, type WorkRuleVersion } from "@/lib/work-rules";
import { timeIn } from "@/lib/roster";

/**
 * Slice 3.5: warnings on the rota and timesheets. They only warn (the database refuses a shift over
 * a cap when the company chose that). Pure: the pages read the shifts.
 */

export interface WarnShift {
  workerId: string;
  /** The shift's day. */
  date: string;
  startsAt: string;
  endsAt: string;
}

export interface WorkWarning {
  workerId: string;
  date: string;
  kind: "rest" | "length" | "break";
  text: string;
}

const ZONE = "Africa/Lagos";
const HOUR = 3_600_000;
/** 24 hours off in every 7 days: no stretch without a full rest may pass 6 days. */
const LONGEST_STRETCH = 6 * 24 * HOUR;

/** A night shift starts at 18:00 or later, before 05:00, or ends the next day. */
export function isNightShift(startsAt: string, endsAt: string): boolean {
  const hour = Number(timeIn(startsAt, ZONE).slice(0, 2));
  return hour >= 18 || hour < 5 || lagosToday(new Date(endsAt)) > lagosToday(new Date(startsAt));
}

/** The cap that applies to a shift under the rules in force on its day, or null. */
export function capFor(versions: readonly WorkRuleVersion[], shift: WarnShift): number | null {
  const rules = workRulesOn(versions, shift.date);
  if (!rules) return null;
  return isNightShift(shift.startsAt, shift.endsAt) ? rules.capNightMinutes : rules.capDayMinutes;
}

/**
 * A shift (or a worked day, `minutes`) longer than the cap. `minutes` left out: the planned length.
 */
export function lengthWarning(
  versions: readonly WorkRuleVersion[],
  shift: WarnShift,
  minutes = Math.round((Date.parse(shift.endsAt) - Date.parse(shift.startsAt)) / 60_000),
): WorkWarning | null {
  const cap = capFor(versions, shift);
  if (cap === null || minutes <= cap) return null;
  const night = isNightShift(shift.startsAt, shift.endsAt);
  return {
    workerId: shift.workerId,
    date: shift.date,
    kind: "length",
    text: `${formatMinutes(minutes)} ${night ? "night" : "day"} shift, over the ${formatMinutes(cap)} limit`,
  };
}

/**
 * No 24 hours off in 7 days: a run of shifts, with no gap of 24 hours between them, lasting more
 * than 6 days. One warning a run, on the day it first passes the limit, when the rules in force
 * that day ask for it and the day is in `from`..`to`.
 */
export function restWarnings(
  versions: readonly WorkRuleVersion[],
  shifts: readonly WarnShift[],
  from: string,
  to: string,
): WorkWarning[] {
  const byWorker = new Map<string, WarnShift[]>();
  for (const s of shifts) byWorker.set(s.workerId, [...(byWorker.get(s.workerId) ?? []), s]);
  const out: WorkWarning[] = [];
  for (const [workerId, mine] of byWorker) {
    mine.sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
    let stretchStart: number | null = null;
    let lastEnd = 0;
    let warned = false;
    for (const s of mine) {
      const start = Date.parse(s.startsAt);
      const end = Date.parse(s.endsAt);
      if (stretchStart === null || start - lastEnd >= 24 * HOUR) {
        stretchStart = start;
        warned = false;
      }
      lastEnd = Math.max(lastEnd, end);
      if (warned || lastEnd - stretchStart <= LONGEST_STRETCH) continue;
      if (s.date < from || s.date > to || !workRulesOn(versions, s.date)?.warnRestDay) continue;
      warned = true;
      out.push({
        workerId,
        date: s.date,
        kind: "rest",
        text: `No 24 hours off since ${formatDate(lagosToday(new Date(stretchStart)))}. Give a day off, time off within 14 days or overtime pay`,
      });
    }
  }
  return out;
}

/** What a day's recorded break state says, when it needs a person's look. */
export function breakWarningText(state: string | null): string | null {
  if (state === "missing") return "No break recorded";
  if (state === "over") {
    return "Break clocked well over the company's break. Only the company's break came off";
  }
  if (state === "said_no") return "Says they didn't take a break";
  if (state === "not_taken") return "Recorded as no break taken";
  return null;
}
