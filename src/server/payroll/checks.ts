import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { toKobo, type Kobo } from "@/lib/money";
import {
  belowFloorList,
  countChange,
  capIntegrityPeople,
  liraPerson,
  headcountChange,
  INTEGRITY_FRAMING,
  minimumWageCheck,
  INTEGRITY_LIST_CAP,
  namedList,
  payrollReadiness,
  sharedAccountCounts,
  sharedAccountGroups,
  READINESS_LIST_CAP,
  VARIANCE_LIST_CAP,
  VARIANCE_LIST_CAP_WITH_PAY,
  totalsChange,
  payGapPeople,
  workersNotReady,
  type PayGapPeople,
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
import { GAP_NAMES_SHOWN } from "@/lib/setup/readiness";
import { organisationToday } from "@/server/business/contracts-data";
import { decryptPii, PiiDecryptError, PiiKeyError } from "@/server/crypto/pii";
import type { Database } from "@/types/db";

import { loadPayInputs, summarisePayInputs, type PayInputsSummary } from "./inputs";
import { loadLeftOut } from "./pay-exclusions";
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
  /**
   * The reader may read who never signed in (`SIGN_IN_NAME_READERS`, from the session's role;
   * security review L2 on #137). Off by default: no call, no names.
   */
  readSignInNames?: boolean;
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

/** Name and staff ID as Lira may show them: cleaned and capped (`liraPerson`). */
function personOf(w: { first_name: string; last_name: string; staff_id: string }): PersonRef {
  return liraPerson({ firstName: w.first_name, lastName: w.last_name, staffId: w.staff_id });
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

/** The run's problems still open, counted exactly (never by the rows a page happened to read). */
export async function openAnomalies(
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
  return (await loadReadinessParts(supabase, organisationId, date)).readiness;
}

/**
 * The readiness of the period holding `date` and how many of its workers aren't ready to be paid
 * (`workersNotReady`), for Home's "Payroll due" row (slice 11.1), with the first people behind each gap for
 * Home's links (slice 13.1).
 */
export async function loadPayrollNotReady(
  supabase: Client,
  organisationId: string,
  date: string,
): Promise<{ readiness: PayrollReadiness; notReady: number; gaps: PayGapPeople }> {
  const { readiness, inputs, facts, names } = await loadReadinessParts(
    supabase,
    organisationId,
    date,
  );
  return {
    readiness,
    notReady: workersNotReady(inputs, facts),
    gaps: payGapPeople(inputs, facts, names, GAP_NAMES_SHOWN),
  };
}

async function loadReadinessParts(supabase: Client, organisationId: string, date?: string) {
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
  const readiness = payrollReadiness(
    inputs,
    facts,
    run
      ? { status: run.status, needsRecalculation: run.needsRecalculation, payDate: run.payDate }
      : null,
    anomalies,
    names,
  );
  // Slice 12.4: said by name, so nobody left out goes unnoticed.
  if (inputs.notPaidHere.length > 0) {
    readiness.notPaidHere = {
      count: inputs.notPaidHere.length,
      ...namedList(
        inputs.notPaidHere,
        await loadNames(supabase, organisationId, inputs.notPaidHere),
        READINESS_LIST_CAP,
      ),
    };
  }
  return { readiness, inputs, facts, names };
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

/** public.lira_run_never_signed_in (L2.R follow-up): the exact count and the first names. */
const neverSignedInNames = z.object({
  never_signed_in: z.number().int().min(0),
  people: z
    .array(
      z.object({
        first_name: z.string().nullable(),
        last_name: z.string().nullable(),
        staff_id: z.string().nullable(),
      }),
    )
    .max(50),
});

/**
 * Who never signed in, cleaned like every other name (owner, 3 Dec 2026). Null when the database
 * refused the read or gave something unexpected: the count still shows.
 */
function neverSignedInList(result: {
  data: unknown;
  error: unknown;
}): { count: number; list: NamedList } | null {
  if (result.error) return null;
  const parsed = neverSignedInNames.safeParse(result.data);
  if (!parsed.success) return null;
  const people = parsed.data.people.slice(0, INTEGRITY_LIST_CAP).map((p) =>
    liraPerson({
      firstName: p.first_name ?? "",
      lastName: p.last_name ?? "",
      staffId: p.staff_id ?? "",
    }),
  );
  const count = parsed.data.never_signed_in;
  return { count, list: { people, more: Math.max(0, count - people.length) } };
}

export async function loadIntegrityChecks(
  supabase: Client,
  organisationId: string,
  date?: string,
  { seePay = false, readSignInNames = false }: CheckOptions = {},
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
  const counted = parsedSignIns?.success ? parsedSignIns.data.never_signed_in : null;
  const unusedByCount = counted !== null && paid.length > 0 && counted === paid.length;
  // Names only for roles that read sign-ins, and only when some paid worker did sign in: when
  // nobody did, the count says it all (money review L3 on #137).
  const named =
    readSignInNames && counted !== null && counted > 0 && !unusedByCount
      ? neverSignedInList(
          await supabase.rpc("lira_run_never_signed_in", {
            p_organisation_id: organisationId,
            p_run_id: run.id,
            p_limit: INTEGRITY_LIST_CAP,
          }),
        )
      : null;
  // The names read's own count when it worked, so the headline and `more` agree (review L1).
  const never = named ? named.count : counted;

  // A company that records no timesheet days (Shifts off) pays from usual days: no check.
  const zeroIds =
    inputs === null
      ? []
      : inputs.organisation.shiftsEnabled && paid.length <= 2000
        ? zeroApprovedDayIds(paid, inputs.workers, inputs.period)
        : null;
  const { names } = accounts;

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
    people: capIntegrityPeople({
      paidWithZeroApprovedDays: namedList<PersonRef & { netPayKobo?: Kobo }>(
        zeroIds ?? [],
        names,
        INTEGRITY_LIST_CAP,
        (id) => {
          const net = paidNet.get(id);
          return seePay && net !== undefined ? { netPayKobo: net } : {};
        },
      ),
      sharedAccountGroups: sharedAccountGroups(accounts.sharedIds, names),
      withoutLineManager: namedList(accounts.withoutLineManagerIds, names, INTEGRITY_LIST_CAP),
      neverSignedIn: named ? named.list : null,
    }),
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
  /** `paidOutside`: left out because they are now paid outside Metalira, never counted in `left`; `paidHereAgain`: the other way round. */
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
  /**
   * Of those not in this run, who is still here but now paid outside Metalira (slice 12.8), so they
   * aren't said to have left. Only when there is someone.
   */
  paidOutside?: NamedList<PersonRef & { netPayKobo?: Kobo }>;
  /** Paid this run, and left out of the last posted one as paid outside: never in `joined` (12.8c). */
  paidHereAgain?: NamedList<PersonRef & { netPayKobo?: Kobo }>;
  /**
   * The run's own "net changed over 10%" warnings with the engine's stored whole percent; net
   * after as saved, and net before only when the last posted run is the one the engine compared
   * with (money review L1).
   */
  netChangedOver10Percent: NamedList<NetChangePerson>;
}

export interface NetChangePerson extends PersonRef {
  /** The engine's percent change of net pay, from the warning itself. */
  percent: number | null;
  netBeforeKobo?: Kobo;
  netAfterKobo?: Kobo;
}

export const VARIANCE_NOTE =
  "Every figure is the payroll engine's: run totals as saved when each run was worked out, percent changes from the engine. Quote the before and after; don't work out differences. When run.needsRecalculation is true, say the run needs working out again before quoting any total, because its totals are out of date.";

export const TOTALS_NOT_WORKED_OUT =
  "This run hasn't been worked out yet, so it has no totals to compare.";

/** Each worker with a payslip in the run, and that payslip's saved net. */
export async function payslipWorkers(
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

/**
 * The workers the run's "net changed over 10%" warnings name (the engine's own finding), with the
 * engine's stored percent (`detail.percent`). At most `PAGE` rows are read; the caller counts the
 * rest from the warning count.
 */
async function netChangeWorkers(
  supabase: Client,
  organisationId: string,
  runId: string,
): Promise<Map<string, number | null>> {
  const { data, error } = await supabase
    .from("payroll_anomalies")
    .select("worker_id, detail")
    .eq("organisation_id", organisationId)
    .eq("run_id", runId)
    .eq("code", "net_change")
    .order("id")
    .limit(PAGE);
  if (error) throw new Error(`Could not read anomalies (${error.code})`);
  const out = new Map<string, number | null>();
  for (const r of data ?? []) {
    if (!r.worker_id || out.has(r.worker_id)) continue;
    const detail = r.detail as { percent?: unknown } | null;
    const pct = detail && typeof detail.percent === "number" ? detail.percent : null;
    out.set(r.worker_id, pct !== null && Number.isFinite(pct) ? pct : null);
  }
  return out;
}

/**
 * The run the engine compared each worker's net with: the latest regular run of an earlier period
 * (a reversed one gives way to its period's new run), only when it is posted (src/server/payroll/
 * run.ts, loadWorkerHistory). Null when there is none or it isn't posted.
 */
function engineComparisonRunId(runs: readonly PayrollRunRow[], run: PayrollRunRow): string | null {
  const regular = runs
    .filter(
      (r) =>
        r.id !== run.id &&
        r.kind === "regular" &&
        r.periodStart < run.periodStart &&
        // Slice PR.1: as loadWorkerHistory, a discarded draft never stands for its period.
        r.discardedAt === null,
    )
    .sort((a, b) =>
      a.periodStart !== b.periodStart
        ? a.periodStart < b.periodStart
          ? 1
          : -1
        : a.createdAt < b.createdAt
          ? 1
          : a.createdAt > b.createdAt
            ? -1
            : 0,
    );
  const top = regular[0]?.periodStart;
  const atTop = regular.filter((r) => r.periodStart === top);
  const prev = atTop.find((r) => r.status !== "reversed") ?? atTop[0];
  return prev && (prev.status === "approved" || prev.status === "released") ? prev.id : null;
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
    netChanged,
    allRuns,
    leftOut,
    leftOutBefore,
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
    listRuns(supabase, organisationId),
    loadLeftOut(supabase, organisationId, run.periodStart, run.id),
    loadLeftOut(supabase, organisationId, previous.periodStart, previous.id),
  ]);
  const netChangeIds = [...netChanged.keys()];
  // Money review L1: the net before is shown only when it is the run the engine compared with.
  const sameComparison = engineComparisonRunId(allRuns, run) === previous.id;
  const cap = seePay ? VARIANCE_LIST_CAP_WITH_PAY : VARIANCE_LIST_CAP;
  const newIds = [...afterIds.keys()].filter((id) => !beforeIds.has(id));
  const wasOutside = new Set(leftOutBefore.map((p) => p.workerId));
  const joinedIds = newIds.filter((id) => !wasOutside.has(id));
  const againIds = newIds.filter((id) => wasOutside.has(id));
  const gone = [...beforeIds.keys()].filter((id) => !afterIds.has(id));
  const outside = new Set(leftOut.map((p) => p.workerId));
  const leftIds = gone.filter((id) => !outside.has(id));
  const outsideIds = gone.filter((id) => outside.has(id));
  const names = await loadNames(supabase, organisationId, [...newIds, ...gone, ...netChangeIds]);
  const paidLastRun = (ids: readonly string[]) =>
    namedList<PersonRef & { netPayKobo?: Kobo }>(ids, names, cap, (id) => {
      const net = beforeIds.get(id);
      return seePay && net !== undefined ? { netPayKobo: net } : {};
    });
  const paidThisRun = (ids: readonly string[]) =>
    namedList<PersonRef & { netPayKobo?: Kobo }>(ids, names, cap, (id) => {
      const net = afterIds.get(id);
      return seePay && net !== undefined ? { netPayKobo: net } : {};
    });
  const people: VariancePeople = {
    joined: paidThisRun(joinedIds),
    ...(againIds.length > 0 ? { paidHereAgain: paidThisRun(againIds) } : {}),
    left: paidLastRun(leftIds),
    ...(outsideIds.length > 0 ? { paidOutside: paidLastRun(outsideIds) } : {}),
    netChangedOver10Percent: netChangeList(),
  };
  function netChangeList(): VariancePeople["netChangedOver10Percent"] {
    const list = namedList<NetChangePerson>(netChangeIds, names, cap, (id) => {
      const percent = netChanged.get(id) ?? null;
      if (!seePay) return { percent };
      const before = sameComparison ? beforeIds.get(id) : undefined;
      const after = afterIds.get(id);
      return {
        percent,
        ...(before === undefined ? {} : { netBeforeKobo: before }),
        ...(after === undefined ? {} : { netAfterKobo: after }),
      };
    });
    // Money review L2: more than one page of warnings is still counted.
    return { people: list.people, more: Math.max(0, netChange - list.people.length) };
  }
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
    headcount: headcountChange(
      beforeIds.keys(),
      afterIds.keys(),
      outsideIds.length,
      againIds.length,
    ),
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
