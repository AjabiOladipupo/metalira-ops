/**
 * Payroll checks for Lira (docs/LIRA.md stage 2 decisions 14, 15, 16 and 23; slice L2.4). Pure
 * and isomorphic: the server loaders in src/server/payroll/checks.ts gather the inputs under the
 * signed-in member's own RLS and hand them here.
 *
 * Everything returned is a count, a date, a flag, a figure the payroll engine already worked
 * out, or (slice L2.R, owner decision 3 Dec 2026) the names and staff IDs of the workers behind a
 * count, capped at `NAME_LIST_CAP` with a "more" count. A worker's own pay figure is added next to
 * their name only when the caller says the person may see pay on screen (`canReadPay`). No
 * personal number, contact detail, worker id or account number is ever returned. No money is added up for the result: run totals are passed through as the engine saved
 * them, with the engine's own `percentChange`. The one sum is `payHeadline` (src/lib/people.ts,
 * the shared, tested helper the People screens use for a pay version's monthly amount), and it
 * is used only to compare a pay version with the minimum-wage floor; the sum itself is never
 * returned. Lira explains; it never adds up.
 */

import type { Kobo } from "@/lib/money";
import { payHeadline } from "@/lib/people";

import type { PayRateInput, PayrollInputs, WorkerPayInputs } from "./inputs";
import { percentChange, sharedGroups, type RunTotals } from "./run";

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

/**
 * The pay version a check reads for a worker: the one in force on the last day of the period,
 * else (a leaver) the latest that overlaps the period. Null when none overlaps.
 */
export function rateForPeriod(
  rates: readonly PayRateInput[],
  period: { start: string; end: string },
): PayRateInput | null {
  const overlapping = rates.filter(
    (r) =>
      r.effectiveFrom <= period.end && (r.effectiveTo === null || r.effectiveTo >= period.start),
  );
  const onEnd = overlapping.filter(
    (r) => r.effectiveFrom <= period.end && (r.effectiveTo === null || r.effectiveTo >= period.end),
  );
  return onEnd.at(-1) ?? overlapping.at(-1) ?? null;
}

const inPeriod = (date: string | null, period: { start: string; end: string }) =>
  date !== null && date >= period.start && date <= period.end;

/** A worker as Lira may name them: full name and staff ID, nothing else. */
export interface PersonRef {
  name: string;
  staffId: string;
}

/** At most this many names in one list; the rest are counted in `more`. */
export const NAME_LIST_CAP = 30;
/** Readiness has seven lists, so each is shorter to keep the answer small. */
export const READINESS_LIST_CAP = 15;

/** Up to `cap` people, and how many more there are. */
export interface NamedList<T extends PersonRef = PersonRef> {
  people: T[];
  more: number;
}

/** Shown for a worker the reader's row-level security doesn't return (it never should here). */
export const NOT_VISIBLE: PersonRef = { name: "A worker not visible to you", staffId: "" };

const byName = (a: PersonRef, b: PersonRef) =>
  a.name.localeCompare(b.name, "en") || a.staffId.localeCompare(b.staffId, "en");

/** Names for `ids`, sorted by name unless `keepOrder`, capped with a "more" count. */
export function namedList<T extends PersonRef = PersonRef>(
  ids: readonly string[],
  names: ReadonlyMap<string, PersonRef>,
  cap: number = NAME_LIST_CAP,
  extra: (id: string) => Omit<T, keyof PersonRef> = () => ({}) as Omit<T, keyof PersonRef>,
  keepOrder = false,
): NamedList<T> {
  const all = ids.map((id) => ({ ...(names.get(id) ?? NOT_VISIBLE), ...extra(id) }) as T);
  if (!keepOrder) all.sort(byName);
  return { people: all.slice(0, cap), more: Math.max(0, all.length - cap) };
}

// ---------------------------------------------------------------------------
// Decision 14: readiness for the coming run
// ---------------------------------------------------------------------------

/** What the workers table says about one worker, read under RLS (never a number). */
export interface WorkerRecordFacts {
  /** Bank details are on file (the last 4 digits exist; the number is never read here). */
  bankOnFile: boolean;
  /** A line manager is named (a worker or a manager login). */
  hasLineManager: boolean;
}

/** The anomalies of the period's run that still wait on someone, by severity. */
export interface OpenAnomalyCounts {
  /** Blocking anomalies are fixed, never acknowledged (PHASE_5 MUST 4). */
  blocking: number;
  /** Warnings not yet acknowledged. */
  warnings: number;
}

export interface PayrollReadiness {
  periodStart: string;
  periodEnd: string;
  /** The run's pay date when the period has a run, else the period's default (money review M1). */
  payDate: string;
  payDateFrom: PayDateFrom;
  workers: number;
  /** Timesheet days in the period still pending or disputed. */
  timesheetDaysPending: number;
  workersMissingBankDetails: number;
  workersMissingPayRate: number;
  workersMissingRsaPin: number;
  workersMissingTin: number;
  workersWithoutLineManager: number;
  joiners: number;
  leavers: number;
  /** The period's regular run, if one is prepared. */
  run: { status: string; needsRecalculation: boolean } | null;
  /** Null until a run is prepared: anomalies are found when the run is worked out. */
  anomaliesOpen: OpenAnomalyCounts | null;
  /** Who is behind each count (slice L2.R); present when the loader read names. */
  people?: ReadinessPeople;
}

export interface ReadinessPeople {
  timesheetDaysPending: NamedList<PersonRef & { days: number }>;
  missingBankDetails: NamedList;
  missingPayRate: NamedList;
  /** No RSA PIN on file (named so the result cleaner keeps the list). */
  missingPensionNumber: NamedList;
  /** No TIN on file. */
  missingTaxId: NamedList;
  withoutLineManager: NamedList;
  joiners: NamedList;
  leavers: NamedList;
}

/**
 * Counts for the coming run (decision 14). A worker the workers table didn't return (it never
 * should, under the same roles) counts as missing bank details and a line manager, so a gap is
 * never hidden.
 */
export function payrollReadiness(
  inputs: PayrollInputs,
  facts: ReadonlyMap<string, WorkerRecordFacts>,
  run: (PayrollReadiness["run"] & { payDate: string }) | null,
  anomaliesOpen: OpenAnomalyCounts | null,
  names?: ReadonlyMap<string, PersonRef>,
): PayrollReadiness {
  const { period } = inputs;
  const ids = {
    pending: [] as string[],
    noBank: [] as string[],
    noRate: [] as string[],
    noRsa: [] as string[],
    noTin: [] as string[],
    noManager: [] as string[],
    joiners: [] as string[],
    leavers: [] as string[],
  };
  const pendingDays = new Map<string, number>();
  let pending = 0;
  for (const w of inputs.workers) {
    const id = w.workerId;
    pending += w.openLineCount;
    if (w.openLineCount > 0) {
      ids.pending.push(id);
      pendingDays.set(id, w.openLineCount);
    }
    const f = facts.get(id);
    if (!f?.bankOnFile) ids.noBank.push(id);
    if (!f?.hasLineManager) ids.noManager.push(id);
    if (!rateForPeriod(w.payRates, period)) ids.noRate.push(id);
    if (!w.statutory.hasRsaPin) ids.noRsa.push(id);
    if (!w.statutory.hasTin) ids.noTin.push(id);
    if (inPeriod(w.startDate, period)) ids.joiners.push(id);
    if (inPeriod(w.endDate, period)) ids.leavers.push(id);
  }
  const list = (which: readonly string[]) => namedList(which, names!, READINESS_LIST_CAP);
  return {
    periodStart: period.start,
    periodEnd: period.end,
    payDate: run ? run.payDate : period.payDate,
    payDateFrom: run ? "run" : "period_default",
    workers: inputs.workers.length,
    timesheetDaysPending: pending,
    workersMissingBankDetails: ids.noBank.length,
    workersMissingPayRate: ids.noRate.length,
    workersMissingRsaPin: ids.noRsa.length,
    workersMissingTin: ids.noTin.length,
    workersWithoutLineManager: ids.noManager.length,
    joiners: ids.joiners.length,
    leavers: ids.leavers.length,
    run: run ? { status: run.status, needsRecalculation: run.needsRecalculation } : null,
    anomaliesOpen: run ? anomaliesOpen : null,
    ...(names
      ? {
          people: {
            timesheetDaysPending: namedList<PersonRef & { days: number }>(
              ids.pending,
              names,
              READINESS_LIST_CAP,
              (id) => ({ days: pendingDays.get(id) ?? 0 }),
            ),
            missingBankDetails: list(ids.noBank),
            missingPayRate: list(ids.noRate),
            missingPensionNumber: list(ids.noRsa),
            missingTaxId: list(ids.noTin),
            withoutLineManager: list(ids.noManager),
            joiners: list(ids.joiners),
            leavers: list(ids.leavers),
          },
        }
      : {}),
  };
}

// ---------------------------------------------------------------------------
// Decision 15: the minimum-wage check
// ---------------------------------------------------------------------------

/**
 * What a monthly worker's pay is compared on: the full contracted monthly amount of the pay
 * version in force at the end of the period (basic plus allowances, before deductions,
 * `payHeadline`). Unlike the engine's NHF test (docs/RULES_NIGERIA.md product reading 6), which
 * uses the regular lines of the month's payslip, this reads the pay version itself, so a joiner
 * or leaver isn't flagged for a part month. Product reading 16, pending an employment lawyer.
 */
export const MINIMUM_WAGE_BASIS =
  "Full contracted monthly amount (basic plus allowances, before deductions) on each monthly worker's pay version in force at the end of the period. Daily and hourly rates are not compared: the app has no rule for turning them into a monthly figure.";

/** Say this with any answer from the check (money review M2). */
export const MINIMUM_WAGE_BASIS_STATUS =
  "Product reading, pending an employment lawyer: whether allowances count, and how the floor applies to daily, hourly and part-time workers.";

/** Where a check's pay date came from: the period's run, else the period's default pay date. */
export type PayDateFrom = "run" | "period_default";

export interface MinimumWageCheck {
  periodStart: string;
  periodEnd: string;
  /** The run's pay date when the period has a run, else the period's default (money review M1). */
  payDate: string;
  payDateFrom: PayDateFrom;
  /**
   * The run's own rule set when the period has a run, else the version in force on the pay date,
   * and its source note (null when it has none).
   */
  ruleSet: {
    title: string;
    effectiveFrom: string;
    /**
     * False when the company has saved no version yet, so the floor is the app's starting
     * template (NTA 2025 v2); true when it is a version the owner or HR saved.
     */
    saved: boolean;
    adviserConfirmed: boolean;
    sourceNote: string | null;
    /** The version has no source note: a new version with one can be added in Settings. */
    sourceNoteMissing: boolean;
  };
  /** The floor from the rule set; null when the rule set has none (before the adviser engine). */
  floorMonthlyKobo: Kobo | null;
  basis: string;
  basisStatus: string;
  workers: number;
  monthlyCompared: number;
  monthlyBelowFloor: number;
  monthlyAtOrAboveFloor: number;
  dailyOrHourlyNotCompared: number;
  noPayRate: number;
  /**
   * The monthly workers below the floor, lowest pay first (slice L2.R). `monthlyPayKobo` (the
   * full monthly amount compared) is there only when the reader may see pay on screen.
   */
  belowFloor?: NamedList<BelowFloorPerson>;
  /** Whether pay figures are shown next to names for this reader. */
  payShown?: boolean;
}

export interface BelowFloorPerson extends PersonRef {
  monthlyPayKobo?: Kobo;
}

/**
 * The monthly workers whose full contracted monthly amount is below the floor, by worker id,
 * lowest first. Server-side only: the ids never leave the server.
 */
export function workersBelowFloor(
  inputs: Pick<PayrollInputs, "period" | "workers">,
  floorMonthlyKobo: Kobo | null,
): { workerId: string; monthlyKobo: Kobo }[] {
  if (floorMonthlyKobo === null) return [];
  const out: { workerId: string; monthlyKobo: Kobo }[] = [];
  for (const w of inputs.workers) {
    const rate = rateForPeriod(w.payRates, inputs.period);
    if (!rate || rate.payType !== "monthly") continue;
    const monthly = payHeadline(rate);
    if (monthly < floorMonthlyKobo) out.push({ workerId: w.workerId, monthlyKobo: monthly });
  }
  return out.sort((a, b) =>
    a.monthlyKobo < b.monthlyKobo ? -1 : a.monthlyKobo > b.monthlyKobo ? 1 : 0,
  );
}

/** The named list for the check: names always, pay only when `seePay`. */
export function belowFloorList(
  below: readonly { workerId: string; monthlyKobo: Kobo }[],
  names: ReadonlyMap<string, PersonRef>,
  seePay: boolean,
): NamedList<BelowFloorPerson> {
  const pay = new Map(below.map((b) => [b.workerId, b.monthlyKobo]));
  return namedList<BelowFloorPerson>(
    below.map((b) => b.workerId),
    names,
    NAME_LIST_CAP,
    (id) => (seePay ? { monthlyPayKobo: pay.get(id)! } : {}),
    // Lowest pay first when pay is shown; by name when it isn't, so the order gives no pay away.
    seePay,
  );
}

export function minimumWageCheck(
  inputs: Pick<PayrollInputs, "period" | "workers">,
  ruleSet: MinimumWageCheck["ruleSet"],
  floorMonthlyKobo: Kobo | null,
  payDate: { date: string; from: PayDateFrom } = {
    date: inputs.period.payDate,
    from: "period_default",
  },
  named?: { belowFloor: NamedList<BelowFloorPerson>; payShown: boolean },
): MinimumWageCheck {
  let compared = 0;
  let below = 0;
  let notCompared = 0;
  let noRate = 0;
  for (const w of inputs.workers) {
    const rate = rateForPeriod(w.payRates, inputs.period);
    if (!rate) {
      noRate += 1;
      continue;
    }
    if (rate.payType !== "monthly") {
      notCompared += 1;
      continue;
    }
    // No floor in the rule set: nothing is compared (the read says so).
    if (floorMonthlyKobo === null) continue;
    compared += 1;
    if (payHeadline(rate) < floorMonthlyKobo) below += 1;
  }
  return {
    periodStart: inputs.period.start,
    periodEnd: inputs.period.end,
    payDate: payDate.date,
    payDateFrom: payDate.from,
    ruleSet,
    floorMonthlyKobo,
    basis: MINIMUM_WAGE_BASIS,
    basisStatus: MINIMUM_WAGE_BASIS_STATUS,
    workers: inputs.workers.length,
    monthlyCompared: compared,
    monthlyBelowFloor: below,
    monthlyAtOrAboveFloor: compared - below,
    dailyOrHourlyNotCompared: notCompared,
    noPayRate: noRate,
    ...(named ?? {}),
  };
}

// ---------------------------------------------------------------------------
// Decision 16: integrity checks ("items to check", never accusations)
// ---------------------------------------------------------------------------

/** How the shared-account comparison went, without a number anywhere. */
export interface SharedAccountResult {
  /** Workers holding an account number at least one other paid worker also holds. */
  workers: number;
  /** Distinct account numbers held by more than one paid worker. */
  accounts: number;
  /** Paid workers with no bank details on file (not compared). */
  noBankDetails: number;
  /** Stored numbers that failed their integrity check (not compared). */
  unreadable: number;
}

/**
 * Groups of worker ids sharing a number, as counts. The numbers are compared in memory by the
 * server (src/server/payroll/checks.ts) and dropped; only ids reach here.
 */
export function sharedAccountCounts(
  numbers: ReadonlyMap<string, string>,
  noBankDetails: number,
  unreadable: number,
): SharedAccountResult {
  const groups = sharedGroups(numbers);
  return {
    workers: groups.reduce((n, g) => n + g.length, 0),
    accounts: groups.length,
    noBankDetails,
    unreadable,
  };
}

export const INTEGRITY_FRAMING =
  "Items to check, not findings: each has ordinary reasons (a worker on paid leave, a family account, a worker who uses paper timesheets). Look at each on the run's screen.";

export interface IntegrityChecks {
  framing: string;
  run: { periodStart: string; periodEnd: string; payDate: string; status: string } | null;
  /** Workers with a payslip paying more than ₦0 in the run. */
  paidWorkers: number;
  /** Paid with no approved timesheet day in the period; null when the company records none. */
  paidWithZeroApprovedDays: number | null;
  /** Null when the encryption key isn't set on the server, so no comparison ran. */
  sharedAccounts: SharedAccountResult | null;
  /** Null when the database refused the count. */
  neverSignedInToWorkerApp: number | null;
  /** True when no paid worker has ever signed in: the company may not use the worker app. */
  workerAppUnused: boolean | null;
  withoutLineManager: number;
  /** Who is behind each count (slice L2.R). Never an account number or a worker id. */
  people?: IntegrityPeople;
  /** Whether pay figures are shown next to names for this reader. */
  payShown?: boolean;
}

export interface IntegrityPeople {
  /** With their net pay in the run when the reader may see pay. */
  paidWithZeroApprovedDays: NamedList<PersonRef & { netPayKobo?: Kobo }>;
  /** Each group holds one account number (never shown) that these paid workers share. */
  sharedAccountGroups: { groups: PersonRef[][]; more: number };
  withoutLineManager: NamedList;
}

/** At most this many shared-account groups are named. */
export const SHARED_GROUP_CAP = 10;

/** Paid workers with no approved timesheet day in the period, by id (server-side). */
export function zeroApprovedDayIds(
  paidWorkerIds: readonly string[],
  workers: readonly Pick<WorkerPayInputs, "workerId" | "lines">[],
  period: { start: string; end: string },
): string[] {
  const withDays = new Set(
    workers
      .filter((w) => w.lines.some((l) => l.workDate >= period.start && l.workDate <= period.end))
      .map((w) => w.workerId),
  );
  return paidWorkerIds.filter((id) => !withDays.has(id));
}

export function zeroApprovedDays(
  paidWorkerIds: readonly string[],
  workers: readonly Pick<WorkerPayInputs, "workerId" | "lines">[],
  period: { start: string; end: string },
): number {
  return zeroApprovedDayIds(paidWorkerIds, workers, period).length;
}

// ---------------------------------------------------------------------------
// Decision 23: why this run differs from the last posted one
// ---------------------------------------------------------------------------

/** One total of each run as the engine saved it, and the engine's whole-percent change. */
export interface TotalChange {
  beforeKobo: Kobo;
  afterKobo: Kobo;
  /** `percentChange` (src/lib/payroll/run.ts), rounded to a whole percent. */
  percent: number;
}

const TOTALS = [
  ["gross", (t: RunTotals) => t.grossKobo],
  ["paye", (t: RunTotals) => t.payeKobo],
  ["pensionEmployee", (t: RunTotals) => t.pensionEmployeeKobo],
  // The NHF deduction. Not "nhf": Lira's result cleaner hides any key naming an NHF number.
  ["housingFund", (t: RunTotals) => t.nhfKobo],
  ["otherDeductions", (t: RunTotals) => t.otherDeductionsKobo],
  ["net", (t: RunTotals) => t.netKobo],
  ["pensionEmployer", (t: RunTotals) => t.pensionEmployerKobo],
  ["nsitf", (t: RunTotals) => t.nsitfKobo],
  ["itf", (t: RunTotals) => t.itfKobo],
  ["employerCost", (t: RunTotals) => t.employerCostKobo],
] as const;

export type TotalKey = (typeof TOTALS)[number][0];

export function totalsChange(before: RunTotals, after: RunTotals): Record<TotalKey, TotalChange> {
  const out = {} as Record<TotalKey, TotalChange>;
  for (const [key, pick] of TOTALS) {
    out[key] = {
      beforeKobo: pick(before),
      afterKobo: pick(after),
      percent: percentChange(pick(before), pick(after)),
    };
  }
  return out;
}

/** Who is paid in one run and not the other, by worker id (counts out). */
export function headcountChange(
  beforeIds: Iterable<string>,
  afterIds: Iterable<string>,
): { before: number; after: number; joined: number; left: number; inBoth: number } {
  const b = new Set(beforeIds);
  const a = new Set(afterIds);
  let inBoth = 0;
  for (const id of a) if (b.has(id)) inBoth += 1;
  return { before: b.size, after: a.size, joined: a.size - inBoth, left: b.size - inBoth, inBoth };
}

/** A count in each run. */
export interface CountChange {
  before: number;
  after: number;
}

export const countChange = (before: number, after: number): CountChange => ({ before, after });
