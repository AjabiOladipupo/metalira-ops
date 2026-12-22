/**
 * Leave days with no shift planned (slice 12.10, docs/PHASE_12.md "What 12.10 built"). Pure: dates
 * are ISO strings. The roster refuses a shift on a day of approved leave, so leave approved before
 * the roster is planned leaves nothing on it, and a day without a shift on or before someone's last
 * shift otherwise reads as a day off. This says which of those days they would have worked.
 *
 * The database has the same rule (`private.leave_no_shift_days`, migration
 * 20270101120000_leave_no_shift.sql) and the last word; tests/rls/leave-no-shift.test.ts compares the
 * two over generated cases.
 *
 * A day of the leave with no shift counts:
 * 1. `answer`: as the person preparing payroll recorded it.
 * 2. `rotation`: as their recorded rotation has it.
 * 3. `weekly`: when their own week is steady, on the weekdays they work.
 * 4. `usual`: when the roster around the leave shows no week of its own, on their usual working days.
 * 5. `unclear`: when their week changes, nobody guesses: the day stays as it was, and payroll asks. A
 *    public holiday too: it is never a day of the leave, but it counts among the cycle's working days.
 *
 * Steady (3): the whole weeks nearest the leave, up to 4 before and 4 after within 12 weeks, that no
 * leave, office day or day without clocking in touches, between their first and last shift and inside
 * their employment. On every weekday they either worked each time or never did (public holidays
 * aside), over at least 2 weeks and 10 days. One day that differs makes it `unclear`; too little to
 * tell is `usual` only when what there is agrees with their usual days.
 *
 * 3 and 4 never count more days in a week than the company works (or, for 3, than their own week
 * has), shifts already planned that week included; the earliest days count first.
 *
 * Left out, so nothing changes for them: a day with a shift; a day before a shift inside the same leave
 * (the roster was planned first, so a gap in it was a day off); office days and days without clocking
 * in; and days after their last shift, where the usual days already count, unless the leave follows
 * straight on from their last working day and a rotation, a steady week or nobody (5) can say. For a
 * week that changes, straight on means: no more days between the two than the longest run of days off
 * they had in the 12 weeks before the leave (public holidays and other leave aside).
 */

import { addDays } from "@/lib/dates";

export type NoShiftHow = "answer" | "rotation" | "weekly" | "usual" | "unclear";

export interface DateSpan {
  from: string;
  to: string;
}

export interface NoShiftInput {
  /** The days asked about. */
  from: string;
  to: string;
  /** The leave asked about. */
  asked: readonly DateSpan[];
  /** Every approved leave near it, the asked ones included or not. */
  leave: readonly DateSpan[];
  /** Days with an assigned shift, or one approved leave took off. The first and last ever included. */
  shifts: readonly string[];
  holidays: readonly string[];
  /** Office days and days they don't clock in: the usual days decide those. */
  skip: readonly DateSpan[];
  rotationOn: readonly string[];
  rotationOff: readonly string[];
  answeredOn: readonly string[];
  answeredOff: readonly string[];
  /** ISO weekdays (1 Monday to 7 Sunday). */
  usual: readonly number[];
  perWeek: number;
  startDate: string;
  endDate: string | null;
}

export interface NoShiftDay {
  date: string;
  how: NoShiftHow;
  working: boolean;
}

const SEEK_WEEKS = 12;
const SIDE_WEEKS = 4;
const MIN_WEEKS = 2;
const MIN_DAYS = 10;
const MAX_GAP = 84;

function weekday(iso: string): number {
  const day = new Date(`${iso}T00:00:00Z`).getUTCDay();
  return day === 0 ? 7 : day;
}
const mondayOf = (iso: string) => addDays(iso, 1 - weekday(iso));
const later = (...d: string[]) => d.reduce((a, b) => (a > b ? a : b));
const earlier = (...d: string[]) => d.reduce((a, b) => (a < b ? a : b));
const within = (spans: readonly DateSpan[], d: string) =>
  spans.some((s) => s.from <= d && d <= s.to);

type OwnWeek = { kind: "weekly"; days: number[] } | { kind: "usual" } | { kind: "unclear" };

function ownWeek(
  x: NoShiftInput,
  a: DateSpan,
  shifts: ReadonlySet<string>,
  lo: string,
  hi: string,
) {
  const holidays = new Set(x.holidays);
  const worked = new Set<number>();
  const free = new Set<number>();
  const onHoliday = new Set<number>();
  let weeks = 0;
  let total = 0;
  let agrees = true;
  for (const step of [-7, 7]) {
    let monday = addDays(mondayOf(step < 0 ? a.from : a.to), step);
    let side = 0;
    for (let i = 0; i < SEEK_WEEKS && side < SIDE_WEEKS; i += 1, monday = addDays(monday, step)) {
      const sunday = addDays(monday, 6);
      const from = later(monday, lo);
      const to = earlier(sunday, hi);
      if (from > to) continue;
      if ([...x.leave, ...x.asked, ...x.skip].some((s) => s.from <= sunday && s.to >= monday))
        continue;
      side += 1;
      weeks += 1;
      for (let d = from; d <= to; d = addDays(d, 1)) {
        const n = weekday(d);
        if (holidays.has(d)) {
          if (shifts.has(d)) onHoliday.add(n);
          continue;
        }
        total += 1;
        (shifts.has(d) ? worked : free).add(n);
        if (shifts.has(d) !== x.usual.includes(n)) agrees = false;
      }
    }
  }
  if ([...worked].some((n) => free.has(n))) return { kind: "unclear" } as OwnWeek;
  for (const n of onHoliday) if (!free.has(n)) worked.add(n);
  if (weeks >= MIN_WEEKS && total >= MIN_DAYS && worked.size > 0)
    return { kind: "weekly", days: [...worked] } as OwnWeek;
  return { kind: agrees ? "usual" : "unclear" } as OwnWeek;
}

/** The leave's days with no shift between `from` and `to`, oldest first (see the file header). */
export function leaveDaysWithoutShift(x: NoShiftInput): NoShiftDay[] {
  if (x.shifts.length === 0 || x.from > x.to) return [];
  const shifts = new Set(x.shifts);
  const first = earlier(...x.shifts);
  const last = later(...x.shifts);
  const lo = later(first, x.startDate);
  const hi = x.endDate === null ? last : earlier(last, x.endDate);
  const holidays = new Set(x.holidays);
  const on = new Set(x.rotationOn);
  const off = new Set(x.rotationOff);
  const yes = new Set(x.answeredOn);
  const no = new Set(x.answeredOff);
  // Whole weeks, so a week the pay cycle cuts still counts what it had.
  const weekFrom = mondayOf(x.from);
  const weekTo = addDays(mondayOf(x.to), 6);
  const found = new Map<string, NoShiftDay & { cap: number }>();

  const asked = [...x.asked].sort((a, b) =>
    a.from === b.from ? (a.to < b.to ? -1 : 1) : a.from < b.from ? -1 : 1,
  );
  for (const a of asked) {
    const from = later(a.from, weekFrom, x.startDate);
    const to = x.endDate === null ? earlier(a.to, weekTo) : earlier(a.to, weekTo, x.endDate);
    if (from > to) continue;
    const week = ownWeek(x, a, shifts, lo, hi);
    const planned = x.shifts.filter((s) => s >= a.from && s <= a.to);
    const plannedTo = planned.length > 0 ? later(...planned) : null;
    // The leave starts on or before their last shift, or no working day lies between the two.
    const follows = (expected: (d: string) => boolean): boolean => {
      if (a.from <= last) return true;
      if (addDays(last, MAX_GAP) < a.from) return false;
      for (let d = addDays(last, 1); d < a.from; d = addDays(d, 1)) {
        if (within(x.skip, d)) return false;
        if (holidays.has(d) || within(x.leave, d)) continue;
        if (expected(d)) return false;
      }
      return true;
    };
    // A changing week: the days between are no more than a run of days off they had before.
    const followsUnclear = (): boolean => {
      if (a.from <= last) return true;
      if (addDays(last, MAX_GAP) < a.from) return false;
      let gap = 0;
      for (let d = addDays(last, 1); d < a.from; d = addDays(d, 1)) {
        if (within(x.skip, d)) return false;
        if (!holidays.has(d) && !within(x.leave, d)) gap += 1;
      }
      let run = 0;
      let longest = 0;
      for (let d = later(lo, addDays(a.from, -MAX_GAP)); d <= last; d = addDays(d, 1)) {
        if (shifts.has(d) || within(x.skip, d) || within(x.leave, d)) run = 0;
        else if (!holidays.has(d)) run += 1;
        longest = Math.max(longest, run);
      }
      return gap <= longest;
    };
    const asks = week.kind === "unclear" && followsUnclear();
    const followsRotation = follows((d) => !off.has(d));
    const followsWeek = week.kind === "weekly" && follows((d) => week.days.includes(weekday(d)));
    for (let d = from; d <= to; d = addDays(d, 1)) {
      if (found.has(d) || shifts.has(d) || within(x.skip, d)) continue;
      if (plannedTo !== null && d < plannedTo) continue;
      const inside = d <= last;
      const put = (how: NoShiftHow, working: boolean, cap = 7) =>
        found.set(d, { date: d, how, working, cap });
      if (yes.has(d) || no.has(d)) put("answer", yes.has(d));
      else if ((on.has(d) || off.has(d)) && (inside || followsRotation)) put("rotation", on.has(d));
      else if (week.kind === "weekly" && (inside || followsWeek))
        put("weekly", week.days.includes(weekday(d)), Math.max(x.perWeek, week.days.length));
      else if (asks) put("unclear", false);
      else if (inside) put("usual", x.usual.includes(weekday(d)), x.perWeek);
    }
  }

  const days = [...found.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
  const used = new Map<string, number>();
  const add = (monday: string) => used.set(monday, (used.get(monday) ?? 0) + 1);
  for (const s of shifts) add(mondayOf(s));
  for (const d of days)
    if (d.working && (d.how === "answer" || d.how === "rotation")) add(mondayOf(d.date));
  return days
    .map(({ cap, ...d }) => {
      if (!d.working || (d.how !== "weekly" && d.how !== "usual")) return d;
      const monday = mondayOf(d.date);
      if ((used.get(monday) ?? 0) >= cap) return { ...d, working: false };
      add(monday);
      return d;
    })
    .filter((d) => d.date >= x.from && d.date <= x.to);
}
