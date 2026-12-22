/**
 * Slice 7.0: labour cost by site (docs/PHASE_7.md "Definitions" and "What 7.0 built").
 *
 * A worker's loaded labour cost for one payslip (gross + employer pension + NSITF + ITF: the
 * payslip's `employer_cost_kobo`, or the payroll engine's `employerCostKobo` for an estimate) is
 * shared across the places they worked in that pay period in proportion to their approved minutes
 * (worked + overtime) there, split further by calendar month and contract:
 *
 * - a client site: bucket `site`, with the site and the line's contract (its approved Work Unit's);
 * - an office (`sites.kind = 'office'`): bucket `office` (overhead), no site and no contract;
 * - a day with no site: bucket `unallocated`, no site and no contract;
 * - a working day of someone who doesn't clock in (slice 12.9, `off`): one standard shift of weight,
 *   on the client site they are mapped to that day, or `office` when that is an office or they have
 *   none; it is never counted as approved minutes;
 * - no approved minutes and no such day in the period: the whole cost in one `unallocated` bucket in the
 *   month the period ends.
 *
 * Shares use largest-remainder rounding (`allocateKobo`), so they always add up to the payslip to
 * the kobo. Buckets are ordered by `bucketSortKey` (plain code-unit order, as Postgres `collate
 * "C"`), and ties go to the earlier bucket. `private.labour_cost_split` in migration
 * 20270101100000_attendance_groups.sql (first made in 20261210100000) is the same rule in SQL; both run the fixture
 * `fixtures/revenue/labour-split.json`. Pure: no I/O, no floats.
 */

import { allocateKobo, type Kobo } from "@/lib/money";

export type LabourBucketKind = "site" | "office" | "unallocated";
export type LabourBasis = "actual" | "estimate";

/** One approved timesheet day of a worker, as the split reads it. */
export interface LabourLine {
  /** YYYY-MM-DD. */
  workDate: string;
  siteId: string | null;
  /** `sites.kind`: 'client' or 'office'; null when the day has no site. */
  siteKind: string | null;
  /** The contract of the day's approved Work Unit, if any. */
  contractId: string | null;
  /** Approved minutes: worked + overtime. */
  minutes: number;
  /** A day they don't clock in (slice 12.9): `minutes` only weighs, it isn't approved time. */
  off?: boolean;
}

export interface LabourBucket {
  /** First day of the calendar month, YYYY-MM-01. */
  month: string;
  bucket: LabourBucketKind;
  siteId: string | null;
  contractId: string | null;
  /** Approved minutes. */
  minutes: number;
  /** The weight of the days they don't clock in, when there are any. */
  offMinutes?: number;
}

export interface LabourShare extends Omit<LabourBucket, "offMinutes"> {
  costKobo: Kobo;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The first day of the date's month (YYYY-MM-01). */
export function monthOf(date: string): string {
  if (!DATE.test(date)) throw new RangeError(`monthOf: not a date: ${date}`);
  return `${date.slice(0, 7)}-01`;
}

/** Which bucket a day goes to (see the file header). */
export function bucketOf(
  line: Pick<LabourLine, "siteId" | "siteKind" | "contractId" | "off">,
): Pick<LabourBucket, "bucket" | "siteId" | "contractId"> {
  if (line.siteId === null && line.off) return { bucket: "office", siteId: null, contractId: null };
  if (line.siteId === null) return { bucket: "unallocated", siteId: null, contractId: null };
  if (line.siteKind === "office") return { bucket: "office", siteId: null, contractId: null };
  return { bucket: "site", siteId: line.siteId, contractId: line.contractId };
}

/** The order buckets are split in; the SQL builds the same string. */
export function bucketSortKey(b: Pick<LabourBucket, "month" | "bucket" | "siteId" | "contractId">) {
  return `${b.month}|${b.bucket}|${b.siteId ?? ""}|${b.contractId ?? ""}`;
}

const weightOf = (b: LabourBucket) => b.minutes + (b.offMinutes ?? 0);

const byKey = (a: LabourBucket, b: LabourBucket) => {
  const ka = bucketSortKey(a);
  const kb = bucketSortKey(b);
  return ka < kb ? -1 : ka > kb ? 1 : 0;
};

/** Groups a worker's approved days into buckets (days with no minutes are left out). */
export function labourBuckets(lines: readonly LabourLine[]): LabourBucket[] {
  const groups = new Map<string, LabourBucket>();
  for (const line of lines) {
    if (!Number.isSafeInteger(line.minutes) || line.minutes < 0) {
      throw new RangeError("labourBuckets: minutes must be a whole number, 0 or more");
    }
    if (line.minutes === 0) continue;
    const bucket: LabourBucket = { month: monthOf(line.workDate), ...bucketOf(line), minutes: 0 };
    const key = bucketSortKey(bucket);
    const seen = groups.get(key) ?? bucket;
    if (line.off) seen.offMinutes = (seen.offMinutes ?? 0) + line.minutes;
    else seen.minutes += line.minutes;
    groups.set(key, seen);
  }
  return [...groups.values()].sort(byKey);
}

/**
 * Shares `costKobo` across `buckets` by minutes (approved, and those of days off), largest remainder. With none, the whole cost
 * goes to one `unallocated` bucket in `fallbackMonth` (the month the pay period ends).
 */
export function allocateLabourCost(
  costKobo: Kobo,
  buckets: readonly LabourBucket[],
  fallbackMonth: string,
): LabourShare[] {
  const used = buckets.filter((b) => weightOf(b) > 0).sort(byKey);
  const keys = new Set(used.map(bucketSortKey));
  if (keys.size !== used.length) throw new RangeError("allocateLabourCost: duplicate bucket");
  if (used.length === 0) {
    return [
      {
        month: monthOf(fallbackMonth),
        bucket: "unallocated",
        siteId: null,
        contractId: null,
        minutes: 0,
        costKobo,
      },
    ];
  }
  const parts = allocateKobo(
    costKobo,
    used.map((b) => BigInt(weightOf(b))),
  );
  return used.map((b, i) => ({
    month: b.month,
    bucket: b.bucket,
    siteId: b.siteId,
    contractId: b.contractId,
    minutes: b.minutes,
    costKobo: parts[i] ?? 0n,
  }));
}

/** One payslip's cost shared across its period's approved days. */
export function splitPayslipCost(
  costKobo: Kobo,
  lines: readonly LabourLine[],
  fallbackMonth: string,
): LabourShare[] {
  return allocateLabourCost(costKobo, labourBuckets(lines), fallbackMonth);
}
