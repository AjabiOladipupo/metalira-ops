import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { toKobo } from "@/lib/money";
import {
  countChange,
  headcountChange,
  INTEGRITY_FRAMING,
  minimumWageCheck,
  payrollReadiness,
  sharedAccountCounts,
  totalsChange,
  zeroApprovedDays,
  type CountChange,
  type IntegrityChecks,
  type MinimumWageCheck,
  type OpenAnomalyCounts,
  type PayrollReadiness,
  type TotalChange,
  type TotalKey,
  type WorkerRecordFacts,
} from "@/lib/payroll/checks";
import { diffRuleSets, parseRuleSet, type FigureChange } from "@/lib/payroll/rule-set";
import { organisationToday } from "@/server/business/contracts-data";
import { decryptPii, PiiDecryptError, PiiKeyError } from "@/server/crypto/pii";
import type { Database } from "@/types/db";

import { loadPayInputs, summarisePayInputs, type PayInputsSummary } from "./inputs";
import { listRuns, loadLastPostedRun, type PayrollRunRow } from "./run-data";
import { loadPayrollRules } from "./rule-sets-data";

/**
 * Lira's payroll checks (docs/LIRA.md stage 2 decisions 14, 15, 16 and 23; slice L2.4): four
 * counts-only reads for owner, hr and finance (`PAYROLL_READERS`), registered in
 * src/server/capabilities/registry.ts.
 *
 * Every query runs with the signed-in member's own client, so row-level security and the
 * database's payroll-reader checks apply exactly as on the payroll screens. Nothing here uses
 * the secret key (the registry test refuses an admin import in this path).
 *
 * The shared-account check (decision 16) compares account numbers on the server only: each paid
 * worker's `workers.bank_account_enc` is read under RLS (owner, hr and finance may already reveal
 * a worker's bank account in full, src/server/people/pii-access.ts), decrypted in memory here,
 * compared, and dropped. Only counts leave this file; no number, last 4 digits, worker id or name
 * reaches the model. Never log a decrypted value, the ciphertext or an error's cause.
 */

type Client = SupabaseClient<Database>;

const PAGE = 1000;
const CHUNK = 200;

/** The day the read is about: the one asked, else today in the company's time zone. */
async function dayFor(supabase: Client, organisationId: string, date?: string): Promise<string> {
  return date ?? (await organisationToday(supabase, organisationId));
}

/** The regular run a check reads: the period holding `date`, else the latest one. */
async function regularRunFor(
  supabase: Client,
  organisationId: string,
  date?: string,
): Promise<PayrollRunRow | null> {
  const runs = (await listRuns(supabase, organisationId)).filter(
    (r) => r.kind === "regular" && r.status !== "reversed" && r.discardedAt === null,
  );
  if (!date) return runs[0] ?? null;
  return runs.find((r) => r.periodStart <= date && r.periodEnd >= date) ?? null;
}

async function openAnomalies(
  supabase: Client,
  organisationId: string,
  runId: string,
): Promise<OpenAnomalyCounts> {
  const count = async (severity: "blocking" | "warning") => {
    const { count: n, error } = await supabase
      .from("payroll_anomalies")
      .select("id", { count: "exact", head: true })
      .eq("organisation_id", organisationId)
      .eq("run_id", runId)
      .eq("severity", severity)
      .is("acknowledged_at", null);
    if (error) throw new Error(`Could not count anomalies (${error.code})`);
    return n ?? 0;
  };
  const [blocking, warnings] = await Promise.all([count("blocking"), count("warning")]);
  return { blocking, warnings };
}

/** Bank details on file and a line manager named, per worker. No number is read. */
async function workerFacts(
  supabase: Client,
  organisationId: string,
  workerIds: readonly string[],
): Promise<Map<string, WorkerRecordFacts>> {
  const out = new Map<string, WorkerRecordFacts>();
  for (let i = 0; i < workerIds.length; i += CHUNK) {
    const { data, error } = await supabase
      .from("workers")
      .select("id, bank_account_last4, line_manager_worker_id, line_manager_membership_id")
      .eq("organisation_id", organisationId)
      .in("id", workerIds.slice(i, i + CHUNK));
    if (error) throw new Error(`Could not read workers (${error.code})`);
    for (const w of data ?? []) {
      out.set(w.id, {
        // workers_bank_pair: the last 4 digits are set exactly when a number is stored.
        bankOnFile: w.bank_account_last4 !== null,
        hasLineManager: w.line_manager_worker_id !== null || w.line_manager_membership_id !== null,
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Decision 14: readiness
// ---------------------------------------------------------------------------

export async function loadPayrollReadiness(
  supabase: Client,
  organisationId: string,
  date?: string,
): Promise<PayrollReadiness> {
  const inputs = await loadPayInputs(
    supabase,
    organisationId,
    await dayFor(supabase, organisationId, date),
  );
  const [facts, runs] = await Promise.all([
    workerFacts(
      supabase,
      organisationId,
      inputs.workers.map((w) => w.workerId),
    ),
    listRuns(supabase, organisationId),
  ]);
  const run =
    runs.find(
      (r) =>
        r.kind === "regular" &&
        r.status !== "reversed" &&
        r.discardedAt === null &&
        r.periodStart === inputs.period.start,
    ) ?? null;
  const anomalies = run ? await openAnomalies(supabase, organisationId, run.id) : null;
  return payrollReadiness(
    inputs,
    facts,
    run ? { status: run.status, needsRecalculation: run.needsRecalculation } : null,
    anomalies,
  );
}

// ---------------------------------------------------------------------------
// Decision 15: minimum wage
// ---------------------------------------------------------------------------

export async function loadMinimumWageCheck(
  supabase: Client,
  organisationId: string,
  date?: string,
): Promise<MinimumWageCheck> {
  const inputs = await loadPayInputs(
    supabase,
    organisationId,
    await dayFor(supabase, organisationId, date),
  );
  // The rule set in force on the pay date, as the run uses (PHASE_5 decision 15).
  const rules = await loadPayrollRules(supabase, organisationId, inputs.period.payDate);
  const version = rules.inForce;
  return minimumWageCheck(
    inputs,
    {
      title: version.name,
      effectiveFrom: version.effectiveFrom,
      adviserConfirmed: version.adviserConfirmedAt !== null,
      sourceNote: version.sourceLabel,
      sourceNoteMissing: version.sourceLabel === null,
    },
    version.ruleSet.rules.adviser?.minimumWageMonthlyKobo ?? null,
  );
}

// ---------------------------------------------------------------------------
// Decision 16: integrity
// ---------------------------------------------------------------------------

/** Workers with a payslip paying more than ₦0 in the run (reversal rows aside). */
async function paidWorkerIds(
  supabase: Client,
  organisationId: string,
  runId: string,
): Promise<string[]> {
  const ids = new Set<string>();
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("payslips")
      .select("worker_id, net_kobo::text")
      .eq("organisation_id", organisationId)
      .eq("run_id", runId)
      .eq("sign", 1)
      .order("id")
      .range(from, from + PAGE - 1);
    if (error) throw new Error(`Could not read payslips (${error.code})`);
    const rows = (data ?? []) as unknown as { worker_id: string; net_kobo: string }[];
    for (const r of rows) if (toKobo(r.net_kobo) > 0n) ids.add(r.worker_id);
    if (rows.length < PAGE) break;
  }
  return [...ids].sort();
}

export interface AccountComparison {
  /** Digits by worker id, held only for the comparison. */
  numbers: Map<string, string>;
  noBankDetails: number;
  unreadable: number;
  withoutLineManager: number;
  /** False when the encryption key isn't configured, so nothing was compared. */
  compared: boolean;
}

/**
 * Reads the paid workers' stored numbers under RLS and decrypts them in memory. The map lives
 * only until the caller turns it into counts.
 */
export async function readAccountsForComparison(
  supabase: Client,
  organisationId: string,
  workerIds: readonly string[],
): Promise<AccountComparison> {
  const out: AccountComparison = {
    numbers: new Map(),
    noBankDetails: 0,
    unreadable: 0,
    withoutLineManager: 0,
    compared: true,
  };
  for (let i = 0; i < workerIds.length; i += CHUNK) {
    const { data, error } = await supabase
      .from("workers")
      .select("id, bank_account_enc, line_manager_worker_id, line_manager_membership_id")
      .eq("organisation_id", organisationId)
      .in("id", workerIds.slice(i, i + CHUNK));
    // The code only: a message can carry values.
    if (error) throw new Error(`Could not read workers (${error.code})`);
    for (const w of data ?? []) {
      if (w.line_manager_worker_id === null && w.line_manager_membership_id === null) {
        out.withoutLineManager += 1;
      }
      const enc = w.bank_account_enc as string | null;
      if (enc === null) {
        out.noBankDetails += 1;
        continue;
      }
      if (!out.compared) continue;
      try {
        const plain = decryptPii(enc, {
          organisationId,
          table: "workers",
          column: "bank_account_enc",
          rowId: w.id,
        });
        out.numbers.set(w.id, plain.replace(/\s+/g, ""));
      } catch (e) {
        if (e instanceof PiiKeyError) {
          out.compared = false;
          out.numbers.clear();
        } else if (e instanceof PiiDecryptError) {
          out.unreadable += 1;
        } else {
          throw new Error("Bank details could not be checked");
        }
      }
    }
  }
  return out;
}

const signInCounts = z.object({
  workers: z.number().int().min(0),
  never_signed_in: z.number().int().min(0),
});

export async function loadIntegrityChecks(
  supabase: Client,
  organisationId: string,
  date?: string,
): Promise<IntegrityChecks> {
  const run = await regularRunFor(supabase, organisationId, date);
  if (!run) {
    return {
      framing: INTEGRITY_FRAMING,
      run: null,
      paidWorkers: 0,
      paidWithZeroApprovedDays: null,
      sharedBankAccount: null,
      neverSignedInToWorkerApp: null,
      workerAppUnused: null,
      withoutLineManager: 0,
    };
  }
  const paid = await paidWorkerIds(supabase, organisationId, run.id);

  const [inputs, accounts, signIns] = await Promise.all([
    paid.length > 0
      ? loadPayInputs(supabase, organisationId, run.periodStart, paid.slice(0, 2000))
      : null,
    readAccountsForComparison(supabase, organisationId, paid),
    supabase.rpc("lira_run_sign_in_counts", {
      p_organisation_id: organisationId,
      p_run_id: run.id,
    }),
  ]);

  let shared: IntegrityChecks["sharedBankAccount"] = null;
  if (accounts.compared) {
    shared = sharedAccountCounts(accounts.numbers, accounts.noBankDetails, accounts.unreadable);
  }
  // Drop the numbers as soon as they are counts.
  accounts.numbers.clear();

  const parsedSignIns = signIns.error ? null : signInCounts.safeParse(signIns.data);
  const never = parsedSignIns?.success ? parsedSignIns.data.never_signed_in : null;

  return {
    framing: INTEGRITY_FRAMING,
    run: {
      periodStart: run.periodStart,
      periodEnd: run.periodEnd,
      payDate: run.payDate,
      status: run.status,
    },
    paidWorkers: paid.length,
    // A company that records no timesheet days (Shifts off) pays from usual days: no check.
    paidWithZeroApprovedDays:
      inputs === null
        ? 0
        : inputs.organisation.shiftsEnabled && paid.length <= 2000
          ? zeroApprovedDays(paid, inputs.workers, inputs.period)
          : null,
    sharedBankAccount: shared,
    neverSignedInToWorkerApp: never,
    workerAppUnused: never === null ? null : paid.length > 0 && never === paid.length,
    withoutLineManager: accounts.withoutLineManager,
  };
}

// ---------------------------------------------------------------------------
// Decision 23: variance against the last posted run
// ---------------------------------------------------------------------------

type InputCountKey =
  | "approvedDays"
  | "workedMinutes"
  | "overtimeMinutes"
  | "noShowDays"
  | "approvedLeaveRequests"
  | "publicHolidays"
  | "arrearsDays";

const INPUT_COUNTS: readonly InputCountKey[] = [
  "approvedDays",
  "workedMinutes",
  "overtimeMinutes",
  "noShowDays",
  "approvedLeaveRequests",
  "publicHolidays",
  "arrearsDays",
];

export interface RunVariance {
  note: string;
  run: {
    periodStart: string;
    periodEnd: string;
    payDate: string;
    status: string;
    needsRecalculation: boolean;
  } | null;
  previous: { periodStart: string; periodEnd: string; payDate: string; status: string } | null;
  headcount: ReturnType<typeof headcountChange> | null;
  totals: Record<TotalKey, TotalChange> | null;
  /** Approved timesheet days, minutes, no-shows, leave and holidays in each period, as now. */
  inputs: Record<InputCountKey, CountChange> | null;
  adjustments: { earnings: CountChange; deductions: CountChange; workers: CountChange } | null;
  /** The run's own warnings that explain movement: first pay, final pay, net moved over 10%. */
  runWarnings: { firstPay: number; finalPay: number; netChangedOver10Percent: number } | null;
  ruleSet: { before: string; after: string; changed: boolean; figures: FigureChange[] } | null;
}

export const VARIANCE_NOTE =
  "Every figure is the payroll engine's: run totals as saved when each run was worked out, percent changes from the engine. Quote the before and after; don't work out differences.";

async function payslipWorkers(
  supabase: Client,
  organisationId: string,
  runId: string,
): Promise<Set<string>> {
  const ids = new Set<string>();
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("payslips")
      .select("worker_id")
      .eq("organisation_id", organisationId)
      .eq("run_id", runId)
      .eq("sign", 1)
      .order("id")
      .range(from, from + PAGE - 1);
    if (error) throw new Error(`Could not read payslips (${error.code})`);
    for (const r of data ?? []) ids.add(r.worker_id);
    if ((data ?? []).length < PAGE) break;
  }
  return ids;
}

async function adjustmentCounts(supabase: Client, organisationId: string, runId: string) {
  const rows: { kind: string; worker_id: string }[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("payroll_adjustments")
      .select("kind, worker_id")
      .eq("organisation_id", organisationId)
      .eq("run_id", runId)
      .order("id")
      .range(from, from + PAGE - 1);
    if (error) throw new Error(`Could not read adjustments (${error.code})`);
    rows.push(...(data ?? []));
    if ((data ?? []).length < PAGE) break;
  }
  return {
    earnings: rows.filter((r) => r.kind === "earning").length,
    deductions: rows.filter((r) => r.kind === "deduction").length,
    workers: new Set(rows.map((r) => r.worker_id)).size,
  };
}

async function warningCount(
  supabase: Client,
  organisationId: string,
  runId: string,
  code: string,
): Promise<number> {
  const { count, error } = await supabase
    .from("payroll_anomalies")
    .select("id", { count: "exact", head: true })
    .eq("organisation_id", organisationId)
    .eq("run_id", runId)
    .eq("code", code);
  if (error) throw new Error(`Could not count anomalies (${error.code})`);
  return count ?? 0;
}

async function ruleSetOf(supabase: Client, organisationId: string, id: string) {
  const { data, error } = await supabase
    .from("tax_rule_sets")
    .select("name, rules, policy")
    .eq("organisation_id", organisationId)
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(`Could not read a rule set (${error.code})`);
  if (!data) throw new Error("A run's rule set wasn't found");
  return parseRuleSet(data.name, data.rules, data.policy);
}

const pick = (s: PayInputsSummary, key: InputCountKey) => s[key];

export async function loadRunVariance(
  supabase: Client,
  organisationId: string,
  date?: string,
): Promise<RunVariance> {
  const empty: RunVariance = {
    note: VARIANCE_NOTE,
    run: null,
    previous: null,
    headcount: null,
    totals: null,
    inputs: null,
    adjustments: null,
    runWarnings: null,
    ruleSet: null,
  };
  const run = await regularRunFor(supabase, organisationId, date);
  if (!run) return empty;
  const runPart = {
    periodStart: run.periodStart,
    periodEnd: run.periodEnd,
    payDate: run.payDate,
    status: run.status,
    needsRecalculation: run.needsRecalculation,
  };
  const previous = await loadLastPostedRun(supabase, organisationId, run.periodStart);
  if (!previous) return { ...empty, run: runPart };

  const [
    afterIds,
    beforeIds,
    afterInputs,
    beforeInputs,
    afterAdj,
    beforeAdj,
    firstPay,
    finalPay,
    netChange,
  ] = await Promise.all([
    payslipWorkers(supabase, organisationId, run.id),
    payslipWorkers(supabase, organisationId, previous.id),
    loadPayInputs(supabase, organisationId, run.periodStart),
    loadPayInputs(supabase, organisationId, previous.periodStart),
    adjustmentCounts(supabase, organisationId, run.id),
    adjustmentCounts(supabase, organisationId, previous.id),
    warningCount(supabase, organisationId, run.id, "first_pay"),
    warningCount(supabase, organisationId, run.id, "final_pay"),
    warningCount(supabase, organisationId, run.id, "net_change"),
  ]);
  const after = summarisePayInputs(afterInputs);
  const before = summarisePayInputs(beforeInputs);
  const inputs = Object.fromEntries(
    INPUT_COUNTS.map((k) => [k, countChange(pick(before, k), pick(after, k))]),
  ) as Record<InputCountKey, CountChange>;

  let ruleSet: RunVariance["ruleSet"];
  if (run.ruleSetId === previous.ruleSetId) {
    const same = await ruleSetOf(supabase, organisationId, run.ruleSetId);
    ruleSet = { before: same.name, after: same.name, changed: false, figures: [] };
  } else {
    const [b, a] = await Promise.all([
      ruleSetOf(supabase, organisationId, previous.ruleSetId),
      ruleSetOf(supabase, organisationId, run.ruleSetId),
    ]);
    ruleSet = { before: b.name, after: a.name, changed: true, figures: diffRuleSets(b, a) };
  }

  return {
    note: VARIANCE_NOTE,
    run: runPart,
    previous: {
      periodStart: previous.periodStart,
      periodEnd: previous.periodEnd,
      payDate: previous.payDate,
      status: previous.status,
    },
    headcount: headcountChange(beforeIds, afterIds),
    totals: totalsChange(previous.totals, run.totals),
    inputs,
    adjustments: {
      earnings: countChange(beforeAdj.earnings, afterAdj.earnings),
      deductions: countChange(beforeAdj.deductions, afterAdj.deductions),
      workers: countChange(beforeAdj.workers, afterAdj.workers),
    },
    runWarnings: { firstPay, finalPay, netChangedOver10Percent: netChange },
    ruleSet,
  };
}
