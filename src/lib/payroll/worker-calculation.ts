/**
 * One worker's payroll calculation, shared by the payroll run (`calculateRun`,
 * src/server/payroll/run.ts) and the worker's pay estimate (`estimatePay`,
 * src/lib/payroll/pay-estimate.ts), so the estimate can never drift from the run (slice PE.1,
 * money review M1, 4 Dec 2026). Pure and isomorphic: the callers read the records; this works
 * out the earnings stage and gross to net exactly as the run always has.
 *
 * - `runContext`: what the whole run shares (decision 15: one rule set, the version in force on
 *   the pay date; each day's policy from the version in force that day and the company's holiday
 *   multiplier; pension from the headcount on the pay date).
 * - `workerEarnings`: the earnings stage for one worker, with their leave corrections and
 *   rotation days.
 * - `workerTax`: the tax-side inputs (cumulative year to date, rent relief and its proof rule,
 *   NHIS and life assurance reliefs, the last payslip of the year).
 * - `finalPayslipFor` and `carryWindowFor`: slice LW.1's final payslip (no one-third cap on
 *   set-offs and in-window corrections) and the 3-month window on a carried overpayment.
 * - `workerCalculation`: gross to net for one worker. Its `finalPayslip` and `carryWindow` are
 *   required (PE.1 money re-review M3), so neither caller can drop them by leaving them out.
 *
 * Money is `bigint` kobo throughout.
 */

import { sumKobo, type Kobo } from "@/lib/money";

import type { EmploymentType, PayslipResult, YearToDate } from "./contract";
import { PayrollInputError } from "./gross-to-net";
import {
  computeEarnings,
  holidayMultiplierOn,
  POLICY_DEFAULTS,
  type DayPolicy,
  type EarningsResult,
  type HolidayRateVersion,
  type PayPolicy,
} from "./earnings";
import type { LeaveCorrections, PayPeriod, PayrollInputs, RotationDays } from "./inputs";
import {
  outstandingCorrectionLots,
  windowWriteOff,
  type CorrectionLot,
  type LotSlip,
} from "./overpayment-window";
import { overtimePolicyOf, workRulesOn, type WorkRuleVersion } from "@/lib/work-rules";
import { NTA_2025_V2, type RuleSet } from "./rule-set";
import {
  pensionAppliesFor,
  withExpenses,
  workerPayslip,
  type RunAdjustment,
  type RunExpense,
} from "./run";
import { offCyclePaysFullPeriod, type OffCycleReason } from "./run-format";
import { weeklyYearToDateFor, yearToDateFor, type TaxContext, type YearSlip } from "./ytd";

const MONTHLY_PAY: ReadonlySet<string> = new Set([
  "basic",
  "housing",
  "transport",
  "other_allowances",
  "named_allowance",
]);

/** A dated rule set version, as the run reads `tax_rule_sets`. */
export interface RuleVersion {
  id: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  set: RuleSet;
}

/** The version in force on `date` (versions oldest first), or null. */
export function versionInForce<V extends RuleVersion>(
  versions: readonly V[],
  date: string,
): V | null {
  return (
    versions.find(
      (v) => v.effectiveFrom <= date && (v.effectiveTo === null || v.effectiveTo >= date),
    ) ?? null
  );
}

/**
 * The policy for the earnings stage from the company's settings and the rule set's policy (the
 * owner's starting values where the rule set leaves a figure out).
 */
export function payPolicyFor(
  inputs: Pick<PayrollInputs, "organisation">,
  rulePolicy: Partial<Pick<PayPolicy, "overtimeMultiplierBps" | "offDayPaidMinutes">> = {},
): PayPolicy {
  return {
    standardShiftMinutes: inputs.organisation.standardShiftMinutes,
    hourlyRateDivisorDays: inputs.organisation.hourlyRateDivisorDays,
    workDaysPerWeek: inputs.organisation.workDaysPerWeek,
    overtimeMultiplierBps:
      rulePolicy.overtimeMultiplierBps ?? POLICY_DEFAULTS.overtimeMultiplierBps,
    offDayPaidMinutes: rulePolicy.offDayPaidMinutes ?? POLICY_DEFAULTS.offDayPaidMinutes,
  };
}

/** The kind of run: a regular run, or an off-cycle run by its reason. */
export type RunKind = "regular" | OffCycleReason;

/** What every worker of one run shares. */
export interface RunContext {
  /** PE.1 money re-review M3: the run's kind (the estimate is always a regular run). */
  kind: RunKind;
  period: PayPeriod;
  payDate: string;
  holidays: readonly string[];
  defaultWorkDays: readonly number[];
  rules: RuleSet;
  /** The version the run uses (null: the starting values, not yet saved). */
  runVersion: RuleVersion | null;
  /** The payslip's rule set id ("starting values, not yet saved" before one is saved). */
  ruleSetId: string;
  policy: PayPolicy;
  policyOn: (date: string) => DayPolicy;
  tax: TaxContext;
  taxYear: number;
  pensionApplies: boolean;
  /** Slice 5.9a (money review L3): each posted regular run's pay-date year, by period start. */
  arrearsPayYears: ReadonlyMap<string, number>;
}

export function runContext(a: {
  kind: RunKind;
  inputs: PayrollInputs;
  payDate: string;
  versions: readonly RuleVersion[];
  holidayRates: readonly HolidayRateVersion[];
  /** Slice 3.5: the company's dated overtime rules; left out: none. */
  workRules?: readonly WorkRuleVersion[];
  runVersion: RuleVersion | null;
  tax: TaxContext;
  arrearsPayYears: ReadonlyMap<string, number>;
}): RunContext {
  const rules = a.runVersion?.set ?? NTA_2025_V2;
  // The pay-policy figures of the version in force on each day worked (arrears included).
  // Slice 5.9c: and the company's holiday multiplier in force on the day worked.
  const policyOn = (date: string): DayPolicy => {
    const v = versionInForce(a.versions, date);
    const holiday =
      a.holidayRates.length > 0
        ? { holidayMultiplierBps: holidayMultiplierOn(a.holidayRates, date) }
        : {};
    const overtime = overtimePolicyOf(workRulesOn(a.workRules ?? [], date));
    return v
      ? {
          overtimeMultiplierBps: v.set.policy.overtimeMultiplierBps,
          offDayPaidMinutes: v.set.policy.offDayPaidMinutes,
          ...holiday,
          ...overtime,
        }
      : { ...holiday, ...overtime };
  };
  return {
    kind: a.kind,
    period: a.inputs.period,
    payDate: a.payDate,
    holidays: a.inputs.holidays,
    defaultWorkDays: a.inputs.organisation.defaultWorkDays,
    rules,
    runVersion: a.runVersion,
    ruleSetId: a.runVersion?.id ?? "starting values, not yet saved",
    policy: payPolicyFor(a.inputs, {
      overtimeMultiplierBps: rules.policy.overtimeMultiplierBps,
      offDayPaidMinutes: rules.policy.offDayPaidMinutes,
    }),
    policyOn,
    tax: a.tax,
    taxYear: Number(a.payDate.slice(0, 4)),
    pensionApplies: pensionAppliesFor(a.tax.headcount, rules),
    arrearsPayYears: a.arrearsPayYears,
  };
}

type InputWorker = PayrollInputs["workers"][number];

/** A worker's leave corrections (slice 5.7c), as `parseLeaveCorrections` gives them. */
export type WorkerCorrections =
  LeaveCorrections["byWorker"] extends Map<string, infer C> ? C : never;

/** The earnings stage for one worker. */
export function workerEarnings(
  ctx: RunContext,
  worker: InputWorker,
  extra: { corrections?: WorkerCorrections | undefined; rotation?: RotationDays | undefined } = {},
): EarningsResult {
  return computeEarnings(
    {
      period: ctx.period,
      holidays: ctx.holidays,
      defaultWorkDays: ctx.defaultWorkDays,
      worker: {
        ...worker,
        ...extra.corrections,
        ...(extra.rotation ? { rotation: extra.rotation } : {}),
      },
      policyOn: ctx.policyOn,
      preTaxArrearsYear: ctx.rules.rules.adviser?.clawback.preTaxSameTaxYear ? ctx.taxYear : null,
      arrearsPayYears: ctx.arrearsPayYears,
    },
    ctx.policy,
  );
}

/** The tax side of one worker's payslip. */
export interface WorkerTax {
  yearToDate: YearToDate;
  annualRentKobo: Kobo;
  /** The adviser's rules need verified rent proof and none is on file for a declared rent. */
  rentUnverified: boolean;
  rentBeforeProof?: { annualRentKobo: Kobo; months: number };
  reliefs: { nhisAnnualKobo: Kobo; lifeAssuranceAnnualKobo: Kobo };
  nhfNumberOnFile: boolean;
  lastOfYear: boolean;
}

export function workerTax(
  ctx: RunContext,
  worker: Pick<InputWorker, "workerId" | "startDate" | "endDate" | "statutory">,
  slips: readonly YearSlip[],
): WorkerTax {
  const taxWorker = ctx.tax.workers.get(worker.workerId) ?? null;
  // Cumulative year-to-date PAYE (slice 5.9a, tax adviser): the worker's standing payslips of the
  // tax year, the opening balance in force and the verified reliefs (src/lib/payroll/ytd.ts).
  // Slice 3.9: a weekly run counts weeks.
  const toDate = ctx.kind === "weekly" ? weeklyYearToDateFor : yearToDateFor;
  const yearToDate = toDate({
    payDate: ctx.payDate,
    startDate: worker.startDate,
    firstPayMonth: taxWorker?.firstPayMonth ?? null,
    worker: taxWorker,
    slips,
    week: ctx.period.start,
  });
  // Rent relief needs verified proof under the adviser's rules (else the declared rent, as v1).
  const adviser = ctx.rules.rules.adviser;
  const declared = worker.statutory.annualRentKobo;
  let annualRentKobo = declared;
  let rentUnverified = false;
  if (adviser?.reliefs.rentProofRequired) {
    const verified = (taxWorker?.reliefs ?? []).filter((r) => r.kind === "rent");
    annualRentKobo = verified.reduce((n, r) => n + r.annualKobo, 0n);
    rentUnverified = verified.length === 0 && declared > 0n;
  }
  // Slice 5.9a (money review M3): the proof rule applies from the rule set's effective date. For
  // the months of the year so far before it, the declared rent keeps its relief.
  let rentBeforeProof: WorkerTax["rentBeforeProof"];
  if (
    adviser?.reliefs.rentProofRequired &&
    ctx.runVersion &&
    rentUnverified &&
    !yearToDate.weekly
  ) {
    const from = Number(yearToDate.fromMonth.slice(5, 7));
    const effYear = Number(ctx.runVersion.effectiveFrom.slice(0, 4));
    const effMonth = Number(ctx.runVersion.effectiveFrom.slice(5, 7));
    const firstUnder = effYear < ctx.taxYear ? 1 : effYear > ctx.taxYear ? 13 : effMonth;
    // Months fully before the version: those before its first month (a version from mid-month
    // counts that month under the new rules).
    const months = Math.max(
      0,
      Math.min(firstUnder - 1, from + yearToDate.monthsElapsed - 1) - from + 1,
    );
    if (months > 0) rentBeforeProof = { annualRentKobo: declared, months };
  }
  const reliefs = taxWorker?.reliefs ?? [];
  const sum = (kind: string) =>
    sumKobo(reliefs.filter((r) => r.kind === kind).map((r) => r.annualKobo));
  return {
    yearToDate,
    annualRentKobo,
    rentUnverified,
    ...(rentBeforeProof ? { rentBeforeProof } : {}),
    reliefs: { nhisAnnualKobo: sum("nhis"), lifeAssuranceAnnualKobo: sum("life_assurance") },
    nhfNumberOnFile: taxWorker?.hasNhfNumber ?? false,
    // The worker's last payslip of the tax year: a December pay date, or a leaver's final pay.
    lastOfYear:
      ctx.payDate.slice(5, 7) === "12" ||
      (worker.endDate !== null &&
        worker.endDate >= ctx.period.start &&
        worker.endDate <= ctx.period.end),
  };
}

/**
 * Slice LW.1 (the employment lawyer, 4 Dec 2026, answer 3): a leaver's final payslip, the regular
 * run of the period they leave in or a final-pay run, has no one-third cap on set-offs and
 * in-window corrections. A correction or one-off run is never the final payslip.
 */
export function finalPayslipFor(
  ctx: Pick<RunContext, "kind" | "period">,
  worker: { endDate: string | null },
): boolean {
  if (ctx.kind !== "regular" && !offCyclePaysFullPeriod(ctx.kind)) return false;
  return (
    ctx.kind === "final_pay" ||
    (worker.endDate !== null &&
      worker.endDate >= ctx.period.start &&
      worker.endDate <= ctx.period.end)
  );
}

/** The carried overpayment parts now outside the window (src/lib/payroll/overpayment-window.ts). */
export interface CarryWindow {
  expired: readonly CorrectionLot[];
  payDate: string;
  maxMonths: number;
}

/**
 * Slice LW.1 (Labour Act s.5(5), the employment lawyer's answer 4): a carried part of an
 * overpayment is measured again against this run's pay date; one outside the window is written
 * off, never taken. `lotSlips` are the worker's posted carrying payslips in the carry order
 * (`loadCarryLotSlips`, or the estimate's own read); null when nothing is outside the window.
 */
export function carryWindowFor(
  ctx: Pick<RunContext, "rules" | "payDate">,
  broughtKobo: Kobo,
  lotSlips: readonly LotSlip[],
): CarryWindow | null {
  const maxMonths = ctx.rules.rules.adviser?.clawback.maxAgeMonths;
  if (maxMonths === undefined || broughtKobo <= 0n) return null;
  const lots = outstandingCorrectionLots(lotSlips, broughtKobo);
  const w = windowWriteOff(lots, ctx.payDate, maxMonths);
  return w.expired.length > 0 ? { expired: w.expired, payDate: ctx.payDate, maxMonths } : null;
}

/** Gross to net for one worker. Throws `PayrollInputError` for a record HR must fix. */
export function workerCalculation(
  ctx: RunContext,
  a: {
    worker: Pick<
      InputWorker,
      "workerId" | "employmentType" | "startDate" | "endDate" | "statutory"
    >;
    earnings: EarningsResult;
    adjustments: readonly RunAdjustment[];
    carriedKobo: Kobo;
    /** `carryWindowFor`'s answer (null: nothing outside the window). Required: never dropped. */
    carryWindow: CarryWindow | null;
    /** `finalPayslipFor`'s answer. Required: never dropped. */
    finalPayslip: boolean;
    tax: WorkerTax;
    itfApplies: boolean;
    /** Slice 3.2: approved expense claims to repay, added after everything else. */
    expenses?: readonly RunExpense[];
  },
): PayslipResult {
  // Slice 3.9: no rule says what a week of a monthly salary is, so weekly pay is days and hours only.
  if (ctx.kind === "weekly" && a.earnings.lines.some((l) => MONTHLY_PAY.has(l.code))) {
    throw new PayrollInputError(
      "Weekly pay is for people paid by the day or the hour. This person has a monthly salary.",
    );
  }
  const slip = workerPayslip(
    {
      employmentType: a.worker.employmentType as EmploymentType,
      earnings: a.earnings,
      adjustments: [...a.adjustments],
      nhfOptIn: a.worker.statutory.nhfOptIn,
      annualRentKobo: a.tax.annualRentKobo,
      carriedDeductionKobo: a.carriedKobo,
      ...(a.carryWindow ? { carryWindow: a.carryWindow } : {}),
      yearToDate: a.tax.yearToDate,
      nhfNumberOnFile: a.tax.nhfNumberOnFile,
      reliefs: a.tax.reliefs,
      ...(a.tax.rentBeforeProof ? { rentBeforeProof: a.tax.rentBeforeProof } : {}),
    },
    ctx.rules,
    {
      itfApplies: a.itfApplies,
      ruleSetId: ctx.ruleSetId,
      pensionApplies: ctx.pensionApplies,
      lastOfYear: a.tax.lastOfYear,
      finalPayslip: a.finalPayslip,
    },
  );
  return withExpenses(slip, a.expenses ?? []);
}
