/**
 * The earnings stage (slice 5.1, docs/PHASE_5.md "Earnings rules (5.1)"): one worker's pay
 * inputs for a cycle in, earning lines and the trace steps out. Pure and isomorphic; the
 * gross-to-net stage (5.0) continues from the lines.
 *
 * Money is `bigint` kobo throughout. Every amount is first kept as an exact fraction and rounded
 * once, half up, at the final value of its line (RULES_NIGERIA "Rounding"); splits use
 * `allocateKobo` so the parts sum to the whole. Minutes and days are integers.
 *
 * The rules (pay policy, RULES_NIGERIA "Pay policy", owner 15 Nov 2026; the plan's defaults for
 * open questions 1 to 5 and 8, and its "Choices made in this plan"):
 * - Monthly salary: each pay version's components x that version's rostered employed days ÷
 *   rostered days in the full cycle, rounded once per version and split across the components
 *   with allocateKobo. Employed the whole cycle on one version: exactly the monthly components.
 * - Normal hourly rate: monthly gross (basic + housing + transport + other allowances) ÷
 *   (hourly_rate_divisor_days x standard shift hours); daily rate ÷ standard shift hours; the
 *   hourly rate. Kept as a fraction, always of the version in force on the day.
 * - Overtime: approved ot_minutes at the hourly rate x the multiplier (1.0x until Phase 8), one
 *   line per pay version. Only time past the assigned shift's end is overtime: that is how
 *   timesheet lines count ot_minutes (slice 4.2), so a 12-hour shift worked in full has none.
 * - Off-day work (monthly pay): a day with approved minutes, no shift and off in the calendar, or a shift beyond
 *   work_days_per_week in its ISO week (the latest days are the extra ones), pays a flat
 *   off_day_paid_minutes (480) at the overtime rate instead of its minutes.
 * - Public holidays: every minute worked on one (worked plus overtime) is paid once, at the
 *   overtime rate, on top of normal pay (its overtime minutes are not paid again as overtime); a
 *   monthly worker keeps full pay for a rostered holiday not worked.
 *   A day that is both an off day and a holiday pays the larger of the two, never both.
 * - Leave (monthly pay): one deduction per approved request, monthly gross x the request's
 *   rostered working days in the cycle ÷ rota days in the cycle x (100 − pay percent)%, the
 *   same base as proration, so a fully unpaid cycle pays 0. Public holidays are left out of a
 *   working-day leave's days (as the 4.4 leave counter does) but stay in the base; calendar-day
 *   leave keeps them. Below the pay's service (preset A
 *   maternity under 6 months) the leave is unpaid. The deduction is split across the salary
 *   components with allocateKobo so the pension and NHF bases fall with it.
 * - Daily pay: daily rate x the dates with an approved line with worked minutes above 0 (a date
 *   counts once). Hourly pay: approved worked minutes x hourly rate ÷ 60. Daily and hourly pay
 *   get no leave pay or deduction and no off-day rule (they are paid for what they work).
 * - Arrears: an approved day from a cycle already posted, priced by the same rules at the rate
 *   on that day, without the salary a monthly worker was already paid; one line per earlier
 *   cycle.
 * - Absence without leave is flagged (no-show and rejected days), never deducted, except on a
 *   rotation (slice L2.19, owner decision 13 of 3 Dec 2026; confirm with an adviser): a monthly
 *   worker's rostered client day inside their rotation that was decided as not worked (no
 *   approved minutes, every line approved or rejected), with no approved leave, not a public
 *   holiday and not an office day, is an unapproved day off and is deducted at monthly gross x
 *   those days ÷ rota days in the cycle (the unpaid leave base), rounded once, split across the
 *   salary components with allocateKobo, and never more than the cycle's salary less its leave
 *   deductions. Approved off days (days without a shift) and approved leave are paid. A day still
 *   pending isn't deducted; a day decided after its period was posted isn't deducted later.
 * - Leave arrears (slice 5.7c): unpaid or part-paid leave approved after its period was posted is
 *   worked out by the same leave rule, on that period's own rostered days (the posted payslip's
 *   base and the worker's shifts then), and recovered now as an after-tax deduction (RULES_NIGERIA
 *   open point 5's default for clawbacks: taxable pay and pension of the later month aren't
 *   reduced; open point 10 asks the adviser). It is cut to fit net pay like any deduction; the
 *   rest is carried (open question 6). One deduction per leave request and period, its days the
 *   source; one with no working days left records ₦0 so it isn't looked at again.
 * - Leave refunds (slice 5.7c): leave cancelled after a posted payslip deducted it is paid back
 *   line by line, exactly what each line took: a leave deduction's earning lines as they were
 *   (pensionable and taxable), an after-tax leave arrears line as an earning outside tax and
 *   pension, in full (what it took plus what it carried, so the carried rest nets to ₦0).
 */

import { addDays } from "@/lib/dates";
import { isoWeekday } from "@/lib/leave/days";
import { dateRuns } from "@/lib/leave/no-shift-text";
import { formatLeaveRange } from "@/lib/leave/requests";
import { allocateKobo, formatNaira, roundHalfUp, sumKobo, type Kobo } from "@/lib/money";
import { formatMinutes, periodEnd } from "@/lib/timesheets/minutes";

import type { DeductionLine } from "./contract";
import type { EarningCode, EarningLine, PaySourceRef, TraceStep } from "./earning-lines";
import {
  inDays,
  onOffice,
  onRota,
  leaveRuled,
  leaveRuleDays,
  outsidePattern,
  rosteredCalendar,
  withMoves,
  type ArrearsDayInput,
  type CalendarDay,
  type LeaveArrearsInput,
  type LeaveCycleInput,
  type LeaveInput,
  type LeaveNoShiftInput,
  type LeaveRefundInput,
  type PayPeriod,
  type PayRateInput,
  type RosteredNext,
  type RotaRange,
  type TimesheetDayInput,
} from "./inputs";

export interface PayPolicy {
  /** organisations.standard_shift_minutes (480). */
  standardShiftMinutes: number;
  /** organisations.hourly_rate_divisor_days (20). */
  hourlyRateDivisorDays: number;
  /** organisations.work_days_per_week (5). */
  workDaysPerWeek: number;
  /** The rule set policy's overtime multiplier in basis points (10000 = 1.0x). */
  overtimeMultiplierBps: number;
  /** The rule set policy's flat pay for off-day work, in minutes (480). */
  offDayPaidMinutes: number;
  /**
   * Slice 5.9c (adviser answer 24, owner decision): public-holiday work is paid at the overtime
   * rate × this company multiplier, in basis points (`payroll_holiday_pay_rates`, dated). Left
   * out: 10000 (1.0×), today's rule.
   */
  holidayMultiplierBps?: number;
  /**
   * Slice 3.5 (`work_rules`, dated; all left out: today's rule). Overtime starts after this many
   * minutes worked in a day instead of after the rostered shift.
   */
  otAfterMinutes?: number;
  /** Slice 3.5: overtime on a working day, instead of `overtimeMultiplierBps`. */
  weekdayOvertimeBps?: number;
  /** Slice 3.5: overtime and off-day work on a rest day (else the weekday rate). */
  restDayOvertimeBps?: number;
  /** Slice 3.5: holiday work at this many times the normal rate, instead of overtime x holiday. */
  holidayAbsoluteBps?: number;
}

/**
 * The policy figures that live in the rule set's `policy` part (slice 5.0's `tax_rule_sets`);
 * the owner's starting values. Slice 5.2 takes them from the rule set in force on each day
 * (`EarningsInput.policyOn`), arrears days included.
 */
export const POLICY_DEFAULTS = { overtimeMultiplierBps: 10_000, offDayPaidMinutes: 480 } as const;

/** The policy figures that can change by day (a dated rule set version). */
export type DayPolicy = Partial<
  Pick<
    PayPolicy,
    | "overtimeMultiplierBps"
    | "offDayPaidMinutes"
    | "holidayMultiplierBps"
    | "otAfterMinutes"
    | "weekdayOvertimeBps"
    | "restDayOvertimeBps"
    | "holidayAbsoluteBps"
  >
>;

/** The company's holiday multiplier when none is set (1.0×). */
export const HOLIDAY_MULTIPLIER_DEFAULT_BPS = 10_000;

/** A dated holiday pay multiplier version (`payroll_holiday_pay_rates`, insert-only). */
export interface HolidayRateVersion {
  effectiveFrom: string;
  multiplierBps: number;
}

/**
 * The multiplier in force on `date`: the latest version starting on or before it, else 1.0×.
 * Versions are never changed, so a later one simply takes over from its start.
 */
export function holidayMultiplierOn(versions: readonly HolidayRateVersion[], date: string): number {
  let best: HolidayRateVersion | null = null;
  for (const v of versions) {
    if (v.effectiveFrom <= date && (best === null || v.effectiveFrom > best.effectiveFrom))
      best = v;
  }
  return best?.multiplierBps ?? HOLIDAY_MULTIPLIER_DEFAULT_BPS;
}

export interface EarningsWorker {
  workerId: string;
  employmentType: "permanent" | "contract" | "casual" | "daily";
  startDate: string;
  endDate: string | null;
  usualWorkDays: readonly number[] | null;
  payRates: readonly PayRateInput[];
  shifts: readonly { date: string; onLeave: boolean }[];
  lastRostered: string | null;
  lines: readonly TimesheetDayInput[];
  arrears: readonly ArrearsDayInput[];
  leave: readonly LeaveInput[];
  noShowDates: readonly string[];
  openLineCount: number;
  /** Slice 5.7c: leave approved after its period was posted (deducted now). */
  leaveArrears?: readonly LeaveArrearsInput[];
  /** Slice 5.7c: leave cancelled after a posted payslip deducted it (refunded now). */
  leaveRefunds?: readonly LeaveRefundInput[];
  /** Slice 12.10: paid cycles whose leave may have taken back too much by now. */
  leaveCycles?: readonly LeaveCycleInput[];
  /** Slice 6.11 (money review H1-b): days whose site of record is an office. */
  officeDays?: readonly { from: string; to: string }[];
  /** Slice 12.7: office days counted on the rota (see `CalendarInput.rotaDays`). */
  rotaDays?: readonly { from: string; to: string }[];
  /** Slice 12.7: office days after the rota's last day, counted on the usual days. */
  rotaEndedDays?: readonly { from: string; to: string }[];
  /** Slice 12.7: office days in a cycle with nothing planned there, counted on the usual days. */
  rotaUnplannedDays?: readonly { from: string; to: string }[];
  /** Slice 12.7: what a move between such an office and another place needs (see `withMoves`). */
  rotaNeverDays?: readonly { from: string; to: string }[];
  rotaRanges?: readonly RotaRange[];
  rosteredNext?: readonly RosteredNext[];
  /**
   * Slice 12.7: every day at the company's own premises or not clocking in, whatever decides its
   * working days. The rotation deduction never applies there. Left out: `officeDays`.
   */
  ownPremisesDays?: readonly { from: string; to: string }[];
  /**
   * Slice 6.11 (money review H1-a): the worker's shifts in the posted periods arrears days come
   * from, so a no-shift arrears day is an off day only when that period's calendar has it off.
   */
  arrearsShifts?: readonly { date: string; onLeave: boolean }[];
  /**
   * Slice L2.19 (owner decision 13): the worker's rotation in the cycle, from
   * `public.payroll_rotation_days`. Left out: no rotation, nothing deducted.
   */
  rotation?: RotationDaysInput;
  /** Slice 12.10: approved leave days with no shift, as the leave rule judged them. */
  leaveNoShift?: readonly LeaveNoShiftInput[];
}

/** A rotation worker's days in the cycle (see `public.payroll_rotation_days`). */
export interface RotationDaysInput {
  /** The rotation's days inside the cycle, each with its version (the deduction's source). */
  ranges: readonly { rotationId: string; from: string; to: string }[];
  /**
   * Rostered client days where every line that day is approved with no minutes (a no-show, or a
   * day approved at 0), not deducted by another standing payslip.
   */
  absentDates: readonly string[];
  /** Such days not worked with a line still pending, disputed or rejected: not deducted. */
  openDates: readonly string[];
  /**
   * The employment lawyer (4 Dec 2026): the company confirmed its contracts or handbook state the
   * deduction, as in force on the cycle's first day. False: nothing is deducted; each day that
   * would have been is a warning only.
   */
  clauseConfirmed: boolean;
  /** Days a posted run deducted (review L-a, L-b), to flag an arrears day worked on one. */
  deductedDates?: readonly string[];
  /** Deducted days a leave request still waiting covers (it can't be approved over them). */
  leaveRefusedDates?: readonly string[];
}

export interface EarningsInput {
  period: Pick<PayPeriod, "start" | "end">;
  /** The company's live public holidays (ISO dates); earlier ones too when arrears need them. */
  holidays: readonly string[];
  /** organisations.default_work_days. */
  defaultWorkDays: readonly number[];
  worker: EarningsWorker;
  /**
   * The rule set's policy in force on a day (overtime multiplier, off-day minutes), for days
   * worked and arrears days. Left out, or a figure missing: the `policy` argument's. NOTE for
   * 5.2: pass the dated rule set version in force on each day.
   */
  policyOn?: (date: string) => DayPolicy;
  /**
   * Slice 5.9a (tax adviser): late unpaid leave of a payslip in this tax year is recovered before
   * tax. Arrears whose posted period's pay date falls in this year (the period end's year: pay
   * day comes after the 19th, in the same month) become negative `leave_deduction` lines that
   * reduce taxable pay and the pension base; earlier years stay after-tax `leave_arrears`
   * deductions with a note. Left out or null: every arrears line after tax (5.7c's default).
   */
  preTaxArrearsYear?: number | null;
  /**
   * Slice 5.9a (money review L3): the pay-date year of each posted period's run, by period start,
   * so arrears decide "same tax year" as corrections do. A period missing here falls back to its
   * end's year.
   */
  arrearsPayYears?: ReadonlyMap<string, number>;
}

export type EarningsFlag =
  | "no_pay_rate"
  | "no_rostered_days"
  | "leave_pay_missing"
  | "no_show_days"
  /** Slice L2.19: a rotation worker's unapproved days off were deducted. */
  | "rotation_days_deducted"
  /** Slice L2.19 (employment lawyer): such days found, not deducted without the contract clause. */
  | "rotation_days_not_deducted"
  /** Slice L2.19 (review L-a): an arrears day paid now was deducted by a posted run. */
  | "rotation_day_worked_later"
  /** Slice L2.19 (review L-b): leave waiting over a day a posted run deducted. */
  | "rotation_leave_refused"
  | "open_timesheet_days"
  /** Days outside employment counted on the company's days for a worker who has a roster. */
  | "roster_pattern_unknown"
  /** Slice 12.7: the rota at the company's own premises stops before the cycle (or person) does. */
  | "rota_ends_early"
  /** Slice 12.7: worked there with no shift on a day the rota has off, so paid as an off day. */
  | "rota_days_unrostered"
  /** Slice 12.7: employed under two weeks of the cycle there, with leave in it. */
  | "rota_short_with_leave"
  /** Slice 12.7: on the rota before, but nothing planned in the cycle, so the usual days count. */
  | "rota_nothing_planned"
  /** Slice 12.10: approved leave days with no shift were left as days off; someone must look. */
  | "leave_no_shift";

export interface EarningsResult {
  workerId: string;
  lines: EarningLine[];
  /** Slice 5.7c: leave arrears, recovered after tax (before the run's adjustments). */
  deductions?: DeductionLine[];
  trace: TraceStep[];
  flags: EarningsFlag[];
  days: {
    /** Calendar days in the cycle. */
    cycle: number;
    /** Rostered working days in the full cycle (the proration base). */
    rostered: number;
    /** Rostered working days inside the worker's employment. */
    employedRostered: number;
    /** Leave days deducted (rostered working days of unpaid or part-paid leave). */
    leaveDeducted: number;
    /**
     * Dates in the cycle with a no-show or rejected day (flagged only), less those deducted as a
     * rotation's unapproved days off.
     */
    noShowDates: string[];
    /** Slice L2.19: a rotation worker's unapproved days off deducted this cycle. */
    rotationDeductedDates?: string[];
    /** Slice L2.19: rotation days not worked and not decided yet (not deducted). */
    rotationOpenDates?: string[];
    /** Slice L2.19: days that would be deducted but the contract clause isn't confirmed. */
    rotationNotDeductedDates?: string[];
    /** Slice L2.19 (review L-a): arrears days worked now on a day a posted run deducted. */
    rotationWorkedLaterDates?: string[];
    /** Slice L2.19 (review L-b): deducted days a waiting leave request covers. */
    rotationLeaveRefusedDates?: string[];
    /** Slice 12.7: working days after the rota's last day, counted on the usual days. */
    rotaEndedDates?: string[];
    /** Slice 12.7: such days worked without a shift, paid as off days. */
    rotaUnrosteredDates?: string[];
    /** Slice 12.7: usual working days in a cycle with nothing planned for them. */
    rotaUnplannedDates?: string[];
    /** Slice 12.10: leave days with no shift left as days off, that someone must look at. */
    leaveNoShift?: LeaveNoShiftWarning;
    /** Slice 12.10: paid cycles whose leave took back more than the pay for its days. */
    leaveOverTaken?: LeaveOverTaken[];
    /** Slice 12.10: leave days with no shift the rule or an answer decided. */
    leaveNoShiftDecided?: LeaveNoShiftInput[];
    /** Slice 12.10: no working days in the cycle, and approved leave in it. */
    leaveInCycle?: boolean;
    /** Employed working days or worked days with no pay rate in force. */
    unratedDates: string[];
  };
  /** The pay versions the lines used. */
  payRateIds: string[];
}

// ---------------------------------------------------------------------------
// Exact fractions of kobo
// ---------------------------------------------------------------------------

interface Fraction {
  num: bigint;
  den: bigint;
}

const ZERO: Fraction = { num: 0n, den: 1n };

function gcd(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) [x, y] = [y, x % y];
  return x === 0n ? 1n : x;
}

function frac(num: bigint, den: bigint): Fraction {
  const g = gcd(num, den);
  return { num: num / g, den: den / g };
}

function add(a: Fraction, b: Fraction): Fraction {
  return frac(a.num * b.den + b.num * a.den, a.den * b.den);
}

function scale(a: Fraction, by: bigint): Fraction {
  return frac(a.num * by, a.den);
}

function roundFraction(a: Fraction): Kobo {
  return roundHalfUp(a.num, a.den);
}

// ---------------------------------------------------------------------------
// Rates
// ---------------------------------------------------------------------------

function monthlyGross(rate: PayRateInput): Kobo {
  return (
    rate.basic +
    rate.housing +
    rate.transport +
    rate.otherAllowances +
    (rate.items ?? []).reduce((sum, i) => sum + i.amount, 0n)
  );
}

/** The normal pay for one minute, in kobo, as a fraction (before any multiplier). */
function minuteRate(rate: PayRateInput, policy: PayPolicy): Fraction {
  switch (rate.payType) {
    case "monthly":
      return frac(
        monthlyGross(rate),
        BigInt(policy.hourlyRateDivisorDays) * BigInt(policy.standardShiftMinutes),
      );
    case "daily":
      return frac(rate.dailyRate, BigInt(policy.standardShiftMinutes));
    case "hourly":
      return frac(rate.hourlyRate, 60n);
  }
}

/** Value of `minutes` at the overtime rate (normal minute rate x the multiplier). */
/** Exported for slice 3.1, which shows what one extra shift adds before a swap is approved. */
export function overtimeValue(rate: PayRateInput, minutes: number, policy: PayPolicy): Fraction {
  return frac(
    minuteRate(rate, policy).num * BigInt(minutes) * BigInt(policy.overtimeMultiplierBps),
    minuteRate(rate, policy).den * 10_000n,
  );
}

const holidayBps = (policy: PayPolicy): bigint =>
  BigInt(policy.holidayMultiplierBps ?? HOLIDAY_MULTIPLIER_DEFAULT_BPS);

/**
 * Value of `minutes` of public-holiday work: the overtime rate x the company's holiday multiplier
 * (slice 5.9c). At the default 1.0x it is exactly `overtimeValue`.
 */
function holidayValue(rate: PayRateInput, minutes: number, policy: PayPolicy): Fraction {
  // Slice 3.5: a company's own holiday rate is the whole multiplier on the normal minute.
  if (policy.holidayAbsoluteBps !== undefined) {
    const normal = minuteRate(rate, policy);
    return frac(
      normal.num * BigInt(minutes) * BigInt(policy.holidayAbsoluteBps),
      normal.den * 10_000n,
    );
  }
  const ot = overtimeValue(rate, minutes, policy);
  return frac(ot.num * holidayBps(policy), ot.den * 10_000n);
}

/** a > b for exact fractions (positive denominators). */
function greater(a: Fraction, b: Fraction): boolean {
  return a.num * b.den > b.num * a.den;
}

/** "₦750.00 an hour" (display only: the line itself is worked from the exact fraction). */
function hourlyLabel(
  rate: PayRateInput,
  policy: PayPolicy,
  overtime: boolean,
  holiday = false,
): string {
  const r = minuteRate(rate, policy);
  const absolute = holiday ? policy.holidayAbsoluteBps : undefined;
  const mult =
    absolute !== undefined
      ? BigInt(absolute)
      : overtime
        ? BigInt(policy.overtimeMultiplierBps)
        : 10_000n;
  const hol = holiday && absolute === undefined ? holidayBps(policy) : 10_000n;
  return `${formatNaira(roundHalfUp(r.num * 60n * mult * hol, r.den * 10_000n * 10_000n))} an hour`;
}

function versionOn(rates: readonly PayRateInput[], date: string): PayRateInput | null {
  return (
    rates.find(
      (r) => r.effectiveFrom <= date && (r.effectiveTo === null || date <= r.effectiveTo),
    ) ?? null
  );
}

// ---------------------------------------------------------------------------
// Days
// ---------------------------------------------------------------------------

interface DayLines {
  date: string;
  worked: number;
  ot: number;
  anyShift: boolean;
  lineIds: string[];
}

/** Approved lines with minutes, one entry per date (a date counts once). */
function groupByDate(
  lines: readonly {
    id: string;
    workDate: string;
    workedMinutes: number;
    otMinutes: number;
    hasShift: boolean;
  }[],
): Map<string, DayLines> {
  const days = new Map<string, DayLines>();
  for (const line of lines) {
    if (line.workedMinutes + line.otMinutes <= 0) continue;
    const day = days.get(line.workDate) ?? {
      date: line.workDate,
      worked: 0,
      ot: 0,
      anyShift: false,
      lineIds: [],
    };
    day.worked += line.workedMinutes;
    day.ot += line.otMinutes;
    day.anyShift ||= line.hasShift;
    day.lineIds.push(line.id);
    days.set(line.workDate, day);
  }
  return days;
}

/** Monday of the ISO week holding `date`. */
function weekKey(date: string): string {
  return addDays(date, 1 - isoWeekday(date));
}

/**
 * Shift days beyond `perWeek` in their ISO week: the latest days are the extra ones. Counts dates
 * with an approved shift line with minutes, the days before the cycle in the same week included.
 * Slice HO.2 (owner decision 7, money re-review): office days never count. Office pay follows
 * the usual days only, so a rostered sixth office day is not off-day work.
 */
function extraShiftDates(
  days: Map<string, DayLines>,
  perWeek: number,
  isOffice: (date: string) => boolean,
): Set<string> {
  const weeks = new Map<string, string[]>();
  for (const day of days.values()) {
    if (!day.anyShift || isOffice(day.date)) continue;
    const key = weekKey(day.date);
    weeks.set(key, [...(weeks.get(key) ?? []), day.date]);
  }
  const extra = new Set<string>();
  for (const dates of weeks.values()) {
    dates.sort();
    dates.slice(perWeek).forEach((d) => extra.add(d));
  }
  return extra;
}

interface Contribution {
  code: Exclude<
    EarningCode,
    | "basic"
    | "housing"
    | "transport"
    | "other_allowances"
    | "named_allowance"
    | "leave_deduction"
    | "adjustment_earning"
    | "arrears"
    | "leave_refund"
    | "clawback"
  >;
  value: Fraction;
  minutes: number;
  days: number;
  /** Slice 3.5: the policy this part was priced by, when a company rule changed its rate. */
  policy?: PayPolicy;
}

/** Slice 3.5: overtime after so many minutes worked in the day, instead of after the shift. */
function splitByHours(day: DayLines, after: number | undefined): DayLines {
  if (after === undefined) return day;
  const total = day.worked + day.ot;
  const ot = Math.max(0, total - after);
  return { ...day, worked: total - ot, ot };
}

/** Slice 3.5: the policy with the company's weekday or rest-day overtime rate, if it has one. */
function withOvertimeRate(policy: PayPolicy, restDay: boolean): PayPolicy {
  const bps = restDay
    ? (policy.restDayOvertimeBps ?? policy.weekdayOvertimeBps)
    : policy.weekdayOvertimeBps;
  return bps === undefined ? policy : { ...policy, overtimeMultiplierBps: bps };
}

/**
 * What one worked date pays beyond a monthly worker's salary, by the day rules. `offDay` is
 * worked out by the caller (it needs the ISO week).
 */
function dayContributions(
  clocked: DayLines,
  rate: PayRateInput,
  offDay: boolean,
  holiday: boolean,
  policy: PayPolicy,
): Contribution[] {
  const out: Contribution[] = [];
  // A public holiday's minutes are never split by hours: each is paid once either way, and moving
  // them to overtime would cut hourly pay.
  const day = holiday ? clocked : splitByHours(clocked, policy.otAfterMinutes);
  const otPolicy = withOvertimeRate(policy, offDay);
  // Only when a company rule changed the rate, so other payslips are exactly as they were.
  const priced = otPolicy === policy ? {} : { policy: otPolicy };
  const holidayMinutes = day.worked + day.ot;
  if (rate.payType === "monthly" && offDay) {
    // The larger of the two rules, never both (at 1.0x: more minutes than the off-day shift).
    const offDayPay = overtimeValue(rate, policy.offDayPaidMinutes, otPolicy);
    const holidayPay = holidayValue(rate, holidayMinutes, policy);
    if (holiday && greater(holidayPay, offDayPay)) {
      out.push({
        code: "public_holiday",
        value: holidayPay,
        minutes: holidayMinutes,
        days: 1,
      });
    } else {
      out.push({
        code: "off_day",
        value: offDayPay,
        minutes: policy.offDayPaidMinutes,
        days: 1,
        ...priced,
      });
    }
    return out;
  }
  if (rate.payType === "daily" && day.worked > 0) {
    out.push({ code: "daily_pay", value: frac(rate.dailyRate, 1n), minutes: day.worked, days: 1 });
  }
  if (rate.payType === "hourly" && day.worked > 0) {
    out.push({
      code: "hourly_pay",
      value: scale(minuteRate(rate, policy), BigInt(day.worked)),
      minutes: day.worked,
      days: 1,
    });
  }
  // On a public holiday every minute worked (worked plus overtime) is paid once, at the overtime
  // rate, on top of normal pay: its overtime minutes are in the holiday line, not here.
  if (day.ot > 0 && !holiday) {
    out.push({
      code: "overtime",
      value: overtimeValue(rate, day.ot, otPolicy),
      minutes: day.ot,
      days: 1,
      ...priced,
    });
  }
  if (holiday && holidayMinutes > 0) {
    out.push({
      code: "public_holiday",
      value: holidayValue(rate, holidayMinutes, policy),
      minutes: holidayMinutes,
      days: 1,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Lines
// ---------------------------------------------------------------------------

const COMPONENTS = [
  { code: "basic", label: "Basic", pensionable: true, nhfBase: true },
  { code: "housing", label: "Housing", pensionable: true, nhfBase: false },
  { code: "transport", label: "Transport", pensionable: true, nhfBase: false },
  { code: "other_allowances", label: "Other allowances", pensionable: false, nhfBase: false },
] as const;

/** One part of a monthly salary: the four fixed parts, then the company's named allowances. */
interface Component {
  code: (typeof COMPONENTS)[number]["code"] | "named_allowance";
  label: string;
  pensionable: boolean;
  nhfBase: boolean;
  /** Slice 3.6: the named allowance it is. */
  itemId?: string;
}

/**
 * The salary parts of these pay versions: the fixed four, then every named allowance on any of them
 * (slice 3.6), by name. With none, exactly the fixed four.
 */
function componentsOf(payRates: readonly PayRateInput[]): Component[] {
  const items = new Map<string, Component>();
  for (const rate of payRates) {
    for (const i of rate.items ?? []) {
      items.set(i.id, {
        code: "named_allowance",
        label: i.name,
        pensionable: i.pensionable,
        nhfBase: false,
        itemId: i.id,
      });
    }
  }
  const named = [...items.values()].sort(
    (a, b) => a.label.localeCompare(b.label, "en") || (a.itemId! < b.itemId! ? -1 : 1),
  );
  return [...COMPONENTS, ...named];
}

/** What one version pays for each of those parts, in their order. */
function componentAmounts(rate: PayRateInput, parts: readonly Component[]): bigint[] {
  const fixed = [rate.basic, rate.housing, rate.transport, rate.otherAllowances];
  return parts.map((c, i) =>
    c.itemId === undefined
      ? (fixed[i] ?? 0n)
      : (rate.items?.find((x) => x.id === c.itemId)?.amount ?? 0n),
  );
}

const BUCKET_LABEL: Record<Contribution["code"], string> = {
  daily_pay: "Daily pay",
  hourly_pay: "Hourly pay",
  overtime: "Overtime",
  off_day: "Off-day work",
  public_holiday: "Public holiday work",
};

const ORDER: Record<EarningCode, number> = {
  basic: 0,
  housing: 1,
  transport: 2,
  other_allowances: 3,
  named_allowance: 3.5,
  daily_pay: 4,
  hourly_pay: 5,
  overtime: 6,
  off_day: 7,
  public_holiday: 8,
  arrears: 9,
  adjustment_earning: 10,
  leave_deduction: 11,
  leave_refund: 12,
  clawback: 13,
};

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function koboText(value: Fraction): string {
  return value.den === 1n ? value.num.toString() : `${value.num}/${value.den}`;
}

function maxDate(a: string, b: string): string {
  return a > b ? a : b;
}

function minDate(a: string | null, b: string | null): string | null {
  if (a === null) return b;
  if (b === null) return a;
  return a < b ? a : b;
}

function clampRange(from: string, to: string | null, lo: string, hi: string): [string, string] {
  return [from > lo ? from : lo, to === null || to > hi ? hi : to];
}

/** The salary component a leave deduction line was for, from the engine's own label. */
function componentOf(label: string): (typeof COMPONENTS)[number] | null {
  const tail = label
    .slice(label.lastIndexOf(", ") + 2)
    .trim()
    .toLowerCase();
  return COMPONENTS.find((c) => c.label.toLowerCase() === tail) ?? null;
}

interface LeaveDeductionArgs {
  requestId: string;
  typeCode: string;
  counting: "working_days" | "calendar_days";
  percent: number;
  belowService: boolean;
  /** The leave's days inside the cycle the deduction is for. */
  from: string;
  to: string;
  /** That cycle's rostered working days while employed. */
  employedWorking: readonly CalendarDay[];
  /** That cycle's rostered days (the proration base). */
  rostered: number;
  holidays: ReadonlySet<string>;
  payRates: readonly PayRateInput[];
  /** "Unpaid leave, 5 Oct to 9 Oct"; the day count and component follow. */
  label: string;
  /** Closes the label after the day count (arrears put it inside brackets). */
  closeLabel?: string;
  /** At most this many days (arrears: the posted payslip's rostered days). */
  maxDays?: number;
  /** At most this much (late leave: what is left of the cycle's leave days' pay). */
  atMost?: Kobo;
  /** Slice 3.3: a half-day request, so each of its days is half a day. */
  half?: boolean;
  step: "leave_deduction" | "leave_arrears";
}

interface LeaveDeductionResult {
  lines: EarningLine[];
  trace: TraceStep;
  days: number;
  rates: string[];
}

/** The leave's days on each monthly pay version, at most `maxDays`, latest cut first. */
function leaveDaysByRate(
  a: Pick<
    LeaveDeductionArgs,
    "from" | "to" | "counting" | "employedWorking" | "holidays" | "payRates" | "maxDays"
  >,
) {
  const perRate = new Map<string, { rate: PayRateInput; days: number }>();
  for (const day of a.employedWorking) {
    if (day.date < a.from || day.date > a.to) continue;
    if (a.counting === "working_days" && a.holidays.has(day.date)) continue;
    const rate = versionOn(a.payRates, day.date);
    if (!rate || rate.payType !== "monthly") continue;
    const entry = perRate.get(rate.id) ?? { rate, days: 0 };
    entry.days += 1;
    perRate.set(rate.id, entry);
  }
  if (a.maxDays !== undefined) {
    // Clamp from the latest days back, so the count never passes the base.
    let excess = [...perRate.values()].reduce((n, e) => n + e.days, 0) - a.maxDays;
    for (const e of [...perRate.values()].reverse()) {
      if (excess <= 0) break;
      const cut = Math.min(e.days, excess);
      e.days -= cut;
      excess -= cut;
    }
  }
  return perRate;
}

/** Each salary part's pay for those days not paid by the leave, x 100 x the cycle's rostered days. */
const leaveWeights = (
  perRate: ReturnType<typeof leaveDaysByRate>,
  percent: number,
  components: readonly Component[],
): bigint[] =>
  components.map((_, i) =>
    [...perRate.values()].reduce(
      (sum, e) =>
        sum +
        (componentAmounts(e.rate, components)[i] ?? 0n) *
          BigInt(e.days) *
          BigInt(100 - percent),
      0n,
    ),
  );

/**
 * One leave request's deduction for one cycle (open questions 3 and 4): monthly gross x the
 * leave's rostered working days ÷ rota days in the cycle x (100 − pay percent)%, rounded once
 * and split across the salary components with allocateKobo. Public holidays are left out of a
 * working-day leave's days (as the 4.4 leave counter does) but stay in the base; calendar-day leave
 * keeps them. Null when it deducts nothing.
 */
function leaveDeduction(a: LeaveDeductionArgs): LeaveDeductionResult | null {
  const perRate = leaveDaysByRate(a);
  const counted = [...perRate.values()].reduce((n, e) => n + e.days, 0);
  if (counted === 0 || a.rostered === 0) return null;
  // Slice 3.3: a half day divides by twice the base, in whole numbers, rounded once.
  const days = a.half ? counted / 2 : counted;
  const components = componentsOf(a.payRates);
  const weights = leaveWeights(perRate, a.percent, components);
  const exact = roundHalfUp(
    weights.reduce((x, y) => x + y, 0n),
    BigInt(a.rostered) * (a.half ? 200n : 100n),
  );
  const total = a.atMost !== undefined && a.atMost < exact ? a.atMost : exact;
  if (total === 0n) return null;
  const parts = allocateKobo(total, weights);
  const label =
    a.closeLabel !== undefined
      ? `${a.label}, ${plural(days, "day")}${a.closeLabel}`
      : `${a.label} (${plural(days, "day")})`;
  const lines: EarningLine[] = [];
  components.forEach((component, i) => {
    const amount = parts[i] ?? 0n;
    if (amount === 0n) return;
    lines.push({
      code: "leave_deduction",
      label: `${label}, ${component.label.toLowerCase()}`,
      amountKobo: -amount,
      pensionable: component.pensionable,
      nhfBase: component.nhfBase,
      taxable: true,
      sources: [{ kind: "leave_request", id: a.requestId, from: a.from, to: a.to }],
    });
  });
  return {
    lines,
    days,
    rates: [...perRate.keys()],
    trace: {
      step: a.step,
      label,
      formula: `monthly gross x leave days ÷ rota days in the cycle x (100 − pay percent)%, rounded once${total < exact ? "; less what was already taken for other leave of that cycle" : ""}`,
      inputs: {
        leave_days: days,
        rostered_days: a.rostered,
        ...(total < exact ? { before_other_leave_kobo: exact.toString() } : {}),
        pay_percent: a.percent,
        below_service: a.belowService ? 1 : 0,
        type: a.typeCode,
      },
      valueKobo: -total,
      ruleRef: a.belowService ? "leave.pay_below_service" : "leave.pay_percent",
    },
  };
}

const SALARY_CODES: ReadonlySet<EarningCode> = new Set<EarningCode>([
  "basic",
  "housing",
  "transport",
  "other_allowances",
  "named_allowance",
]);

export interface RotationAbsenceArgs {
  rotation: RotationDaysInput | undefined;
  /** The cycle's rostered working days while employed. */
  employedWorking: readonly CalendarDay[];
  /** Rota days in the cycle (the proration base). */
  rostered: number;
  shifts: readonly { date: string; onLeave: boolean }[];
  leave: readonly Pick<LeaveInput, "startDate" | "endDate">[];
  holidays: ReadonlySet<string>;
  isOffice: (date: string) => boolean;
  payRates: readonly PayRateInput[];
  /** The salary lines less the leave deductions so far: the most this may take. */
  available: Kobo;
}

export interface RotationAbsenceResult {
  lines: EarningLine[];
  trace: TraceStep;
  dates: string[];
  rates: string[];
}

/**
 * The label of a rotation's unworked-days line (slice LW.1, the employment lawyer's follow-up
 * answer 6 of 4 Dec 2026): shown as a wage adjustment that reduces gross earned pay, not as a
 * deduction after gross. Lines posted before LW.1 carry `ROTATION_LABEL_BEFORE_LW1`.
 */
export const ROTATION_WAGE_ADJUSTMENT_LABEL = "Wage adjustment: unworked days";
export const ROTATION_LABEL_BEFORE_LW1 = "Unapproved days off on the rotation";

/** Whether an earning line is a rotation's unworked days (either label). */
export function isRotationAdjustmentLabel(label: string): boolean {
  return (
    label.startsWith(ROTATION_WAGE_ADJUSTMENT_LABEL) || label.startsWith(ROTATION_LABEL_BEFORE_LW1)
  );
}

/**
 * A rotation worker's unapproved days off (slice L2.19, owner decision 13 of 3 Dec 2026; confirm
 * with an adviser): monthly gross x those days ÷ rota days in the cycle, rounded once, split
 * across the salary components with allocateKobo (so the pension and NHF bases fall with it, as
 * unpaid leave's do), capped at what the salary still pays. A day counts when it is a rostered
 * working day of the calendar with an assigned shift, inside the employment and the rotation, was
 * decided as not worked, and is not a public holiday, an office day or approved leave, on a monthly
 * pay version. Each line names every day as a `rotation_day` source (paid once; a correction
 * run drops them). `open` lists rotation days not decided yet, never deducted.
 */
export function rotationAbsence(a: RotationAbsenceArgs): {
  result: RotationAbsenceResult | null;
  open: string[];
  /** Days that would be deducted, kept as a warning: the contract clause isn't confirmed. */
  notDeducted: string[];
} {
  const r = a.rotation;
  if (!r) return { result: null, open: [], notDeducted: [] };
  const versionFor = (d: string) => r.ranges.find((x) => x.from <= d && d <= x.to);
  const inRotation = (d: string) => versionFor(d) !== undefined;
  const onShift = new Set(a.shifts.filter((s) => !s.onLeave).map((s) => s.date));
  const onLeave = (d: string) => a.leave.some((l) => l.startDate <= d && l.endDate >= d);
  const counts = (d: string) =>
    inRotation(d) && onShift.has(d) && !a.holidays.has(d) && !a.isOffice(d) && !onLeave(d);
  const absent = new Set(r.absentDates);
  const pending = new Set(r.openDates);
  const open: string[] = [];
  const perRate = new Map<string, { rate: PayRateInput; days: number }>();
  const dates: string[] = [];
  for (const day of a.employedWorking) {
    if (!counts(day.date)) continue;
    const rate = versionOn(a.payRates, day.date);
    if (!rate || rate.payType !== "monthly") continue;
    if (pending.has(day.date) && !absent.has(day.date)) {
      open.push(day.date);
      continue;
    }
    if (!absent.has(day.date)) continue;
    const entry = perRate.get(rate.id) ?? { rate, days: 0 };
    entry.days += 1;
    perRate.set(rate.id, entry);
    dates.push(day.date);
  }
  // The employment lawyer (4 Dec 2026): lawful only when the contract or handbook states it.
  if (!r.clauseConfirmed) return { result: null, open, notDeducted: dates };
  if (dates.length === 0 || a.rostered === 0 || a.available <= 0n) {
    return { result: null, open, notDeducted: [] };
  }
  const components = componentsOf(a.payRates);
  const weights = components.map((_, i) =>
    [...perRate.values()].reduce(
      (sum, e) => sum + (componentAmounts(e.rate, components)[i] ?? 0n) * BigInt(e.days),
      0n,
    ),
  );
  const exact = roundHalfUp(
    weights.reduce((x, y) => x + y, 0n),
    BigInt(a.rostered),
  );
  const total = exact > a.available ? a.available : exact;
  if (total <= 0n) return { result: null, open, notDeducted: [] };
  const parts = allocateKobo(total, weights);
  const runs = dateRuns(dates);
  const shown = runs
    .slice(0, 4)
    .map((x) => formatLeaveRange(x.from, x.to, false))
    .join(", ");
  const more = runs.length > 4 ? ` and ${runs.length - 4} more` : "";
  // Slice LW.1 (the employment lawyer, follow-up answer 6): a wage adjustment for unworked days.
  // It is a negative earning line, so it reduces gross earned before PAYE, pension and NHF, and the
  // one-third cap's base, exactly as unpaid leave does; it is never inside the cap.
  const label = `${ROTATION_WAGE_ADJUSTMENT_LABEL}, ${shown}${more} (${plural(dates.length, "day")})`;
  // Each day names its rotation version, so it is deducted once (the paid-once constraint) and
  // leave is never approved over it once posted (review H1).
  const sources: PaySourceRef[] = dates.map((date) => ({
    kind: "rotation_day",
    id: versionFor(date)?.rotationId ?? "",
    date,
  }));
  const lines: EarningLine[] = [];
  components.forEach((component, i) => {
    const amount = parts[i] ?? 0n;
    if (amount === 0n) return;
    lines.push({
      code: "leave_deduction",
      label: `${label}, ${component.label.toLowerCase()}`,
      amountKobo: -amount,
      pensionable: component.pensionable,
      nhfBase: component.nhfBase,
      taxable: true,
      sources,
    });
  });
  return {
    open,
    notDeducted: [],
    result: {
      lines,
      dates,
      rates: [...perRate.keys()],
      trace: {
        step: "rotation_absence",
        label,
        formula:
          exact > total
            ? "monthly gross x unapproved days off ÷ rota days in the cycle, rounded once; capped at the salary left after leave"
            : "monthly gross x unapproved days off ÷ rota days in the cycle, rounded once",
        inputs: {
          days: dates.length,
          rostered_days: a.rostered,
          deduction_kobo: exact.toString(),
          capped_kobo: total.toString(),
        },
        valueKobo: -total,
        ruleRef:
          "owner decision 13 (3 Dec 2026); employment lawyer 4 Dec 2026: a wage adjustment for unworked days, outside the one-third cap",
      },
    },
  };
}

/** Slice 12.10: leave took back more of a paid cycle than the pay for its days, and nobody was told. */
export interface LeaveOverTaken {
  periodStart: string;
  periodEnd: string;
  kobo: Kobo;
  /** It was all taken after tax, so it never lowered the pension base. */
  afterTax: boolean;
}

/** Less than this is each leave rounded by itself, never worth asking about: ₦1. */
const OVER_TAKEN_FROM: Kobo = 100n;

/** Slice 12.10: what the run asks about leave days with no shift. */
export interface LeaveNoShiftWarning {
  dates: string[];
  /** The leave takes the whole cycle, and nothing in it is a working day: it pays no salary. */
  wholeCycle: boolean;
  /** Their week changes, so the rule doesn't say (else the rule isn't in force yet). */
  unclear: boolean;
  /** Late leave of a cycle already paid that nobody has decided yet. */
  late: string[];
  /** The same for someone who joined or left in that cycle: payroll can't take it back itself. */
  latePart: string[];
  /** Some of `dates` come after their last shift, so they stand on the usual working days. */
  usual: boolean;
  /** Slice 12.7: some are at the company's own premises where the rota decides. */
  onARota?: boolean;
}

/**
 * Leave days with no shift that stay days off (slice 12.10), for the run's warning. Before the rule
 * starts: unpaid and part-paid leave always; paid leave only for someone who joins or leaves in
 * the cycle, or has no working days in it. Once it has started: only days it can't decide.
 */
function leaveNoShiftWarning(
  worker: EarningsWorker,
  period: Pick<PayPeriod, "start" | "end">,
  calendar: readonly CalendarDay[],
): LeaveNoShiftWarning | null {
  const all = (worker.leaveNoShift ?? []).filter(
    // Slice 12.7: with nothing planned at a place on the rota, the usual days decide those too.
    (d) => d.date >= period.start && d.date <= period.end && leaveRuled(worker, d.date),
  );
  if (all.length === 0) return null;
  const employed = calendar.filter((d) => d.employed);
  const working = new Map(calendar.map((d) => [d.date, d.working]));
  const none = employed.every((d) => !d.working);
  const wholeCycle =
    calendar.every((d) => !d.working) &&
    employed.every((d) => worker.leave.some((l) => l.startDate <= d.date && d.date <= l.endDate));
  const part = employed.length < calendar.length;
  const dates = new Set<string>();
  let unclear = false;
  let usual = false;
  for (const d of all) {
    const undecided = d.how === "unclear" || (!d.applies && d.working && !working.get(d.date));
    if (!undecided) continue;
    const rate = versionOn(worker.payRates, d.date);
    if (!wholeCycle && rate?.payType !== "monthly") continue;
    const reduced = worker.leave.some(
      (l) =>
        l.startDate <= d.date &&
        d.date <= l.endDate &&
        (l.payPercent === null || l.payPercent < 100 || l.payBelowService === true),
    );
    if (!d.applies && !reduced && !part && !none) continue;
    dates.add(d.date);
    if (d.how === "unclear") unclear = true;
    if (working.get(d.date)) usual = true;
  }
  if (dates.size === 0) return null;
  const onARota = [...dates].some((d) => onRota(worker, d));
  return {
    dates: [...dates].sort(),
    wholeCycle,
    unclear,
    late: [],
    latePart: [],
    usual,
    ...(onARota ? { onARota } : {}),
  };
}

/** "5 Oct to 9 Oct, 12 Oct", at most four ranges. */
function rangesText(dates: readonly string[]): string {
  const runs = dateRuns(dates);
  const shown = runs
    .slice(0, 4)
    .map((x) => formatLeaveRange(x.from, x.to, false))
    .join(", ");
  return runs.length > 4 ? `${shown} and ${runs.length - 4} more` : shown;
}

/** The worker's earning lines for the cycle, with the trace (see the file header). */
export function computeEarnings(input: EarningsInput, policy: PayPolicy): EarningsResult {
  const result = earningsFor(input, policy);
  const answered = [
    ...(input.worker.leaveNoShift ?? []),
    ...(input.worker.leaveArrears ?? []).flatMap((l) => l.leaveNoShift ?? []),
  ].filter((d) => d.how === "answer");
  if (answered.length === 0) return result;
  // Slice 12.10: what the answer changes, for whoever approves: the same sum without it.
  const without = (days: readonly LeaveNoShiftInput[] | undefined) =>
    (days ?? []).flatMap((d) =>
      d.how !== "answer" ? [d] : d.instead ? [{ date: d.date, ...d.instead }] : [],
    );
  const other = earningsFor(
    {
      ...input,
      worker: {
        ...input.worker,
        leaveNoShift: without(input.worker.leaveNoShift),
        leaveArrears: (input.worker.leaveArrears ?? []).map((l) => ({
          ...l,
          leaveNoShift: without(l.leaveNoShift),
          // What was already taken stays as it was taken.
          ...(l.others
            ? {
                others: l.others.map((o) =>
                  o.takenKobo === null ? { ...o, leaveNoShift: without(o.leaveNoShift) } : o,
                ),
              }
            : {}),
        })),
      },
    },
    policy,
  );
  const gross = (r: EarningsResult) =>
    sumKobo(r.lines.map((l) => l.amountKobo)) -
    sumKobo((r.deductions ?? []).map((l) => l.amountKobo));
  const working = [...new Set(answered.filter((d) => d.working).map((d) => d.date))].sort();
  result.trace.push({
    step: "leave_no_shift_answer",
    label: `Answered by payroll: ${plural(working.length, "working day")}${working.length > 0 ? `, ${rangesText(working)}` : ""}, of ${plural(new Set(answered.map((d) => d.date)).size, "leave day")} with no shift`,
    formula: "pay with the answer less pay without it, before tax",
    inputs: { days: answered.length, working: working.length },
    valueKobo: gross(result) - gross(other),
    ruleRef: "leave.no_shift",
  });
  return result;
}

function earningsFor(input: EarningsInput, policy: PayPolicy): EarningsResult {
  const { period } = input;
  const worker = withMoves(period, input.worker);
  const holidays = new Set(input.holidays);
  const lines: EarningLine[] = [];
  const trace: TraceStep[] = [];
  const flags = new Set<EarningsFlag>();
  const usedRates = new Set<string>();
  const unrated = new Set<string>();

  // --- The rostered-day calendar -------------------------------------------------------------
  const calendar: CalendarDay[] = rosteredCalendar(period, worker, input.defaultWorkDays);
  const rostered = calendar.filter((d) => d.working).length;
  const employedWorking = calendar.filter((d) => d.working && d.employed);
  const rotaDecided = employedWorking.filter((d) => onRota(worker, d.date)).length;
  trace.push({
    step: "rostered_days",
    label: `${plural(rostered, "rota working day")} in ${formatLeaveRange(period.start, period.end, false)}, ${employedWorking.length} while employed`,
    formula: "assigned shifts (leave removals included); else usual days; else company days",
    inputs: {
      cycle_days: calendar.length,
      rostered_days: rostered,
      employed_days: employedWorking.length,
      // Slice 12.7: only when the rota decides some of them, so other traces stay as they were.
      ...(rotaDecided > 0 ? { rota_days_at_own_premises: rotaDecided } : {}),
    },
    valueKobo: null,
    ruleRef: "pay_policy.proration",
  });
  // Slice 12.10: leave of the whole cycle with nothing planned asks, and doesn't stop the company's
  // run; no working days for any other reason still does.
  let noShift = leaveNoShiftWarning(worker, period, calendar);
  if (rostered === 0 && !noShift?.wholeCycle) flags.add("no_rostered_days");
  const decided = (worker.leaveNoShift ?? []).filter(
    (d) =>
      d.applies &&
      d.how !== "unclear" &&
      d.date >= period.start &&
      d.date <= period.end &&
      leaveRuled(worker, d.date),
  );
  if (decided.length > 0) {
    const counted = decided.filter((d) => d.working).map((d) => d.date);
    trace.push({
      step: "leave_no_shift",
      label: `Leave days with no shift planned: ${plural(counted.length, "working day")}${counted.length > 0 ? `, ${rangesText(counted)}` : ""}`,
      formula:
        "their answer from payroll; else their rotation; else their own steady week; else their usual days",
      inputs: {
        days: decided.length,
        working: counted.length,
        answered: decided.filter((d) => d.how === "answer").length,
        rotation: decided.filter((d) => d.how === "rotation").length,
        own_week: decided.filter((d) => d.how === "weekly").length,
        usual_days: decided.filter((d) => d.how === "usual").length,
      },
      valueKobo: null,
      ruleRef: "leave.no_shift",
    });
  }
  const workingOn = new Map(calendar.map((d) => [d.date, d.working]));
  if (
    calendar.some((d) => !d.employed) &&
    // Slice HO.2 (owner, 3 Dec 2026): office shifts never count here; office pay follows the
    // usual days, so a roster at an office is no reason to check the pattern.
    ((worker.lastRostered !== null && !onOffice(worker, worker.lastRostered)) ||
      worker.shifts.some((s) => !onOffice(worker, s.date))) &&
    outsidePattern(period, worker, input.defaultWorkDays).source === "company"
  ) {
    flags.add("roster_pattern_unknown");
  }
  // Slice 12.7: nothing was planned for them in the cycle, so these count on the usual days. Only a
  // monthly salary is worked out on them.
  const rotaUnplannedDates = employedWorking
    .filter(
      (d) =>
        inDays(worker.rotaUnplannedDays, d.date) &&
        versionOn(worker.payRates, d.date)?.payType === "monthly",
    )
    .map((d) => d.date);
  if (rotaUnplannedDates.length > 0) flags.add("rota_nothing_planned");
  // Slice 12.7: under two weeks in the cycle may hold no full week of theirs to read, and leave in it
  // then counts by which was planned first, the rota or the leave.
  const employedDays = calendar.filter((d) => d.employed);
  if (
    employedDays.length < 14 &&
    employedDays.length < calendar.length &&
    employedDays.some((d) => versionOn(worker.payRates, d.date)?.payType === "monthly") &&
    employedDays.some((d) => onRota(worker, d.date)) &&
    employedDays.some((d) => worker.leave.some((l) => l.startDate <= d.date && d.date <= l.endDate))
  ) {
    flags.add("rota_short_with_leave");
  }
  const dayPolicy = (date: string): PayPolicy => {
    const on = input.policyOn?.(date) ?? {};
    return {
      ...policy,
      overtimeMultiplierBps: on.overtimeMultiplierBps ?? policy.overtimeMultiplierBps,
      offDayPaidMinutes: on.offDayPaidMinutes ?? policy.offDayPaidMinutes,
      holidayMultiplierBps:
        on.holidayMultiplierBps ?? policy.holidayMultiplierBps ?? HOLIDAY_MULTIPLIER_DEFAULT_BPS,
      ...(on.otAfterMinutes !== undefined ? { otAfterMinutes: on.otAfterMinutes } : {}),
      ...(on.weekdayOvertimeBps !== undefined ? { weekdayOvertimeBps: on.weekdayOvertimeBps } : {}),
      ...(on.restDayOvertimeBps !== undefined ? { restDayOvertimeBps: on.restDayOvertimeBps } : {}),
      ...(on.holidayAbsoluteBps !== undefined ? { holidayAbsoluteBps: on.holidayAbsoluteBps } : {}),
    };
  };

  for (const day of employedWorking) {
    if (!versionOn(worker.payRates, day.date)) unrated.add(day.date);
  }

  // --- Monthly salary ------------------------------------------------------------------------
  const monthlyRates = worker.payRates.filter((r) => r.payType === "monthly");
  const employedAll =
    worker.startDate <= period.start && (worker.endDate === null || worker.endDate >= period.end);
  const wholeCycleRate = employedAll
    ? (monthlyRates.find(
        (r) =>
          r.effectiveFrom <= period.start &&
          (r.effectiveTo === null || r.effectiveTo >= period.end),
      ) ?? null)
    : null;

  const salaryParts = componentsOf(worker.payRates);
  for (const rate of monthlyRates) {
    const [from, to] = clampRange(
      maxDate(rate.effectiveFrom, worker.startDate),
      minDate(rate.effectiveTo, worker.endDate),
      period.start,
      period.end,
    );
    // No working days on the rota in the cycle: no salary at all (flagged no_rostered_days).
    if (from > to || rostered === 0) continue;
    let total: Kobo;
    let parts: Kobo[];
    let days: number;
    let formula: string;
    if (wholeCycleRate) {
      if (rate.id !== wholeCycleRate.id) continue;
      days = rostered;
      total = monthlyGross(rate);
      parts = componentAmounts(rate, salaryParts);
      formula = "monthly gross (employed the whole cycle on one pay rate)";
    } else {
      days = employedWorking.filter(
        (d) => versionOn(worker.payRates, d.date)?.id === rate.id,
      ).length;
      if (days === 0) continue;
      total = roundHalfUp(monthlyGross(rate) * BigInt(days), BigInt(rostered));
      parts = allocateKobo(total, componentAmounts(rate, salaryParts));
      formula = "monthly gross x rota days employed ÷ rota days in the cycle, rounded once";
    }
    usedRates.add(rate.id);
    const range = formatLeaveRange(from, to, false);
    const share = wholeCycleRate ? range : `${range} (${days} of ${rostered} days)`;
    salaryParts.forEach((component, i) => {
      const amount = parts[i] ?? 0n;
      if (amount === 0n) return;
      lines.push({
        code: component.code,
        label: `${component.label}, ${share}`,
        amountKobo: amount,
        pensionable: component.pensionable,
        nhfBase: component.nhfBase,
        taxable: true,
        sources: [{ kind: "pay_rate", id: rate.id, from, to }],
      });
    });
    trace.push({
      step: "salary",
      label: `Salary, ${share}`,
      formula,
      inputs: {
        monthly_gross_kobo: monthlyGross(rate).toString(),
        employed_rostered_days: days,
        rostered_days: rostered,
        basic_kobo: rate.basic.toString(),
        housing_kobo: rate.housing.toString(),
        transport_kobo: rate.transport.toString(),
        other_allowances_kobo: rate.otherAllowances.toString(),
        ...(rate.items
          ? {
              named_allowances_kobo: rate.items.reduce((n, i) => n + i.amount, 0n).toString(),
            }
          : {}),
      },
      valueKobo: total,
      ruleRef: "pay_policy.proration",
    });
  }

  // --- Worked days: daily and hourly pay, overtime, off days, public holidays ----------------
  const allDays = groupByDate(worker.lines);
  const isOffice = (date: string) => onOffice(worker, date);
  // Slice HO.2 (owner decision 7, money re-review): a shift on an office day doesn't decide its
  // pay. The office's usual days do, so a rostered Saturday pays exactly as an unrostered one.
  const countsShift = (day: DayLines) => day.anyShift && !isOffice(day.date);
  const extra = extraShiftDates(allDays, policy.workDaysPerWeek, isOffice);
  interface Bucket {
    code: EarningCode;
    rate: PayRateInput | null;
    value: Fraction;
    minutes: number;
    days: number;
    sources: PaySourceRef[];
    periodStart?: string;
    policy: PayPolicy;
  }
  const buckets = new Map<string, Bucket>();
  const addTo = (
    key: string,
    seed: Omit<Bucket, "value" | "minutes" | "days" | "sources">,
    c: Contribution,
    day: DayLines,
    paidAsOffDay = false,
  ) => {
    const bucket = buckets.get(key) ?? { ...seed, value: ZERO, minutes: 0, days: 0, sources: [] };
    bucket.value = add(bucket.value, c.value);
    bucket.minutes += c.minutes;
    bucket.days += c.days;
    for (const id of day.lineIds) {
      if (!bucket.sources.some((s) => s.kind === "timesheet_line" && s.id === id)) {
        bucket.sources.push({
          kind: "timesheet_line",
          id,
          workDate: day.date,
          ...(paidAsOffDay ? { offDay: true } : {}),
        });
      }
    }
    buckets.set(key, bucket);
  };

  const cycleDays = [...allDays.values()]
    .filter((d) => d.date >= period.start && d.date <= period.end)
    .sort((a, b) => a.date.localeCompare(b.date));
  const rotaUnrosteredDates: string[] = [];
  for (const day of cycleDays) {
    const rate = versionOn(worker.payRates, day.date);
    if (!rate) {
      unrated.add(day.date);
      continue;
    }
    usedRates.add(rate.id);
    // A no-shift day is an off day only when the calendar has it off: a clock-in on a fallback
    // working day is covered by salary (its overtime minutes are still paid).
    const offDay = (!countsShift(day) && !workingOn.get(day.date)) || extra.has(day.date);
    if (offDay && !day.anyShift && rate.payType === "monthly" && onRota(worker, day.date)) {
      rotaUnrosteredDates.push(day.date);
    }
    const p = dayPolicy(day.date);
    for (const c of dayContributions(day, rate, offDay, holidays.has(day.date), p)) {
      addTo(
        `${c.code}|${rate.id}|${p.overtimeMultiplierBps}|${p.offDayPaidMinutes}|${c.code === "public_holiday" ? p.holidayMultiplierBps : ""}|${c.policy?.overtimeMultiplierBps ?? ""}|${p.otAfterMinutes ?? ""}|${c.code === "public_holiday" ? (p.holidayAbsoluteBps ?? "") : ""}`,
        { code: c.code, rate, policy: c.policy ?? p },
        c,
        day,
        offDay && rate.payType === "monthly",
      );
    }
  }

  // Slice 6.11 (money review H1): a monthly worker's no-shift clock-in on a working day (Head
  // office staff every weekday) is covered by salary and adds no earning. It is still paid by this
  // cycle, so it is recorded as a source of the salary line: otherwise the next run's arrears read
  // would find an approved day in a posted cycle with no source and pay it again as an off day.
  const sourced = new Set(
    [...buckets.values()].flatMap((b) =>
      b.sources.flatMap((src) => (src.kind === "timesheet_line" ? [src.id] : [])),
    ),
  );
  for (const day of cycleDays) {
    if (countsShift(day) || !workingOn.get(day.date) || extra.has(day.date)) continue;
    const rate = versionOn(worker.payRates, day.date);
    if (!rate || rate.payType !== "monthly") continue;
    const salary = lines.find(
      (l) =>
        SALARY_CODES.has(l.code) &&
        l.sources.some((src) => src.kind === "pay_rate" && src.id === rate.id),
    );
    if (!salary) continue;
    for (const id of day.lineIds) {
      if (sourced.has(id)) continue;
      sourced.add(id);
      salary.sources.push({ kind: "timesheet_line", id, workDate: day.date });
    }
  }

  // --- Arrears: days from posted cycles approved after posting -------------------------------
  const arrearsCalendars = new Map<string, Map<string, boolean>>();
  const arrearsWorking = (periodStart: string, date: string): boolean => {
    let days = arrearsCalendars.get(periodStart);
    if (!days) {
      const end = periodEnd(periodStart);
      days = new Map(
        rosteredCalendar(
          { start: periodStart, end },
          {
            ...worker,
            shifts: (worker.arrearsShifts ?? []).filter(
              (s) => s.date >= periodStart && s.date <= end,
            ),
          },
          input.defaultWorkDays,
        ).map((d) => [d.date, d.working] as const),
      );
      arrearsCalendars.set(periodStart, days);
    }
    return days.get(date) ?? false;
  };
  const arrearsDays = groupByDate(worker.arrears);
  const arrearsWeek = new Map(worker.arrears.map((a) => [a.workDate, a]));
  // Off days owed per ISO week: approved shift days past work_days_per_week, less the off days the
  // original run already paid for that week. The latest-ranked arrears days of the week carry
  // them, so a late-approved Monday in a six-shift week still brings the week's off day.
  const arrearsOffDays = new Set<string>();
  const byWeek = new Map<string, ArrearsDayInput[]>();
  for (const a of worker.arrears) {
    if (!a.hasShift || a.workedMinutes + a.otMinutes <= 0 || isOffice(a.workDate)) continue;
    const key = weekKey(a.workDate);
    if (!byWeek.get(key)?.some((x) => x.workDate === a.workDate)) {
      byWeek.set(key, [...(byWeek.get(key) ?? []), a]);
    }
  }
  for (const days of byWeek.values()) {
    const first = days[0]!;
    const owed = Math.max(0, first.weekShiftDays - policy.workDaysPerWeek - first.weekOffDaysPaid);
    days
      .sort((x, y) => y.weekShiftRank - x.weekShiftRank || y.workDate.localeCompare(x.workDate))
      .slice(0, owed)
      .forEach((d) => arrearsOffDays.add(d.workDate));
  }
  for (const day of [...arrearsDays.values()].sort((a, b) => a.date.localeCompare(b.date))) {
    const meta = arrearsWeek.get(day.date);
    const rate = versionOn(worker.payRates, day.date);
    if (!meta || !rate) {
      unrated.add(day.date);
      continue;
    }
    usedRates.add(rate.id);
    // Slice 6.11 (money review H1-a): a no-shift arrears day is an off day only when its posted
    // period's own calendar has it off (that period's shifts, else the usual days; an office's
    // days by the usual days). On a working day it is covered by that period's salary, so only
    // its overtime minutes are paid.
    const offDay =
      (!countsShift(day) && !arrearsWorking(meta.periodStart, day.date)) ||
      arrearsOffDays.has(day.date);
    const p = dayPolicy(day.date);
    const owed = dayContributions(day, rate, offDay, holidays.has(day.date), p);
    for (const c of owed) {
      addTo(
        `arrears|${meta.periodStart}`,
        { code: "arrears", rate: null, periodStart: meta.periodStart, policy: p },
        c,
        day,
        offDay && rate.payType === "monthly",
      );
    }
    // A covered arrears day (a monthly worker's working day, nothing owed) is settled by this
    // run: recorded as a source of the salary line, so it doesn't come back every month.
    if (owed.length === 0 && !countsShift(day) && rate.payType === "monthly") {
      const salary = lines.find(
        (l) =>
          SALARY_CODES.has(l.code) && l.sources.some((s) => s.kind === "pay_rate"),
      );
      if (salary) {
        for (const id of day.lineIds) {
          if (!salary.sources.some((s) => s.kind === "timesheet_line" && s.id === id)) {
            salary.sources.push({ kind: "timesheet_line", id, workDate: day.date });
          }
        }
      }
    }
  }

  for (const bucket of buckets.values()) {
    const amount = roundFraction(bucket.value);
    if (bucket.code === "arrears") {
      const start = bucket.periodStart!;
      const end = periodEnd(start);
      const label = `Arrears, ${formatLeaveRange(start, end, false)}, approved after posting (${plural(bucket.days, "day")})`;
      lines.push({
        code: "arrears",
        label,
        amountKobo: amount,
        pensionable: false,
        nhfBase: false,
        taxable: true,
        sources: bucket.sources,
      });
      trace.push({
        step: "arrears",
        label,
        formula: "each day by the day rules at the pay rate on that day, rounded once",
        inputs: { days: bucket.days, minutes: bucket.minutes, exact_kobo: koboText(bucket.value) },
        valueKobo: amount,
        ruleRef: "earnings.arrears",
      });
      continue;
    }
    const rate = bucket.rate!;
    const code = bucket.code as Contribution["code"];
    const policy = bucket.policy;
    const label =
      code === "daily_pay"
        ? `Daily pay, ${plural(bucket.days, "day")} at ${formatNaira(rate.dailyRate)}`
        : code === "off_day"
          ? `Off-day work, ${plural(bucket.days, "day")} of ${formatMinutes(policy.offDayPaidMinutes)} at ${hourlyLabel(rate, policy, true)}`
          : `${BUCKET_LABEL[code]}, ${formatMinutes(bucket.minutes)} at ${hourlyLabel(rate, policy, code !== "hourly_pay", code === "public_holiday")}`;
    lines.push({
      code,
      label,
      amountKobo: amount,
      pensionable: false,
      nhfBase: false,
      taxable: true,
      sources: bucket.sources,
    });
    trace.push({
      step: code,
      label,
      formula:
        code === "daily_pay"
          ? "daily rate x days worked"
          : code === "hourly_pay"
            ? "worked minutes x hourly rate ÷ 60"
            : code === "public_holiday" &&
                holidayBps(policy) !== 10_000n &&
                policy.holidayAbsoluteBps === undefined
              ? "minutes x normal hourly rate x multiplier x holiday multiplier ÷ 60, rounded once"
              : "minutes x normal hourly rate x multiplier ÷ 60, rounded once",
      inputs: {
        minutes: bucket.minutes,
        days: bucket.days,
        multiplier_bps:
          code === "public_holiday" && policy.holidayAbsoluteBps !== undefined
            ? policy.holidayAbsoluteBps
            : policy.overtimeMultiplierBps,
        // Slice 3.5: shown only when a company rule starts overtime after set hours.
        ...(code === "overtime" && policy.otAfterMinutes !== undefined
          ? { overtime_after_minutes: policy.otAfterMinutes }
          : {}),
        // Slice 5.9c: shown only when the company pays holidays at other than 1.0x, so traces
        // worked out at the default stay as they were.
        ...(code === "public_holiday" &&
        holidayBps(policy) !== 10_000n &&
        policy.holidayAbsoluteBps === undefined
          ? { holiday_multiplier_bps: Number(holidayBps(policy)) }
          : {}),
        exact_kobo: koboText(bucket.value),
        pay_rate_from: rate.effectiveFrom,
      },
      valueKobo: amount,
      ruleRef: `pay_policy.${code}`,
    });
  }

  // --- Leave: unpaid and part-paid days ------------------------------------------------------
  let leaveDeducted = 0;
  for (const leave of worker.leave) {
    if (leave.payPercent === null) {
      flags.add("leave_pay_missing");
      continue;
    }
    const percent = leave.payBelowService ? 0 : leave.payPercent;
    const [from, to] = clampRange(leave.startDate, leave.endDate, period.start, period.end);
    if (from > to || percent >= 100) continue;
    const what = percent === 0 ? "Unpaid leave" : `Leave paid at ${percent}%`;
    const out = leaveDeduction({
      requestId: leave.requestId,
      typeCode: leave.typeCode,
      counting: leave.counting,
      percent,
      belowService: leave.payBelowService === true,
      from,
      to,
      employedWorking,
      rostered,
      holidays,
      payRates: worker.payRates,
      label: `${what}, ${formatLeaveRange(from, to, false)}`,
      step: "leave_deduction",
      ...(leave.half ? { half: true } : {}),
    });
    if (!out) continue;
    leaveDeducted += out.days;
    lines.push(...out.lines);
    trace.push(out.trace);
  }

  // --- Rotation: unapproved days off (slice L2.19, owner decision 13) ----------------------
  const rotation = rotationAbsence({
    rotation: worker.rotation,
    employedWorking,
    rostered,
    shifts: worker.shifts,
    leave: worker.leave,
    holidays,
    // Slice 12.7: a rota deciding the days never brings the deduction to the company's premises.
    isOffice: (date) => inDays(worker.ownPremisesDays ?? worker.officeDays, date),
    payRates: worker.payRates,
    // Never more than what the cycle's salary still pays after its leave deductions.
    available: lines
      .filter((l) => SALARY_CODES.has(l.code) || l.code === "leave_deduction")
      .reduce((n, l) => n + l.amountKobo, 0n),
  });
  if (rotation.result) {
    lines.push(...rotation.result.lines);
    trace.push(rotation.result.trace);
    for (const r of rotation.result.rates) usedRates.add(r);
    flags.add("rotation_days_deducted");
  }
  if (rotation.notDeducted.length > 0) flags.add("rotation_days_not_deducted");
  // Review L-a: an arrears day worked now that a posted run deducted (refund by adjustment).
  const deductedBefore = new Set(worker.rotation?.deductedDates ?? []);
  const workedLater = [
    ...new Set(
      worker.arrears
        .filter((x) => x.workedMinutes > 0 && deductedBefore.has(x.workDate))
        .map((x) => x.workDate),
    ),
  ].sort();
  if (workedLater.length > 0) flags.add("rotation_day_worked_later");
  // Review L-b: leave waiting over a deducted day (approving it is refused, MLTA5).
  const leaveRefused = [...(worker.rotation?.leaveRefusedDates ?? [])].sort();
  if (leaveRefused.length > 0) flags.add("rotation_leave_refused");

  // --- Leave arrears: approved after its period was posted (slice 5.7c) ---------------------
  const deductions: DeductionLine[] = [];
  // Slice 12.10: what this run takes back so far, per paid cycle.
  const takenBack = new Map<string, { weight: bigint; kobo: bigint }>();
  const NONE_TAKEN = { weight: 0n, kobo: 0n };
  const paidWhole = (c: { periodStart: string; periodEnd: string }) =>
    worker.startDate <= c.periodStart && (worker.endDate === null || worker.endDate >= c.periodEnd);
  /**
   * A paid cycle's working days with its late leave's days with no shift in them, how many the posted
   * base then is, and what a leave's days in it weigh (kobo × percent).
   */
  const paidCycle = (
    c: Pick<
      LeaveArrearsInput,
      "periodStart" | "periodEnd" | "rosteredDays" | "shifts" | "rosteredTo"
    >,
    known: readonly LeaveNoShiftInput[],
    late: readonly LeaveNoShiftInput[],
  ) => {
    // The posted period's own calendar: the worker's shifts then, else their usual days, and how far
    // the roster went when that period was approved.
    const workedDays = (leaveNoShift: readonly LeaveNoShiftInput[]) =>
      rosteredCalendar(
        { start: c.periodStart, end: c.periodEnd },
        {
          ...worker,
          shifts: c.shifts,
          ...(c.rosteredTo ? { lastRostered: c.rosteredTo } : {}),
          leaveNoShift,
        },
        input.defaultWorkDays,
      ).filter((d) => d.working && d.employed);
    const joins = paidWhole(c) && leaveRuleDays({ leaveNoShift: late }).size > 0;
    const earlier = workedDays(joins ? [...known, ...late] : []);
    // Nothing was paid on a base of 0 days, so nothing of it is taken back.
    const base =
      c.rosteredDays === 0 || !joins
        ? c.rosteredDays
        : c.rosteredDays + earlier.length - workedDays(known).length;
    // Slice 3.3: in half days, so the sums below divide by twice the base.
    const weightOf = (
      l: Pick<LeaveArrearsInput, "from" | "to" | "counting" | "half">,
      percent: number,
    ) =>
      (l.half ? 1n : 2n) *
      leaveWeights(
        leaveDaysByRate({
          from: l.from,
          to: l.to,
          counting: l.counting,
          employedWorking: earlier,
          holidays,
          payRates: worker.payRates,
        }),
        percent,
        componentsOf(worker.payRates),
      ).reduce((x, y) => x + y, 0n);
    return { joins, earlier, base, weightOf };
  };
  for (const leave of worker.leaveArrears ?? []) {
    if (leave.payPercent === null) {
      flags.add("leave_pay_missing");
      continue;
    }
    const percent = leave.payBelowService ? 0 : leave.payPercent;
    if (percent >= 100 || leave.from > leave.to) continue;
    // Slice 12.10: this leave's days with no shift. Employed all that period, the days the rule
    // counts join both the leave's days and the posted base (they were days off in it), and so do
    // those of every other late leave of that period, whenever it was taken back. For someone who
    // joined or left in it the posted base can't be put right here, so the run says so.
    const wholePeriod = paidWhole(leave);
    const asked = leave.leaveNoShift ?? [];
    const ruled = wholePeriod ? leaveRuleDays({ leaveNoShift: asked }) : new Map<string, boolean>();
    const others = wholePeriod ? (leave.others ?? []) : [];
    const known = others.filter((o) => !o.late).flatMap((o) => o.leaveNoShift);
    const lateDays = [...asked, ...others.filter((o) => o.late).flatMap((o) => o.leaveNoShift)];
    const undecided = asked.filter(
      (d) => (d.how === "unclear" || d.working) && ruled.get(d.date) === undefined,
    );
    if (undecided.length > 0) {
      flags.add("leave_no_shift");
      const so: LeaveNoShiftWarning = noShift ?? {
        dates: [],
        wholeCycle: false,
        unclear: false,
        late: [],
        latePart: [],
        usual: false,
      };
      const key = wholePeriod ? "late" : "latePart";
      noShift = {
        ...so,
        [key]: [...new Set([...so[key], ...undecided.map((d) => d.date)])].sort(),
      };
    }
    // Several leaves on a base that grew: together never more than the pay for their days on it. One
    // taken back before the others were known took its days on a smaller base, so the next takes less.
    const { joins, earlier, base, weightOf } = paidCycle(leave, known, lateDays);
    let atMost: bigint | undefined;
    if (joins && base > 0 && others.length > 0) {
      const settled = others.filter((o) => o.takenKobo !== null && o.payPercent !== null);
      const before = takenBack.get(leave.periodStart) ?? NONE_TAKEN;
      const weight =
        before.weight +
        weightOf(leave, percent) +
        settled.reduce((n, o) => n + weightOf(o, o.payBelowService ? 0 : o.payPercent!), 0n);
      const taken = before.kobo + settled.reduce((n, o) => n + o.takenKobo!, 0n);
      const left = roundHalfUp(weight, BigInt(base) * 200n) - taken;
      atMost = left > 0n ? left : 0n;
    }
    const what = percent === 0 ? "Unpaid leave" : `Leave paid at ${percent}%`;
    const range = `${what} in ${formatLeaveRange(leave.periodStart, leave.periodEnd, false)}, approved after posting (${formatLeaveRange(leave.from, leave.to, false)}`;
    const source: PaySourceRef = {
      kind: "leave_request",
      id: leave.requestId,
      from: leave.from,
      to: leave.to,
    };
    const out = leaveDeduction({
      requestId: leave.requestId,
      typeCode: leave.typeCode,
      counting: leave.counting,
      percent,
      belowService: leave.payBelowService === true,
      from: leave.from,
      to: leave.to,
      employedWorking: earlier,
      rostered: base,
      holidays,
      payRates: worker.payRates,
      label: range,
      closeLabel: ")",
      step: "leave_arrears",
      // Never more days than the posted payslip's base (money review L6).
      maxDays: base,
      ...(atMost === undefined ? {} : { atMost }),
      ...(leave.half ? { half: true } : {}),
    });
    if (atMost !== undefined) {
      const before = takenBack.get(leave.periodStart) ?? NONE_TAKEN;
      takenBack.set(leave.periodStart, {
        weight: before.weight + weightOf(leave, percent),
        kobo: before.kobo - (out?.trace.valueKobo ?? 0n),
      });
    }
    if (!out) {
      // Nothing to deduct (no working days left in the range, or no base): recorded at ₦0 with
      // its days, so the leave isn't looked at again every run (money review L5).
      deductions.push({
        code: "leave_arrears",
        label:
          atMost === 0n
            ? `${range}, already taken with that cycle's other leave)`
            : `${range}, no working days to deduct)`,
        amountKobo: 0n,
        sources: [source],
      });
      continue;
    }
    for (const r of out.rates) usedRates.add(r);
    const total = -out.lines.reduce((n, l) => n + l.amountKobo, 0n);
    // Slice 12.8: the run that paid them, when it wasn't that period's regular run.
    const arrearsYear = leave.payDate
      ? Number(leave.payDate.slice(0, 4))
      : (input.arrearsPayYears?.get(leave.periodStart) ?? Number(leave.periodEnd.slice(0, 4)));
    if (input.preTaxArrearsYear != null && arrearsYear === input.preTaxArrearsYear) {
      // Same tax year: the leave deduction's own lines (basic, housing, transport with their
      // bases), so taxable pay and the pension base come down this month; a later refund pays
      // them back line by line, before tax too (5.7c's refund rule).
      // Recoveries: cut to what this month's pay can bear, the rest carried (money review M2).
      lines.push(...out.lines.map((l) => ({ ...l, recovery: true })));
      trace.push({
        ...out.trace,
        formula: `${out.trace.formula}; recovered before tax (same tax year, tax adviser 24 Nov 2026)`,
        valueKobo: -total,
      });
      continue;
    }
    const priorYear = input.preTaxArrearsYear != null && arrearsYear < input.preTaxArrearsYear;
    deductions.push({
      code: "leave_arrears",
      label: priorYear
        ? `${out.trace.label}, recovered after tax (${arrearsYear})`
        : out.trace.label,
      amountKobo: total,
      sources: [source],
    });
    trace.push({
      ...out.trace,
      formula: priorYear
        ? `${out.trace.formula}; recovered after tax: an earlier tax year (tax adviser 24 Nov 2026)`
        : `${out.trace.formula}; recovered after tax (RULES_NIGERIA open point 5)`,
      valueKobo: total,
    });
  }

  // Slice 12.10 (money re-review): leave taken back on a smaller base before other leave of that cycle
  // was approved. Fully paid leave is never an item above, so this looks at the whole cycle. Nothing
  // is given back by itself: the run says how much to add.
  const overTaken: LeaveOverTaken[] = [];
  for (const cycle of worker.leaveCycles ?? []) {
    const late = cycle.leave.filter((l) => l.late).flatMap((l) => l.leaveNoShift);
    const known = cycle.leave.filter((l) => !l.late).flatMap((l) => l.leaveNoShift);
    const { joins, base, weightOf } = paidCycle(cycle, known, late);
    if (!joins || base === 0) continue;
    let weight = 0n;
    let taken = takenBack.get(cycle.periodStart)?.kobo ?? 0n;
    for (const l of cycle.leave) {
      taken += l.takenKobo ?? 0n;
      if (l.payPercent !== null) weight += weightOf(l, l.payBelowService ? 0 : l.payPercent);
    }
    const kobo = taken - roundHalfUp(weight, BigInt(base) * 200n) - cycle.toldKobo;
    if (kobo >= OVER_TAKEN_FROM) {
      overTaken.push({
        periodStart: cycle.periodStart,
        periodEnd: cycle.periodEnd,
        kobo,
        afterTax: cycle.afterTax,
      });
    }
  }

  // --- Leave refunds: cancelled after a posted payslip deducted it (slice 5.7c) -------------
  for (const refund of worker.leaveRefunds ?? []) {
    const range = formatLeaveRange(refund.periodStart, refund.periodEnd, false);
    const days = formatLeaveRange(refund.from, refund.to, false);
    let total = 0n;
    for (const line of refund.lines) {
      // Each line is paid back as it was posted (never more, never less): a leave deduction's
      // earning line with its bases; an after-tax leave arrears line outside tax and pension.
      const afterTax = line.code === "leave_arrears";
      // An after-tax arrears line is refunded in full, what it took plus what it carried, so the
      // carried rest still collected nets to ₦0 for the cancelled days.
      const amount = afterTax ? (line.wantedKobo ?? line.amountKobo) : -line.amountKobo;
      if (amount <= 0n) continue;
      const component = afterTax ? null : componentOf(line.label);
      // Slice 3.6: a named allowance's line ends with its name, which the refund keeps.
      const part =
        component?.label ??
        (line.code === "leave_deduction" && line.label.includes(", ")
          ? line.label.slice(line.label.lastIndexOf(", ") + 2)
          : null);
      total += amount;
      lines.push({
        code: "leave_refund",
        label: `Leave refund in ${range}, cancelled after posting (${days})${part ? `, ${part.toLowerCase()}` : afterTax ? ", taken after tax" : ""}`,
        amountKobo: amount,
        pensionable: afterTax ? false : line.pensionable,
        nhfBase: component?.nhfBase ?? false,
        taxable: afterTax ? false : line.taxable,
        sources: [{ kind: "leave_refund", id: refund.requestId, from: refund.from, to: refund.to }],
        // A refund of a leave deduction (regular pay) is regular too (money review L4).
        regular: !afterTax,
      });
    }
    // Slice 5.9a (5.7c's case D under NTA 2025 v2): a pre-tax leave deduction cut to fit carried
    // its rest after tax; that rest is refunded after tax, after the pre-tax lines, so the worker
    // nets ₦0 for the cancelled days while the carried balance is still collected.
    for (const line of refund.lines) {
      const carried = line.code === "leave_deduction" ? (line.carriedKobo ?? 0n) : 0n;
      if (carried <= 0n) continue;
      total += carried;
      lines.push({
        code: "leave_refund",
        label: `Leave refund in ${range}, cancelled after posting (${days}), carried part, after tax`,
        amountKobo: carried,
        pensionable: false,
        nhfBase: false,
        taxable: false,
        sources: [{ kind: "leave_refund", id: refund.requestId, from: refund.from, to: refund.to }],
        regular: false,
      });
    }
    if (total === 0n) continue;
    trace.push({
      step: "leave_refund",
      label: `Leave refund in ${range}, cancelled after posting (${days})`,
      formula: "what the posted payslip's leave deduction took, line by line",
      inputs: { lines: refund.lines.length, refunded_kobo: total.toString() },
      valueKobo: total,
      ruleRef: "earnings.leave_refund",
    });
  }

  // --- Flags ---------------------------------------------------------------------------------
  if (rotaUnrosteredDates.length > 0) flags.add("rota_days_unrostered");
  // A rota that stops early matters only when the days after it decide pay: they were worked, part of
  // the cycle is paid, or leave is taken off.
  const afterRota = calendar
    .filter(
      (d) =>
        d.employed &&
        inDays(worker.rotaEndedDays, d.date) &&
        versionOn(worker.payRates, d.date)?.payType === "monthly",
    )
    .map((d) => d.date);
  const rotaEndedDates =
    wholeCycleRate === null || leaveDeducted > 0 || afterRota.some((d) => allDays.has(d))
      ? afterRota.filter((d) => workingOn.get(d))
      : [];
  if (rotaEndedDates.length > 0) flags.add("rota_ends_early");
  const deducted = new Set([...(rotation.result?.dates ?? []), ...rotation.notDeducted]);
  const noShowDates = worker.noShowDates.filter(
    (d) => d >= period.start && d <= period.end && !deducted.has(d),
  );
  if (noShowDates.length > 0) flags.add("no_show_days");
  if (worker.openLineCount > 0) flags.add("open_timesheet_days");
  if (unrated.size > 0) flags.add("no_pay_rate");
  if (noShift) flags.add("leave_no_shift");

  lines.sort((a, b) => ORDER[a.code] - ORDER[b.code]);
  return {
    workerId: worker.workerId,
    lines,
    deductions,
    trace,
    flags: [...flags].sort(),
    days: {
      cycle: calendar.length,
      rostered,
      employedRostered: employedWorking.length,
      leaveDeducted,
      noShowDates,
      ...(rotation.result ? { rotationDeductedDates: rotation.result.dates } : {}),
      ...(rotation.open.length > 0 ? { rotationOpenDates: rotation.open } : {}),
      ...(rotation.notDeducted.length > 0
        ? { rotationNotDeductedDates: rotation.notDeducted }
        : {}),
      ...(workedLater.length > 0 ? { rotationWorkedLaterDates: workedLater } : {}),
      ...(leaveRefused.length > 0 ? { rotationLeaveRefusedDates: leaveRefused } : {}),
      ...(rotaEndedDates.length > 0 ? { rotaEndedDates } : {}),
      ...(rotaUnrosteredDates.length > 0 ? { rotaUnrosteredDates } : {}),
      ...(rotaUnplannedDates.length > 0 ? { rotaUnplannedDates } : {}),
      ...(noShift ? { leaveNoShift: noShift } : {}),
      ...(overTaken.length > 0 ? { leaveOverTaken: overTaken } : {}),
      ...(rostered === 0 && worker.leave.length > 0 ? { leaveInCycle: true } : {}),
      ...(decided.length > 0 ? { leaveNoShiftDecided: decided } : {}),
      unratedDates: [...unrated].sort(),
    },
    payRateIds: [...usedRates].sort(),
  };
}
