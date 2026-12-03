import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { toKobo, type Kobo } from "@/lib/money";
import { fullName } from "@/lib/people";
import {
  belowFloorList,
  countChange,
  headcountChange,
  INTEGRITY_FRAMING,
  minimumWageCheck,
  NAME_LIST_CAP,
  namedList,
  NOT_VISIBLE,
  payrollReadiness,
  SHARED_GROUP_CAP,
  sharedAccountCounts,
  totalsChange,
  workersBelowFloor,
  zeroApprovedDayIds,
  type CountChange,
  type IntegrityChecks,
  type MinimumWageCheck,
  type NamedList,
  type OpenAnomalyCounts,
  type PersonRef,
  type PayrollReadiness,
  type TotalChange,
  type TotalKey,
  type WorkerRecordFacts,
} from "@/lib/payroll/checks";
import { diffRuleSets, parseRuleSet, type FigureChange } from "@/lib/payroll/rule-set";
import { sharedGroups } from "@/lib/payroll/run";
import { organisationToday } from "@/server/business/contracts-data";
import { decryptPii, PiiDecryptError, PiiKeyError } from "@/server/crypto/pii";
import type { Database } from "@/types/db";

import { loadPayInputs, summarisePayInputs, type PayInputsSummary } from "./inputs";
import { listRuns, loadLastPostedRun, type PayrollRunRow } from "./run-data";
import { loadPayrollRules } from "./rule-sets-data";

/**
 * Lira's payroll checks (docs/LIRA.md stage 2 decisions 14, 15, 16 and 23; slice L2.4): four
 * reads for owner, hr and finance (`PAYROLL_READERS`), registered in
 * src/server/capabilities/registry.ts. Since slice L2.R (owner decisions B and C, 3 Dec 2026)
 * each count comes with the names and staff IDs behind it (capped, with a "more" count), and a
 * worker's own pay figure is added only when `seePay` is true: the registry passes
 * `canReadPay(role)`, the check the People and Payroll screens use. Default: no pay.
 *
 * Every query runs with the signed-in member's own client, so row-level security and the
 * database's payroll-reader checks apply exactly as on the payroll screens. Nothing here uses
 * the secret key (the registry test refuses an admin import in this path).
 *
 * The shared-account check (decision 16) compares account numbers on the server only: each paid
 * worker's `workers.bank_account_enc` is read under RLS (owner, hr and finance may already reveal
 * a worker's bank account in full, src/server/people/pii-access.ts), decrypted in memory here,
 * compared, and dropped. Only counts and the names of the workers in each group leave this file;
 * no number, last 4 digits or worker id reaches the model. Never log a decrypted value, the
 * ciphertext or an error's cause.
 */

type Client = SupabaseClient<Database>;

const PAGE = 1000;
const CHUNK = 200;

/** Whether the reader may see pay figures next to names (`canReadPay`). Fails closed. */
export interface CheckOptions {
  seePay?: boolean;
}

/** Name and staff ID per worker, read under the member's own RLS. Never another column. */
async function loadNames(
  supabase: Client,
  organisationId: string,
  workerIds: readonly string[],
): Promise<Map<string, PersonRef>> {
  const out = new Map<string, PersonRef>();
  const ids = [...new Set(workerIds)];
  for (let i = 0; i < ids.length; i += CHUNK) {
    const { data, error } = await supabase
      .from("workers")
      .select("id, first_name, last_name, staff_id")
      .eq("organisation_id", organisationId)
      .in("id", ids.slice(i, i + CHUNK));
    if (error) throw new Error(`Could not read workers (${error.code})`);
    for (const w of data ?? []) out.set(w.id, personOf(w));
  }
  return out;
}

function personOf(w: { first_name: string; last_name: string; staff_id: string }): PersonRef {
  return {
    name: fullName({ firstName: w.first_name, lastName: w.last_name }),
    staffId: w.staff_id,
  };
}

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

/**
 * The period's regular run that isn't reversed or discarded, if there is one. Its pay date and
 * rule set are the ones the readiness and minimum-wage checks use (money review M1).
 */
async function periodRun(
  supabase: Client,
  organisationId: string,
  periodStart: string,
): Promise<PayrollRunRow | null> {
  const runs = await listRuns(supabase, organisationId);
  return (
    runs.find(
      (r) =>
        r.kind === "regular" &&
        r.status !== "reversed" &&
        r.discardedAt === null &&
        r.periodStart === periodStart,
    ) ?? null
  );
}

/**
 * Bank details on file and a line manager named, per worker, and each worker's name and staff ID.
 * No number is read.
 */
async function workerFacts(
  supabase: Client,
  organisationId: string,
  workerIds: readonly string[],
): Promise<{ facts: Map<string, WorkerRecordFacts>; names: Map<string, PersonRef> }> {
  const out = new Map<string, WorkerRecordFacts>();
  const names = new Map<string, PersonRef>();
  for (let i = 0; i < workerIds.length; i += CHUNK) {
    const { data, error } = await supabase
      .from("workers")
      .select(
        "id, first_name, last_name, staff_id, bank_account_last4, line_manager_worker_id, line_manager_membership_id",
      )
      .eq("organisation_id", organisationId)
      .in("id", workerIds.slice(i, i + CHUNK));
    if (error) throw new Error(`Could not read workers (${error.code})`);
    for (const w of data ?? []) {
      out.set(w.id, {
        // workers_bank_pair: the last 4 digits are set exactly when a number is stored.
        bankOnFile: w.bank_account_last4 !== null,
        hasLineManager: w.line_manager_worker_id !== null || w.line_manager_membership_id !== null,
      });
      names.set(w.id, personOf(w));
    }
  }
  return { facts: out, names };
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
  const [{ facts, names }, run] = await Promise.all([
    workerFacts(
      supabase,
      organisationId,
      inputs.workers.map((w) => w.workerId),
    ),
    periodRun(supabase, organisationId, inputs.period.start),
  ]);
  const anomalies = run ? await openAnomalies(supabase, organisationId, run.id) : null;
  return payrollReadiness(
    inputs,
    facts,
    run
      ? { status: run.status, needsRecalculation: run.needsRecalculation, payDate: run.payDate }
      : null,
    anomalies,
    names,
  );
}

// ---------------------------------------------------------------------------
// Decision 15: minimum wage
// ---------------------------------------------------------------------------

export async function loadMinimumWageCheck(
  supabase: Client,
  organisationId: string,
  date?: string,
  { seePay = false }: CheckOptions = {},
): Promise<MinimumWageCheck> {
  const inputs = await loadPayInputs(
    supabase,
    organisationId,
    await dayFor(supabase, organisationId, date),
  );
  // Money review M1: the period's run decides. With a run, its own rule set and pay date (the
  // rule set it was worked out with); without one, the version in force on the period's default
  // pay date, as a new run would pick (PHASE_5 decision 15).
  const run = await periodRun(supabase, organisationId, inputs.period.start);
  const payDate = run ? run.payDate : inputs.period.payDate;
  const rules = await loadPayrollRules(supabase, organisationId, payDate);
  const version =
    run && rules.inForce.id !== run.ruleSetId
      ? await ruleSetVersion(supabase, organisationId, run.ruleSetId)
      : rules.inForce;
  const floor = version.ruleSet.rules.adviser?.minimumWageMonthlyKobo ?? null;
  const below = workersBelowFloor(inputs, floor);
  const names = await loadNames(
    supabase,
    organisationId,
    below.map((b) => b.workerId),
  );
  return minimumWageCheck(
    inputs,
    {
      title: version.name,
      effectiveFrom: version.effectiveFrom,
      saved: rules.stored,
      adviserConfirmed: version.adviserConfirmedAt !== null,
      sourceNote: version.sourceLabel,
      sourceNoteMissing: version.sourceLabel === null,
    },
    floor,
    { date: payDate, from: run ? "run" : "period_default" },
    { belowFloor: belowFloorList(below, names, seePay), payShown: seePay },
  );
}

/** One stored rule set version by id, read under RLS like the Payroll rules screen. */
async function ruleSetVersion(supabase: Client, organisationId: string, id: string) {
  const { data, error } = await supabase
    .from("tax_rule_sets")
    .select("name, effective_from, rules, policy, source_label, adviser_confirmed_at")
    .eq("organisation_id", organisationId)
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(`Could not read a rule set (${error.code})`);
  if (!data) throw new Error("A run's rule set wasn't found");
  return {
    name: data.name,
    effectiveFrom: data.effective_from,
    ruleSet: parseRuleSet(data.name, data.rules, data.policy),
    sourceLabel: data.source_label,
    adviserConfirmedAt: data.adviser_confirmed_at,
  };
}

// ---------------------------------------------------------------------------
// Decision 16: integrity
// ---------------------------------------------------------------------------

/**
 * Workers with a payslip paying more than ₦0 in the run (reversal rows aside), with that
 * payslip's net as the engine saved it (never added up here).
 */
async function paidWorkers(
  supabase: Client,
  organisationId: string,
  runId: string,
): Promise<Map<string, Kobo>> {
  const ids = new Map<string, Kobo>();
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
    for (const r of rows) {
      const net = toKobo(r.net_kobo);
      if (net > 0n && !ids.has(r.worker_id)) ids.set(r.worker_id, net);
    }
    if (rows.length < PAGE) break;
  }
  return new Map([...ids].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

interface AccountCounts {
  /** Null when the encryption key isn't configured, so nothing was compared. */
  shared: IntegrityChecks["sharedAccounts"];
  /** Worker ids grouped by a shared number (the numbers themselves are dropped). */
  sharedIds: string[][];
  withoutLineManager: number;
  withoutLineManagerIds: string[];
  names: Map<string, PersonRef>;
}

/**
 * Reads the paid workers' stored numbers under RLS, decrypts them in memory, compares them and
 * returns counts only (security review L1): the numbers never leave this function. A paid worker
 * RLS doesn't return counts as having no bank details and no line manager, as readiness does
 * (security review I3).
 */
async function compareAccounts(
  supabase: Client,
  organisationId: string,
  workerIds: readonly string[],
): Promise<AccountCounts> {
  const numbers = new Map<string, string>();
  const seen = new Set<string>();
  const names = new Map<string, PersonRef>();
  const noManager: string[] = [];
  const out = { noBankDetails: 0, unreadable: 0, compared: true };
  for (let i = 0; i < workerIds.length; i += CHUNK) {
    const { data, error } = await supabase
      .from("workers")
      .select(
        "id, first_name, last_name, staff_id, bank_account_enc, line_manager_worker_id, line_manager_membership_id",
      )
      .eq("organisation_id", organisationId)
      .in("id", workerIds.slice(i, i + CHUNK));
    // The code only: a message can carry values.
    if (error) throw new Error(`Could not read workers (${error.code})`);
    for (const w of data ?? []) {
      seen.add(w.id);
      names.set(w.id, personOf(w));
      if (w.line_manager_worker_id === null && w.line_manager_membership_id === null) {
        noManager.push(w.id);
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
        numbers.set(w.id, plain.replace(/\s+/g, ""));
      } catch (e) {
        if (e instanceof PiiKeyError) {
          out.compared = false;
          numbers.clear();
        } else if (e instanceof PiiDecryptError) {
          out.unreadable += 1;
        } else {
          // No cause and no message from the original: it could carry a value.
          numbers.clear();
          throw new Error("Bank details could not be checked");
        }
      }
    }
  }
  const missing = workerIds.filter((id) => !seen.has(id));
  out.noBankDetails += missing.length;
  noManager.push(...missing);
  const shared = out.compared
    ? sharedAccountCounts(numbers, out.noBankDetails, out.unreadable)
    : null;
  const sharedIds = out.compared ? sharedGroups(numbers) : [];
  // Drop the numbers as soon as they are counts and groups of ids.
  numbers.clear();
  return {
    shared,
    sharedIds,
    withoutLineManager: noManager.length,
    withoutLineManagerIds: noManager,
    names,
  };
}

const signInCounts = z.object({
  workers: z.number().int().min(0),
  never_signed_in: z.number().int().min(0),
});

export async function loadIntegrityChecks(
  supabase: Client,
  organisationId: string,
  date?: string,
  { seePay = false }: CheckOptions = {},
): Promise<IntegrityChecks> {
  const run = await regularRunFor(supabase, organisationId, date);
  if (!run) {
    return {
      framing: INTEGRITY_FRAMING,
      run: null,
      paidWorkers: 0,
      paidWithZeroApprovedDays: null,
      sharedAccounts: null,
      neverSignedInToWorkerApp: null,
      workerAppUnused: null,
      withoutLineManager: 0,
    };
  }
  const paidNet = await paidWorkers(supabase, organisationId, run.id);
  const paid = [...paidNet.keys()];

  const [inputs, accounts, signIns] = await Promise.all([
    paid.length > 0
      ? loadPayInputs(supabase, organisationId, run.periodStart, paid.slice(0, 2000))
      : null,
    compareAccounts(supabase, organisationId, paid),
    supabase.rpc("lira_run_sign_in_counts", {
      p_organisation_id: organisationId,
      p_run_id: run.id,
    }),
  ]);

  const parsedSignIns = signIns.error ? null : signInCounts.safeParse(signIns.data);
  const never = parsedSignIns?.success ? parsedSignIns.data.never_signed_in : null;

  // A company that records no timesheet days (Shifts off) pays from usual days: no check.
  const zeroIds =
    inputs === null
      ? []
      : inputs.organisation.shiftsEnabled && paid.length <= 2000
        ? zeroApprovedDayIds(paid, inputs.workers, inputs.period)
        : null;
  const { names } = accounts;
  const groups = accounts.sharedIds
    .map((g) =>
      g
        .map((id) => names.get(id) ?? NOT_VISIBLE)
        .sort((a, b) => a.name.localeCompare(b.name, "en")),
    )
    .sort((a, b) => a[0]!.name.localeCompare(b[0]!.name, "en"));

  return {
    framing: INTEGRITY_FRAMING,
    run: {
      periodStart: run.periodStart,
      periodEnd: run.periodEnd,
      payDate: run.payDate,
      status: run.status,
    },
    paidWorkers: paid.length,
    paidWithZeroApprovedDays: zeroIds === null ? null : zeroIds.length,
    sharedAccounts: accounts.shared,
    neverSignedInToWorkerApp: never,
    workerAppUnused: never === null ? null : paid.length > 0 && never === paid.length,
    withoutLineManager: accounts.withoutLineManager,
    people: {
      paidWithZeroApprovedDays: namedList<PersonRef & { netPayKobo?: Kobo }>(
        zeroIds ?? [],
        names,
        NAME_LIST_CAP,
        (id) => (seePay ? { netPayKobo: paidNet.get(id)! } : {}),
      ),
      sharedAccountGroups: {
        groups: groups.slice(0, SHARED_GROUP_CAP),
        more: Math.max(0, groups.length - SHARED_GROUP_CAP),
      },
      withoutLineManager: namedList(accounts.withoutLineManagerIds, names),
    },
    payShown: seePay,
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
  /** Why `totals` is null when both runs exist: the run hasn't been worked out yet. */
  totalsReason: string | null;
  /** Approved timesheet days, minutes, no-shows, leave and holidays in each period, as now. */
  inputs: Record<InputCountKey, CountChange> | null;
  adjustments: { earnings: CountChange; deductions: CountChange; workers: CountChange } | null;
  /** The run's own warnings that explain movement: first pay, final pay, net moved over 10%. */
  runWarnings: { firstPay: number; finalPay: number; netChangedOver10Percent: number } | null;
  ruleSet: { before: string; after: string; changed: boolean; figures: FigureChange[] } | null;
  /**
   * Who joined, left and whose net moved over 10% (slice L2.R): names and staff IDs, with the
   * engine's saved net pay only when the reader may see pay. Null when there is no comparison.
   */
  people?: VariancePeople | null;
  /** Whether pay figures are shown next to names for this reader. */
  payShown?: boolean;
}

export interface VariancePeople {
  /** Paid this run, not in the last posted one; net pay this run. */
  joined: NamedList<PersonRef & { netPayKobo?: Kobo }>;
  /** Paid in the last posted run, not in this one; net pay in that run. */
  left: NamedList<PersonRef & { netPayKobo?: Kobo }>;
  /** The run's own "net changed over 10%" warnings; net before and after as the engine saved. */
  netChangedOver10Percent: NamedList<PersonRef & { netBeforeKobo?: Kobo; netAfterKobo?: Kobo }>;
}

export const VARIANCE_NOTE =
  "Every figure is the payroll engine's: run totals as saved when each run was worked out, percent changes from the engine. Quote the before and after; don't work out differences. When run.needsRecalculation is true, say the run needs working out again before quoting any total, because its totals are out of date.";

export const TOTALS_NOT_WORKED_OUT =
  "This run hasn't been worked out yet, so it has no totals to compare.";

/** Each worker with a payslip in the run, and that payslip's saved net. */
async function payslipWorkers(
  supabase: Client,
  organisationId: string,
  runId: string,
): Promise<Map<string, Kobo>> {
  const ids = new Map<string, Kobo>();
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
    const rows = (data ?? []) as unknown as { worker_id: string; net_kobo: string | null }[];
    for (const r of rows) {
      if (!ids.has(r.worker_id)) ids.set(r.worker_id, toKobo(r.net_kobo ?? "0"));
    }
    if (rows.length < PAGE) break;
  }
  return ids;
}

/** The workers the run's "net changed over 10%" warnings name (the engine's own finding). */
async function netChangeWorkers(
  supabase: Client,
  organisationId: string,
  runId: string,
): Promise<string[]> {
  const { data, error } = await supabase
    .from("payroll_anomalies")
    .select("worker_id")
    .eq("organisation_id", organisationId)
    .eq("run_id", runId)
    .eq("code", "net_change")
    .limit(PAGE);
  if (error) throw new Error(`Could not read anomalies (${error.code})`);
  return [...new Set((data ?? []).flatMap((r) => (r.worker_id ? [r.worker_id] : [])))];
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
  { seePay = false }: CheckOptions = {},
): Promise<RunVariance> {
  const empty: RunVariance = {
    note: VARIANCE_NOTE,
    run: null,
    previous: null,
    headcount: null,
    totals: null,
    totalsReason: null,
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
    netChangeIds,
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
    netChangeWorkers(supabase, organisationId, run.id),
  ]);
  const joinedIds = [...afterIds.keys()].filter((id) => !beforeIds.has(id));
  const leftIds = [...beforeIds.keys()].filter((id) => !afterIds.has(id));
  const names = await loadNames(supabase, organisationId, [
    ...joinedIds,
    ...leftIds,
    ...netChangeIds,
  ]);
  const people: VariancePeople = {
    joined: namedList<PersonRef & { netPayKobo?: Kobo }>(joinedIds, names, NAME_LIST_CAP, (id) =>
      seePay ? { netPayKobo: afterIds.get(id)! } : {},
    ),
    left: namedList<PersonRef & { netPayKobo?: Kobo }>(leftIds, names, NAME_LIST_CAP, (id) =>
      seePay ? { netPayKobo: beforeIds.get(id)! } : {},
    ),
    netChangedOver10Percent: namedList<PersonRef & { netBeforeKobo?: Kobo; netAfterKobo?: Kobo }>(
      netChangeIds,
      names,
      NAME_LIST_CAP,
      (id) => {
        if (!seePay) return {};
        const before = beforeIds.get(id);
        const after = afterIds.get(id);
        return {
          ...(before === undefined ? {} : { netBeforeKobo: before }),
          ...(after === undefined ? {} : { netAfterKobo: after }),
        };
      },
    ),
  };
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
    headcount: headcountChange(beforeIds.keys(), afterIds.keys()),
    // Money review M3: an uncalculated run's saved totals are zero, not a 100% drop.
    totals: run.calculatedAt === null ? null : totalsChange(previous.totals, run.totals),
    totalsReason: run.calculatedAt === null ? TOTALS_NOT_WORKED_OUT : null,
    inputs,
    adjustments: {
      earnings: countChange(beforeAdj.earnings, afterAdj.earnings),
      deductions: countChange(beforeAdj.deductions, afterAdj.deductions),
      workers: countChange(beforeAdj.workers, afterAdj.workers),
    },
    runWarnings: { firstPay, finalPay, netChangedOver10Percent: netChange },
    ruleSet,
    people,
    payShown: seePay,
  };
}
