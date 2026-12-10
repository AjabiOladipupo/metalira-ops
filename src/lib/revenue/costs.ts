import { allocateKoboEvenly, sumKobo, type Kobo } from "@/lib/money";
import type { Role } from "@/lib/roles";

/**
 * Slice 7.1: costs (docs/PHASE_7.md "What 7.1 built"). Pure month maths for cost entries: the
 * database stores each entry once (insert-only); what it costs in each month is worked out here,
 * on read.
 *
 * - one_off: the whole amount in the entry date's month.
 * - recurring_monthly: the amount in every month from the start month to the end month (both
 *   included), or on and on while there is no end month.
 * - spread: the amount shared over `spreadMonths` months from the start month, by largest
 *   remainder (`allocateKoboEvenly`), so the months add up to the amount exactly.
 *
 * A reversal is an entry with the amount negated and every other field the same, so its months
 * are the original's negated (allocateKobo is symmetric in sign) and every month nets to zero.
 */

/** Who logs and reverses costs and keeps the categories (owner question 1, default). */
export const COST_WRITERS = [
  "owner",
  "super_admin",
  "finance",
  "ops_manager",
] as const satisfies readonly Role[];

/** Who reads costs: the writers and admins. */
export const COST_READERS = [...COST_WRITERS, "admin"] as const satisfies readonly Role[];

export const COST_SCHEDULES = ["one_off", "recurring_monthly", "spread"] as const;
export type CostSchedule = (typeof COST_SCHEDULES)[number];

export const COST_SCHEDULE_LABELS: Record<CostSchedule, string> = {
  one_off: "One-off",
  recurring_monthly: "Every month",
  spread: "Spread over months",
};

export const COST_TAG_KINDS = ["site", "contract", "client", "worker", "overhead"] as const;
export type CostTagKind = (typeof COST_TAG_KINDS)[number];

export const COST_TAG_LABELS: Record<CostTagKind, string> = {
  site: "Site",
  contract: "Contract",
  client: "Client",
  worker: "Person",
  overhead: "Overhead",
};

export const COST_CATEGORY_KINDS = ["direct", "overhead"] as const;
export type CostCategoryKind = (typeof COST_CATEGORY_KINDS)[number];

export const MAX_SPREAD_MONTHS = 60;
/** The most months one read covers. */
export const MAX_COST_MONTHS = 12;
/** ₦10,000,000,000, the database's upper bound for one entry. */
export const MAX_COST_KOBO = 1_000_000_000_000n;

export const COST_EVIDENCE_BUCKET = "cost-evidence";

/** A month as its first day, `YYYY-MM-01`. */
export type Month = string;

const MONTH = /^(\d{4})-(\d{2})-01$/;

function parts(month: Month): { y: number; m: number } {
  const match = MONTH.exec(month);
  if (!match) throw new RangeError(`Not a month: ${month}`);
  const m = Number(match[2]);
  if (m < 1 || m > 12) throw new RangeError(`Not a month: ${month}`);
  return { y: Number(match[1]), m };
}

/** The month of a `YYYY-MM-DD` date, as `YYYY-MM-01`. */
export function monthOfDate(date: string): Month {
  return `${date.slice(0, 7)}-01`;
}

/** `month` moved by `n` months (n may be negative). */
export function addMonths(month: Month, n: number): Month {
  const { y, m } = parts(month);
  const index = y * 12 + (m - 1) + n;
  const year = Math.floor(index / 12);
  const mm = (index % 12) + 1;
  return `${String(year).padStart(4, "0")}-${String(mm).padStart(2, "0")}-01`;
}

/** Months from `from` to `to`, both included (0 when `to` is before `from`). */
export function monthsBetween(from: Month, to: Month): number {
  const a = parts(from);
  const b = parts(to);
  return Math.max(0, (b.y - a.y) * 12 + (b.m - a.m) + 1);
}

export interface CostEntrySchedule {
  amountKobo: Kobo;
  schedule: CostSchedule;
  startMonth: Month;
  endMonth: Month | null;
  spreadMonths: number | null;
}

export interface MonthAmount {
  month: Month;
  amountKobo: Kobo;
}

/** What one entry costs in each month from `from` to `to` (both included), months in order. */
export function costMonthAmounts(entry: CostEntrySchedule, from: Month, to: Month): MonthAmount[] {
  if (monthsBetween(from, to) === 0) return [];
  const inRange = (month: Month) => month >= from && month <= to;
  switch (entry.schedule) {
    case "one_off":
      return inRange(entry.startMonth)
        ? [{ month: entry.startMonth, amountKobo: entry.amountKobo }]
        : [];
    case "recurring_monthly": {
      const first = entry.startMonth > from ? entry.startMonth : from;
      const last = entry.endMonth !== null && entry.endMonth < to ? entry.endMonth : to;
      const n = monthsBetween(first, last);
      return Array.from({ length: n }, (_, i) => ({
        month: addMonths(first, i),
        amountKobo: entry.amountKobo,
      }));
    }
    case "spread": {
      const count = entry.spreadMonths ?? 0;
      if (!Number.isSafeInteger(count) || count < 1 || count > MAX_SPREAD_MONTHS) {
        throw new RangeError("A spread is over 1 to 60 months");
      }
      return allocateKoboEvenly(entry.amountKobo, count)
        .map((amountKobo, i) => ({ month: addMonths(entry.startMonth, i), amountKobo }))
        .filter((line) => inRange(line.month));
    }
  }
}

export interface CostEntryForLines extends CostEntrySchedule {
  id: string;
  categoryId: string;
  tagKind: CostTagKind;
  /** The tagged site, contract, client or worker; null for overhead. */
  tagId: string | null;
  rebillable: boolean;
  /** The entry this one reverses, if it is a reversal. */
  reversesId: string | null;
}

export interface CostLine {
  /** The entry whose amount this is (a reversal's own id for its negative lines). */
  entryId: string;
  /** The original entry: the entry itself, or the one a reversal reverses. */
  originalId: string;
  month: Month;
  categoryId: string;
  tagKind: CostTagKind;
  tagId: string | null;
  rebillable: boolean;
  amountKobo: Kobo;
}

/**
 * Every entry's months from `from` to `to`, at most 12 months, ordered by month then entry id.
 * Reversals give negative lines, so a reversed entry's months sum to zero.
 */
export function costLines(
  entries: readonly CostEntryForLines[],
  from: Month,
  to: Month,
): CostLine[] {
  const months = monthsBetween(from, to);
  if (months < 1 || months > MAX_COST_MONTHS) {
    throw new RangeError(`Choose 1 to ${MAX_COST_MONTHS} months`);
  }
  const lines: CostLine[] = [];
  for (const entry of entries) {
    for (const { month, amountKobo } of costMonthAmounts(entry, from, to)) {
      if (amountKobo === 0n) continue;
      lines.push({
        entryId: entry.id,
        originalId: entry.reversesId ?? entry.id,
        month,
        categoryId: entry.categoryId,
        tagKind: entry.tagKind,
        tagId: entry.tagId,
        rebillable: entry.rebillable,
        amountKobo,
      });
    }
  }
  return lines.sort((a, b) =>
    a.month === b.month
      ? a.entryId < b.entryId
        ? -1
        : a.entryId > b.entryId
          ? 1
          : 0
      : a.month < b.month
        ? -1
        : 1,
  );
}

/** Totals of `lines` by `key`, in first-seen order; groups that net to zero are kept. */
export function totalsBy<K extends string>(
  lines: readonly CostLine[],
  key: (line: CostLine) => K,
): { key: K; amountKobo: Kobo }[] {
  const groups = new Map<K, Kobo[]>();
  for (const line of lines) {
    const k = key(line);
    const list = groups.get(k);
    if (list) list.push(line.amountKobo);
    else groups.set(k, [line.amountKobo]);
  }
  return [...groups].map(([k, amounts]) => ({ key: k, amountKobo: sumKobo(amounts) }));
}

/** `YYYY-MM` from a form or URL to `YYYY-MM-01`, or null. */
export function parseMonthParam(value: string | null | undefined): Month | null {
  if (!value || !/^\d{4}-\d{2}$/.test(value)) return null;
  const month = `${value}-01`;
  try {
    parts(month);
  } catch {
    return null;
  }
  const year = Number(value.slice(0, 4));
  return year >= 2000 && year <= 2100 ? month : null;
}

const MONTH_LABELS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

/** "October 2026" for `2026-10-01`. */
export function monthLabel(month: Month): string {
  return `${MONTH_LABELS[Number(month.slice(5, 7)) - 1] ?? ""} ${month.slice(0, 4)}`;
}
