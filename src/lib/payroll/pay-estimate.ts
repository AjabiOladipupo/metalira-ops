/**
 * The worker's pay estimate, "Pay so far this cycle" (slice PE.1, owner 4 Dec 2026; docs/LIRA.md
 * "Worker pay estimate" and "What PE.1 built"). Pure and isomorphic.
 *
 * `estimatePay` takes what `public.my_pay_estimate_inputs` returns (the payroll run's own reads for
 * the signed-in worker alone) and works out one worker of a regular run not prepared yet through
 * the run's own per-worker code (`src/lib/payroll/worker-calculation.ts`, shared with
 * `calculateRun`, money review M1): the earnings stage with each day's policy and the company's
 * holiday multipliers, then gross to net with the rule set in force on the pay date, cumulative
 * year-to-date PAYE, the verified reliefs, the rent proof rule, leave arrears in their pay year and
 * what the last payslip carried forward. The model never works out pay.
 *
 * - Counted: approved days and approved overtime only (and whatever else the run would pay from
 *   approved records: leave, public holidays, arrears of earlier cycles, leave corrections, a
 *   rotation's unapproved days off when the contract clause is confirmed).
 * - Days still waiting for approval (pending or disputed) in the cycle are shown apart: their
 *   count and what they would add, worked out by running the engine again as if they were
 *   approved with the minutes they now hold, and taking the difference (gross and take-home).
 *   Earlier cycles' days still waiting are counted too; a run pays them as arrears once approved.
 * - Not in the estimate: the run's adjustments (bonuses, allowances, loan repayments HR adds when
 *   preparing the run) and ITF (an employer levy, never on take-home).
 *
 * Money is `bigint` kobo throughout; it leaves this file only as kobo, formatted at the edge.
 */

import type { WorkRuleVersion } from "@/lib/work-rules";
import { z } from "zod";

import { toKobo, type Kobo } from "@/lib/money";

import type { PayslipResult } from "./contract";
import { PayrollInputError } from "./gross-to-net";
import {
  parseLeaveCorrections,
  parsePayrollInputs,
  parseRotationDays,
  type TimesheetDayInput,
} from "./inputs";
import { parseRuleSet } from "./rule-set";
import type { LotSlip } from "./overpayment-window";
import {
  carryWindowFor,
  finalPayslipFor,
  runContext,
  versionInForce,
  workerCalculation,
  workerEarnings,
  workerTax,
  type RuleVersion,
} from "./worker-calculation";
import { parseTaxContext, type YearSlip } from "./ytd";

const isoDate = z.iso.date();
const koboText = z
  .string()
  .regex(/^\d{1,18}$/, "Expected whole kobo")
  .transform((v): Kobo => toKobo(v));
// A same-year clawback can make chargeable pay negative.
const signedKoboText = z
  .string()
  .regex(/^-?\d{1,18}$/, "Expected whole kobo")
  .transform((v): Kobo => BigInt(v));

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

const periodSchema = z.object({ start: isoDate, end: isoDate, pay_date: isoDate });

const closedSchema = z.object({
  version: z.literal(2),
  worker_id: z.uuid(),
  today: isoDate,
  state: z.enum(["released", "preparing", "not_paid_here", "weekly"]),
  period: periodSchema,
});

const openSchema = z.object({
  version: z.literal(2),
  worker_id: z.uuid(),
  today: isoDate,
  state: z.literal("open"),
  period: periodSchema,
  inputs: z.unknown(),
  rotation: z.unknown(),
  corrections: z.unknown(),
  tax: z.unknown(),
  arrears_pay_years: z.record(isoDate, z.number().int().min(2000).max(2200)),
  pending: z.array(pendingSchema).max(500),
  pending_arrears_days: z.number().int().min(0).max(400),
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
  /** The worker's released payslips of the tax year. */
  year_slips: z
    .array(
      z.object({
        id: z.uuid(),
        pay_date: isoDate,
        gross_kobo: koboText,
        chargeable_kobo: signedKoboText,
        paye_kobo: koboText,
        exempt: z.boolean(),
      }),
    )
    .max(100),
  /** Approved payslips not released yet, as one total (security review L4). */
  unreleased_ytd: z.object({
    count: z.number().int().min(0).max(100),
    gross_kobo: koboText,
    chargeable_kobo: signedKoboText,
    paye_kobo: koboText,
    latest_pay_date: isoDate.nullable(),
    latest_exempt_pay_date: isoDate.nullable(),
  }),
  carried_kobo: koboText,
  /**
   * Money re-review M3: the worker's posted carrying payslips in the carry order, as the run's
   * loadCarryLotSlips reads them, for the 3-month window on a carried overpayment (empty when
   * nothing is carried).
   */
  carry_slips: z
    .array(
      z.object({
        settled_kobo: koboText,
        written_off_kobo: koboText,
        carried_forward_kobo: koboText,
        corrections: z.array(z.object({ overpaid_on: isoDate, kobo: koboText })).max(200),
      }),
    )
    .max(500),
});

/** `public.my_pay_estimate_inputs`'s jsonb (migration 20261206010000). */
export const payEstimateInputsSchema = z.union([closedSchema, openSchema]);

export type PayEstimateRaw = z.input<typeof openSchema>;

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
  /** A released payslip pays this cycle: the card points to it. */
  | { kind: "released"; period: EstimatePeriod }
  /** A final-pay or missed-worker run of the cycle holds the worker: being prepared. */
  | { kind: "preparing"; period: EstimatePeriod }
  /** Slice 12.4: the company pays them outside Metalira this cycle. */
  | { kind: "not_paid_here"; period: EstimatePeriod }
  /** Slice 3.9: paid by the week, so there is no monthly estimate. */
  | { kind: "weekly"; period: EstimatePeriod }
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
        /** Earlier cycles' dates still waiting (posted cycle or not): counted, never priced. */
        arrearsDays: number;
      };
      /** The engine's whole payslip (the parity test compares it with the run's). */
      payslip: PayslipResult;
    };

/**
 * The year's standing payslips as the run's yearPayslips gives them: the released ones as rows,
 * and the approved-not-released ones as one total, spread so `yearToDateFor` counts the same
 * payslips, sums, months and exempt months.
 */
function yearSlipsOf(bundle: z.output<typeof openSchema>): YearSlip[] {
  const slips: YearSlip[] = bundle.year_slips.map((s) => ({
    payslipId: s.id,
    payDate: s.pay_date,
    grossKobo: s.gross_kobo,
    chargeableKobo: s.chargeable_kobo,
    payeKobo: s.paye_kobo,
    exempt: s.exempt,
  }));
  const u = bundle.unreleased_ytd;
  if (u.count > 0 && u.latest_pay_date !== null) {
    for (let i = 0; i < u.count; i += 1) {
      const first = i === 0;
      slips.push({
        payslipId: `approved-not-released-${i}`,
        payDate: u.latest_pay_date,
        grossKobo: first ? u.gross_kobo : 0n,
        chargeableKobo: first ? u.chargeable_kobo : 0n,
        payeKobo: first ? u.paye_kobo : 0n,
        exempt: false,
      });
    }
  }
  if (u.latest_exempt_pay_date !== null) {
    slips.push({
      payslipId: "approved-not-released-exempt",
      payDate: u.latest_exempt_pay_date,
      grossKobo: 0n,
      chargeableKobo: 0n,
      payeKobo: 0n,
      exempt: true,
    });
  }
  return slips;
}

/**
 * The worker's estimate for the cycle on the card. Throws a ZodError when the database's shape
 * is wrong (a programming error), never for the worker's own records: those give a plain kind.
 */
export function estimatePay(raw: unknown, workRules: readonly WorkRuleVersion[] = []): PayEstimate {
  const parsed = payEstimateInputsSchema.parse(raw);
  const period: EstimatePeriod = {
    start: parsed.period.start,
    end: parsed.period.end,
    payDate: parsed.period.pay_date,
  };
  if (parsed.state !== "open") return { kind: parsed.state, period };
  const bundle = parsed;
  const inputs = parsePayrollInputs(bundle.inputs);
  const worker = inputs.workers.find((w) => w.workerId === bundle.worker_id);
  if (!worker) return { kind: "not_available", period };

  // The pay version in force in the cycle: the latest by start date (money review L7).
  const rate = worker.payRates
    .filter(
      (r) =>
        r.effectiveFrom <= period.end && (r.effectiveTo === null || r.effectiveTo >= period.start),
    )
    .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom))
    .at(-1);
  if (!rate) return { kind: "no_pay_rate", period };

  const versions: RuleVersion[] = bundle.rule_sets.map((v) => ({
    id: v.id,
    effectiveFrom: v.effective_from,
    effectiveTo: v.effective_to,
    set: parseRuleSet(v.name, v.rules, v.policy),
  }));
  // As calculateRun: one rule set, the version in force on the pay date (none: the starting one).
  const ctx = runContext({
    // The estimate stands in for the cycle's regular run (a final-pay or missed-worker run of the
    // cycle shows "being prepared" instead).
    kind: "regular",
    inputs,
    payDate: inputs.period.payDate,
    versions,
    holidayRates: bundle.holiday_rates.map((h) => ({
      effectiveFrom: h.effective_from,
      multiplierBps: h.multiplier_bps,
    })),
    workRules,
    runVersion: versionInForce(versions, inputs.period.payDate),
    tax: parseTaxContext(bundle.tax),
    arrearsPayYears: new Map(Object.entries(bundle.arrears_pay_years)),
  });
  const extra = {
    corrections: parseLeaveCorrections(bundle.corrections).byWorker.get(worker.workerId),
    rotation: parseRotationDays(bundle.rotation).get(worker.workerId),
  };
  const tax = workerTax(ctx, worker, yearSlipsOf(bundle));
  // Slice LW.1, as calculateRun: the carried overpayment parts now outside the window are written
  // off, never taken, and a leaver's final payslip has no one-third cap on what is outside it.
  const lotSlips: LotSlip[] = bundle.carry_slips.map((x) => ({
    settledKobo: x.settled_kobo,
    writtenOffKobo: x.written_off_kobo,
    carriedForwardKobo: x.carried_forward_kobo,
    corrections: x.corrections.map((c) => ({ overpaidOn: c.overpaid_on, kobo: c.kobo })),
  }));
  const carryWindow = carryWindowFor(ctx, bundle.carried_kobo, lotSlips);
  const finalPayslip = finalPayslipFor(ctx, worker);
  const slipFor = (w: typeof worker): PayslipResult =>
    workerCalculation(ctx, {
      worker: w,
      earnings: workerEarnings(ctx, w, extra),
      adjustments: [],
      carriedKobo: bundle.carried_kobo,
      carryWindow,
      finalPayslip,
      tax,
      // ITF is the employer's levy: it never changes take-home.
      itfApplies: false,
    });

  let slip: PayslipResult;
  try {
    slip = slipFor(worker);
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
      const withPending = slipFor({
        ...worker,
        lines: [...worker.lines, ...bundle.pending].sort((a, b) =>
          a.workDate === b.workDate
            ? a.id.localeCompare(b.id)
            : a.workDate.localeCompare(b.workDate),
        ),
        openLineCount: 0,
      });
      pendingGross = withPending.grossKobo - slip.grossKobo;
      pendingNet = withPending.netKobo - slip.netKobo;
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
      arrearsDays: bundle.pending_arrears_days,
    },
    payslip: slip,
  };
}
