import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { toKobo, type Kobo } from "@/lib/money";
import type { BroughtBackPerson, LeftOutPerson } from "@/lib/payroll/left-out";
import type { NothingDuePerson } from "@/lib/payroll/nothing-due";
import type { StoredTrace } from "@/lib/payroll/trace";
import type { RunTotals } from "@/lib/payroll/run";
import { isOffCycleReason, type OffCycleReason } from "@/lib/payroll/run-format";
import { byCreatedAt, idParts, readAllById, readAllPages } from "@/server/supabase/read-all";
import type { Database } from "@/types/db";

import { loadNothingDue } from "./nothing-due";
import { loadBroughtBack, loadLeftOut, loadPaidOutside } from "./pay-exclusions";

/**
 * Reads for the payroll run screens (slice 5.2), under RLS as the signed-in member: owner, hr
 * and finance see a company's runs, payslips, anomalies, adjustments and decisions; everyone
 * else gets no rows. Kobo columns are read as text and turned into `bigint` (never a `number`).
 */

type Client = SupabaseClient<Database>;

export type RunStatus = "draft" | "review" | "approved" | "released" | "reversed";

export interface PayrollRunRow {
  id: string;
  kind: string;
  /** The run a reversal run reverses (slice 5.7a); null for every other run. */
  reversesRunId: string | null;
  status: RunStatus;
  periodStart: string;
  periodEnd: string;
  payDate: string;
  ruleSetId: string;
  itfApplies: boolean;
  inputsSha256: string | null;
  needsRecalculation: boolean;
  calculatedAt: string | null;
  calculatedBy: string | null;
  preparedBy: string;
  submittedAt: string | null;
  submittedBy: string | null;
  approvedAt: string | null;
  approvedBy: string | null;
  releasedAt: string | null;
  releasedBy: string | null;
  createdAt: string;
  /** Off-cycle runs only (slice 5.7b). */
  offCycleReason: OffCycleReason | null;
  offCycleNote: string | null;
  /** An off-cycle draft discarded with a reason (slice 5.7b): it pays nothing. */
  discardedAt: string | null;
  discardedBy: string | null;
  discardReason: string | null;
  /** Slice PS.2: ids of people who left before the cycle and are owed nothing. */
  nothingDue: string[];
  totals: RunTotals;
}

const RUN_COLUMNS =
  "id, kind, reverses_run_id, status, period_start, period_end, pay_date, rule_set_id, itf_applies, inputs_sha256, needs_recalculation, calculated_at, calculated_by, prepared_by, submitted_at, submitted_by, approved_at, approved_by, released_at, released_by, created_at, off_cycle_reason, off_cycle_note, discarded_at, discarded_by, discard_reason, nothing_due, worker_count, gross_kobo::text, paye_kobo::text, pension_employee_kobo::text, pension_employer_kobo::text, nhf_kobo::text, other_deductions_kobo::text, net_kobo::text, nsitf_kobo::text, itf_kobo::text, employer_cost_kobo::text, carried_forward_kobo::text" as const;

type RunRecord = {
  id: string;
  kind: string;
  reverses_run_id: string | null;
  status: string;
  period_start: string;
  period_end: string;
  pay_date: string;
  rule_set_id: string;
  itf_applies: boolean;
  inputs_sha256: string | null;
  needs_recalculation: boolean;
  calculated_at: string | null;
  calculated_by: string | null;
  prepared_by: string;
  submitted_at: string | null;
  submitted_by: string | null;
  approved_at: string | null;
  approved_by: string | null;
  released_at: string | null;
  released_by: string | null;
  created_at: string;
  off_cycle_reason: string | null;
  off_cycle_note: string | null;
  discarded_at: string | null;
  discarded_by: string | null;
  discard_reason: string | null;
  nothing_due: string[];
  worker_count: number;
  gross_kobo: string;
  paye_kobo: string;
  pension_employee_kobo: string;
  pension_employer_kobo: string;
  nhf_kobo: string;
  other_deductions_kobo: string;
  net_kobo: string;
  nsitf_kobo: string;
  itf_kobo: string;
  employer_cost_kobo: string;
  carried_forward_kobo: string;
};

function toRun(r: RunRecord): PayrollRunRow {
  return {
    id: r.id,
    kind: r.kind,
    reversesRunId: r.reverses_run_id,
    status: r.status as RunStatus,
    periodStart: r.period_start,
    periodEnd: r.period_end,
    payDate: r.pay_date,
    ruleSetId: r.rule_set_id,
    itfApplies: r.itf_applies,
    inputsSha256: r.inputs_sha256,
    needsRecalculation: r.needs_recalculation,
    calculatedAt: r.calculated_at,
    calculatedBy: r.calculated_by,
    preparedBy: r.prepared_by,
    submittedAt: r.submitted_at,
    submittedBy: r.submitted_by,
    approvedAt: r.approved_at,
    approvedBy: r.approved_by,
    releasedAt: r.released_at,
    releasedBy: r.released_by,
    createdAt: r.created_at,
    offCycleReason: isOffCycleReason(r.off_cycle_reason) ? r.off_cycle_reason : null,
    offCycleNote: r.off_cycle_note,
    discardedAt: r.discarded_at,
    discardedBy: r.discarded_by,
    discardReason: r.discard_reason,
    nothingDue: r.nothing_due ?? [],
    totals: {
      grossKobo: toKobo(r.gross_kobo),
      payeKobo: toKobo(r.paye_kobo),
      pensionEmployeeKobo: toKobo(r.pension_employee_kobo),
      pensionEmployerKobo: toKobo(r.pension_employer_kobo),
      nhfKobo: toKobo(r.nhf_kobo),
      otherDeductionsKobo: toKobo(r.other_deductions_kobo),
      netKobo: toKobo(r.net_kobo),
      nsitfKobo: toKobo(r.nsitf_kobo),
      itfKobo: toKobo(r.itf_kobo),
      employerCostKobo: toKobo(r.employer_cost_kobo),
      carriedForwardKobo: toKobo(r.carried_forward_kobo),
      workerCount: r.worker_count,
    },
  };
}

/** The company's runs, newest period first. */
export async function listRuns(supabase: Client, organisationId: string): Promise<PayrollRunRow[]> {
  const { data, error } = await supabase
    .from("payroll_runs")
    .select(RUN_COLUMNS)
    .eq("organisation_id", organisationId)
    .order("period_start", { ascending: false })
    .limit(60);
  if (error) throw new Error(`Could not read payroll runs (${error.code})`);
  return (data ?? []).map((r) => toRun(r as RunRecord));
}

/** Every run (slice 13.9): the dashboard adds up months, so none may be cut off. */
export async function listAllRuns(
  supabase: Client,
  organisationId: string,
): Promise<PayrollRunRow[]> {
  const { data, error } = await readAllPages<RunRecord>(
    (after, limit) => {
      let q = supabase
        .from("payroll_runs")
        .select(RUN_COLUMNS)
        .eq("organisation_id", organisationId);
      if (after !== null) q = q.gt("id", after);
      return q
        .order("id", { ascending: true })
        .limit(limit)
        .overrideTypes<RunRecord[], { merge: false }>();
    },
    (r) => r.id,
  );
  if (error) throw new Error(`Could not read payroll runs (${error.code})`);
  return data
    .map(toRun)
    .sort(
      (a, b) =>
        b.periodStart.localeCompare(a.periodStart) || b.createdAt.localeCompare(a.createdAt),
    );
}

export async function loadRun(
  supabase: Client,
  organisationId: string,
  runId: string,
): Promise<PayrollRunRow | null> {
  const { data, error } = await supabase
    .from("payroll_runs")
    .select(RUN_COLUMNS)
    .eq("organisation_id", organisationId)
    .eq("id", runId)
    .maybeSingle();
  if (error) throw new Error(`Could not read the payroll run (${error.code})`);
  return data ? toRun(data as RunRecord) : null;
}

/** The latest posted run before a period (for "against the last posted run"). */
export async function loadLastPostedRun(
  supabase: Client,
  organisationId: string,
  beforePeriod: string,
): Promise<PayrollRunRow | null> {
  const { data, error } = await supabase
    .from("payroll_runs")
    .select(RUN_COLUMNS)
    .eq("organisation_id", organisationId)
    .in("status", ["approved", "released"])
    .eq("kind", "regular")
    .lt("period_start", beforePeriod)
    .order("period_start", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Could not read earlier runs (${error.code})`);
  return data ? toRun(data as RunRecord) : null;
}

export interface PayslipRow {
  id: string;
  workerId: string;
  workerName: string;
  staffId: string;
  jobTitle: string | null;
  employmentType: string;
  taxState: string | null;
  pfaName: string | null;
  grossKobo: Kobo;
  payeKobo: Kobo;
  pensionEmployeeKobo: Kobo;
  pensionEmployerKobo: Kobo;
  nhfKobo: Kobo;
  otherDeductionsKobo: Kobo;
  netKobo: Kobo;
  nsitfKobo: Kobo;
  itfKobo: Kobo;
  employerCostKobo: Kobo;
  carriedForwardKobo: Kobo;
}

export interface AnomalyRow {
  id: string;
  workerId: string | null;
  workerName: string | null;
  code: string;
  severity: "blocking" | "warning";
  detail: Record<string, unknown>;
  acknowledgedAt: string | null;
  acknowledgedBy: string | null;
}

export interface AdjustmentRow {
  id: string;
  workerId: string;
  workerName: string;
  kind: "earning" | "deduction";
  label: string;
  amountKobo: Kobo;
  pensionable: boolean;
  taxable: boolean;
  instalmentNumber: number;
  instalmentCount: number;
  reason: string;
  createdBy: string;
  createdByName: string | null;
  createdAt: string;
  /** Slice 5.9c: the final-pay item this earning pays (removing it removes the whole item). */
  finalPayItemId: string | null;
}

export interface DecisionRow {
  id: string;
  decision: "submitted" | "returned" | "approved" | "released" | "reversed";
  reason: string | null;
  actorId: string;
  actorName: string | null;
  createdAt: string;
}

/** An earning beyond the monthly salary (from timesheets, leave or arrears) on a payslip. */
export interface EarningItem {
  payslipId: string;
  workerName: string;
  code: string;
  label: string;
  amountKobo: Kobo;
}

export interface RunWorker {
  id: string;
  name: string;
  staffId: string;
  /** Slice LW.1: the worker's last day, for a final-pay run's due date. */
  endDate?: string | null;
}

export interface RunDetail {
  run: PayrollRunRow;
  ruleSet: { name: string; effectiveFrom: string; adviserConfirmed: boolean } | null;
  payslips: PayslipRow[];
  anomalies: AnomalyRow[];
  adjustments: AdjustmentRow[];
  decisions: DecisionRow[];
  items: EarningItem[];
  /**
   * Workers who can get an adjustment: the run's payslips, by name, or an off-cycle run's chosen
   * workers (slice 5.7b).
   */
  workers: RunWorker[];
  /** An off-cycle run's chosen workers (slice 5.7b); empty for a regular run. */
  offCycleWorkers: RunWorker[];
  names: Map<string, string>;
  /** Slice 12.4: people this regular run leaves out (paid outside Metalira), by name. */
  leftOut: LeftOutPerson[];
  /** Slice PS.2: people who left before the cycle and are owed nothing, by name. */
  nothingDue: NothingDuePerson[];
  /** Slice 12.4: people paid outside Metalira before, whom this run pays. */
  broughtBack: BroughtBackPerson[];
  /** Reversal runs that name this run (slice 5.7a), newest first. */
  reversals: { id: string; status: RunStatus; createdAt: string }[];
  /** For a reversal run: the run it reverses. */
  original: PayrollRunRow | null;
  /** Released payslips a correction in this draft may name (slice 5.7a), newest first. */
  correctable: CorrectablePayslip[];
  /**
   * Whether the bank file a reversal would void was downloaded (this approved run's, or a waiting
   * reversal's original's): the reversal then needs the statement that it wasn't uploaded.
   */
  activeFileDownloaded: boolean;
  /**
   * Slice MC.1 (owner decision, 5 Dec 2026): the run pays the signed-in person's own record (one
   * their login is or was linked to). Approving or releasing then needs "This run includes my own
   * pay" ticked; the database refuses without it (MLPOA).
   */
  ownPay: boolean;
}

/** A released payslip of a worker in this run, which an adjustment here may correct. */
export interface CorrectablePayslip {
  id: string;
  workerId: string;
  workerName: string;
  periodEnd: string;
  netKobo: Kobo;
}

/** The display copy of an anomaly's detail, with its site's name (never stored). */
function withSiteName(
  detail: Record<string, unknown>,
  siteNames: ReadonlyMap<string, string>,
): Record<string, unknown> {
  const id = detail.site_id;
  if (typeof id !== "string") return detail;
  return { ...detail, site_name: siteNames.get(id) ?? "A site" };
}

const fullName = (w: { first_name: string; last_name: string }) =>
  `${w.first_name} ${w.last_name}`.trim();

async function profileNames(
  supabase: Client,
  userIds: readonly string[],
): Promise<Map<string, string>> {
  const ids = [...new Set(userIds)];
  const names = new Map<string, string>();
  if (ids.length === 0) return names;
  const { data } = await supabase.from("profiles").select("user_id, full_name").in("user_id", ids);
  for (const p of data ?? []) if (p.full_name) names.set(p.user_id, p.full_name);
  return names;
}

/** Everything the run page shows (a run the caller can't read gives null). */
export async function loadRunDetail(
  supabase: Client,
  organisationId: string,
  runId: string,
): Promise<RunDetail | null> {
  const run = await loadRun(supabase, organisationId, runId);
  if (!run) return null;
  const [reversalRows, original] = await Promise.all([
    supabase
      .from("payroll_runs")
      .select("id, status, created_at")
      .eq("organisation_id", organisationId)
      .eq("reverses_run_id", runId)
      .order("created_at", { ascending: false }),
    run.reversesRunId ? loadRun(supabase, organisationId, run.reversesRunId) : null,
  ]);
  if (reversalRows.error) {
    throw new Error(`Could not read the payroll run (${reversalRows.error.code})`);
  }
  const [
    ruleSet,
    slips,
    anomalies,
    adjustments,
    decisions,
    itemRows,
    chosen,
    leftOut,
    broughtBack,
    nothingDue,
  ] = await Promise.all([
    supabase
      .from("tax_rule_sets")
      .select("name, effective_from, adviser_confirmed_at")
      .eq("organisation_id", organisationId)
      .eq("id", run.ruleSetId)
      .maybeSingle(),
    // Every row of these, however many people the run pays (slice PS.1).
    readAllById(() =>
      supabase
        .from("payslips")
        .select(
          "id, worker_id, employment_type, tax_state, pfa_name, gross_kobo::text, paye_kobo::text, pension_employee_kobo::text, pension_employer_kobo::text, nhf_kobo::text, other_deductions_kobo::text, net_kobo::text, nsitf_kobo::text, itf_kobo::text, employer_cost_kobo::text, carried_forward_kobo::text",
        )
        .eq("organisation_id", organisationId)
        .eq("run_id", runId),
    ),
    // A recalculation writes them all at one moment, so by id is the only order there is.
    readAllById(() =>
      supabase
        .from("payroll_anomalies")
        .select("id, worker_id, code, severity, detail, acknowledged_at, acknowledged_by")
        .eq("organisation_id", organisationId)
        .eq("run_id", runId),
    ),
    readAllById(() =>
      supabase
        .from("payroll_adjustments")
        .select(
          "id, worker_id, kind, label, amount_kobo::text, pensionable, taxable, instalment_number, instalment_count, reason, created_by, created_at, final_pay_item_id",
        )
        .eq("organisation_id", organisationId)
        .eq("run_id", runId),
    ).then((read) => ({ ...read, data: byCreatedAt(read.data) })),
    supabase
      .from("payroll_run_decisions")
      .select("id, decision, reason, actor_id, created_at")
      .eq("organisation_id", organisationId)
      .eq("run_id", runId)
      .order("created_at", { ascending: false }),
    readAllById(() =>
      supabase
        .from("payslip_lines")
        .select("id, payslip_id, code, label, amount_kobo::text, position")
        .eq("organisation_id", organisationId)
        .eq("run_id", runId)
        .in("code", [
          "daily_pay",
          "hourly_pay",
          "overtime",
          "off_day",
          "public_holiday",
          "arrears",
          "leave_deduction",
        ]),
    ).then((read) => ({
      ...read,
      data: read.data.sort((a, b) => a.position - b.position),
    })),
    readAllById(() =>
      supabase
        .from("payroll_run_workers")
        .select("id, worker_id")
        .eq("organisation_id", organisationId)
        .eq("run_id", runId),
    ),
    run.kind === "regular"
      ? loadLeftOut(supabase, organisationId, run.periodStart, run.id)
      : Promise.resolve([]),
    run.kind === "regular"
      ? loadBroughtBack(supabase, organisationId, run.periodStart, run.id)
      : run.kind === "off_cycle"
        ? loadPaidOutside(supabase, organisationId, run.periodStart, run.id)
        : Promise.resolve([]),
    loadNothingDue(supabase, organisationId, run.nothingDue),
  ]);
  for (const r of [slips, anomalies, adjustments, decisions, itemRows, chosen]) {
    if (r.error) throw new Error(`Could not read the payroll run (${r.error.code})`);
  }

  const workerIds = new Set<string>();
  for (const s of slips.data ?? []) workerIds.add(s.worker_id);
  for (const a of anomalies.data ?? []) if (a.worker_id) workerIds.add(a.worker_id);
  for (const a of adjustments.data ?? []) workerIds.add(a.worker_id);
  for (const c of chosen.data ?? []) workerIds.add(c.worker_id);
  for (const a of anomalies.data ?? []) {
    const ids = (a.detail as { worker_ids?: unknown } | null)?.worker_ids;
    if (Array.isArray(ids)) for (const id of ids) if (typeof id === "string") workerIds.add(id);
  }
  const workerRows = new Map<
    string,
    { name: string; staffId: string; jobTitle: string | null; endDate: string | null }
  >();
  const idList = [...workerIds];
  for (let i = 0; i < idList.length; i += 100) {
    const { data, error } = await supabase
      .from("workers")
      .select("id, first_name, last_name, staff_id, job_title, end_date")
      .eq("organisation_id", organisationId)
      .in("id", idList.slice(i, i + 100));
    if (error) throw new Error(`Could not read workers (${error.code})`);
    for (const w of data ?? []) {
      workerRows.set(w.id, {
        name: fullName(w),
        staffId: w.staff_id,
        jobTitle: w.job_title,
        endDate: w.end_date,
      });
    }
  }
  const names = new Map([...workerRows].map(([id, w]) => [id, w.name] as const));
  // Open timesheet days name their site by id only; the name is read here for the screen.
  const siteIds = [
    ...new Set(
      (anomalies.data ?? []).flatMap((a) => {
        const id = (a.detail as { site_id?: unknown } | null)?.site_id;
        return typeof id === "string" ? [id] : [];
      }),
    ),
  ];
  const siteNames = new Map<string, string>();
  for (const some of idParts(siteIds)) {
    const { data: sites } = await supabase
      .from("sites")
      .select("id, name")
      .eq("organisation_id", organisationId)
      .in("id", some);
    for (const site of sites ?? []) siteNames.set(site.id, site.name);
  }
  const people = await profileNames(supabase, [
    run.preparedBy,
    ...(run.submittedBy ? [run.submittedBy] : []),
    ...(run.approvedBy ? [run.approvedBy] : []),
    ...(run.discardedBy ? [run.discardedBy] : []),
    ...(adjustments.data ?? []).map((a) => a.created_by),
    ...(anomalies.data ?? []).flatMap((a) => (a.acknowledged_by ? [a.acknowledged_by] : [])),
    ...(decisions.data ?? []).map((d) => d.actor_id),
  ]);

  const payslips: PayslipRow[] = (slips.data ?? [])
    .map((s) => {
      const w = workerRows.get(s.worker_id);
      return {
        id: s.id,
        workerId: s.worker_id,
        workerName: w?.name ?? "A worker",
        staffId: w?.staffId ?? "",
        jobTitle: w?.jobTitle ?? null,
        employmentType: s.employment_type,
        taxState: s.tax_state,
        pfaName: s.pfa_name,
        grossKobo: toKobo(s.gross_kobo),
        payeKobo: toKobo(s.paye_kobo),
        pensionEmployeeKobo: toKobo(s.pension_employee_kobo),
        pensionEmployerKobo: toKobo(s.pension_employer_kobo),
        nhfKobo: toKobo(s.nhf_kobo),
        otherDeductionsKobo: toKobo(s.other_deductions_kobo),
        netKobo: toKobo(s.net_kobo),
        nsitfKobo: toKobo(s.nsitf_kobo),
        itfKobo: toKobo(s.itf_kobo),
        employerCostKobo: toKobo(s.employer_cost_kobo),
        carriedForwardKobo: toKobo(s.carried_forward_kobo),
      };
    })
    .sort((a, b) => a.workerName.localeCompare(b.workerName));
  const offCycleWorkers: RunWorker[] = (chosen.data ?? [])
    .map((c) => {
      const w = workerRows.get(c.worker_id);
      return {
        id: c.worker_id,
        name: w?.name ?? "A worker",
        staffId: w?.staffId ?? "",
        endDate: w?.endDate ?? null,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  return {
    run,
    leftOut,
    broughtBack,
    nothingDue,
    ruleSet: ruleSet.data
      ? {
          name: ruleSet.data.name,
          effectiveFrom: ruleSet.data.effective_from,
          adviserConfirmed: ruleSet.data.adviser_confirmed_at !== null,
        }
      : null,
    payslips,
    anomalies: (anomalies.data ?? []).map((a) => ({
      id: a.id,
      workerId: a.worker_id,
      workerName: a.worker_id ? (names.get(a.worker_id) ?? "A worker") : null,
      code: a.code,
      severity: a.severity === "blocking" ? "blocking" : "warning",
      detail: withSiteName((a.detail ?? {}) as Record<string, unknown>, siteNames),
      acknowledgedAt: a.acknowledged_at,
      acknowledgedBy: a.acknowledged_by,
    })),
    adjustments: (adjustments.data ?? []).map((a) => ({
      id: a.id,
      workerId: a.worker_id,
      workerName: names.get(a.worker_id) ?? "A worker",
      kind: a.kind === "deduction" ? "deduction" : "earning",
      label: a.label,
      amountKobo: toKobo(a.amount_kobo),
      pensionable: a.pensionable,
      taxable: a.taxable,
      instalmentNumber: a.instalment_number,
      instalmentCount: a.instalment_count,
      reason: a.reason,
      createdBy: a.created_by,
      createdByName: people.get(a.created_by) ?? null,
      createdAt: a.created_at,
      finalPayItemId: a.final_pay_item_id,
    })),
    decisions: (decisions.data ?? []).map((d) => ({
      id: d.id,
      decision:
        (["returned", "approved", "released", "reversed"] as const).find((x) => x === d.decision) ??
        "submitted",
      reason: d.reason,
      actorId: d.actor_id,
      actorName: people.get(d.actor_id) ?? null,
      createdAt: d.created_at,
    })),
    items: (itemRows.data ?? [])
      .map((l) => ({
        payslipId: l.payslip_id,
        workerName: payslips.find((p) => p.id === l.payslip_id)?.workerName ?? "A worker",
        code: l.code,
        label: l.label,
        amountKobo: toKobo(l.amount_kobo),
      }))
      .sort((a, b) => a.workerName.localeCompare(b.workerName)),
    workers:
      run.kind === "off_cycle"
        ? offCycleWorkers
        : payslips.map((p) => ({ id: p.workerId, name: p.workerName, staffId: p.staffId })),
    offCycleWorkers,
    names: new Map([...names, ...[...people].map(([k, v]) => [k, v] as const)]),
    reversals: (reversalRows.data ?? []).map((r) => ({
      id: r.id,
      status: r.status as RunStatus,
      createdAt: r.created_at,
    })),
    original,
    correctable:
      run.status === "draft" && run.kind !== "reversal"
        ? await loadCorrectable(supabase, organisationId, run.id, payslips)
        : [],
    activeFileDownloaded: await activeFileDownloaded(
      supabase,
      organisationId,
      run.kind === "reversal" && run.status === "review"
        ? run.reversesRunId
        : run.kind !== "reversal" && run.status === "approved"
          ? run.id
          : null,
    ),
    ownPay:
      run.status === "review" || run.status === "approved"
        ? await runHasOwnPay(supabase, organisationId, run.id)
        : false,
  };
}

/** Whether the run's active bank file was downloaded (5.4's audited downloads). */
/** Whether the run holds the signed-in person's own pay (public.payroll_run_has_own_pay). */
export async function runHasOwnPay(
  supabase: Client,
  organisationId: string,
  runId: string,
): Promise<boolean> {
  const { data, error } = await supabase.rpc("payroll_run_has_own_pay", {
    p_organisation_id: organisationId,
    p_run_id: runId,
  });
  if (error) throw new Error(`Could not read the payroll run (${error.code})`);
  return data === true;
}

async function activeFileDownloaded(
  supabase: Client,
  organisationId: string,
  runId: string | null,
): Promise<boolean> {
  if (!runId) return false;
  const [batch, downloads] = await Promise.all([
    supabase
      .from("payout_batches")
      .select("id")
      .eq("organisation_id", organisationId)
      .eq("run_id", runId)
      .eq("status", "active")
      .maybeSingle(),
    supabase.rpc("payout_file_downloads", { p_organisation_id: organisationId, p_run_id: runId }),
  ]);
  if (batch.error || !batch.data) return false;
  // A role that can't see downloads (the read refuses) is never offered the reversal anyway.
  if (downloads.error) return false;
  return (downloads.data ?? []).some((d) => d.batch_id === batch.data!.id);
}

/**
 * Released payslips of the run's workers from the 6 latest released runs (not this one), which
 * a correction here may name (slice 5.7a; the database checks again: same worker, released).
 */
async function loadCorrectable(
  supabase: Client,
  organisationId: string,
  runId: string,
  payslips: readonly PayslipRow[],
): Promise<CorrectablePayslip[]> {
  if (payslips.length === 0) return [];
  const { data: runs, error } = await supabase
    .from("payroll_runs")
    .select("id, period_end")
    .eq("organisation_id", organisationId)
    .eq("status", "released")
    .neq("id", runId)
    .order("period_start", { ascending: false })
    .limit(6);
  if (error) throw new Error(`Could not read released runs (${error.code})`);
  if (!runs || runs.length === 0) return [];
  const ends = new Map(runs.map((r) => [r.id, r.period_end] as const));
  const workers = new Map(payslips.map((p) => [p.workerId, p.workerName] as const));
  const out: CorrectablePayslip[] = [];
  const ids = [...workers.keys()];
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error: slipError } = await readAllById(() =>
      supabase
        .from("payslips")
        .select("id, worker_id, run_id, net_kobo::text")
        .eq("organisation_id", organisationId)
        .in("run_id", [...ends.keys()])
        .in("worker_id", ids.slice(i, i + 100)),
    );
    if (slipError) throw new Error(`Could not read released payslips (${slipError.code})`);
    for (const s of data) {
      out.push({
        id: s.id,
        workerId: s.worker_id,
        workerName: workers.get(s.worker_id) ?? "A worker",
        periodEnd: ends.get(s.run_id) ?? "",
        netKobo: toKobo(s.net_kobo),
      });
    }
  }
  return out.sort(
    (a, b) => b.periodEnd.localeCompare(a.periodEnd) || a.workerName.localeCompare(b.workerName),
  );
}

export interface PayslipTrace {
  payslipId: string;
  workerId: string;
  workerName: string;
  trace: StoredTrace;
  lines: { position: number; code: string; kind: string; label: string; amountKobo: Kobo }[];
}

/** One payslip's trace and lines, for Explain. */
export async function loadPayslipTrace(
  supabase: Client,
  organisationId: string,
  payslipId: string,
): Promise<PayslipTrace | null> {
  const [slip, lines] = await Promise.all([
    supabase
      .from("payslips")
      .select("id, worker_id, trace")
      .eq("organisation_id", organisationId)
      .eq("id", payslipId)
      .maybeSingle(),
    supabase
      .from("payslip_lines")
      .select("position, code, kind, label, amount_kobo::text")
      .eq("organisation_id", organisationId)
      .eq("payslip_id", payslipId)
      .order("position"),
  ]);
  if (slip.error) throw new Error(`Could not read the payslip (${slip.error.code})`);
  if (lines.error) throw new Error(`Could not read the payslip (${lines.error.code})`);
  if (!slip.data) return null;
  const { data: worker } = await supabase
    .from("workers")
    .select("first_name, last_name")
    .eq("organisation_id", organisationId)
    .eq("id", slip.data.worker_id)
    .maybeSingle();
  return {
    payslipId: slip.data.id,
    workerId: slip.data.worker_id,
    workerName: worker ? fullName(worker) : "A worker",
    trace: slip.data.trace as unknown as StoredTrace,
    lines: (lines.data ?? []).map((l) => ({
      position: l.position,
      code: l.code,
      kind: l.kind,
      label: l.label,
      amountKobo: toKobo(l.amount_kobo),
    })),
  };
}

export interface RunSummary {
  runs: number;
  /** Off-cycle runs (slice 5.7b) not yet posted or discarded: counts and totals only. */
  offCycleOpen: { runs: number; workers: number; netKobo: string };
  latest: {
    periodStart: string;
    periodEnd: string;
    payDate: string;
    status: RunStatus;
    workers: number;
    anomaliesOpen: number;
    netKobo: string;
    grossKobo: string;
  } | null;
}

/** Counts and totals only (no names with amounts): the capability registry's read. */
export async function loadRunSummary(
  supabase: Client,
  organisationId: string,
): Promise<RunSummary> {
  const runs = await listRuns(supabase, organisationId);
  const open = runs.filter(
    (r) =>
      r.kind === "off_cycle" && r.discardedAt === null && ["draft", "review"].includes(r.status),
  );
  const offCycleOpen = {
    runs: open.length,
    workers: open.reduce((n, r) => n + r.totals.workerCount, 0),
    netKobo: open.reduce((n, r) => n + r.totals.netKobo, 0n).toString(),
  };
  // The latest regular run; off-cycle runs are counted above.
  // Slice PR.1: a discarded draft isn't the latest run.
  const latest = runs.find((r) => r.kind === "regular" && r.discardedAt === null);
  if (!latest) return { runs: runs.length, offCycleOpen, latest: null };
  const { count, error } = await supabase
    .from("payroll_anomalies")
    .select("id", { count: "exact", head: true })
    .eq("organisation_id", organisationId)
    .eq("run_id", latest.id)
    .is("acknowledged_at", null);
  if (error) throw new Error(`Could not count anomalies (${error.code})`);
  return {
    runs: runs.length,
    offCycleOpen,
    latest: {
      periodStart: latest.periodStart,
      periodEnd: latest.periodEnd,
      payDate: latest.payDate,
      status: latest.status,
      workers: latest.totals.workerCount,
      anomaliesOpen: count ?? 0,
      netKobo: latest.totals.netKobo.toString(),
      grossKobo: latest.totals.grossKobo.toString(),
    },
  };
}

/**
 * The earliest start a new pay version may have for a worker who already has one (Phase 1
 * decision 17, slice 5.3): the day after the latest posted pay period once payroll has posted,
 * else today. Owner, hr and finance; null for anyone else (the screen then keeps "today").
 */
export async function loadPayRateEarliestStart(
  supabase: Client,
  organisationId: string,
): Promise<string | null> {
  const { data, error } = await supabase.rpc("pay_rate_earliest_start", {
    p_organisation_id: organisationId,
  });
  if (error || typeof data !== "string") return null;
  return data;
}
