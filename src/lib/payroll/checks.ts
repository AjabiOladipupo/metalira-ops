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

/** A name Lira shows is cut to this many characters. */
export const MAX_NAME_CHARS = 80;
/** A staff ID Lira shows is cut to this many characters. */
export const MAX_STAFF_ID_CHARS = 40;

/**
 * A person's name or staff ID as Lira may show it (security review L2): workers type their own
 * names, so line breaks, control characters and the characters Markdown or HTML would read
 * (`[ ] ( ) * _ \` | # < >`) are dropped, spaces are collapsed and the value is capped.
 */
export function liraSafeText(value: string, max: number = MAX_NAME_CHARS): string {
  return value
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/[[\]()*_`|#<>]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max)
    .trim();
}

/** A worker as Lira may name them, from the stored first and last name and staff ID. */
export function liraPerson(w: { firstName: string; lastName: string; staffId: string }): PersonRef {
  return {
    name: liraSafeText(`${w.firstName} ${w.lastName}`) || "Unnamed worker",
    staffId: liraSafeText(w.staffId, MAX_STAFF_ID_CHARS),
  };
}

/** At most this many names in one list; the rest are counted in `more`. */
export const NAME_LIST_CAP = 30;
/** Readiness has eight lists, so each is shorter to keep the answer small. */
export const READINESS_LIST_CAP = 15;
/**
 * And at most this many names across all of readiness's lists, filled in order (money review M1:
 * every list full with long names must still fit Lira's result size, `MAX_RESULT_CHARS`).
 */
export const READINESS_TOTAL_CAP = 50;
/** The integrity check's two plain lists. */
export const INTEGRITY_LIST_CAP = 15;
/** The variance lists without pay, and with pay (each row is longer). */
export const VARIANCE_LIST_CAP = 15;
export const VARIANCE_LIST_CAP_WITH_PAY = 10;

/** Up to `cap` people, and how many more there are. */
export interface NamedList<T extends PersonRef = PersonRef> {
  people: T[];
  more: number;
}

/** The lists the summary reads the daily brief reuses carry (team, leave, timesheets). */
export const SUMMARY_LIST_CAP = 10;

/** People already cleaned with `liraPerson`, sorted by name unless `keepOrder`, capped. */
export function peopleList<T extends PersonRef>(
  people: readonly T[],
  cap: number = NAME_LIST_CAP,
  keepOrder = false,
): NamedList<T> {
  const all = [...people];
  if (!keepOrder) all.sort(byName);
  return { people: all.slice(0, cap), more: Math.max(0, all.length - cap) };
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
  /**
   * Slice 12.4: people the company pays outside Metalira in this period, whom the run leaves out
   * and no count above includes. Only when there are any; names, never the reason.
   */
  notPaidHere?: { count: number } & NamedList;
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
    ...(names ? { people: readinessPeople(ids, pendingDays, names) } : {}),
  };
}

/**
 * Home's "N people not ready" (slice 11.1): distinct workers in the coming run with timesheet days
 * still open, no bank details on file or no pay rate for the period, the three gaps that stop
 * their pay. Missing RSA PIN, TIN or line manager don't stop a run, so they don't count here.
 * Counted from the same inputs and facts as `payrollReadiness`.
 */
export function workersNotReady(
  inputs: PayrollInputs,
  facts: ReadonlyMap<string, WorkerRecordFacts>,
): number {
  let count = 0;
  for (const w of inputs.workers) {
    const f = facts.get(w.workerId);
    if (w.openLineCount > 0 || !f?.bankOnFile || !rateForPeriod(w.payRates, inputs.period)) {
      count += 1;
    }
  }
  return count;
}

/** One person behind a pay gap, with the id that opens their page. */
export interface PayGapPerson {
  id: string;
  name: string;
}

/**
 * The first few people behind three of the readiness gaps, for Home's links to each person's page
 * (slice 13.1), in the order the readiness lists use. Kept out of `PayrollReadiness`, which Lira
 * reads: a worker id never reaches the model.
 */
export interface PayGapPeople {
  missingPayRate: PayGapPerson[];
  missingBankDetails: PayGapPerson[];
  missingRsaPin: PayGapPerson[];
}

export function payGapPeople(
  inputs: PayrollInputs,
  facts: ReadonlyMap<string, WorkerRecordFacts>,
  names: ReadonlyMap<string, PersonRef>,
  cap: number,
): PayGapPeople {
  const of = (missing: (w: PayrollInputs["workers"][number]) => boolean): PayGapPerson[] =>
    namedList<PersonRef & { id: string }>(
      inputs.workers.filter(missing).map((w) => w.workerId),
      names,
      cap,
      (id) => ({ id }),
    ).people.map(({ id, name }) => ({ id, name }));
  return {
    missingPayRate: of((w) => !rateForPeriod(w.payRates, inputs.period)),
    missingBankDetails: of((w) => !facts.get(w.workerId)?.bankOnFile),
    missingRsaPin: of((w) => !w.statutory.hasRsaPin),
  };
}

/**
 * Readiness's named lists: each at most `READINESS_LIST_CAP`, and at most `READINESS_TOTAL_CAP`
 * names across them, filled in order; every name left out is counted in its list's `more`.
 */
function readinessPeople(
  ids: Record<
    "pending" | "noBank" | "noRate" | "noRsa" | "noTin" | "noManager" | "joiners" | "leavers",
    string[]
  >,
  pendingDays: ReadonlyMap<string, number>,
  names: ReadonlyMap<string, PersonRef>,
): ReadinessPeople {
  let left = READINESS_TOTAL_CAP;
  const take = <T extends PersonRef>(
    which: readonly string[],
    extra?: (id: string) => Omit<T, keyof PersonRef>,
  ): NamedList<T> => {
    const cap = Math.min(READINESS_LIST_CAP, left);
    const list = namedList<T>(which, names, cap, extra);
    left -= list.people.length;
    return list;
  };
  return {
    timesheetDaysPending: take<PersonRef & { days: number }>(ids.pending, (id) => ({
      days: pendingDays.get(id) ?? 0,
    })),
    missingBankDetails: take(ids.noBank),
    missingPayRate: take(ids.noRate),
    missingPensionNumber: take(ids.noRsa),
    missingTaxId: take(ids.noTin),
    withoutLineManager: take(ids.noManager),
    joiners: take(ids.joiners),
    leavers: take(ids.leavers),
  };
}

// ---------------------------------------------------------------------------
// Decision 15: the minimum-wage check
// ---------------------------------------------------------------------------

/**
 * What a worker's pay is compared on (product reading 16; the employment lawyer's answer 8 of 4 Dec
 * 2026, slice LW.1): wages are total emoluments, basic plus fixed cash allowances, before
 * deductions. A monthly worker's full contracted monthly amount of the pay version in force at
 * the end of the period (`payHeadline`) is compared with the monthly floor. Daily and hourly
 * workers are compared on their rate against the floor prorated to a standard full-time schedule
 * (the owner's chosen defaults, 4 Dec 2026): a daily rate against the floor ÷ 22 working days a
 * month, an hourly rate against the floor × 12 ÷ (40 hours × 52 weeks). The comparisons are exact
 * (cross-multiplied, nothing rounded); the per-day and per-hour floors are shown rounded half up.
 * A part-time worker on an hourly rate is prorated by the hours they work; the app holds no
 * part-time hours for monthly workers, so they are compared at the full monthly floor. The check
 * only counts and links to the screens; it changes no pay.
 */
export const MINIMUM_WAGE_BASIS =
  "Wages are basic plus fixed cash allowances, before deductions, on each worker's pay version in force at the end of the period. Monthly workers: the full contracted monthly amount against the monthly floor. Daily workers: the daily rate against the floor ÷ 22 working days a month. Hourly workers: the hourly rate against the floor × 12 ÷ (40 hours × 52 weeks).";

/** Say this with any answer from the check (money review M2). */
export const MINIMUM_WAGE_BASIS_STATUS =
  "Confirmed by the employment lawyer (4 Dec 2026): allowances count, and the floor is prorated for daily, hourly and part-time workers. The 22 days a month and 40 hours a week are the owner's chosen standard schedule.";

/** The standard full-time schedule the floor is prorated on (owner's defaults, 4 Dec 2026). */
export const MINIMUM_WAGE_DAYS_A_MONTH = 22;
export const MINIMUM_WAGE_HOURS_A_WEEK = 40;
const WEEKS_A_YEAR = 52;

export type FloorPayType = "monthly" | "daily" | "hourly";

/**
 * Whether a pay version's own rate is below the floor for its pay type, exactly: monthly amount
 * < floor; daily rate × 22 < floor; hourly rate × 40 × 52 < floor × 12. Null without a rate amount.
 */
export function belowMinimumWage(rate: PayRateInput, floorMonthlyKobo: Kobo): boolean | null {
  switch (rate.payType) {
    case "monthly":
      return payHeadline(rate) < floorMonthlyKobo;
    case "daily":
      if (rate.dailyRate === null || rate.dailyRate === undefined) return null;
      return rate.dailyRate * BigInt(MINIMUM_WAGE_DAYS_A_MONTH) < floorMonthlyKobo;
    case "hourly":
      if (rate.hourlyRate === null || rate.hourlyRate === undefined) return null;
      return (
        rate.hourlyRate * BigInt(MINIMUM_WAGE_HOURS_A_WEEK * WEEKS_A_YEAR) < floorMonthlyKobo * 12n
      );
    default:
      return null;
  }
}

/** The floor per day worked, rounded half up to the kobo (shown only; the comparison is exact). */
export function floorPerDayKobo(floorMonthlyKobo: Kobo): Kobo {
  const d = BigInt(MINIMUM_WAGE_DAYS_A_MONTH);
  return (floorMonthlyKobo * 2n + d) / (2n * d);
}

/** The floor per hour worked, rounded half up to the kobo (shown only). */
export function floorPerHourKobo(floorMonthlyKobo: Kobo): Kobo {
  const h = BigInt(MINIMUM_WAGE_HOURS_A_WEEK * WEEKS_A_YEAR);
  return (floorMonthlyKobo * 12n * 2n + h) / (2n * h);
}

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
  /** Slice LW.1: the floor per day worked (÷ 22) and per hour (× 12 ÷ 2,080), rounded, shown. */
  floorPerDayKobo: Kobo | null;
  floorPerHourKobo: Kobo | null;
  basis: string;
  basisStatus: string;
  workers: number;
  monthlyCompared: number;
  monthlyBelowFloor: number;
  monthlyAtOrAboveFloor: number;
  /** Slice LW.1 (the employment lawyer's answer 8): daily and hourly workers are compared too. */
  dailyCompared: number;
  dailyBelowFloor: number;
  hourlyCompared: number;
  hourlyBelowFloor: number;
  /** Daily or hourly workers not compared: only when the rule set has no floor, or no rate amount. */
  dailyOrHourlyNotCompared: number;
  noPayRate: number;
  /**
   * The workers below the floor (slice L2.R; slice LW.1 adds daily and hourly workers): monthly
   * first, then daily, then hourly, each lowest pay first. The pay figure compared is there only
   * when the reader may see pay on screen.
   */
  belowFloor?: NamedList<BelowFloorPerson>;
  /** Whether pay figures are shown next to names for this reader. */
  payShown?: boolean;
}

export interface BelowFloorPerson extends PersonRef {
  /** Slice LW.1: which rate was compared. */
  payType?: FloorPayType;
  monthlyPayKobo?: Kobo;
  dailyRateKobo?: Kobo;
  hourlyRateKobo?: Kobo;
}

export interface BelowFloorWorker {
  workerId: string;
  payType: FloorPayType;
  /** The rate compared: the monthly amount, the daily rate or the hourly rate. */
  rateKobo: Kobo;
}

/**
 * The workers whose pay is below the floor for their pay type, by worker id: monthly first, then
 * daily, then hourly, each lowest first. Server-side only: the ids never leave the server.
 */
export function workersBelowFloor(
  inputs: Pick<PayrollInputs, "period" | "workers">,
  floorMonthlyKobo: Kobo | null,
): BelowFloorWorker[] {
  if (floorMonthlyKobo === null) return [];
  const out: BelowFloorWorker[] = [];
  for (const w of inputs.workers) {
    const rate = rateForPeriod(w.payRates, inputs.period);
    if (!rate || belowMinimumWage(rate, floorMonthlyKobo) !== true) continue;
    out.push({
      workerId: w.workerId,
      payType: rate.payType as FloorPayType,
      rateKobo: payHeadline(rate),
    });
  }
  const typeOrder: Record<FloorPayType, number> = { monthly: 0, daily: 1, hourly: 2 };
  return out.sort(
    (a, b) =>
      typeOrder[a.payType] - typeOrder[b.payType] ||
      (a.rateKobo < b.rateKobo ? -1 : a.rateKobo > b.rateKobo ? 1 : 0),
  );
}

/** The named list for the check: names always, pay only when `seePay`. */
export function belowFloorList(
  below: readonly BelowFloorWorker[],
  names: ReadonlyMap<string, PersonRef>,
  seePay: boolean,
): NamedList<BelowFloorPerson> {
  const byId = new Map(below.map((b) => [b.workerId, b]));
  return namedList<BelowFloorPerson>(
    below.map((b) => b.workerId),
    names,
    NAME_LIST_CAP,
    (id) => {
      const b = byId.get(id)!;
      if (!seePay) return {};
      return b.payType === "monthly"
        ? { payType: b.payType, monthlyPayKobo: b.rateKobo }
        : b.payType === "daily"
          ? { payType: b.payType, dailyRateKobo: b.rateKobo }
          : { payType: b.payType, hourlyRateKobo: b.rateKobo };
    },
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
  let dailyCompared = 0;
  let dailyBelow = 0;
  let hourlyCompared = 0;
  let hourlyBelow = 0;
  let notCompared = 0;
  let noRate = 0;
  for (const w of inputs.workers) {
    const rate = rateForPeriod(w.payRates, inputs.period);
    if (!rate) {
      noRate += 1;
      continue;
    }
    // No floor in the rule set: nothing is compared (the read says so).
    if (floorMonthlyKobo === null) {
      if (rate.payType !== "monthly") notCompared += 1;
      continue;
    }
    const isBelow = belowMinimumWage(rate, floorMonthlyKobo);
    if (isBelow === null) {
      notCompared += 1;
      continue;
    }
    if (rate.payType === "daily") {
      dailyCompared += 1;
      if (isBelow) dailyBelow += 1;
    } else if (rate.payType === "hourly") {
      hourlyCompared += 1;
      if (isBelow) hourlyBelow += 1;
    } else {
      compared += 1;
      if (isBelow) below += 1;
    }
  }
  return {
    periodStart: inputs.period.start,
    periodEnd: inputs.period.end,
    payDate: payDate.date,
    payDateFrom: payDate.from,
    ruleSet,
    floorMonthlyKobo,
    floorPerDayKobo: floorMonthlyKobo === null ? null : floorPerDayKobo(floorMonthlyKobo),
    floorPerHourKobo: floorMonthlyKobo === null ? null : floorPerHourKobo(floorMonthlyKobo),
    basis: MINIMUM_WAGE_BASIS,
    basisStatus: MINIMUM_WAGE_BASIS_STATUS,
    workers: inputs.workers.length,
    monthlyCompared: compared,
    monthlyBelowFloor: below,
    monthlyAtOrAboveFloor: compared - below,
    dailyCompared,
    dailyBelowFloor: dailyBelow,
    hourlyCompared,
    hourlyBelowFloor: hourlyBelow,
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
  /**
   * Each group holds one account number (never shown) that `size` paid workers share; at most
   * `SHARED_GROUP_NAME_CAP` of them are named, the rest counted in the group's `more`. At most
   * `SHARED_NAMES_TOTAL_CAP` names across groups; groups left out are counted in `more`.
   */
  sharedAccountGroups: { groups: SharedGroup[]; more: number };
  withoutLineManager: NamedList;
  /**
   * Paid workers with no worker-app sign-in on record, by name (owner, 3 Dec 2026), from
   * public.lira_run_never_signed_in; `more` comes from its exact count. Null when that read failed,
   * the reader's role may not read sign-ins, or no paid worker ever signed in (`workerAppUnused`:
   * the count says it all).
   */
  neverSignedIn: NamedList | null;
}

export interface SharedGroup {
  size: number;
  people: PersonRef[];
  more: number;
}

/** At most this many shared-account groups are named. */
export const SHARED_GROUP_CAP = 10;
/** At most this many names in one shared-account group (money review M2). */
export const SHARED_GROUP_NAME_CAP = 5;
/** At most this many names across all shared-account groups. */
export const SHARED_NAMES_TOTAL_CAP = 30;

/**
 * Shared-account groups as names, each group sorted by name and the groups by their first name,
 * capped per group, in total and in number of groups. Ids never leave here.
 */
export function sharedAccountGroups(
  idGroups: readonly (readonly string[])[],
  names: ReadonlyMap<string, PersonRef>,
): { groups: SharedGroup[]; more: number } {
  const sorted = idGroups
    .map((g) => g.map((id) => names.get(id) ?? NOT_VISIBLE).sort(byName))
    .sort((a, b) => byName(a[0] ?? NOT_VISIBLE, b[0] ?? NOT_VISIBLE));
  const groups: SharedGroup[] = [];
  let left = SHARED_NAMES_TOTAL_CAP;
  for (const g of sorted) {
    if (groups.length >= SHARED_GROUP_CAP || left <= 0) break;
    const people = g.slice(0, Math.min(SHARED_GROUP_NAME_CAP, left));
    left -= people.length;
    groups.push({ size: g.length, people, more: g.length - people.length });
  }
  return { groups, more: sorted.length - groups.length };
}

/**
 * At most this many names across the integrity check's four lists (money review M1 on #137): with
 * every list full of the longest names the answer must stay inside `MAX_RESULT_CHARS`.
 */
export const INTEGRITY_TOTAL_CAP = 60;

/** The roles that may read worker-app sign-ins for Lira (as `private.require_payroll_reader`). */
export const SIGN_IN_NAME_READERS = ["owner", "super_admin", "hr", "finance"] as const;

/**
 * The integrity check's lists cut to `INTEGRITY_TOTAL_CAP` names in all, filled in order (no
 * approved day, shared accounts, no line manager, never signed in); everyone cut is counted in
 * that list's (or group's) `more`.
 */
export function capIntegrityPeople(people: IntegrityPeople): IntegrityPeople {
  let left = INTEGRITY_TOTAL_CAP;
  const cut = <T extends PersonRef>(list: NamedList<T>): NamedList<T> => {
    const take = Math.max(0, Math.min(left, list.people.length));
    left -= take;
    return { people: list.people.slice(0, take), more: list.more + list.people.length - take };
  };
  const paidWithZeroApprovedDays = cut(people.paidWithZeroApprovedDays);
  const groups = people.sharedAccountGroups.groups.map((g) => {
    const { people: kept, more } = cut({ people: g.people, more: g.more });
    return { size: g.size, people: kept, more };
  });
  const withoutLineManager = cut(people.withoutLineManager);
  const neverSignedIn = people.neverSignedIn === null ? null : cut(people.neverSignedIn);
  return {
    paidWithZeroApprovedDays,
    sharedAccountGroups: { groups, more: people.sharedAccountGroups.more },
    withoutLineManager,
    neverSignedIn,
  };
}

type ZeroDayFacts = Pick<WorkerPayInputs, "workerId" | "lines"> & {
  startDate?: string;
  endDate?: string | null;
  attendanceOff?: readonly { from: string; to: string }[];
};

/**
 * Paid workers with no approved timesheet day in the period, by id (server-side). Someone who
 * doesn't clock in on any day of it they are employed (slice 12.9) has no timesheet days, so they
 * are left out.
 */
export function zeroApprovedDayIds(
  paidWorkerIds: readonly string[],
  workers: readonly ZeroDayFacts[],
  period: { start: string; end: string },
): string[] {
  const employedFrom = (w: ZeroDayFacts) =>
    w.startDate && w.startDate > period.start ? w.startDate : period.start;
  const employedTo = (w: ZeroDayFacts) =>
    w.endDate && w.endDate < period.end ? w.endDate : period.end;
  const withDays = new Set(
    workers
      .filter(
        (w) =>
          w.lines.some((l) => l.workDate >= period.start && l.workDate <= period.end) ||
          (w.attendanceOff ?? []).some((o) => o.from <= employedFrom(w) && o.to >= employedTo(w)),
      )
      .map((w) => w.workerId),
  );
  return paidWorkerIds.filter((id) => !withDays.has(id));
}

export function zeroApprovedDays(
  paidWorkerIds: readonly string[],
  workers: readonly ZeroDayFacts[],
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

/**
 * Who is paid in one run and not the other, by worker id (counts out). `paidOutside`: how many of
 * those no longer paid are still here but paid outside Metalira (slice 12.8), and `paidHereAgain` how many of the new ones the
 * run before left out for that (12.8c); each said only when there are.
 */
export function headcountChange(
  beforeIds: Iterable<string>,
  afterIds: Iterable<string>,
  paidOutside = 0,
  paidHereAgain = 0,
): {
  before: number;
  after: number;
  joined: number;
  left: number;
  inBoth: number;
  paidOutside?: number;
  paidHereAgain?: number;
} {
  const b = new Set(beforeIds);
  const a = new Set(afterIds);
  let inBoth = 0;
  for (const id of a) if (b.has(id)) inBoth += 1;
  return {
    before: b.size,
    after: a.size,
    joined: a.size - inBoth - paidHereAgain,
    left: b.size - inBoth - paidOutside,
    inBoth,
    ...(paidOutside > 0 ? { paidOutside } : {}),
    ...(paidHereAgain > 0 ? { paidHereAgain } : {}),
  };
}

/** A count in each run. */
export interface CountChange {
  before: number;
  after: number;
}

export const countChange = (before: number, after: number): CountChange => ({ before, after });
