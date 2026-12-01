/**
 * Billing periods and fixed-monthly proration (slice 6.0; docs/PHASE_6.md decision 3 and open
 * questions 3 and 4, defaults chosen by the owner). Pure: no database, no clock.
 *
 * Always in arrears:
 * - monthly: the calendar month;
 * - weekly: Monday to Sunday;
 * - fortnightly: 14-day periods counted from the go-live date;
 * - on_completion: no calendar periods; each completed Work Unit or recorded job is billed when
 *   it is approved, so the whole span from go-live to the cut-off is one period.
 * Every period is clamped to the go-live date and the end date. A contract with no go-live date
 * (still a draft) has no periods.
 */

import { addDays } from "@/lib/dates";
import { roundHalfUp, type Kobo } from "@/lib/money";

export const BILLING_FREQUENCIES = ["monthly", "fortnightly", "weekly", "on_completion"] as const;
export type BillingFrequency = (typeof BILLING_FREQUENCIES)[number];

export interface BillingContract {
  billingFrequency: BillingFrequency;
  /** Set at activation; null while the contract is a draft. */
  goLiveDate: string | null;
  /** Null means rolling. */
  endDate: string | null;
}

export interface BillingPeriod {
  /** First day billed, ISO date. */
  from: string;
  /** Last day billed, ISO date (inclusive). */
  to: string;
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

function parts(iso: string): [number, number, number] {
  const match = ISO_DATE.exec(iso);
  if (!match) throw new RangeError(`Not an ISO date: ${iso}`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** Days in the month of `iso` (28 to 31). */
export function daysInMonth(iso: string): number {
  const [year, month] = parts(iso);
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** The first day of the month of `iso`. */
export function startOfMonth(iso: string): string {
  return `${iso.slice(0, 8)}01`;
}

/** The last day of the month of `iso`. */
export function endOfMonth(iso: string): string {
  return `${iso.slice(0, 8)}${String(daysInMonth(iso)).padStart(2, "0")}`;
}

/** Days from `from` to `to`, both counted. */
export function daysBetweenInclusive(from: string, to: string): number {
  const [fy, fm, fd] = parts(from);
  const [ty, tm, td] = parts(to);
  return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86_400_000) + 1;
}

/** 1 for Monday to 7 for Sunday. */
function isoWeekday(iso: string): number {
  const [y, m, d] = parts(iso);
  const day = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return day === 0 ? 7 : day;
}

/** The raw (unclamped) period of `frequency` containing `date`. */
function rawPeriodContaining(
  frequency: Exclude<BillingFrequency, "on_completion">,
  anchor: string,
  date: string,
): BillingPeriod {
  if (frequency === "monthly") return { from: startOfMonth(date), to: endOfMonth(date) };
  if (frequency === "weekly") {
    const from = addDays(date, 1 - isoWeekday(date));
    return { from, to: addDays(from, 6) };
  }
  const offset = daysBetweenInclusive(anchor, date) - 1;
  const index = Math.floor(offset / 14);
  const from = addDays(anchor, index * 14);
  return { from, to: addDays(from, 13) };
}

function clamp(period: BillingPeriod, contract: BillingContract): BillingPeriod | null {
  const goLive = contract.goLiveDate;
  if (goLive === null) return null;
  const from = period.from < goLive ? goLive : period.from;
  const to =
    contract.endDate !== null && period.to > contract.endDate ? contract.endDate : period.to;
  return from <= to ? { from, to } : null;
}

/**
 * The periods of `contract` that have ended by `upTo` (inclusive), oldest first, clamped to the
 * go-live and end dates. A period cut short by the end date counts as ended once the end date
 * has passed. For on_completion, one period from go-live to `upTo` (or the end date).
 */
export function billingPeriods(contract: BillingContract, upTo: string): BillingPeriod[] {
  const goLive = contract.goLiveDate;
  if (goLive === null || upTo < goLive) return [];
  const last = contract.endDate !== null && contract.endDate < upTo ? contract.endDate : upTo;
  if (contract.billingFrequency === "on_completion") return [{ from: goLive, to: last }];

  const periods: BillingPeriod[] = [];
  let cursor = goLive;
  // A contract can't run more than a few thousand periods; the guard stops a bad input looping.
  for (let i = 0; i < 10_000 && cursor <= last; i++) {
    const raw = rawPeriodContaining(contract.billingFrequency, goLive, cursor);
    const period = clamp(raw, contract);
    if (period === null) break;
    if (period.to > upTo) break;
    periods.push(period);
    cursor = addDays(period.to, 1);
  }
  return periods;
}

/**
 * The period containing `date`, clamped, or null when the contract isn't running that day. For
 * "Bill to today": the person bills from the period's start to today, with a reason.
 */
export function periodContaining(contract: BillingContract, date: string): BillingPeriod | null {
  const goLive = contract.goLiveDate;
  if (goLive === null || date < goLive) return null;
  if (contract.endDate !== null && date > contract.endDate) return null;
  if (contract.billingFrequency === "on_completion") {
    return { from: goLive, to: contract.endDate ?? date };
  }
  return clamp(rawPeriodContaining(contract.billingFrequency, goLive, date), contract);
}

/**
 * A month's rate for part of a month (Phase 2 decision 17, open question 4's default):
 * rate × days billed ÷ days in the month, rounded half up once.
 */
export function prorateMonth(rateKobo: Kobo, daysBilled: number, daysInMonthCount: number): Kobo {
  if (!Number.isSafeInteger(daysInMonthCount) || daysInMonthCount < 28 || daysInMonthCount > 31) {
    throw new RangeError(`prorateMonth: ${daysInMonthCount} is not the length of a month`);
  }
  if (!Number.isSafeInteger(daysBilled) || daysBilled < 0 || daysBilled > daysInMonthCount) {
    throw new RangeError(`prorateMonth: ${daysBilled} days can't be billed in the month`);
  }
  if (daysBilled === daysInMonthCount) return rateKobo;
  return roundHalfUp(rateKobo * BigInt(daysBilled), BigInt(daysInMonthCount));
}

/**
 * A month's rate for the days `fromDay` to `toDay` of the month (day numbers, both counted), on
 * the cumulative days: round(rate × toDay ÷ dim) − round(rate × (fromDay − 1) ÷ dim). Pieces of
 * one month billed separately (weekly or fortnightly periods, a new rate-card version at the same
 * rate) then always add up to exactly the monthly rate; a single piece from day 1 equals
 * `prorateMonth`.
 */
export function prorateMonthSlice(
  rateKobo: Kobo,
  fromDay: number,
  toDay: number,
  daysInMonthCount: number,
): Kobo {
  if (!Number.isSafeInteger(fromDay) || fromDay < 1 || toDay < fromDay) {
    throw new RangeError(`prorateMonthSlice: days ${fromDay} to ${toDay} aren't a slice`);
  }
  return (
    prorateMonth(rateKobo, toDay, daysInMonthCount) -
    prorateMonth(rateKobo, fromDay - 1, daysInMonthCount)
  );
}

/** The calendar months a period touches, each as the part of the period inside it. */
export function monthSlices(period: BillingPeriod): BillingPeriod[] {
  const slices: BillingPeriod[] = [];
  let from = period.from;
  for (let i = 0; i < 1_200 && from <= period.to; i++) {
    const monthEnd = endOfMonth(from);
    const to = monthEnd < period.to ? monthEnd : period.to;
    slices.push({ from, to });
    from = addDays(to, 1);
  }
  return slices;
}
