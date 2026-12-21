import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { VerificationStatus } from "@/lib/bank-verification";
import { invoiceReadiness } from "@/lib/billing/invoice-readiness";
import { defaultUpTo } from "@/lib/billing/unbilled";
import {
  peopleGap,
  summariseBlockers,
  type BankFacts,
  type InvoiceBlockers,
  type PayrollMember,
  type PayrollPeopleFacts,
  type VatFacts,
} from "@/lib/setup/readiness";
import { loadVerifications } from "@/server/billing/bank-verification";
import { listClients } from "@/server/business/clients-data";
import { organisationToday } from "@/server/business/contracts-data";
import { loadBillingSettingsSummary } from "@/server/business/invoicing/billing-settings-data";
import { loadUnbilledInputsAndQueue } from "@/server/business/invoicing/unbilled";
import { loadPayrollReadiness } from "@/server/payroll/checks";
import type { Database } from "@/types/db";

import { exists } from "./checklist";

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

/** VAT status and the next invoice number, from Settings > Billing's own read (owner, admin, Finance). */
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
 */
export async function loadInvoiceBlockers(
  supabase: Client,
  organisationId: string,
): Promise<InvoiceBlockers> {
  const today = await organisationToday(supabase, organisationId);
  const [{ inputs, queue }, clients] = await Promise.all([
    loadUnbilledInputsAndQueue(supabase, organisationId, {
      upTo: defaultUpTo(today),
      billToToday: false,
    }),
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

/**
 * The coming run's people and what each is missing, from the payroll readiness check Lira and
 * Home's "Payroll due" row use. Names come back only when `showNames` (a role that sees them on
 * screen); counts always. Nothing about pay, bank accounts or PINs but whether one is missing.
 */
export async function loadPayrollPeople(
  supabase: Client,
  organisationId: string,
  periodStart: string,
  showNames: boolean,
): Promise<PayrollPeopleFacts> {
  const r = await loadPayrollReadiness(supabase, organisationId, periodStart);
  return {
    workers: r.workers,
    missingPayRate: peopleGap(r.workersMissingPayRate, r.people?.missingPayRate, showNames),
    missingBankDetails: peopleGap(
      r.workersMissingBankDetails,
      r.people?.missingBankDetails,
      showNames,
    ),
    missingRsaPin: peopleGap(r.workersMissingRsaPin, r.people?.missingPensionNumber, showNames),
  };
}

/** The company's members as far as payroll approval goes (their own RLS: managers read them). */
export async function loadPayrollMembers(
  supabase: Client,
  organisationId: string,
): Promise<PayrollMember[]> {
  const [members, roles] = await Promise.all([
    supabase
      .from("memberships")
      .select("user_id, custom_role_id, packs, payroll_approver_confirmed_at")
      .eq("organisation_id", organisationId),
    supabase.from("custom_roles").select("id, areas").eq("organisation_id", organisationId),
  ]);
  for (const r of [members, roles]) {
    if (r.error) throw new Error(`Could not read the members (${r.error.code})`);
  }
  const areasOf = new Map((roles.data ?? []).map((r) => [r.id, r.areas]));
  return (members.data ?? []).map((m) => ({
    userId: m.user_id,
    packs: m.packs ?? [],
    confirmed: m.payroll_approver_confirmed_at !== null,
    // A custom role may hide Payroll; a built-in role shows every area.
    payrollShown: m.custom_role_id
      ? (areasOf.get(m.custom_role_id) ?? []).includes("payroll")
      : true,
  }));
}
