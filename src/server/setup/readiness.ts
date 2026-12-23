import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { VerificationStatus } from "@/lib/bank-verification";
import { invoiceReadiness } from "@/lib/billing/invoice-readiness";
import { defaultUpTo } from "@/lib/billing/unbilled";
import {
  EMPTY_GAP,
  GAP_NAMES_SHOWN,
  peopleGap,
  summariseBlockers,
  type PeopleGap,
  type BankFacts,
  type InvoiceBlockers,
  type PayrollMember,
  payrollTeam,
  type PayrollPeopleFacts,
  type PayrollTeam,
  type RunFinishable,
  type VatFacts,
} from "@/lib/setup/readiness";
import { loadVerifications } from "@/server/billing/bank-verification";
import { listClients } from "@/server/business/clients-data";
import { organisationToday } from "@/server/business/contracts-data";
import { loadBillingSettingsSummary } from "@/server/business/invoicing/billing-settings-data";
import {
  liraPerson,
  type PayGapPeople,
  type PayGapPerson,
  type PayrollReadiness,
} from "@/lib/payroll/checks";
import { loadExcludedWorkerIds } from "@/server/payroll/pay-exclusions";
import { readAllPages } from "@/server/supabase/read-all";
import type { Database } from "@/types/db";

import { exists } from "./checklist";
import { payrollNotReadyOnce, unbilledOnce, type MemoStore } from "./shared-reads";

/**
 * The readiness reads behind Home's "Get ready to bill" and "Get ready for payroll" (slice 11.7,
 * docs/PHASE_11.md "11.7"), kept apart from the cards so slice 11.9's `setup.progress` can reuse
 * them: each reads as the signed-in person under their own RLS (never the secret key), returns
 * counts, one-or-zero facts and (for the payroll roles that see them on screen) names, and throws
 * when a read fails, so a caller shows nothing rather than a wrong tick. No amount, no bank or
 * personal number is read or returned: the bank account comes back as "in force" and a status.
 */

type Client = SupabaseClient<Database>;

/** One row each, never a full count: the card only needs to know whether something exists. */
export interface InvoiceState {
  clients: boolean;
  invoiceDrafted: boolean;
  invoicePosted: boolean;
}

export async function loadInvoiceState(
  supabase: Client,
  organisationId: string,
): Promise<InvoiceState> {
  const [clients, drafted, posted] = await Promise.all([
    exists(
      supabase.from("clients").select("id").eq("organisation_id", organisationId).limit(1),
      "clients",
    ),
    exists(
      supabase
        .from("invoices")
        .select("id")
        .eq("organisation_id", organisationId)
        .in("lifecycle", ["draft", "posted"])
        .limit(1),
      "invoices",
    ),
    exists(
      supabase
        .from("invoices")
        .select("id")
        .eq("organisation_id", organisationId)
        .eq("lifecycle", "posted")
        .limit(1),
      "posted invoices",
    ),
  ]);
  return { clients: clients > 0, invoiceDrafted: drafted > 0, invoicePosted: posted > 0 };
}

/** VAT status and the next invoice number, from Settings > Invoice settings's own read (owner, admin, Finance). */
export async function loadVatAndNumbering(
  supabase: Client,
  organisationId: string,
): Promise<{ vat: VatFacts; nextInvoiceNumber: string | null }> {
  const s = await loadBillingSettingsSummary(supabase, organisationId);
  const next = (s.nextNumbers as Record<string, unknown>).invoice;
  return {
    vat: {
      registered: s.vatRegistered,
      registeredFrom: s.vatRegisteredFrom,
      rateInForce: s.vatInForce !== null,
      smallBusinessConfirmed: s.smallBusinessConfirmed,
    },
    nextInvoiceNumber: typeof next === "string" ? next : null,
  };
}

/** Whether a company bank account is in force and its latest verification. Never the number. */
export async function loadBankFacts(
  supabase: Client,
  organisationId: string,
  now: Date = new Date(),
): Promise<BankFacts> {
  const { data, error } = await supabase.rpc("org_bank_account_masked", {
    p_organisation_id: organisationId,
  });
  if (error) throw new Error(`Could not read the company bank account (${error.code})`);
  const account = data?.[0];
  if (!account) return { inForce: false, verification: "none" };
  const states = await loadVerifications(supabase, organisationId, now);
  const status: VerificationStatus | undefined = states.get(account.id)?.latest?.status;
  return { inForce: true, verification: status ?? "none" };
}

/**
 * What stops the next invoice draft, as counts of clients (Lira's `invoices.readiness`, from the
 * same unbilled queue and `invoiceReadiness`). Needs the roles that read Unbilled and Clients.
 * The unbilled queue is the one Home's "Ready to bill" row reads, shared for the request
 * (`unbilledOnce`, review M1), so a Home load reads it once.
 */
export async function loadInvoiceBlockers(
  supabase: Client,
  organisationId: string,
  userId: string,
  store?: MemoStore,
): Promise<InvoiceBlockers> {
  const today = await organisationToday(supabase, organisationId);
  const [{ inputs, queue }, clients] = await Promise.all([
    unbilledOnce(supabase, organisationId, userId, defaultUpTo(today), store),
    listClients(supabase, organisationId),
  ]);
  const contacts = new Map(clients.map((c) => [c.id, c.primaryBillingEmail !== null]));
  return summariseBlockers(invoiceReadiness(inputs, queue, (id) => contacts.get(id)));
}

// ---------------------------------------------------------------------------
// Payroll
// ---------------------------------------------------------------------------

export interface PayrollState {
  workers: boolean;
  anyPayRate: boolean;
  runReleased: boolean;
  runPrepared: boolean;
}

/** One row each: people, a pay rate, a released regular run, any prepared regular run. */
export async function loadPayrollState(
  supabase: Client,
  organisationId: string,
): Promise<PayrollState> {
  const regular = () =>
    supabase
      .from("payroll_runs")
      .select("id")
      .eq("organisation_id", organisationId)
      .eq("kind", "regular")
      .is("discarded_at", null);
  const [workers, rates, released, prepared] = await Promise.all([
    exists(
      supabase.from("workers").select("id").eq("organisation_id", organisationId).limit(1),
      "workers",
    ),
    exists(
      supabase.from("pay_rates").select("id").eq("organisation_id", organisationId).limit(1),
      "pay rates",
    ),
    // A released run that was later reversed still counts: the company has run payroll.
    exists(regular().in("status", ["released", "reversed"]).limit(1), "released runs"),
    exists(regular().limit(1), "payroll runs"),
  ]);
  return {
    workers: workers > 0,
    anyPayRate: rates > 0,
    runReleased: released > 0,
    runPrepared: prepared > 0,
  };
}

/** The people a payroll gap card shows, from a payroll readiness result (names only when allowed). */
export function peopleFromReadiness(
  r: PayrollReadiness,
  showNames: boolean,
  /** The same people with the ids that open their pages (slice 13.1), when they were read. */
  gaps?: PayGapPeople,
): PayrollPeopleFacts {
  const list = (
    withIds: PayGapPerson[] | undefined,
    named: { people: { name: string }[] } | undefined,
  ) => (withIds ? { people: withIds } : named);
  return {
    workers: r.workers,
    missingPayRate: peopleGap(
      r.workersMissingPayRate,
      list(gaps?.missingPayRate, r.people?.missingPayRate),
      showNames,
    ),
    missingBankDetails: peopleGap(
      r.workersMissingBankDetails,
      list(gaps?.missingBankDetails, r.people?.missingBankDetails),
      showNames,
    ),
    missingRsaPin: peopleGap(
      r.workersMissingRsaPin,
      list(gaps?.missingRsaPin, r.people?.missingPensionNumber),
      showNames,
    ),
  };
}

/**
 * The coming run's people and what each is missing, from the payroll readiness check Lira and
 * Home's "Payroll due" row use: the full read, shared for the request with that row
 * (`payrollNotReadyOnce`, review M1). Used only once the pay day is inside Home's window
 * (`PAYROLL_DUE_WINDOW_DAYS`), where "Payroll due" runs it anyway. Names come back only when
 * `showNames` (a role that sees them on screen); counts always. Nothing about pay, bank accounts
 * or PINs but whether one is missing.
 */
export async function loadPayrollPeople(
  supabase: Client,
  organisationId: string,
  userId: string,
  periodStart: string,
  showNames: boolean,
  store?: MemoStore,
): Promise<PayrollPeopleFacts> {
  const { readiness, gaps } = await payrollNotReadyOnce(
    supabase,
    organisationId,
    userId,
    periodStart,
    store,
  );
  return peopleFromReadiness(readiness, showNames, gaps);
}

/**
 * Of the people in the coming period with no bank details in force, how many have details entered
 * that are waiting for a second person, and how many are approved and waiting out the 72 hours
 * (slice 13.1). Counts only.
 */
export async function loadBankChangesOnTheWay(
  supabase: Client,
  organisationId: string,
  period: { start: string; end: string },
): Promise<{ waiting: number; onHold: number }> {
  const { data, error } = await supabase
    .from("bank_detail_changes")
    .select("worker_id, status, workers!inner(bank_account_last4, start_date, end_date)")
    .eq("organisation_id", organisationId)
    .in("status", ["pending", "approved"])
    .is("workers.bank_account_last4", null)
    .lte("workers.start_date", period.end)
    .or(`end_date.is.null,end_date.gte.${period.start}`, { referencedTable: "workers" })
    .limit(1000);
  if (error) throw new Error(`Could not read bank changes (${error.code})`);
  // Slice 12.4: someone paid outside Metalira needs no bank details for this cycle's pay.
  const rows = data ?? [];
  const notPaidHere =
    rows.length > 0
      ? await loadExcludedWorkerIds(supabase, organisationId, period.start)
      : new Set<string>();
  const of = (status: "pending" | "approved") =>
    new Set(
      rows
        .filter((c) => c.status === status && !notPaidHere.has(c.worker_id))
        .map((c) => c.worker_id),
    ).size;
  return { waiting: of("pending"), onHold: of("approved") };
}

type PersonRow = { id: string; first_name: string; last_name: string; staff_id: string };

/** The first few names of a gap, ordered by staff ID, cleaned as the readiness check cleans them. */
function gapOf(count: number, rows: readonly PersonRow[], showNames: boolean): PeopleGap {
  if (count <= 0) return EMPTY_GAP;
  const people = showNames
    ? rows.slice(0, GAP_NAMES_SHOWN).map((w) => ({
        id: w.id,
        ...liraPerson({
          firstName: w.first_name,
          lastName: w.last_name,
          staffId: w.staff_id,
        }),
      }))
    : [];
  return peopleGap(count, { people }, showNames);
}

/**
 * Before the pay day is near: the same three gaps from cheap reads, with no payroll engine and no
 * company-wide read of every worker's pay inputs (review M1). The people are those employed at any
 * time in the coming period (as the engine picks them). A pay rate gap here is "no pay rate at all"
 * (the engine's check also catches a rate that doesn't cover the period; that runs once the pay day
 * is within the window); bank details are the stored last four digits being empty; an RSA PIN is the
 * encrypted column being empty (neither value is read, only whether it is there). Counts are head
 * counts; names are read only when `showNames` and only for a gap that has any, at most three.
 */
export async function loadPayrollPeopleCheap(
  supabase: Client,
  organisationId: string,
  period: { start: string; end: string },
  showNames: boolean,
): Promise<PayrollPeopleFacts> {
  const inPeriod = () =>
    supabase
      .from("workers")
      .select("id", { count: "exact", head: true })
      .eq("organisation_id", organisationId)
      .lte("start_date", period.end)
      .or(`end_date.is.null,end_date.gte.${period.start}`);
  const fail = (what: string, code: string | undefined): never => {
    throw new Error(`Could not read ${what} (${code})`);
  };

  const counted = async (
    what: string,
    column: "bank_account_last4" | "rsa_pin_enc",
  ): Promise<PeopleGap> => {
    const head = await inPeriod().is(column, null);
    if (head.error) return fail(what, head.error.code);
    let count = head.count ?? 0;
    // Slice 12.4: people paid outside Metalira this cycle need nothing for pay day.
    for (let i = 0; count > 0 && i < left.length; i += 100) {
      const out = await inPeriod()
        .is(column, null)
        .in("id", left.slice(i, i + 100));
      if (out.error) return fail(what, out.error.code);
      count -= out.count ?? 0;
    }
    if (count <= 0 || !showNames) return gapOf(count, [], showNames);
    const named = await supabase
      .from("workers")
      .select("id, first_name, last_name, staff_id")
      .eq("organisation_id", organisationId)
      .lte("start_date", period.end)
      .or(`end_date.is.null,end_date.gte.${period.start}`)
      .is(column, null)
      .order("staff_id", { ascending: true })
      .limit(GAP_NAMES_SHOWN + Math.min(left.length, 900));
    if (named.error) return fail(what, named.error.code);
    return gapOf(
      count,
      (named.data ?? []).filter((w) => !notPaidHere.has(w.id)),
      showNames,
    );
  };

  const payRates = async (): Promise<{ workers: number; gap: PeopleGap }> => {
    // One light row for each worker (and at most one rate id), the paging the API needs; no pay
    // figure is selected.
    const { data, error } = await readAllPages(
      (after, limit) => {
        let q = supabase
          .from("workers")
          .select("id, first_name, last_name, staff_id, pay_rates(id)")
          .eq("organisation_id", organisationId)
          .lte("start_date", period.end)
          .or(`end_date.is.null,end_date.gte.${period.start}`);
        if (after !== null) q = q.gt("id", after);
        return q
          .order("id", { ascending: true })
          .limit(limit)
          .limit(1, { referencedTable: "pay_rates" });
      },
      (row) => row.id,
    );
    if (error) return fail("pay rates", error.code);
    const paidHere = data.filter((w) => !notPaidHere.has(w.id));
    const missing = paidHere
      .filter((w) => (w.pay_rates ?? []).length === 0)
      .sort((a, b) => (a.staff_id < b.staff_id ? -1 : a.staff_id > b.staff_id ? 1 : 0));
    return { workers: paidHere.length, gap: gapOf(missing.length, missing, showNames) };
  };

  const notPaidHere = await loadExcludedWorkerIds(supabase, organisationId, period.start);
  const left = [...notPaidHere];
  const [rates, bank, rsa] = await Promise.all([
    payRates(),
    counted("bank details", "bank_account_last4"),
    counted("RSA PINs", "rsa_pin_enc"),
  ]);
  return {
    workers: rates.workers,
    missingPayRate: rates.gap,
    missingBankDetails: bank,
    missingRsaPin: rsa,
  };
}

/** The company's members as far as payroll approval goes (their own RLS: managers read them). */
export async function loadPayrollMembers(
  supabase: Client,
  organisationId: string,
): Promise<PayrollMember[]> {
  const [members, roles] = await Promise.all([
    // Only the packs payroll needs, and every page of them: workers are members too, and the API
    // answers at most 1,000 rows (review M4).
    readAllPages(
      (after, limit) => {
        let q = supabase
          .from("memberships")
          .select("id, user_id, custom_role_id, packs, payroll_approver_confirmed_at")
          .eq("organisation_id", organisationId)
          .overlaps("packs", ["owner", "super_admin", "hr", "finance"]);
        if (after !== null) q = q.gt("id", after);
        return q.order("id", { ascending: true }).limit(limit);
      },
      (m) => m.id,
    ),
    supabase.from("custom_roles").select("id, areas").eq("organisation_id", organisationId),
  ]);
  for (const r of [members, roles]) {
    if (r.error) throw new Error(`Could not read the members (${r.error.code})`);
  }
  const areasOf = new Map((roles.data ?? []).map((r) => [r.id, r.areas]));
  return members.data.map((m) => ({
    userId: m.user_id,
    packs: m.packs ?? [],
    confirmed: m.payroll_approver_confirmed_at !== null,
    // A custom role may hide Payroll; a built-in role shows every area.
    payrollShown: m.custom_role_id
      ? (areasOf.get(m.custom_role_id) ?? []).includes("payroll")
      : true,
  }));
}

/**
 * Whether the company's people can take a payroll run to release, for the Payroll screens (slice
 * 13.1): the checklist's own check. It only explains, so a failed read shows nothing (null).
 */
export async function loadPayrollTeam(
  supabase: Client,
  organisationId: string,
): Promise<PayrollTeam | null> {
  try {
    return payrollTeam(await loadPayrollMembers(supabase, organisationId));
  } catch (e) {
    console.error(`payroll.team_check_failed: ${e instanceof Error ? e.name : "unknown"}`);
    return null;
  }
}

/**
 * Whether the people left can still approve and release this saved run (`payroll_run_finishable`,
 * review M1): advisory, so a failed read shows nothing (null).
 */
export async function loadRunFinishable(
  supabase: Client,
  organisationId: string,
  runId: string,
): Promise<RunFinishable | null> {
  const { data, error } = await supabase.rpc("payroll_run_finishable", {
    p_organisation_id: organisationId,
    p_run_id: runId,
  });
  if (error) {
    console.error(`payroll.run_finishable_failed: ${error.code}`);
    return null;
  }
  return data === "yes" || data === "no_approver" || data === "no_releaser" ? data : null;
}
