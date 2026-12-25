import "server-only";

import { changesPay, overtimePolicyOf } from "@/lib/work-rules";
import { workRuleVersions } from "@/server/payroll/work-rules";
import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import { z } from "zod";

import { expenseSpentFor } from "@/lib/expenses";
import { toKobo } from "@/lib/money";
import type { PayslipResult } from "@/lib/payroll/contract";
import type { EarningsResult, HolidayRateVersion } from "@/lib/payroll/earnings";
import {
  parseLeaveCorrections,
  parseRotationDays,
  officeFields,
  parsePayrollInputs,
  type LeaveByHand,
  type LeaveCorrections,
  type PayrollInputs,
  type RotationDays,
  type LeaveAnswerEffect,
} from "@/lib/payroll/inputs";
import type { YearToDate } from "@/lib/payroll/contract";
import { parseTaxContext, type TaxContext, type YearSlip } from "@/lib/payroll/ytd";
import { adjustmentsOnlyEarnings, correctionEarnings, offCycleItf } from "@/lib/payroll/off-cycle";
import {
  NTA_2025_V2,
  parseRuleSet,
  ruleSetPolicyJson,
  ruleSetRulesJson,
  type RuleSet,
} from "@/lib/payroll/rule-set";
import {
  isOffCycleReason,
  offCyclePaysFullPeriod,
  type OffCycleReason,
} from "@/lib/payroll/run-format";
import {
  koboDetail,
  canonicalJson,
  carrySettledLater,
  carryBlockDetail,
  carrySettledLaterAnomalies,
  itfAppliesTo,
  itfLiable,
  offCycleCarriedKobo,
  refundUncollectedAnomalies,
  refundUncollectedKobo,
  previousPeriodAnomalies,
  recurringAnomalies,
  workerHistory,
  PayrollInputError,
  resultsPayload,
  runAnomalies,
  runTotals,
  workerAnomalies,
  type OpenDaysAtSite,
  type PostedSlip,
  type PreviousPeriodRun,
  type RecurringSeries,
  type ResultsPayload,
  type RunAdjustment,
  type RunAnomaly,
  type RunTotals,
  type WorkerResult,
  type RunExpense,
} from "@/lib/payroll/run";
import {
  carryWindowFor,
  finalPayslipFor,
  runContext,
  versionInForce,
  workerCalculation,
  workerEarnings,
  workerTax,
} from "@/lib/payroll/worker-calculation";
import {
  WHAT_IF_FROM,
  applyWorkedMinutes,
  applyOfficeRota,
  whatIfHolidayRates,
  type PayWhatIf,
} from "@/lib/payroll/what-if";
import {
  isBack,
  leftOutNeedsWarning,
  type BroughtBackPerson,
  type LeftOutPerson,
} from "@/lib/payroll/left-out";
import { createAdminSupabase } from "@/server/supabase/admin";
import {
  byCreatedAt,
  idParts,
  peopleAndRuns,
  readAllById,
  readParts,
} from "@/server/supabase/read-all";
import { DETAILS_ONLY, nothingDue, type NothingDuePerson } from "@/lib/payroll/nothing-due";
import type { Database, Json } from "@/types/db";

import { checkBankDetails, type BankCheckResult } from "./bank-checks";
import { loadCarryLotSlips } from "./overpayment-carry";
import { loadNothingDue, loadPaidAfterLeaving } from "./nothing-due";
import { loadBroughtBack, loadLeftOut } from "./pay-exclusions";

/**
 * The payroll run's calculation (slice 5.2, docs/PHASE_5.md 5.2 "Server"). The server runs the
 * engine; the client never sends an amount.
 *
 * `calculateRun` gathers the inputs with the signed-in user's own client (payroll_inputs and the
 * run's reads check the role in the database), runs the earnings stage (5.1) and gross to net
 * (5.0) per worker with the one rule set the run snapshotted (decision 15) and the pay-policy
 * figures of the version in force on each day worked (arrears days included), works out the
 * anomalies, and hashes the canonical inputs (decision 7). It writes nothing, so it is also the
 * preview of "Recalculate" and of an adjustment.
 *
 * `saveCalculation` hands the results to `save_payroll_results` with the secret key (server
 * only), naming the signed-in user as the actor; the database checks every invariant again and
 * replaces the draft's payslips in one transaction.
 *
 * Off-cycle runs (slice 5.7b) use the same path: the run's chosen workers only; a final-pay or
 * missed-worker run pays their full period, a correction or one-off run only its adjustments; no
 * recurring-instalment or net-change checks; ITF follows the period's regular run. A regular run
 * leaves out workers a final-pay or missed-worker run of its period pays, so nobody is paid twice
 * (the database refuses a source paid twice either way, MLPRC).
 *
 * Nothing here logs pay, names or bank details; errors carry database codes only.
 */

type Client = SupabaseClient<Database>;

export interface RunTarget {
  /** Null for a run not created yet (the preview of "Prepare the run"). */
  runId: string | null;
  periodStart: string;
  payDate: string;
  /** The run's snapshotted rule set; null before the run exists (the one on the pay date). */
  ruleSetId: string | null;
  /**
   * An off-cycle run not created yet (the preview of "New off-cycle run"). For a saved run the
   * kind, reason and workers are read from the database instead.
   */
  offCycle?: OffCycleScope | null;
}

/** What an off-cycle run pays (slice 5.7b). */
export interface OffCycleScope {
  reason: OffCycleReason;
  workerIds: readonly string[];
}

export interface CalculateOptions {
  /** Only these workers (an adjustment's preview). */
  workerIds?: readonly string[];
  /** Adjustments not saved yet (an adjustment's preview). */
  extraAdjustments?: readonly RunAdjustment[];
  /** Leave out adjustments (a removal's preview). */
  withoutAdjustmentIds?: readonly string[];
  /** Use this ITF choice instead of working it out (a single worker's preview). */
  itfApplies?: boolean;
  /**
   * Slice L2.14: last working days not recorded yet, by worker (the offboarding card's final-pay
   * estimate). Each named worker is worked out as if their employment ended that day; nothing is
   * saved. Never set for a run that is saved.
   */
  endDates?: ReadonlyMap<string, string>;
  /**
   * Slice 11.12: work the period out as if a rule had applied (a proposed rule set, holiday
   * multiplier or worked minutes), in memory only. Never set for a run that is saved: the bank
   * checks (which read the secret key) are skipped and the inputs hash is not meant to be kept.
   */
  whatIf?: PayWhatIf;
  /**
   * Slice 12.10: one person's leave days with no shift as an answer not saved yet would have them
   * (its preview). Never set for a run that is saved.
   */
  leaveAnswer?: { workerId: string; requestId: string; effect: LeaveAnswerEffect };
}

export interface RunCalculation {
  period: { start: string; end: string; payDate: string };
  ruleSet: { id: string | null; name: string };
  workers: WorkerResult[];
  /** Workers the engine refused (a blocking anomaly each). */
  failed: string[];
  anomalies: RunAnomaly[];
  totals: RunTotals;
  itfApplies: boolean;
  inputsSha256: string;
  payload: ResultsPayload;
  /** Slice 12.4: people this run leaves out because the company pays them outside Metalira. */
  leftOut: LeftOutPerson[];
  /** Slice 12.4: paid outside Metalira before, and paid by this run. */
  broughtBack: BroughtBackPerson[];
  /** Slice PS.2: people who left before the cycle and are owed nothing, so not on this run. */
  nothingDue: NothingDuePerson[];
}

interface Version {
  id: string;
  name: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  set: RuleSet;
  rules: Json;
  policy: Json;
}

/** What a what-if uses in place of the bank checks: nothing read, nothing to report. */
const NO_BANK_CHECK: BankCheckResult = {
  byWorker: new Map(),
  shared: [],
  sharedCheck: true,
  fingerprint: {},
};

const inForce = (versions: readonly Version[], date: string) => versionInForce(versions, date);

async function ruleSetVersions(supabase: Client, organisationId: string): Promise<Version[]> {
  const { data, error } = await supabase
    .from("tax_rule_sets")
    .select("id, name, effective_from, effective_to, rules, policy")
    .eq("organisation_id", organisationId)
    .order("effective_from");
  if (error) throw new Error(`Could not read the payroll rules (${error.code})`);
  return (data ?? []).map((r) => ({
    id: r.id,
    name: r.name,
    effectiveFrom: r.effective_from,
    effectiveTo: r.effective_to,
    set: parseRuleSet(r.name, r.rules, r.policy),
    rules: r.rules,
    policy: r.policy,
  }));
}

/**
 * Slice 5.9c: the company's dated holiday pay multipliers (`payroll_holiday_pay_rates`,
 * insert-only, oldest first). None means 1.0x on every day.
 */
export async function holidayRateVersions(
  supabase: Client,
  organisationId: string,
): Promise<(HolidayRateVersion & { id: string })[]> {
  const { data, error } = await supabase
    .from("payroll_holiday_pay_rates")
    .select("id, effective_from, multiplier_bps")
    .eq("organisation_id", organisationId)
    .order("effective_from");
  if (error) throw new Error(`Could not read the holiday pay rates (${error.code})`);
  return (data ?? []).map((r) => ({
    id: r.id,
    effectiveFrom: r.effective_from,
    multiplierBps: r.multiplier_bps,
  }));
}

async function runAdjustments(
  supabase: Client,
  organisationId: string,
  runId: string,
): Promise<RunAdjustment[]> {
  const { data, error } = await readAllById(() =>
    supabase
      .from("payroll_adjustments")
      .select(
        "id, worker_id, kind, label, amount_kobo::text, pensionable, taxable, instalment_number, instalment_count, created_at, corrects_payslip_id, regular, set_off_agreement_id",
      )
      .eq("organisation_id", organisationId)
      .eq("run_id", runId),
  );
  if (error) throw new Error(`Could not read the run's adjustments (${error.code})`);
  return byCreatedAt(data).map((a) => ({
    correctsPayslipId: a.corrects_payslip_id,
    ...(a.set_off_agreement_id !== null ? { setOff: true } : {}),
    id: a.id,
    workerId: a.worker_id,
    kind: a.kind === "deduction" ? "deduction" : "earning",
    label: a.label,
    amountKobo: toKobo(a.amount_kobo),
    pensionable: a.pensionable,
    taxable: a.taxable,
    instalmentNumber: a.instalment_number,
    instalmentCount: a.instalment_count,
    // Slice 5.10 (L4): present only when set, so other runs keep their inputs hash.
    ...(a.regular ? { regular: true } : {}),
  }));
}

interface History {
  previous: PreviousPeriodRun | null;
  previousRunId: string | null;
  latestPosted: Map<string, PostedSlip>;
  /** Workers with any posted payslip (a one-off run's included), for "first pay". */
  paidAny: Set<string>;
  /** Recurring series of the period before (to flag instalments not carried). */
  previousSeries: RecurringSeries[];
}

const POSTED = new Set(["approved", "released"]);

/**
 * What workers bring from earlier runs (money review M3): the regular run of the period just
 * before (its payslips when posted; a blocking anomaly when it isn't), and each worker's own
 * latest posted payslip for the carried deduction when they had none in the period before.
 */
async function runHistory(
  supabase: Client,
  organisationId: string,
  periodStart: string,
  workerIds: readonly string[],
  runId: string | null,
): Promise<History> {
  const history: History = {
    previous: null,
    previousRunId: null,
    latestPosted: new Map(),
    paidAny: new Set(),
    previousSeries: [],
  };
  const { data: runs, error } = await supabase
    .from("payroll_runs")
    .select(
      "id, kind, status, period_start, period_end, off_cycle_reason, created_at, discarded_at",
    )
    .eq("organisation_id", organisationId)
    .lte("period_start", periodStart)
    .order("period_start", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(400);
  if (error) throw new Error(`Could not read earlier runs (${error.code})`);
  // Posted runs of this period count too (slice 5.7b money review L1 and L2: a carried deduction
  // or a first pay from a same-period run), but never the run being worked out.
  const all = (runs ?? []).filter((r) => r.id !== runId);
  // The latest regular run of an earlier period, whatever its exact end (money review L-new-3).
  // The latest regular run of an earlier period. A reversed run (slice 5.7a) gives way to its
  // period's new run; with none, the reversed run stands for the period and is not posted.
  // Slice PR.1: a discarded draft never stands for its period.
  const regular = all.filter(
    (r) => r.kind === "regular" && r.period_start < periodStart && r.discarded_at === null,
  );
  const top = regular[0]?.period_start;
  const atTop = regular.filter((r) => r.period_start === top);
  const prev = atTop.find((r) => r.status !== "reversed") ?? atTop[0];
  // A reversal run's copies never count as a worker's posted pay.
  const posted = all.filter((r) => POSTED.has(r.status) && r.kind !== "reversal");
  const postedIds = new Set(posted.map((r) => r.id));
  // The carried deduction comes from runs that pay a worker's period (regular, final pay, missed
  // worker): a correction or one-off run never takes or settles one (slice 5.7b).
  const carrying = posted.filter(
    (r) =>
      r.kind === "regular" ||
      r.off_cycle_reason === "weekly" || // slice 3.9
      (r.kind === "off_cycle" &&
        isOffCycleReason(r.off_cycle_reason) &&
        offCyclePaysFullPeriod(r.off_cycle_reason)),
  );
  const order = new Map(carrying.map((r, i) => [r.id, i] as const));
  const prevSlips = new Map<string, PostedSlip>();
  const ranks = new Map<string, number>();

  const ids = [...new Set([...posted.map((r) => r.id), ...(prev ? [prev.id] : [])])];
  if (ids.length > 0 && workerIds.length > 0) {
    // Every one of them: 200 people over 6 months are more than one page (slice PS.1).
    const slips = await readParts(peopleAndRuns(workerIds, ids), async ({ people, runs }) => {
      const { data, error: slipError } = await readAllById(
        () =>
          supabase
            .from("payslips")
            .select(
              "id, run_id, worker_id, net_kobo::text, expenses_kobo::text, carried_forward_kobo::text",
            )
            .eq("organisation_id", organisationId)
            .in("run_id", runs)
            .in("worker_id", people),
        { maxRows: 200_000 },
      );
      if (slipError) throw new Error(`Could not read earlier payslips (${slipError.code})`);
      return data;
    });
    for (const s of slips) {
      const slip = {
        // Slice 3.2: pay without expenses repaid, so one claim never reads as a pay change.
        netKobo: toKobo(s.net_kobo) - toKobo(s.expenses_kobo),
        carriedForwardKobo: toKobo(s.carried_forward_kobo),
      };
      if (prev && s.run_id === prev.id) prevSlips.set(s.worker_id, slip);
      if (postedIds.has(s.run_id)) history.paidAny.add(s.worker_id);
      const rank = order.get(s.run_id);
      if (rank === undefined) continue;
      if (rank < (ranks.get(s.worker_id) ?? Infinity)) {
        ranks.set(s.worker_id, rank);
        history.latestPosted.set(s.worker_id, slip);
      }
    }
  }

  if (prev) {
    history.previousRunId = prev.id;
    history.previous = {
      periodStart: prev.period_start,
      posted: POSTED.has(prev.status),
      slips: prevSlips,
    };
    const previousRunId = prev.id;
    const { data: series, error: seriesError } = await readAllById(() =>
      supabase
        .from("payroll_adjustments")
        .select("id, series_id, worker_id, instalment_number, instalment_count")
        .eq("organisation_id", organisationId)
        .eq("run_id", previousRunId),
    );
    if (seriesError) throw new Error(`Could not read earlier adjustments (${seriesError.code})`);
    history.previousSeries = series.map((x) => ({
      seriesId: x.series_id,
      workerId: x.worker_id,
      instalmentNumber: x.instalment_number,
      instalmentCount: x.instalment_count,
    }));
  }
  return history;
}

/** Series this run already carries (to compare with the period before's). */
async function carriedSeries(
  supabase: Client,
  organisationId: string,
  runId: string | null,
): Promise<Set<string>> {
  if (!runId) return new Set();
  const { data, error } = await readAllById(() =>
    supabase
      .from("payroll_adjustments")
      .select("id, series_id")
      .eq("organisation_id", organisationId)
      .eq("run_id", runId),
  );
  if (error) throw new Error(`Could not read the run's adjustments (${error.code})`);
  return new Set(data.map((x) => x.series_id));
}

/** Pending and disputed timesheet days in the period, by site ("5 timesheets still block"). */
async function openDaysBySite(
  supabase: Client,
  organisationId: string,
  period: { start: string; end: string },
  workerIds: readonly string[] | null = null,
  /** Slice 12.4: people not paid here, whose open days this run never waits for. */
  notPaidHere: ReadonlySet<string> = new Set(),
): Promise<OpenDaysAtSite[]> {
  if (workerIds !== null && workerIds.length === 0) return [];
  const parts = workerIds === null ? [null] : idParts(workerIds);
  const data = await readParts(parts, async (people) => {
    const read = await readAllById(
      () => {
        const query = supabase
          .from("timesheet_lines")
          .select("id, site_id, exceptions, worker_id")
          .eq("organisation_id", organisationId)
          .gte("work_date", period.start)
          .lte("work_date", period.end)
          .in("status", ["pending", "disputed"]);
        return people === null ? query : query.in("worker_id", people);
      },
      { maxRows: 200_000 },
    );
    if (read.error) throw new Error(`Could not read open timesheet days (${read.error.code})`);
    return read.data;
  });
  const bySite = new Map<string, { days: number; reasons: Set<string> }>();
  for (const l of data) {
    if (l.worker_id !== null && notPaidHere.has(l.worker_id)) continue;
    const key = l.site_id ?? "";
    const entry = bySite.get(key) ?? { days: 0, reasons: new Set<string>() };
    entry.days += 1;
    for (const e of l.exceptions ?? []) entry.reasons.add(e);
    bySite.set(key, entry);
  }
  return [...bySite.entries()].map(([siteId, e]) => ({
    siteId: siteId === "" ? null : siteId,
    days: e.days,
    reasons: [...e.reasons],
  }));
}

/** Slice 5.7c: the run's leave corrections (`payroll_leave_corrections`), as the signed-in user. */
async function loadLeaveCorrections(
  supabase: Client,
  organisationId: string,
  periodStart: string,
  workerIds: readonly string[] | null,
  runId: string | null,
): Promise<{ raw: unknown; parsed: LeaveCorrections }> {
  const { data, error } = await supabase.rpc("payroll_leave_corrections", {
    p_organisation_id: organisationId,
    p_period_start: periodStart,
    ...(workerIds ? { p_worker_ids: [...workerIds] } : {}),
    ...(runId ? { p_run_id: runId } : {}),
  });
  // The code only: the message can name the period or the company.
  if (error) throw new Error(`Could not read leave corrections (${error.code})`);
  return { raw: data, parsed: parseLeaveCorrections(data) };
}

/** Slice 3.2: the claims a run repays (`payroll_expense_claims`), as the signed-in user. */
async function loadExpenseClaimsForRun(
  supabase: Client,
  organisationId: string,
  workerIds: readonly string[],
  runId: string | null,
): Promise<{ raw: Json[]; byWorker: Map<string, RunExpense[]> }> {
  const raw: Json[] = [];
  const byWorker = new Map<string, RunExpense[]>();
  const row = z.object({
    worker_id: z.uuid(),
    claim_id: z.uuid(),
    amount_kobo: z.string(),
    spent_on: z.string(),
    spent_for: z.string(),
  });
  for (let from = 0; from < workerIds.length; from += 2000) {
    const { data, error } = await supabase.rpc("payroll_expense_claims", {
      p_organisation_id: organisationId,
      p_worker_ids: workerIds.slice(from, from + 2000),
      ...(runId ? { p_run_id: runId } : {}),
    });
    if (error) throw new Error(`Could not read the expense claims (${error.code})`);
    for (const c of z.array(row).parse(data)) {
      raw.push(c);
      const list = byWorker.get(c.worker_id) ?? [];
      list.push({
        claimId: c.claim_id,
        amountKobo: toKobo(c.amount_kobo),
        spentOn: c.spent_on,
        what: expenseSpentFor(c.spent_for),
      });
      byWorker.set(c.worker_id, list);
    }
  }
  return { raw, byWorker };
}

/** Slice L2.19: the run's rotation days (`payroll_rotation_days`), as the signed-in user. */
async function loadRotationDays(
  supabase: Client,
  organisationId: string,
  periodStart: string,
  workerIds: readonly string[],
  runId: string | null,
): Promise<{ raw: unknown; byWorker: Map<string, RotationDays> }> {
  // Review L-d: in batches under the function's 2,000-worker cap, so a big company's run never
  // fails here. The function answers only for workers with a rotation in the cycle (or a day a
  // posted run deducted), so the batches merge into one small object for the hash.
  const ids = [...workerIds];
  let merged: { workers: unknown[] } & Record<string, unknown> = { workers: [] };
  for (let i = 0; i === 0 || i < ids.length; i += ROTATION_BATCH) {
    const { data, error } = await supabase.rpc("payroll_rotation_days", {
      p_organisation_id: organisationId,
      p_period_start: periodStart,
      p_worker_ids: ids.slice(i, i + ROTATION_BATCH),
      // A day another standing payslip deducted is left out; this run's own draft never hides it.
      ...(runId ? { p_run_id: runId } : {}),
    });
    // The code only: the message can name the period or the company.
    if (error) throw new Error(`Could not read rotation days (${error.code})`);
    const part = (data ?? {}) as { workers?: unknown } & Record<string, unknown>;
    const workers = Array.isArray(part.workers) ? part.workers : [];
    merged = { ...part, workers: [...merged.workers, ...workers] };
  }
  return { raw: merged, byWorker: parseRotationDays(merged) };
}

/** The most worker ids one `payroll_rotation_days` call takes (its own cap is 2,000). */
const ROTATION_BATCH = 2000;

/** A saved run's kind and, for an off-cycle run, its reason and workers (slice 5.7b). */
async function runScope(
  supabase: Client,
  organisationId: string,
  target: RunTarget,
): Promise<OffCycleScope | null> {
  if (!target.runId) return target.offCycle ?? null;
  const { data: run, error } = await supabase
    .from("payroll_runs")
    .select("kind, off_cycle_reason")
    .eq("organisation_id", organisationId)
    .eq("id", target.runId)
    .maybeSingle();
  if (error) throw new Error(`Could not read the run (${error.code})`);
  if (!run) throw new Error("The run wasn't found");
  if (run.kind !== "off_cycle") return null;
  if (!isOffCycleReason(run.off_cycle_reason)) throw new Error("The off-cycle run has no reason");
  const { data: rows, error: workerError } = await supabase
    .from("payroll_run_workers")
    .select("worker_id")
    .eq("organisation_id", organisationId)
    .eq("run_id", target.runId)
    .order("worker_id")
    .limit(500);
  if (workerError) throw new Error(`Could not read the run's workers (${workerError.code})`);
  return { reason: run.off_cycle_reason, workerIds: (rows ?? []).map((r) => r.worker_id) };
}

/**
 * Workers a final-pay or missed-worker run of this period pays (not discarded, not reversed): a
 * regular run leaves them out, so their period is paid once (slice 5.7b).
 */
async function paidOffCycle(
  supabase: Client,
  organisationId: string,
  periodStart: string,
): Promise<{ workerId: string; runId: string; posted: boolean }[]> {
  const { data: runs, error } = await supabase
    .from("payroll_runs")
    .select("id, status, off_cycle_reason, discarded_at")
    .eq("organisation_id", organisationId)
    .eq("kind", "off_cycle")
    .eq("period_start", periodStart);
  if (error) throw new Error(`Could not read off-cycle runs (${error.code})`);
  const full = (runs ?? []).filter(
    (r) =>
      r.discarded_at === null &&
      r.status !== "reversed" &&
      isOffCycleReason(r.off_cycle_reason) &&
      offCyclePaysFullPeriod(r.off_cycle_reason),
  );
  if (full.length === 0) return [];
  const posted = new Map(full.map((r) => [r.id, POSTED.has(r.status)] as const));
  const { data: rows, error: workerError } = await readAllById(() =>
    supabase
      .from("payroll_run_workers")
      .select("id, worker_id, run_id")
      .eq("organisation_id", organisationId)
      .in("run_id", [...posted.keys()]),
  );
  if (workerError) throw new Error(`Could not read off-cycle workers (${workerError.code})`);
  return rows
    .map((r) => ({ workerId: r.worker_id, runId: r.run_id, posted: posted.get(r.run_id) === true }))
    .sort((a, b) => (a.workerId + a.runId).localeCompare(b.workerId + b.runId));
}

/**
 * Timesheet days a standing payslip of another run already pays (slice 5.7b): a correction run
 * pays only the rest.
 */
async function paidElsewhere(
  supabase: Client,
  organisationId: string,
  workerIds: readonly string[],
  runId: string | null,
): Promise<Set<string>> {
  // Every paid day: one missed would be paid again.
  const paid = await readParts(idParts(workerIds), async (people) => {
    const { data, error } = await readAllById(
      () => {
        const query = supabase
          .from("payslip_sources")
          .select("id, source_id")
          .eq("organisation_id", organisationId)
          .eq("stands", true)
          .eq("source_kind", "timesheet_line")
          .in("worker_id", people);
        return runId ? query.neq("run_id", runId) : query;
      },
      { maxRows: 500_000 },
    );
    if (error) throw new Error(`Could not read paid days (${error.code})`);
    return data;
  });
  return new Set(paid.map((r) => r.source_id));
}

/**
 * Slice 5.9a (cumulative PAYE): the workers' standing payslips (approved or released runs of any
 * kind but a reversal, not this run) with a pay date in the tax year of `payDate` (its calendar
 * year): each one's gross, chargeable pay (taxable lines less employee pension and NHF), PAYE and
 * pay date. A reversed run has status reversed and its reversal's copies offset it, so neither
 * counts: the year holds what still stands.
 */
async function yearPayslips(
  supabase: Client,
  organisationId: string,
  payDate: string,
  workerIds: readonly string[],
  runId: string | null,
  /** Rule set versions that exempt daily workers (NTA 2025 v1). */
  exemptSets: ReadonlySet<string>,
  forWeekly = false,
): Promise<Map<string, YearSlip[]>> {
  const out = new Map<string, YearSlip[]>();
  if (workerIds.length === 0) return out;
  const year = payDate.slice(0, 4);
  const runQuery = () => {
    let q = supabase
      .from("payroll_runs")
      .select("id, kind, pay_date, rule_set_id")
      .eq("organisation_id", organisationId)
      .in("status", ["approved", "released"])
      .neq("kind", "reversal")
      .gte("pay_date", `${year}-01-01`)
      .lte("pay_date", `${year}-12-31`);
    if (runId) q = q.neq("id", runId);
    return q;
  };
  // Paged, so no run is dropped past a page's end (money review L6).
  const runs: { id: string; kind: string; pay_date: string; rule_set_id: string | null }[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await runQuery()
      .order("id")
      .range(from, from + 999);
    if (error) throw new Error(`Could not read the year's runs (${error.code})`);
    runs.push(...(data ?? []));
    if ((data ?? []).length < 1000) break;
  }
  if (runs.length === 0) return out;
  const payDates = new Map(runs.map((r) => [r.id, r.pay_date] as const));
  // Slice 3.9: a weekly run marks the weekly payslips, so PAYE never mixes weeks and months.
  const weeklyRuns = new Map<string, string>(); // run id to its Monday
  if (forWeekly) {
    const { data, error } = await supabase
      .from("payroll_runs")
      .select("id, period_start")
      .eq("organisation_id", organisationId)
      .eq("off_cycle_reason", "weekly")
      .gte("pay_date", `${year}-01-01`)
      .lte("pay_date", `${year}-12-31`)
      .limit(1000);
    if (error) throw new Error(`Could not read the year's weekly runs (${error.code})`);
    for (const r of data ?? []) weeklyRuns.set(r.id, r.period_start);
  }
  const exemptRuns = new Set(
    runs.filter((r) => r.rule_set_id !== null && exemptSets.has(r.rule_set_id)).map((r) => r.id),
  );
  const slips = await readParts(
    peopleAndRuns(workerIds, [...payDates.keys()]),
    async ({ people, runs: some }) => {
      const { data, error: slipError } = await readAllById(() =>
        supabase
          .from("payslips")
          .select(
            "id, run_id, worker_id, gross_kobo::text, paye_kobo::text, pension_employee_kobo::text, nhf_kobo::text, employment_type",
          )
          .eq("organisation_id", organisationId)
          .in("run_id", some)
          .in("worker_id", people),
      );
      if (slipError) throw new Error(`Could not read the year's payslips (${slipError.code})`);
      return data;
    },
  );
  const lines = await readParts(idParts(slips.map((sl) => sl.id)), async (ids) => {
    const { data, error: lineError } = await readAllById(() =>
      supabase
        .from("payslip_lines")
        .select("id, payslip_id, amount_kobo::text")
        .eq("organisation_id", organisationId)
        .eq("kind", "earning")
        .eq("taxable", true)
        .in("payslip_id", ids),
    );
    if (lineError) throw new Error(`Could not read the year's lines (${lineError.code})`);
    return data;
  });
  const taxable = new Map<string, bigint>();
  for (const l of lines) {
    taxable.set(l.payslip_id, (taxable.get(l.payslip_id) ?? 0n) + toKobo(l.amount_kobo));
  }
  for (const sl of slips) {
    const list = out.get(sl.worker_id) ?? [];
    list.push({
      payslipId: sl.id,
      payDate: payDates.get(sl.run_id) ?? payDate,
      grossKobo: toKobo(sl.gross_kobo),
      chargeableKobo:
        (taxable.get(sl.id) ?? 0n) - toKobo(sl.pension_employee_kobo) - toKobo(sl.nhf_kobo),
      payeKobo: toKobo(sl.paye_kobo),
      // A daily worker's payslip under a rule set that exempted them (money review H1).
      exempt: sl.employment_type === "daily" && exemptRuns.has(sl.run_id),
      ...(weeklyRuns.has(sl.run_id) ? { weekly: true, week: weeklyRuns.get(sl.run_id)! } : {}),
    });
    out.set(sl.worker_id, list);
  }
  for (const list of out.values()) list.sort((x, y) => x.payslipId.localeCompare(y.payslipId));
  return out;
}

/** Slice 5.9a: the engine's read beyond 5.1's inputs (`payroll_tax_context`), as the user. */
async function loadTaxContext(
  supabase: Client,
  organisationId: string,
  payDate: string,
  workerIds: readonly string[],
): Promise<{ raw: unknown; parsed: TaxContext }> {
  const { data, error } = await supabase.rpc("payroll_tax_context", {
    p_organisation_id: organisationId,
    p_pay_date: payDate,
    p_worker_ids: [...workerIds],
  });
  if (error) throw new Error(`Could not read the payroll tax records (${error.code})`);
  return { raw: data, parsed: parseTaxContext(data) };
}

/**
 * Slice 5.9a: the pay dates of the payslips the run's deduction corrections name, so a clawback of
 * the same tax year is recovered before tax and one of an earlier year after tax.
 */
async function correctedPayDates(
  supabase: Client,
  organisationId: string,
  payslipIds: readonly string[],
  runId: string | null,
): Promise<Map<string, { payDate: string; taxableKobo: bigint; clawedBackKobo: bigint }>> {
  const out = new Map<string, { payDate: string; taxableKobo: bigint; clawedBackKobo: bigint }>();
  if (payslipIds.length === 0) return out;
  const slips: { id: string; run_id: string }[] = [];
  for (let i = 0; i < payslipIds.length; i += 100) {
    const { data, error } = await supabase
      .from("payslips")
      .select("id, run_id")
      .eq("organisation_id", organisationId)
      .in("id", payslipIds.slice(i, i + 100));
    if (error) throw new Error(`Could not read corrected payslips (${error.code})`);
    slips.push(...(data ?? []));
  }
  const runIds = [...new Set(slips.map((x) => x.run_id))];
  if (runIds.length === 0) return out;
  const { data: runs, error: runError } = await supabase
    .from("payroll_runs")
    .select("id, pay_date")
    .eq("organisation_id", organisationId)
    .in("id", runIds);
  if (runError) throw new Error(`Could not read corrected runs (${runError.code})`);
  const dates = new Map((runs ?? []).map((r) => [r.id, r.pay_date] as const));
  // What each corrected payslip's taxable earnings paid (money review M6: the pre-tax cap).
  const taxable = new Map<string, bigint>();
  for (let i = 0; i < payslipIds.length; i += 100) {
    const { data: lines, error: lineError } = await readAllById(() =>
      supabase
        .from("payslip_lines")
        .select("id, payslip_id, amount_kobo::text")
        .eq("organisation_id", organisationId)
        .eq("kind", "earning")
        .eq("taxable", true)
        .in("payslip_id", payslipIds.slice(i, i + 100)),
    );
    if (lineError) throw new Error(`Could not read corrected lines (${lineError.code})`);
    for (const l of lines) {
      taxable.set(l.payslip_id, (taxable.get(l.payslip_id) ?? 0n) + toKobo(l.amount_kobo));
    }
  }
  // Slice 5.10 (L3): what earlier corrections of the same payslips already clawed back before
  // tax on other runs whose payslips stand (the sources free up when a run is reversed), as
  // save_payroll_results counts it.
  const clawed = await earlierClawbacks(supabase, organisationId, payslipIds, runId);
  for (const x of slips) {
    const d = dates.get(x.run_id);
    if (d) {
      out.set(x.id, {
        payDate: d,
        taxableKobo: taxable.get(x.id) ?? 0n,
        clawedBackKobo: clawed.get(x.id) ?? 0n,
      });
    }
  }
  return out;
}

/**
 * Slice 5.10 (money review round 2, L3): per corrected payslip, what clawbacks of it took before
 * tax on other runs' standing payslips (the `clawback` lines their adjustment sources back).
 */
async function earlierClawbacks(
  supabase: Client,
  organisationId: string,
  payslipIds: readonly string[],
  runId: string | null,
): Promise<Map<string, bigint>> {
  const clawed = new Map<string, bigint>();
  // Paged, so nothing is cut at the API's row cap (money review round 2, L-E).
  const PAGE = 1000;
  const correcting = new Map<string, string>();
  const corrections = await readParts(idParts(payslipIds), async (some) => {
    const { data, error } = await readAllById(() =>
      supabase
        .from("payroll_adjustments")
        .select("id, corrects_payslip_id")
        .eq("organisation_id", organisationId)
        .eq("kind", "deduction")
        .in("corrects_payslip_id", some),
    );
    if (error) throw new Error(`Could not read earlier corrections (${error.code})`);
    return data;
  });
  for (const a of corrections) {
    if (a.corrects_payslip_id) correcting.set(a.id, a.corrects_payslip_id);
  }
  if (correcting.size === 0) return clawed;
  const ids = [...correcting.keys()];
  const sources: {
    payslip_id: string;
    source_id: string;
    line_positions: number[] | null;
    run_id: string;
  }[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    for (let from = 0; ; from += PAGE) {
      let q = supabase
        .from("payslip_sources")
        .select("payslip_id, source_id, line_positions, run_id")
        .eq("organisation_id", organisationId)
        .eq("source_kind", "adjustment")
        .eq("stands", true)
        .in("source_id", ids.slice(i, i + 100));
      if (runId) q = q.neq("run_id", runId);
      const { data, error: sourceError } = await q.order("id").range(from, from + PAGE - 1);
      if (sourceError) throw new Error(`Could not read earlier clawbacks (${sourceError.code})`);
      sources.push(...((data ?? []) as typeof sources));
      if ((data ?? []).length < PAGE) break;
    }
  }
  const bySlip = new Map<string, { corrected: string; positions: readonly number[] }[]>();
  for (const src of sources) {
    const corrected = correcting.get(src.source_id);
    if (!corrected) continue;
    const list = bySlip.get(src.payslip_id) ?? [];
    list.push({ corrected, positions: src.line_positions ?? [] });
    bySlip.set(src.payslip_id, list);
  }
  if (bySlip.size === 0) return clawed;
  const slipIds = [...bySlip.keys()];
  const lines: { payslip_id: string; position: number; amount_kobo: string }[] = [];
  for (let i = 0; i < slipIds.length; i += 100) {
    for (let from = 0; ; from += PAGE) {
      const { data, error: lineError } = await supabase
        .from("payslip_lines")
        .select("id, payslip_id, position, amount_kobo::text")
        .eq("organisation_id", organisationId)
        .eq("code", "clawback")
        .in("payslip_id", slipIds.slice(i, i + 100))
        .order("id")
        .range(from, from + PAGE - 1);
      if (lineError) throw new Error(`Could not read earlier clawback lines (${lineError.code})`);
      lines.push(...((data ?? []) as unknown as typeof lines));
      if ((data ?? []).length < PAGE) break;
    }
  }
  for (const l of lines) {
    for (const src of bySlip.get(l.payslip_id) ?? []) {
      if (!src.positions.includes(l.position)) continue;
      // Clawback lines are negative: what they took is the amount's opposite.
      clawed.set(src.corrected, (clawed.get(src.corrected) ?? 0n) - toKobo(l.amount_kobo));
    }
  }
  return clawed;
}

/**
 * Slice 5.9a (money review L3): the pay-date year of each posted regular run, by its period start,
 * for leave arrears of those periods.
 */
async function postedPayYears(
  supabase: Client,
  organisationId: string,
  periodStarts: readonly string[],
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (periodStarts.length === 0) return out;
  const { data, error } = await supabase
    .from("payroll_runs")
    .select("period_start, pay_date")
    .eq("organisation_id", organisationId)
    .eq("kind", "regular")
    .in("status", ["approved", "released"])
    .in("period_start", [...periodStarts]);
  if (error) throw new Error(`Could not read posted runs (${error.code})`);
  for (const r of data ?? []) out.set(r.period_start, Number(r.pay_date.slice(0, 4)));
  return out;
}

/**
 * Slice 5.8: workers a posted run of a later period already carried on (regular, final pay or
 * missed worker), with that period's start, for a full-pay off-cycle run of an earlier period.
 */
async function laterCarrying(
  supabase: Client,
  organisationId: string,
  periodStart: string,
  workerIds: readonly string[],
): Promise<Map<string, string>> {
  if (workerIds.length === 0) return new Map();
  const { data: runs, error } = await supabase
    .from("payroll_runs")
    .select("id, kind, status, period_start, off_cycle_reason")
    .eq("organisation_id", organisationId)
    .gt("period_start", periodStart)
    .in("status", ["approved", "released"])
    .in("kind", ["regular", "off_cycle"])
    .order("period_start")
    .limit(400);
  if (error) throw new Error(`Could not read later runs (${error.code})`);
  const list = (runs ?? []).map((r) => ({
    id: r.id,
    kind: r.kind,
    status: r.status,
    periodStart: r.period_start,
    offCycleReason: r.off_cycle_reason,
  }));
  if (list.length === 0) return new Map();
  // Paged (money review L4): one row per payslip, so no row is dropped past a page's end.
  const read = await readParts(
    peopleAndRuns(
      workerIds,
      list.map((r) => r.id),
    ),
    async ({ people, runs: some }) => {
      const { data, error: slipError } = await readAllById(() =>
        supabase
          .from("payslips")
          .select("id, run_id, worker_id")
          .eq("organisation_id", organisationId)
          .in("run_id", some)
          .in("worker_id", people),
      );
      if (slipError) throw new Error(`Could not read later payslips (${slipError.code})`);
      return data;
    },
  );
  const slips = read.map((x) => ({ runId: x.run_id, workerId: x.worker_id }));
  return carrySettledLater(periodStart, list, slips);
}

/** The company's regular runs' ITF choices, for an off-cycle run (slice 5.7b). */
async function regularItf(
  supabase: Client,
  organisationId: string,
  periodStart: string,
): Promise<{ periodStart: string; itfApplies: boolean; calculated: boolean }[]> {
  const { data, error } = await supabase
    .from("payroll_runs")
    .select("period_start, itf_applies, calculated_at")
    .eq("organisation_id", organisationId)
    .eq("kind", "regular")
    // Slice PR.1: a discarded draft's ITF choice is no one's.
    .is("discarded_at", null)
    .lte("period_start", periodStart)
    .order("period_start", { ascending: false })
    .limit(24);
  if (error) throw new Error(`Could not read regular runs (${error.code})`);
  return (data ?? []).map((r) => ({
    periodStart: r.period_start,
    itfApplies: r.itf_applies,
    calculated: r.calculated_at !== null,
  }));
}

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** Works out the run without saving it (see the file header). */
export async function calculateRun(
  supabase: Client,
  organisationId: string,
  target: RunTarget,
  options: CalculateOptions = {},
): Promise<RunCalculation> {
  const offCycle = await runScope(supabase, organisationId, target);
  const fullPay = offCycle !== null && offCyclePaysFullPeriod(offCycle.reason);
  // Slice 3.9: a weekly run isn't a whole monthly cycle, but pays its people's days.
  const adjustmentsOnly = offCycle !== null && !fullPay && offCycle.reason !== "weekly";
  // A correction also pays approved days and leave no standing payslip has paid (money review M2).
  const correction = offCycle?.reason === "correction";
  // An off-cycle run reads its chosen workers only (and a preview's worker within them).
  const scopedWorkers = offCycle
    ? options.workerIds
      ? options.workerIds.filter((id) => offCycle.workerIds.includes(id))
      : [...offCycle.workerIds]
    : options.workerIds
      ? [...options.workerIds]
      : null;
  const workerArg = scopedWorkers ? { p_worker_ids: scopedWorkers } : {};
  const [{ data: raw, error }, onOffCycle] = await Promise.all([
    target.runId
      ? supabase.rpc("payroll_run_inputs", {
          p_organisation_id: organisationId,
          p_period_start: target.periodStart,
          p_run_id: target.runId,
          ...workerArg,
        })
      : supabase.rpc("payroll_inputs", {
          p_organisation_id: organisationId,
          p_period_start: target.periodStart,
          ...workerArg,
        }),
    offCycle ? Promise.resolve([]) : paidOffCycle(supabase, organisationId, target.periodStart),
  ]);
  const excluded = [...new Set(onOffCycle.map((x) => x.workerId))].sort();
  // The code only: the message can name the period or the company.
  if (error) throw new Error(`Could not read pay inputs (${error.code})`);
  const readInputs: PayrollInputs = applyOfficeRota(
    applyWorkedMinutes(parsePayrollInputs(raw), options.whatIf?.workedMinutes),
    options.whatIf?.officeRota,
  );
  const answer = options.leaveAnswer;
  const parsedInputs: PayrollInputs = answer
    ? {
        ...readInputs,
        workers: readInputs.workers.map((w) =>
          w.workerId === answer.workerId
            ? {
                ...w,
                ...officeFields(
                  w.siteOfficeDays,
                  w.attendanceOff,
                  answer.effect.rota_days ?? w.rotaRanges,
                ),
                leaveNoShift: answer.effect.leave_no_shift,
              }
            : w,
        ),
      }
    : readInputs;
  // Slice L2.14: a preview's last days, for workers whose ending isn't recorded yet.
  const endDates = target.runId ? undefined : options.endDates;
  const parsedRaw: PayrollInputs = endDates
    ? {
        ...parsedInputs,
        workers: parsedInputs.workers.map((w) => {
          const end = endDates.get(w.workerId);
          return end ? { ...w, endDate: end } : w;
        }),
      }
    : parsedInputs;
  // A correction leaves out timesheet days another standing payslip pays (the inputs' cycle days
  // aren't filtered in SQL; arrears and leave already are).
  const leaversPaid = new Set(
    correction
      ? (await paidOffCycle(supabase, organisationId, target.periodStart)).map((x) => x.workerId)
      : [],
  );
  // Slice 3.9: a week run again pays only what no payslip has paid.
  const weekly = offCycle?.reason === "weekly";
  const paidDays =
    correction || weekly
      ? await paidElsewhere(
          supabase,
          organisationId,
          parsedRaw.workers.map((w) => w.workerId),
          target.runId,
        )
      : new Set<string>();
  const parsed: PayrollInputs = correction
    ? {
        ...parsedRaw,
        workers: parsedRaw.workers.map((w) => ({
          ...w,
          // Only for a worker a final-pay or missed-worker run of the period pays: the regular run
          // never pays their days, so a correction can't take a day from it. Arrears and leave
          // are already filtered to what no other standing payslip pays.
          ...(leaversPaid.has(w.workerId)
            ? { lines: w.lines.filter((l) => !paidDays.has(l.id)) }
            : { lines: [], arrears: [], leave: [] }),
        })),
      }
    : parsedRaw;
  if (weekly) {
    parsed.workers = parsed.workers.map((w) => ({
      ...w,
      lines: w.lines.filter((l) => !paidDays.has(l.id)),
    }));
  }
  // A regular run leaves out workers a final-pay or missed-worker run of the period pays.
  const leftOut = new Set(excluded);
  const inputs: PayrollInputs =
    leftOut.size > 0
      ? { ...parsed, workers: parsed.workers.filter((w) => !leftOut.has(w.workerId)) }
      : parsed;
  const period = inputs.period;
  // Slice 5.7c: leave decided after its period was posted (arrears and refunds), read beside the
  // inputs as the same user and hashed with them.
  // Regular, final-pay and missed-worker runs take them; 5.7b's correction and one-off runs never
  // do (they pay their own items), so a correction is paid once.
  // A final-pay or missed-worker run takes its workers' pending corrections too (money review M4).
  const corrections =
    offCycle && !fullPay
      ? { raw: null, parsed: { period, byWorker: new Map() } as LeaveCorrections }
      : await loadLeaveCorrections(
          supabase,
          organisationId,
          period.start,
          inputs.workers.map((w) => w.workerId),
          target.runId,
        );

  const answeredCorrections = answer && corrections.parsed.byWorker.get(answer.workerId);
  if (answer && answeredCorrections) {
    corrections.parsed.byWorker.set(answer.workerId, {
      ...answeredCorrections,
      leaveArrears: answeredCorrections.leaveArrears.map((l) => {
        const e = answer.effect.arrears.find(
          (x) => x.request_id === l.requestId && x.period_start === l.periodStart,
        );
        return e ? { ...l, leaveNoShift: e.leave_no_shift ?? [], others: e.others ?? [] } : l;
      }),
    });
  }

  // Slice L2.19 (owner decision 13): rotation workers' unapproved days off, read as the same user
  // and hashed with the inputs. Regular, final-pay and missed-worker runs only; a correction or
  // one-off run pays its own items.
  const rotationDays =
    (offCycle && !fullPay) || inputs.workers.length === 0
      ? { raw: null, byWorker: new Map<string, RotationDays>() }
      : await loadRotationDays(
          supabase,
          organisationId,
          period.start,
          inputs.workers.map((w) => w.workerId),
          target.runId,
        );

  // Slice 3.2: approved expense claims, repaid on a regular, final-pay or missed-worker run. Read as the same user
  // and hashed with the inputs; a submitted run reads only the claims it already holds.
  const expenseClaims = await loadExpenseClaimsForRun(
    supabase,
    organisationId,
    (offCycle && !fullPay) || options.whatIf ? [] : inputs.workers.map((w) => w.workerId),
    target.runId,
  );

  // Decision 15: one rule set for the whole run, the version in force on the pay date.
  const [storedVersions, storedHolidayRates, workRules] = await Promise.all([
    ruleSetVersions(supabase, organisationId),
    holidayRateVersions(supabase, organisationId),
    workRuleVersions(supabase, organisationId),
  ]);
  const storedVersion = target.ruleSetId
    ? (storedVersions.find((v) => v.id === target.ruleSetId) ?? null)
    : inForce(storedVersions, target.payDate);
  if (target.ruleSetId && !storedVersion) throw new Error("The run's rule set wasn't found");
  // Slice 11.12: a what-if puts one proposed version, and one holiday multiplier, over every day.
  const whatIf = options.whatIf;
  const whatIfSet = whatIf?.ruleSet;
  const runVersion: Version | null = whatIfSet
    ? {
        id: storedVersion?.id ?? "what-if",
        name: whatIfSet.name,
        effectiveFrom: WHAT_IF_FROM,
        effectiveTo: null,
        set: whatIfSet,
        rules: ruleSetRulesJson(whatIfSet.rules) as unknown as Json,
        policy: ruleSetPolicyJson(whatIfSet.policy) as unknown as Json,
      }
    : storedVersion;
  const versions: Version[] = runVersion && whatIfSet ? [runVersion] : storedVersions;
  const holidayRates =
    whatIf?.holidayMultiplierBps !== undefined
      ? whatIfHolidayRates(whatIf.holidayMultiplierBps)
      : storedHolidayRates;
  const rules = runVersion?.set ?? NTA_2025_V2;
  const ruleSetId = runVersion?.id ?? null;
  const removed = new Set(options.withoutAdjustmentIds ?? []);
  const gathered = [
    ...(target.runId ? await runAdjustments(supabase, organisationId, target.runId) : []),
    ...(options.extraAdjustments ?? []),
  ].filter((a) => !removed.has(a.id));
  // Slice 5.9a (tax adviser): a deduction correcting an earning of the same tax year comes off
  // before tax; one of an earlier year after tax, with a note.
  const adviser = rules.rules.adviser;
  const taxYear = Number(target.payDate.slice(0, 4));
  const corrected = await correctedPayDates(
    supabase,
    organisationId,
    [
      ...new Set(
        gathered
          .filter((a) => a.kind === "deduction" && a.correctsPayslipId)
          .map((a) => a.correctsPayslipId!),
      ),
    ].sort(),
    target.runId,
  );
  // Slice 5.10 (money review round 2, L3): the cap is cumulative across every correction of
  // the same payslip: what earlier clawbacks of it took before tax on other standing runs comes
  // off what its taxable earnings paid. This run's corrections of it share what is left, in the
  // order added, counting what each actually took (the engine's cap group, as SQL's running
  // total does).
  const adjustments: RunAdjustment[] = gathered.map((a) => {
    const paid =
      a.kind === "deduction" && a.correctsPayslipId
        ? corrected.get(a.correctsPayslipId)
        : undefined;
    if (!paid || !adviser?.clawback.preTaxSameTaxYear) return a;
    const year = Number(paid.payDate.slice(0, 4));
    if (year !== taxYear) return { ...a, priorTaxYear: year };
    const room = paid.taxableKobo - paid.clawedBackKobo;
    return { ...a, preTax: true, preTaxCapKobo: room > 0n ? room : 0n };
  });

  // A correction or one-off run pays only workers with an item on it (or, for a correction, an
  // unpaid timesheet day or leave).
  const withItems = new Set(adjustments.map((a) => a.workerId));
  // Slice 3.9: nobody gets an empty weekly payslip.
  const runWorkers = weekly
    ? inputs.workers.filter(
        (w) =>
          withItems.has(w.workerId) ||
          w.leave.length > 0 ||
          w.arrears.length > 0 ||
          w.lines.some((l) => l.workDate >= period.start && l.workDate <= period.end),
      )
    : adjustmentsOnly
      ? inputs.workers.filter(
          (w) =>
            withItems.has(w.workerId) ||
            (correction && (w.lines.length > 0 || w.arrears.length > 0 || w.leave.length > 0)),
        )
      : inputs.workers;
  const workerIds = runWorkers.map((w) => w.workerId);
  const [history, bank, openDays, carried, regulars, year, settledLater, taxContext] =
    await Promise.all([
      runHistory(supabase, organisationId, period.start, workerIds, target.runId),
      // A what-if never reads bank details (they need the secret key and don't change cost).
      whatIf ? Promise.resolve(NO_BANK_CHECK) : checkBankDetails(organisationId, workerIds),
      options.workerIds || adjustmentsOnly
        ? Promise.resolve([])
        : openDaysBySite(
            supabase,
            organisationId,
            period,
            offCycle ? workerIds : null,
            new Set(inputs.notPaidHere),
          ),
      carriedSeries(supabase, organisationId, target.runId),
      offCycle ? regularItf(supabase, organisationId, period.start) : Promise.resolve([]),
      yearPayslips(
        supabase,
        organisationId,
        target.payDate,
        workerIds,
        target.runId,
        new Set(versions.filter((v) => v.set.rules.dailyWorkersExempt).map((v) => v.id)),
        weekly,
      ),
      // Slice 5.8: only a final-pay or missed-worker run takes a carry for an earlier period.
      fullPay
        ? laterCarrying(supabase, organisationId, period.start, workerIds)
        : Promise.resolve(new Map<string, string>()),
      loadTaxContext(supabase, organisationId, target.payDate, workerIds),
    ]);
  // Cumulative year-to-date PAYE (slice 5.9a, tax adviser): every payslip's PAYE counts the
  // worker's standing payslips of the tax year, the opening balance in force and the verified
  // reliefs (src/lib/payroll/ytd.ts). It replaces 5.7b's month aggregate, which it subsumes.
  const tax = taxContext.parsed;
  const yearSlipsOf = (workerId: string) => year.get(workerId) ?? [];
  const historyOf = (workerId: string) => {
    const h = workerHistory(workerId, history.previous, history.latestPosted);
    const paidBefore = h.paidBefore || history.paidAny.has(workerId);
    // Off-cycle: no net-change check; a correction or one-off run never takes a carried deduction,
    // nor does a full-pay run whose worker a later posted run already carried on (slice 5.8).
    if (!offCycle) return { ...h, paidBefore };
    return {
      previousNetKobo: null,
      carriedKobo: offCycleCarriedKobo(h.carriedKobo, adjustmentsOnly, settledLater.get(workerId)),
      paidBefore,
    };
  };

  // Slice LW.1 (Labour Act s.5(5), the employment lawyer's answer 4): a carried part of an
  // overpayment is measured again against this run's pay date; one outside the window is written
  // off, never taken (`carryWindowFor`, shared with the worker's pay estimate).
  const carryWorkers =
    adviser?.clawback.maxAgeMonths === undefined
      ? []
      : runWorkers.filter((w) => historyOf(w.workerId).carriedKobo > 0n).map((w) => w.workerId);
  const lotSlips = await loadCarryLotSlips(
    supabase,
    organisationId,
    carryWorkers,
    period.start,
    target.runId,
  );

  // Slice 5.9a (money review L3): arrears decide their tax year by the posted run's pay date.
  const arrearsPayYears = await postedPayYears(supabase, organisationId, [
    ...new Set(
      [...corrections.parsed.byWorker.values()].flatMap((c) =>
        c.leaveArrears.map((x: { periodStart: string }) => x.periodStart),
      ),
    ),
  ]);

  // One worker's calculation, shared with the worker's pay estimate (PE.1 money review M1).
  const ctx = runContext({
    kind: offCycle ? offCycle.reason : "regular",
    inputs,
    payDate: target.payDate,
    versions,
    holidayRates,
    workRules,
    runVersion,
    tax,
    arrearsPayYears,
  });
  const byId = new Map(runWorkers.map((w) => [w.workerId, w] as const));
  // Worked out once per worker (money re-review L4): the year-to-date sums are read three times.
  const taxCache = new Map<string, ReturnType<typeof workerTax>>();
  // Slice 3.9: a year the engine refuses fails only that worker (blocking), never the run.
  const taxRefused = new Set<string>();
  const refusals = new Map<string, string>(); // the engine's own words, by worker
  const taxOf = (workerId: string) => {
    let tax = taxCache.get(workerId);
    if (!tax) {
      try {
        tax = workerTax(ctx, byId.get(workerId)!, yearSlipsOf(workerId));
      } catch (e) {
        if (!(e instanceof PayrollInputError)) throw e;
        taxRefused.add(workerId);
        refusals.set(workerId, e.message);
        // Never paid from: only the run's other readers of the tax year see this.
        const bare = { ...ctx, kind: "regular" as const, tax: { ...ctx.tax, workers: new Map() } };
        tax = workerTax(bare, byId.get(workerId)!, []);
      }
      taxCache.set(workerId, tax);
    }
    return tax;
  };
  const ytdOf = (workerId: string): YearToDate => taxOf(workerId).yearToDate;

  // Earnings for everyone first; ITF depends on the run's levy base.
  const earnings = new Map<string, EarningsResult>();
  for (const w of runWorkers) {
    const e = workerEarnings(ctx, w, {
      corrections: corrections.parsed.byWorker.get(w.workerId),
      rotation: rotationDays.byWorker.get(w.workerId),
    });
    earnings.set(
      w.workerId,
      correction ? correctionEarnings(e) : adjustmentsOnly ? adjustmentsOnlyEarnings(e) : e,
    );
  }

  const compute = (itfApplies: boolean) => {
    const out = new Map<string, PayslipResult | null>();
    for (const w of runWorkers) {
      try {
        taxOf(w.workerId);
        if (taxRefused.has(w.workerId)) {
          out.set(w.workerId, null);
          continue;
        }
        out.set(
          w.workerId,
          workerCalculation(ctx, {
            worker: w,
            earnings: earnings.get(w.workerId)!,
            adjustments: adjustments.filter((a) => a.workerId === w.workerId),
            carriedKobo: historyOf(w.workerId).carriedKobo,
            carryWindow: carryWindowFor(
              ctx,
              historyOf(w.workerId).carriedKobo,
              lotSlips.get(w.workerId) ?? [],
            ),
            finalPayslip: finalPayslipFor(ctx, w),
            tax: taxOf(w.workerId),
            itfApplies,
            expenses: expenseClaims.byWorker.get(w.workerId) ?? [],
          }),
        );
      } catch (e) {
        if (!(e instanceof PayrollInputError)) throw e;
        refusals.set(w.workerId, e.message);
        out.set(w.workerId, null);
      }
    }
    return out;
  };

  // Slice PS.2: anybody of the company who left before the cycle but whose standing salary runs past their
  // last day was paid too much. The run says so until a person marks it, also when it has no payslip for them.
  const paidAfter =
    offCycle || options.workerIds || whatIf
      ? []
      : await loadPaidAfterLeaving(supabase, organisationId, period.start, target.runId);

  let slips = compute(false);
  // Slice 5.9a (tax adviser, ITF Act): 5 or more employees on the pay date, or the company's
  // N50m turnover switch.
  // NTA 2025 v1 keeps its own rule: the run's levy base (money review L5).
  const ownItf = rules.rules.adviser
    ? itfLiable(tax.headcount, tax.itfTurnoverOver50m, rules)
    : itfAppliesTo(
        runWorkers.flatMap((w) => {
          const sl = slips.get(w.workerId);
          return sl ? [{ employmentType: w.employmentType, grossKobo: sl.grossKobo }] : [];
        }),
        rules,
      );
  // An off-cycle run follows the ITF choice of the period's regular run (slice 5.7b).
  const itfFrom = offCycle ? offCycleItf(regulars, period.start, ownItf) : null;
  const itfApplies = options.itfApplies ?? itfFrom?.itfApplies ?? ownItf;
  if (itfApplies) slips = compute(true);

  const workers: WorkerResult[] = [];
  const failed: string[] = [];
  const anomalies: RunAnomaly[] = [];
  for (const w of runWorkers) {
    const slip = slips.get(w.workerId) ?? null;
    const e = earnings.get(w.workerId)!;
    if (slip) {
      workers.push({
        workerId: w.workerId,
        employmentType: w.employmentType,
        taxState: w.statutory.taxState,
        pfaName: w.statutory.pfaName,
        earnings: e,
        payslip: slip,
      });
    } else {
      failed.push(w.workerId);
    }
    anomalies.push(
      ...workerAnomalies({
        workerId: w.workerId,
        employmentType: w.employmentType,
        startDate: w.startDate,
        endDate: w.endDate,
        period,
        taxState: w.statutory.taxState,
        pfaName: w.statutory.pfaName,
        hasRsaPin: w.statutory.hasRsaPin,
        earningsFlags: e.flags,
        noShowDates: e.days.noShowDates,
        rotationDeductedDates: e.days.rotationDeductedDates ?? [],
        rotationOpenDates: e.days.rotationOpenDates ?? [],
        rotationNotDeductedDates: e.days.rotationNotDeductedDates ?? [],
        rotationWorkedLaterDates: e.days.rotationWorkedLaterDates ?? [],
        rotationLeaveRefusedDates: e.days.rotationLeaveRefusedDates ?? [],
        rotaEndedDates: e.days.rotaEndedDates ?? [],
        rotaUnrosteredDates: e.days.rotaUnrosteredDates ?? [],
        rotaUnplannedDates: e.days.rotaUnplannedDates ?? [],
        ...(e.days.leaveNoShift ? { leaveNoShift: e.days.leaveNoShift } : {}),
        leaveOverTaken: e.days.leaveOverTaken ?? [],
        leaveInCycle: e.days.leaveInCycle === true,
        payslip: slip,
        bank: bank.byWorker.get(w.workerId) ?? null,
        previousNetKobo: historyOf(w.workerId).previousNetKobo,
        paidBefore: historyOf(w.workerId).paidBefore,
        rules,
        rentUnverified: taxOf(w.workerId).rentUnverified,
        ytdFromFirstPayslip: ytdOf(w.workerId).fromFirstPayslip === true,
      }),
    );
    // A correction or one-off run can't carry a deduction to a later run: what it deducts must
    // fit what it pays (slice 5.7b). Slice 5.10 (L6): the one exception to "never block", with
    // why it carries (the one-third cap, or a clawback larger than the run's pay) in the detail.
    if (adjustmentsOnly && slip && slip.carriedForwardKobo > 0n) {
      anomalies.push({
        workerId: w.workerId,
        code: "calculation_failed",
        severity: "blocking",
        detail: carryBlockDetail(slip),
      });
    }
    // Slice 5.8: a later posted run already settled this worker's carry, so none is taken here
    // (shown), and a new carry from this run would never be read (blocks).
    const later = settledLater.get(w.workerId);
    if (later !== undefined) {
      anomalies.push(
        ...carrySettledLaterAnomalies(
          w.workerId,
          later,
          workerHistory(w.workerId, history.previous, history.latestPosted).carriedKobo,
          slip?.carriedForwardKobo ?? 0n,
        ),
      );
    }
    // Slice 5.8 (owner decision): a leave refund paying back arrears still carried is shown.
    // Capped at the carried balance as it stood before an off-cycle run's override (money review
    // M2): a run whose carry a later run settled takes none, but the balance is still owed.
    anomalies.push(
      ...refundUncollectedAnomalies(
        w.workerId,
        refundUncollectedKobo(
          corrections.parsed.byWorker.get(w.workerId)?.leaveRefunds ?? [],
          workerHistory(w.workerId, history.previous, history.latestPosted).carriedKobo,
        ),
      ),
    );
  }
  if (weekly) {
    for (const [id, reason] of refusals) {
      if (slips.get(id) || adjustments.some((x) => x.workerId === id)) continue;
      const i = anomalies.findIndex((x) => x.workerId === id && x.code === "calculation_failed");
      if (i >= 0) {
        anomalies[i] = {
          workerId: id,
          code: "weekly_left_off",
          severity: "warning",
          detail: { reason },
        };
      }
    }
  }
  for (const p of paidAfter) {
    if (p.handled) continue;
    anomalies.push({
      workerId: p.workerId,
      code: "paid_after_leaving",
      severity: "warning",
      detail: {
        paid_to: p.paidTo,
        last_day: p.lastDay,
        ...(p.correctedKobo > 0n ? koboDetail(p.correctedKobo) : {}),
      },
    });
  }
  // An adjustment for a worker the inputs don't hold (left before the period, or not in a
  // one-worker preview's scope) blocks the run instead of stranding it (money review L-new-2).
  const inInputs = new Set(workerIds);
  for (const a of adjustments) {
    if (!inInputs.has(a.workerId) && !options.workerIds) {
      anomalies.push({
        workerId: a.workerId,
        code: "calculation_failed",
        severity: "blocking",
        detail: { adjustment_id: a.id },
      });
    }
  }
  // Money review L4: a worker left out because a final-pay or missed-worker run of the period
  // pays them, while that run isn't approved yet, is shown, so nobody goes unpaid by accident.
  if (!offCycle) {
    const inPeriod = new Set(parsedRaw.workers.map((w) => w.workerId));
    for (const x of onOffCycle) {
      if (!x.posted && inPeriod.has(x.workerId) && !options.workerIds) {
        anomalies.push({
          workerId: x.workerId,
          code: "on_off_cycle_run",
          severity: "warning",
          detail: { run_id: x.runId },
        });
      }
    }
  }
  // Slice 12.4: who isn't paid here, listed by name with the reason; anyone with approved days,
  // approved leave or earlier days still owed is a warning HR acknowledges, never hidden.
  const people =
    !offCycle && !options.workerIds && parsedInputs.notPaidHere.length > 0
      ? await loadLeftOut(supabase, organisationId, period.start, target.runId)
      : [];
  for (const p of people) {
    if (!leftOutNeedsWarning(p)) continue;
    anomalies.push({
      workerId: p.workerId,
      code: "not_paid_here_has_days",
      severity: "warning",
      detail: {
        approved_days: p.approvedDays,
        leave_days: p.leaveDays,
        earlier_days: p.earlierDays,
      },
    });
  }
  // 12.4 review: who is paid here again since the last approved run, or has a returned cycle no
  // missed-worker run has paid yet (said on every run until one does); and, on any run that pays
  // someone, months paid elsewhere in the middle of the tax year, which PAYE can't see.
  const back = options.workerIds
    ? []
    : await loadBroughtBack(supabase, organisationId, period.start, target.runId);
  const onRun = new Set(workerIds);
  for (const p of back) {
    // On a missed-worker or final-pay run, only owed days marked settled or undone since then.
    if (
      offCycle ? fullPay && !p.outside && p.settled.length > 0 && onRun.has(p.workerId) : isBack(p)
    ) {
      anomalies.push({
        workerId: p.workerId,
        code: "paid_here_again",
        severity: "warning",
        detail: {
          since: p.since,
          excluded: p.excluded,
          missed: p.missed.map((m) => `${m.start}/${m.end}/${m.days}${m.canRun ? "" : "/late"}`),
          old_days: p.oldDays,
          settled: p.settled.length,
        },
      });
    }
    // A missed-worker or final-pay run for a cycle the approved run left them out of.
    if (fullPay && p.outside && onRun.has(p.workerId)) {
      anomalies.push({
        workerId: p.workerId,
        code: "was_paid_outside",
        severity: "warning",
        detail: {
          cycle: [`${p.outside.start}/${p.outside.end}`],
          reason: p.outside.reason,
          set_on: p.outside.setAt.slice(0, 10),
          ...(p.outside.setBy ? { set_by: p.outside.setBy } : {}),
          ...(p.settled.length > 0 ? { settled: p.settled.length } : {}),
        },
      });
    }
    if (p.gap.length > 0 && onRun.has(p.workerId)) {
      anomalies.push({
        workerId: p.workerId,
        code: "paye_gap_outside",
        severity: "warning",
        detail: { gap: p.gap.map((g) => `${g.start}/${g.end}`) },
      });
    }
  }
  // Slice 12.8c: late leave that may have been put right by hand already.
  const byHand = (workerId: string, list: readonly LeaveByHand[] | undefined) => {
    for (const h of list ?? []) {
      anomalies.push({
        workerId,
        code: "leave_by_hand",
        severity: "warning",
        detail: {
          request_id: h.requestId,
          period_start: h.periodStart,
          period_end: h.periodEnd,
          from: h.from,
          to: h.to,
          older: h.older,
          corrected: h.corrected,
          ...(h.correctionKobo === null
            ? {}
            : {
                correction_kobo: h.correctionKobo.toString(),
                correction_runs: h.correctionRuns,
              }),
        },
      });
    }
  };
  for (const id of workerIds) byHand(id, corrections.parsed.byWorker.get(id)?.leaveByHand);
  // Money review M4: leave corrections waiting for a worker who isn't in this run (left, or paid
  // by a final-pay or missed-worker run) are shown, so they're settled knowingly.
  if (!options.workerIds && (!offCycle || fullPay)) {
    const everyone = await loadLeaveCorrections(
      supabase,
      organisationId,
      period.start,
      null,
      target.runId,
    );
    const inRun = new Set(workerIds);
    for (const [workerId, c] of everyone.parsed.byWorker) {
      if (inRun.has(workerId)) continue;
      byHand(workerId, c.leaveByHand);
      // Slice 12.10: only paid cycles to check, nothing waiting to be taken or paid back.
      // Slice 12.8c: nor leave of someone who has had their final pay, once an approved run said so.
      const arrears = c.leaveArrears.filter((l) => !l.asked);
      if (arrears.length + c.leaveRefunds.length === 0) continue;
      anomalies.push({
        workerId,
        code: "leave_correction_pending",
        severity: "warning",
        detail: {
          arrears: arrears.length,
          refunds: c.leaveRefunds.length,
          // Slice 12.8c: only leave no later payslip can take.
          ...(c.leaveRefunds.length === 0 && arrears.every((l) => l.finalPay)
            ? { final_pay: true, requests: arrears.map((l) => l.requestId) }
            : {}),
        },
      });
    }
  }
  anomalies.push(...runAnomalies(openDays, bank.shared));
  if (!options.workerIds) {
    // A correction or one-off run carries nothing from the period before.
    // Slice 3.9: the period before is a monthly one, so a weekly run isn't compared with it.
    if (!adjustmentsOnly && offCycle?.reason !== "weekly") {
      anomalies.push(...previousPeriodAnomalies(history.previous));
    }
    // Recurring instalments belong to the regular run.
    if (!offCycle) {
      anomalies.push(
        ...recurringAnomalies(
          history.previousSeries.filter((x) => workerIds.includes(x.workerId)),
          carried,
        ),
      );
    }
  }
  if (!bank.sharedCheck && workerIds.length > 0) {
    anomalies.push({
      workerId: null,
      code: "bank_shared_unchecked",
      severity: "warning",
      detail: {},
    });
  }

  // The latest holiday a holiday multiplier can price (slice 5.9c); "" when there is none.
  const lastHoliday = inputs.holidays
    .filter((d) => d <= period.end)
    .reduce((m, d) => (d > m ? d : m), "");
  // Decision 7: the canonical inputs, key order ignored. No personal numbers.
  const inputsSha256 = sha256(
    canonicalJson({
      v: 1,
      run: target.runId,
      period,
      pay_date: target.payDate,
      rule_set: runVersion
        ? { id: runVersion.id, rules: runVersion.rules, policy: runVersion.policy }
        : { id: null, name: NTA_2025_V2.name },
      versions: versions.map((v) => ({
        id: v.id,
        from: v.effectiveFrom,
        to: v.effectiveTo,
        policy: v.policy,
      })),
      inputs: raw,
      // Slice 5.9c: present only when a holiday multiplier can price one of the run's holidays
      // (it starts on or before the latest holiday the inputs hold up to the period's end), so
      // other runs keep the hash they had before and a rate scheduled for later doesn't send a
      // run back.
      ...(holidayRates.some((h) => h.effectiveFrom <= lastHoliday)
        ? {
            holiday_rates: holidayRates
              .filter((h) => h.effectiveFrom <= lastHoliday)
              .map((h) => ({
                id: h.id,
                from: h.effectiveFrom,
                bps: h.multiplierBps,
              })),
          }
        : {}),
      // Slice 3.5: present only when an overtime rule starts on or before the period's end, so
      // other runs keep the hash they had before.
      ...(workRules.some((w) => changesPay(w) && w.effectiveFrom <= period.end)
        ? {
            work_rules: workRules
              .filter((w) => w.effectiveFrom <= period.end)
              .map((w) => ({ id: w.id, from: w.effectiveFrom, ...overtimePolicyOf(w) })),
          }
        : {}),
      // Present only when there is something to correct, so runs without corrections keep the
      // hash they had before slice 5.7c.
      ...(corrections.parsed.byWorker.size > 0 ? { leave_corrections: corrections.raw } : {}),
      // Slice L2.19: present only when a worker of the run has a rotation in the cycle, so other
      // runs keep the hash they had before.
      ...(rotationDays.byWorker.size > 0 ? { rotation_days: rotationDays.raw } : {}),
      // Slice 3.2: present only when the run repays a claim.
      ...(expenseClaims.byWorker.size > 0 ? { expense_claims: expenseClaims.raw } : {}),
      // Slice PS.2: present only when somebody was paid past their last day.
      ...(paidAfter.length > 0 ? { paid_after_leaving: paidAfter } : {}),
      adjustments: [...adjustments].sort((a, b) => a.id.localeCompare(b.id)),
      ...(excluded.length > 0 ? { paid_off_cycle: onOffCycle } : {}),
      // Slice 5.9a: the tax year so far (every other payslip and opening balance read), the
      // engine's tax records (headcount, the ITF switch, go-live, NHF numbers on file, reliefs).
      year_to_date: Object.fromEntries(
        [...workerIds].sort().map((id) => {
          const y = ytdOf(id);
          return [
            id,
            {
              months: y.monthsElapsed,
              from: y.fromMonth,
              slips: (year.get(id) ?? []).map((x) => ({
                id: x.payslipId,
                pay_date: x.payDate,
                gross: x.grossKobo.toString(),
                chargeable: x.chargeableKobo.toString(),
                paye: x.payeKobo.toString(),
                exempt: x.exempt === true,
              })),
            },
          ];
        }),
      ),
      tax_context: taxContext.raw,
      ...(correction
        ? { paid_elsewhere: [...paidDays].sort(), leavers_paid: [...leaversPaid].sort() }
        : {}),
      ...(offCycle
        ? {
            off_cycle: {
              reason: offCycle.reason,
              workers: [...offCycle.workerIds].sort(),
              itf: itfFrom,
            },
          }
        : {}),
      bank: bank.fingerprint,
      previous: {
        run: history.previousRunId,
        posted: history.previous?.posted ?? null,
        workers: Object.fromEntries(
          workerIds.map((id) => {
            const h = historyOf(id);
            return [id, { net: h.previousNetKobo, carried: h.carriedKobo, paid: h.paidBefore }];
          }),
        ),
      },
    }),
  );

  // Slice PS.2: decided last, when everything about a person is known; the fingerprint above still
  // covers them. Only on the monthly run: any other run's people were chosen.
  const leftIds = new Set(
    offCycle || options.workerIds
      ? []
        : runWorkers
            .filter((w) =>
              nothingDue({
                endDate: w.endDate,
                periodStart: period.start,
                payslip: slips.get(w.workerId) ?? null,
                earnings: earnings.get(w.workerId)!,
                adjustments: adjustments.filter((a) => a.workerId === w.workerId).length,
                carriedKobo: historyOf(w.workerId).carriedKobo,
                leaveCorrections: corrections.parsed.byWorker.has(w.workerId),
                warnings: anomalies.flatMap((a) => (a.workerId === w.workerId ? [a.code] : [])),
              }),
            )
            .map((w) => w.workerId),
  );
  // Slice 3.9: a weekly run has no "nothing due" list (that is the monthly run's). It only makes no
  // ₦0 payslip (a week of unpaid leave, say), and never hides a problem a person must see.
  const noSlip = new Set(
    weekly
      ? workers
          .filter(
            (w) =>
              w.payslip.grossKobo === 0n &&
              w.payslip.netKobo === 0n &&
              w.payslip.carriedForwardKobo === 0n &&
              !adjustments.some((a) => a.workerId === w.workerId) &&
              anomalies.every((a) => a.workerId !== w.workerId || DETAILS_ONLY.has(a.code)),
          )
          .map((w) => w.workerId)
      : [],
  );
  const onRunWorkers = workers.filter((w) => !leftIds.has(w.workerId) && !noSlip.has(w.workerId));
  const onRunAnomalies = anomalies.filter(
    (a) => a.workerId === null || (!leftIds.has(a.workerId) && !noSlip.has(a.workerId)),
  );
  const totals = runTotals(onRunWorkers.map((w) => w.payslip));
  return {
    period,
    ruleSet: { id: ruleSetId, name: rules.name },
    workers: onRunWorkers,
    failed,
    anomalies: onRunAnomalies,
    totals,
    itfApplies,
    inputsSha256,
    payload: resultsPayload(period, onRunWorkers, onRunAnomalies, itfApplies, [...leftIds].sort()),
    nothingDue: await loadNothingDue(supabase, organisationId, [...leftIds]),
    leftOut: people,
    broughtBack: offCycle
      ? back.filter((p) => fullPay && (p.outside || p.settled.length > 0) && onRun.has(p.workerId))
      : back,
  };
}

export interface SavedResults {
  payslips: number;
  anomalies: number;
}

/** Saves a calculation over the draft (the secret key; the database re-checks everything). */
export async function saveCalculation(
  organisationId: string,
  runId: string,
  actorId: string,
  calc: RunCalculation,
): Promise<SavedResults> {
  const admin = createAdminSupabase({ channel: "web" });
  const { data, error } = await admin.rpc("save_payroll_results", {
    p_organisation_id: organisationId,
    p_run_id: runId,
    p_actor: actorId,
    p_results: calc.payload as unknown as Json,
    p_inputs_sha256: calc.inputsSha256,
  });
  if (error) {
    const err = new Error(`Could not save the payroll results (${error.code})`) as Error & {
      code?: string;
      detail?: string;
    };
    err.code = error.code;
    err.detail = error.message;
    throw err;
  }
  const out = (data ?? {}) as { payslips?: number; anomalies?: number };
  return { payslips: out.payslips ?? 0, anomalies: out.anomalies ?? 0 };
}

export interface ApprovalCheck {
  checkId: string;
  matches: boolean;
  inputsSha256: string;
}

/**
 * Decision 7 (slice 5.3): re-gathers a submitted run's inputs as the approver (their own client,
 * so the database checks their role and session), hashes them with the engine's canonical form,
 * and records the hash with the secret key (`record_payroll_approval_check`, naming the approver).
 * `approve_payroll_run` then needs this check, by the same person, made in the last few minutes,
 * with the hash the run was submitted with. Nothing here changes the run.
 */
export async function checkInputsForApproval(
  supabase: Client,
  organisationId: string,
  run: { id: string; periodStart: string; payDate: string; ruleSetId: string },
  actorId: string,
): Promise<ApprovalCheck> {
  const admin = createAdminSupabase({ channel: "web" });
  // The database's clock before the read: approval refuses anything in the run's scope written
  // after it, which the read may have missed (money review M1).
  const clock = await admin.rpc("payroll_clock");
  if (clock.error || typeof clock.data !== "string") {
    throw new Error(`Could not read the database clock (${clock.error?.code ?? "no value"})`);
  }
  const calc = await calculateRun(supabase, organisationId, {
    runId: run.id,
    periodStart: run.periodStart,
    payDate: run.payDate,
    ruleSetId: run.ruleSetId,
  });
  const { data, error } = await admin.rpc("record_payroll_approval_check", {
    p_organisation_id: organisationId,
    p_run_id: run.id,
    p_actor: actorId,
    p_inputs_sha256: calc.inputsSha256,
    p_read_started_at: clock.data,
  });
  if (error) {
    const err = new Error(`Could not check the run's inputs (${error.code})`) as Error & {
      code?: string;
      detail?: string;
    };
    err.code = error.code;
    err.detail = error.message;
    throw err;
  }
  const out = (data ?? {}) as { check_id?: string; matches?: boolean };
  return {
    checkId: out.check_id ?? "",
    matches: out.matches === true,
    inputsSha256: calc.inputsSha256,
  };
}
