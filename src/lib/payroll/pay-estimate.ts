/**
 * The worker's pay estimate, "Pay so far this cycle" (slice PE.1, owner 4 Dec 2026; docs/LIRA.md
 * "Worker pay estimate" and "What PE.1 built"). Pure and isomorphic.
 *
 * `estimatePay` takes what `public.my_pay_estimate_inputs` returns (the payroll run's own reads for
 * the signed-in worker alone, in the cycle holding today) and runs the payroll engine on it exactly
 * as `calculateRun` (src/server/payroll/run.ts) does for one worker of a regular run not prepared
 * yet: `computeEarnings` with the rule set's policy of each day and the company's holiday
 * multipliers, then `workerPayslip` (gross to net) with the rule set in force on the pay date,
 * cumulative year-to-date PAYE from the worker's own standing payslips of the tax year, the
 * verified reliefs, the rent proof rule and what the last payslip carried forward. The model never
 * works out pay.
 *
 * - Counted: approved days and approved overtime only (and whatever else the run would pay from
 *   approved records: leave, public holidays, arrears of earlier cycles, leave corrections, a
 *   rotation's unapproved days off when the contract clause is confirmed).
 * - Days still waiting for approval (pending or disputed) are shown apart: their count and what
 *   they would add, worked out by running the engine again as if they were approved with the
 *   minutes they now hold, and taking the difference (gross and take-home).
 * - Not in the estimate: the run's adjustments (bonuses, allowances, loan repayments HR adds when
 *   preparing the run) and ITF (an employer levy, never on take-home).
 *
 * Money is `bigint` kobo throughout; it leaves this file only as kobo, formatted at the edge.
 */

import { z } from "zod";

import { sumKobo, toKobo, type Kobo } from "@/lib/money";

import type { EmploymentType, PayslipResult } from "./contract";
import {
  computeEarnings,
  holidayMultiplierOn,
  POLICY_DEFAULTS,
  type DayPolicy,
  type EarningsResult,
  type HolidayRateVersion,
  type PayPolicy,
} from "./earnings";
import {
  parseLeaveCorrections,
  parsePayrollInputs,
  parseRotationDays,
  type PayrollInputs,
  type TimesheetDayInput,
} from "./inputs";
import { PayrollInputError } from "./gross-to-net";
import { parseRuleSet, NTA_2025_V2, type RuleSet } from "./rule-set";
import { workerPayslip } from "./run";
import { parseTaxContext, yearToDateFor, type YearSlip } from "./ytd";

const isoDate = z.iso.date();
const koboText = z
  .string()
  .regex(/^\d{1,18}$/, "Expected whole kobo")
  .transform((v): Kobo => toKobo(v));

const pendingSchema = z
  .object({
    id: z.uuid(),
    work_date: isoDate,
    worked_minutes: z.number().int().min(0).max(1440),
    ot_minutes: z.number().int().min(0).max(1440),
    has_shift: z.boolean(),
    project_id: z.uuid().nullable(),
  })
  .transform((l): TimesheetDayInput => ({
    id: l.id,
    workDate: l.work_date,
    workedMinutes: l.worked_minutes,
    otMinutes: l.ot_minutes,
    hasShift: l.has_shift,
    projectId: l.project_id,
  }));

/** `public.my_pay_estimate_inputs`'s jsonb (migration 20261206010000). */
export const payEstimateInputsSchema = z.object({
  version: z.literal(1),
  worker_id: z.uuid(),
  today: isoDate,
  paid_status: z.enum(["approved", "released"]).nullable(),
  inputs: z.unknown(),
  rotation: z.unknown(),
  corrections: z.unknown(),
  tax: z.unknown(),
  pension_applies: z.boolean(),
  pending: z.array(pendingSchema).max(500),
  rule_sets: z
    .array(
      z.object({
        id: z.uuid(),
        name: z.string(),
        effective_from: isoDate,
        effective_to: isoDate.nullable(),
        rules: z.unknown(),
        policy: z.unknown(),
      }),
    )
    .max(200),
  holiday_rates: z
    .array(
      z.object({
        id: z.uuid(),
        effective_from: isoDate,
        multiplier_bps: z.number().int().min(0),
      }),
    )
    .max(200),
  year_slips: z
    .array(
      z.object({
        id: z.uuid(),
        pay_date: isoDate,
        rule_set_id: z.uuid().nullable(),
        employment_type: z.string(),
        gross_kobo: koboText,
        paye_kobo: koboText,
        pension_employee_kobo: koboText,
        nhf_kobo: koboText,
        // A same-year clawback can make it negative.
        taxable_kobo: z
          .string()
          .regex(/^-?\d{1,18}$/)
          .transform((v): Kobo => BigInt(v)),
      }),
    )
    .max(100),
  carried_kobo: koboText,
});

export type PayEstimateRaw = z.input<typeof payEstimateInputsSchema>;

export interface EstimatePeriod {
  start: string;
  end: string;
  payDate: string;
}

/** One earning line as the card shows it. */
export interface EstimateLine {
  code: string;
  label: string;
  amountKobo: Kobo;
}

export type PayEstimate =
  /** A standing payslip already pays this cycle: the card points to it. */
  | { kind: "paid"; period: EstimatePeriod; released: boolean }
  /** No pay version in force in the cycle: not on payroll yet. */
  | { kind: "no_pay_rate"; period: EstimatePeriod }
  /** The engine refused the worker (a record HR must fix); a plain message. */
  | { kind: "not_available"; period: EstimatePeriod }
  | {
      kind: "estimate";
      period: EstimatePeriod;
      payType: "monthly" | "daily" | "hourly";
      /** Dates in the cycle with an approved day worked (minutes above 0). */
      approvedDays: number;
      /** Approved overtime minutes in the cycle. */
      overtimeMinutes: number;
      grossKobo: Kobo;
      payeKobo: Kobo;
      pensionKobo: Kobo;
      nhfKobo: Kobo;
      /** Other deductions the payslip would take (leave arrears, the carried deduction). */
      otherDeductionsKobo: Kobo;
      netKobo: Kobo;
      earned: EstimateLine[];
      pending: {
        /** Dates in the cycle with a day still waiting for approval. */
        days: number;
        /** What they would add, gross and take-home (never below 0). */
        grossKobo: Kobo;
        netKobo: Kobo;
      };
    };

interface Version {
  id: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  set: RuleSet;
}

const inForce = (versions: readonly Version[], date: string) =>
  versions.find(
    (v) => v.effectiveFrom <= date && (v.effectiveTo === null || v.effectiveTo >= date),
  ) ?? null;

/** The engine's figures for one set of timesheet days (approved, or approved plus pending). */
function runEngine(args: {
  inputs: PayrollInputs;
  worker: PayrollInputs["workers"][number];
  extra: Record<string, unknown>;
  policy: PayPolicy;
  policyOn: (date: string) => DayPolicy;
  preTaxYear: number | null;
  slip: (earnings: EarningsResult) => PayslipResult;
}): { earnings: EarningsResult; slip: PayslipResult } {
  const earnings = computeEarnings(
    {
      period: args.inputs.period,
      holidays: args.inputs.holidays,
      defaultWorkDays: args.inputs.organisation.defaultWorkDays,
      worker: { ...args.worker, ...args.extra },
      policyOn: args.policyOn,
      preTaxArrearsYear: args.preTaxYear,
    },
    args.policy,
  );
  return { earnings, slip: args.slip(earnings) };
}

/**
 * The worker's estimate for the cycle holding today. Throws a ZodError when the database's shape
 * is wrong (a programming error), never for the worker's own records: those give a plain kind.
 */
export function estimatePay(raw: unknown): PayEstimate {
  const bundle = payEstimateInputsSchema.parse(raw);
  const inputs = parsePayrollInputs(bundle.inputs);
  const period: EstimatePeriod = { ...inputs.period };
  if (bundle.paid_status !== null) {
    return { kind: "paid", period, released: bundle.paid_status === "released" };
  }
  const worker = inputs.workers.find((w) => w.workerId === bundle.worker_id);
  if (!worker) return { kind: "not_available", period };

  // The pay version in force in the cycle (the latest one there).
  const rates = worker.payRates.filter(
    (r) =>
      r.effectiveFrom <= period.end && (r.effectiveTo === null || r.effectiveTo >= period.start),
  );
  const rate = rates.at(-1);
  if (!rate) return { kind: "no_pay_rate", period };

  const versions: Version[] = bundle.rule_sets.map((v) => ({
    id: v.id,
    effectiveFrom: v.effective_from,
    effectiveTo: v.effective_to,
    set: parseRuleSet(v.name, v.rules, v.policy),
  }));
  const holidayRates: HolidayRateVersion[] = bundle.holiday_rates.map((h) => ({
    effectiveFrom: h.effective_from,
    multiplierBps: h.multiplier_bps,
  }));
  // As calculateRun: one rule set, the version in force on the pay date (none: the starting one).
  const runVersion = inForce(versions, period.payDate);
  const rules = runVersion?.set ?? NTA_2025_V2;
  const ruleSetId = runVersion?.id ?? "starting values, not yet saved";
  const policyOn = (date: string): DayPolicy => {
    const v = inForce(versions, date);
    const holiday =
      holidayRates.length > 0
        ? { holidayMultiplierBps: holidayMultiplierOn(holidayRates, date) }
        : {};
    return v
      ? {
          overtimeMultiplierBps: v.set.policy.overtimeMultiplierBps,
          offDayPaidMinutes: v.set.policy.offDayPaidMinutes,
          ...holiday,
        }
      : holiday;
  };
  const policy: PayPolicy = {
    standardShiftMinutes: inputs.organisation.standardShiftMinutes,
    hourlyRateDivisorDays: inputs.organisation.hourlyRateDivisorDays,
    workDaysPerWeek: inputs.organisation.workDaysPerWeek,
    overtimeMultiplierBps:
      rules.policy.overtimeMultiplierBps ?? POLICY_DEFAULTS.overtimeMultiplierBps,
    offDayPaidMinutes: rules.policy.offDayPaidMinutes ?? POLICY_DEFAULTS.offDayPaidMinutes,
  };

  const adviser = rules.rules.adviser;
  const taxYear = Number(period.payDate.slice(0, 4));
  const tax = parseTaxContext(bundle.tax);
  const taxWorker = tax.workers.get(worker.workerId) ?? null;
  const exemptSets = new Set(
    versions.filter((v) => v.set.rules.dailyWorkersExempt).map((v) => v.id),
  );
  const slips: YearSlip[] = bundle.year_slips.map((s) => ({
    payslipId: s.id,
    payDate: s.pay_date,
    grossKobo: s.gross_kobo,
    chargeableKobo: s.taxable_kobo - s.pension_employee_kobo - s.nhf_kobo,
    payeKobo: s.paye_kobo,
    exempt:
      s.employment_type === "daily" && s.rule_set_id !== null && exemptSets.has(s.rule_set_id),
  }));
  const yearToDate = yearToDateFor({
    payDate: period.payDate,
    startDate: worker.startDate,
    firstPayMonth: taxWorker?.firstPayMonth ?? null,
    worker: taxWorker,
    slips,
  });
  // Rent relief: verified proof under the adviser's rules, else the declared rent (as the run).
  const declared = worker.statutory.annualRentKobo;
  const verifiedRent = (taxWorker?.reliefs ?? []).filter((r) => r.kind === "rent");
  const rent = adviser?.reliefs.rentProofRequired
    ? sumKobo(verifiedRent.map((r) => r.annualKobo))
    : declared;
  const rentUnverified =
    !!adviser?.reliefs.rentProofRequired && verifiedRent.length === 0 && declared > 0n;
  let rentBeforeProof: { annualRentKobo: Kobo; months: number } | undefined;
  if (rentUnverified && runVersion) {
    const from = Number(yearToDate.fromMonth.slice(5, 7));
    const effYear = Number(runVersion.effectiveFrom.slice(0, 4));
    const effMonth = Number(runVersion.effectiveFrom.slice(5, 7));
    const firstUnder = effYear < taxYear ? 1 : effYear > taxYear ? 13 : effMonth;
    const months = Math.max(
      0,
      Math.min(firstUnder - 1, from + yearToDate.monthsElapsed - 1) - from + 1,
    );
    if (months > 0) rentBeforeProof = { annualRentKobo: declared, months };
  }
  const reliefsOf = (kind: string) =>
    sumKobo((taxWorker?.reliefs ?? []).filter((r) => r.kind === kind).map((r) => r.annualKobo));
  const lastOfYear =
    period.payDate.slice(5, 7) === "12" ||
    (worker.endDate !== null && worker.endDate >= period.start && worker.endDate <= period.end);

  const corrections = parseLeaveCorrections(bundle.corrections).byWorker.get(worker.workerId);
  const rotation = parseRotationDays(bundle.rotation).get(worker.workerId);
  const extra = {
    ...(corrections ?? {}),
    ...(rotation ? { rotation } : {}),
  };
  const slipFor = (earnings: EarningsResult): PayslipResult =>
    workerPayslip(
      {
        employmentType: worker.employmentType as EmploymentType,
        earnings,
        adjustments: [],
        nhfOptIn: worker.statutory.nhfOptIn,
        annualRentKobo: rent,
        carriedDeductionKobo: bundle.carried_kobo,
        yearToDate,
        nhfNumberOnFile: taxWorker?.hasNhfNumber ?? false,
        reliefs: {
          nhisAnnualKobo: reliefsOf("nhis"),
          lifeAssuranceAnnualKobo: reliefsOf("life_assurance"),
        },
        ...(rentBeforeProof ? { rentBeforeProof } : {}),
      },
      rules,
      {
        // ITF is the employer's levy: it never changes take-home.
        itfApplies: false,
        ruleSetId,
        pensionApplies: bundle.pension_applies,
        lastOfYear,
      },
    );
  const engine = (w: typeof worker) =>
    runEngine({
      inputs,
      worker: w,
      extra,
      policy,
      policyOn,
      preTaxYear: adviser?.clawback.preTaxSameTaxYear ? taxYear : null,
      slip: slipFor,
    });

  let approved: ReturnType<typeof engine>;
  try {
    approved = engine(worker);
  } catch (e) {
    if (e instanceof PayrollInputError) return { kind: "not_available", period };
    throw e;
  }

  // The days still waiting, as if approved with the minutes they now hold.
  const pendingDates = new Set(bundle.pending.map((l) => l.workDate));
  let pendingGross = 0n;
  let pendingNet = 0n;
  if (bundle.pending.length > 0) {
    try {
      const withPending = engine({
        ...worker,
        lines: [...worker.lines, ...bundle.pending].sort((a, b) =>
          a.workDate === b.workDate
            ? a.id.localeCompare(b.id)
            : a.workDate.localeCompare(b.workDate),
        ),
        openLineCount: 0,
      });
      pendingGross = withPending.slip.grossKobo - approved.slip.grossKobo;
      pendingNet = withPending.slip.netKobo - approved.slip.netKobo;
    } catch (e) {
      if (!(e instanceof PayrollInputError)) throw e;
    }
  }

  const inCycle = (d: string) => d >= period.start && d <= period.end;
  const workedDates = new Set(
    worker.lines.filter((l) => inCycle(l.workDate) && l.workedMinutes > 0).map((l) => l.workDate),
  );
  const overtimeMinutes = worker.lines
    .filter((l) => inCycle(l.workDate))
    .reduce((n, l) => n + l.otMinutes, 0);
  const slip = approved.slip;
  return {
    kind: "estimate",
    period,
    payType: rate.payType,
    approvedDays: workedDates.size,
    overtimeMinutes,
    grossKobo: slip.grossKobo,
    payeKobo: slip.payeKobo,
    pensionKobo: slip.pensionEmployeeKobo,
    nhfKobo: slip.nhfKobo,
    otherDeductionsKobo: slip.otherDeductionsKobo,
    netKobo: slip.netKobo,
    earned: slip.lines
      .filter((l) => l.kind === "earning")
      .map((l) => ({ code: l.code, label: l.label, amountKobo: l.amountKobo })),
    pending: {
      days: pendingDates.size,
      grossKobo: pendingGross > 0n ? pendingGross : 0n,
      netKobo: pendingNet > 0n ? pendingNet : 0n,
    },
  };
}
