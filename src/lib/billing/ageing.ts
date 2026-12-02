/**
 * Ageing of posted invoices (slice 6.8; docs/PHASE_6.md decision 13, open question 11 at its
 * default). Pure, worked out on read from each invoice's outstanding balance
 * (`invoice_balances.outstanding_kobo` through `settle()`) and its due date, against the company's
 * calendar day (`organisationToday`, the company's time zone).
 *
 * - Days past due = today − due date, in whole calendar days (ISO dates, no time of day, so a
 *   month end or a time zone never shifts it). The due date itself is day 0: not due yet.
 * - Buckets: Not due yet (0 or less), 1–30, 31–60, 61–90, over 90 days past due.
 * - Only invoices with a balance count. Sums are `bigint` kobo; no number ever holds money.
 */

import type { Kobo } from "@/lib/money";

export const AGEING_BUCKETS = ["not_due", "d1_30", "d31_60", "d61_90", "over_90"] as const;
export type AgeingBucket = (typeof AGEING_BUCKETS)[number];
/** The four overdue buckets, as the Collections board's tiles. */
export const OVERDUE_BUCKETS = [
  "d1_30",
  "d31_60",
  "d61_90",
  "over_90",
] as const satisfies readonly AgeingBucket[];

export const AGEING_BUCKET_LABEL: Record<AgeingBucket, string> = {
  not_due: "Not due yet",
  d1_30: "1–30 days",
  d31_60: "31–60 days",
  d61_90: "61–90 days",
  over_90: "Over 90 days",
};

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86_400_000;

function utcDay(iso: string): number {
  const m = ISO_DATE.exec(iso);
  if (!m) throw new RangeError(`Not an ISO date: ${iso}`);
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const ms = Date.UTC(y, mo - 1, d);
  const back = new Date(ms);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) {
    throw new RangeError(`Not a calendar date: ${iso}`);
  }
  return ms / DAY_MS;
}

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  return utcDay(to) - utcDay(from);
}

/** Days past the due date on `today`: 0 on the due date, negative before it. */
export function daysPastDue(dueDate: string, today: string): number {
  return daysBetween(dueDate, today);
}

export function bucketOf(daysPast: number): AgeingBucket {
  if (!Number.isInteger(daysPast)) throw new RangeError("Days past due are whole days");
  if (daysPast <= 0) return "not_due";
  if (daysPast <= 30) return "d1_30";
  if (daysPast <= 60) return "d31_60";
  if (daysPast <= 90) return "d61_90";
  return "over_90";
}

export interface AgeingInvoice {
  invoiceId: string;
  clientId: string;
  outstandingKobo: Kobo;
  dueDate: string;
}

export interface AgedInvoice extends AgeingInvoice {
  daysPastDue: number;
  bucket: AgeingBucket;
}

export interface BucketTotal {
  count: number;
  kobo: Kobo;
}

export type AgeingTotals = Record<AgeingBucket, BucketTotal>;

export interface Ageing {
  /** Invoices with a balance, oldest due date first. */
  invoices: AgedInvoice[];
  totals: AgeingTotals;
  /** Every overdue bucket together. */
  overdue: BucketTotal;
  /** Everything outstanding, due or not. */
  outstanding: BucketTotal;
  /** Per client, in the same buckets. */
  byClient: Map<string, { totals: AgeingTotals; overdue: BucketTotal; outstanding: BucketTotal }>;
}

export function emptyTotals(): AgeingTotals {
  return {
    not_due: { count: 0, kobo: 0n },
    d1_30: { count: 0, kobo: 0n },
    d31_60: { count: 0, kobo: 0n },
    d61_90: { count: 0, kobo: 0n },
    over_90: { count: 0, kobo: 0n },
  };
}

function add(total: BucketTotal, kobo: Kobo): void {
  total.count += 1;
  total.kobo += kobo;
}

/**
 * Buckets the invoices with a balance by days past due on `today` (the company's calendar day).
 * Throws on a negative balance: the database never lets an invoice be settled past its total.
 */
export function ageingBuckets(invoices: readonly AgeingInvoice[], today: string): Ageing {
  utcDay(today);
  const totals = emptyTotals();
  const overdue: BucketTotal = { count: 0, kobo: 0n };
  const outstanding: BucketTotal = { count: 0, kobo: 0n };
  const byClient: Ageing["byClient"] = new Map();
  const aged: AgedInvoice[] = [];
  for (const inv of invoices) {
    if (inv.outstandingKobo < 0n) throw new RangeError("An invoice can't owe less than nothing");
    if (inv.outstandingKobo === 0n) continue;
    const days = daysPastDue(inv.dueDate, today);
    const bucket = bucketOf(days);
    aged.push({ ...inv, daysPastDue: days, bucket });
    let client = byClient.get(inv.clientId);
    if (!client) {
      client = {
        totals: emptyTotals(),
        overdue: { count: 0, kobo: 0n },
        outstanding: { count: 0, kobo: 0n },
      };
      byClient.set(inv.clientId, client);
    }
    add(totals[bucket], inv.outstandingKobo);
    add(client.totals[bucket], inv.outstandingKobo);
    add(outstanding, inv.outstandingKobo);
    add(client.outstanding, inv.outstandingKobo);
    if (bucket !== "not_due") {
      add(overdue, inv.outstandingKobo);
      add(client.overdue, inv.outstandingKobo);
    }
  }
  aged.sort((a, b) =>
    a.dueDate === b.dueDate
      ? a.invoiceId.localeCompare(b.invoiceId)
      : a.dueDate < b.dueDate
        ? -1
        : 1,
  );
  return { invoices: aged, totals, overdue, outstanding, byClient };
}

/** "15 days past due", "Due today", "Due in 3 days". */
export function daysPastDueLabel(daysPast: number): string {
  if (daysPast === 0) return "Due today";
  if (daysPast < 0) return `Due in ${-daysPast} ${daysPast === -1 ? "day" : "days"}`;
  return `${daysPast} ${daysPast === 1 ? "day" : "days"} past due`;
}

/** The oldest overdue bucket that holds money, for "₦2.14m · 2 invoices · 31–60 days". */
export function oldestOverdueBucket(totals: AgeingTotals): AgeingBucket | null {
  for (const b of [...OVERDUE_BUCKETS].reverse()) if (totals[b].count > 0) return b;
  return null;
}
