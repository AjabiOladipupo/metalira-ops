import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { HAND_METHODS, NO_HAND, type ByHand, type HandMethod } from "@/lib/billing/hand-payments";
import {
  MATCH_LEVELS,
  type MatchClient,
  type MatchLevel,
  type OpenInvoice,
  type ProposedAllocation,
} from "@/lib/billing/matching";
import { formatInvoiceNumber } from "@/lib/billing/numbers";
import { settle, type Settlement } from "@/lib/billing/settlement";
import { toKobo, type Kobo } from "@/lib/money";
import { compareByTime, compareKeys, readAllPages } from "@/server/supabase/read-all";
import type { Database } from "@/types/db";

/**
 * Reads for matching and payments (slice 6.5), always with the signed-in user's own client under
 * RLS:
 * - open invoices and their balances from `invoice_balances` (owner, admin, finance and
 *   ops_manager read invoices and allocations);
 * - waiting credit lines with their narrations, payments and proposals (owner and Finance read
 *   statement lines; payments and proposals owner, admin and Finance);
 * - a counts-and-totals summary for Lira (no narrations, no account numbers).
 * Kobo leave the database as text and stay `bigint` until the page formats them.
 */

type Client = SupabaseClient<Database>;

const kobo = z
  .string()
  .regex(/^-?\d{1,15}$/)
  .transform((v) => toKobo(v));

export class PaymentsReadError extends Error {
  constructor(what: string, code: string | undefined) {
    super(`Could not read ${what} (${code ?? "unknown"})`);
    this.name = "PaymentsReadError";
  }
}

// ---------------------------------------------------------------------------
// Balances
// ---------------------------------------------------------------------------

const BALANCE_COLUMNS =
  "invoice_id, client_id, number, number_value, issue_date, due_date, total_kobo::text, expected_wht_kobo::text, expected_vat_withheld_kobo::text, client_deducts_wht, client_withholds_vat, paid_kobo::text, cash_paid_kobo::text, wht_recorded_kobo::text, vat_withheld_kobo::text, credited_kobo::text, released_kobo::text, outstanding_kobo::text";

const balanceRow = z.object({
  invoice_id: z.uuid(),
  client_id: z.uuid(),
  number: z.string(),
  number_value: z.number().int(),
  issue_date: z.string(),
  due_date: z.string(),
  total_kobo: kobo,
  expected_wht_kobo: kobo,
  expected_vat_withheld_kobo: kobo,
  client_deducts_wht: z.enum(["expected", "not_deducted"]),
  client_withholds_vat: z.boolean(),
  paid_kobo: kobo,
  cash_paid_kobo: kobo,
  wht_recorded_kobo: kobo,
  vat_withheld_kobo: kobo,
  credited_kobo: kobo,
  released_kobo: kobo,
  outstanding_kobo: kobo,
});

export interface InvoiceBalance {
  invoiceId: string;
  clientId: string;
  number: string;
  numberValue: number;
  issueDate: string;
  dueDate: string;
  totalKobo: Kobo;
  expectedWhtKobo: Kobo;
  expectedVatWithheldKobo: Kobo;
  clientDeductsWht: "expected" | "not_deducted";
  clientWithholdsVat: boolean;
  /** Cash and applied client credit. */
  paidKobo: Kobo;
  /** Cash from payments only (a cash-basis report reads this). */
  cashPaidKobo: Kobo;
  whtRecordedKobo: Kobo;
  vatWithheldKobo: Kobo;
  /** Credit notes (slice 6.7), and what they released beyond what was owed. */
  creditedKobo: Kobo;
  releasedKobo: Kobo;
  outstandingKobo: Kobo;
  settlement: Settlement;
  /** Of paidKobo, what a person entered by hand and no bank statement shows (slice 13.8). */
  byHand: ByHand;
}

function balanceOf(raw: unknown, today: string, byHand: ByHand): InvoiceBalance {
  const r = balanceRow.parse(raw);
  return {
    invoiceId: r.invoice_id,
    clientId: r.client_id,
    number: r.number,
    numberValue: r.number_value,
    issueDate: r.issue_date,
    dueDate: r.due_date,
    totalKobo: r.total_kobo,
    expectedWhtKobo: r.expected_wht_kobo,
    expectedVatWithheldKobo: r.expected_vat_withheld_kobo,
    clientDeductsWht: r.client_deducts_wht,
    clientWithholdsVat: r.client_withholds_vat,
    paidKobo: r.paid_kobo,
    cashPaidKobo: r.cash_paid_kobo,
    whtRecordedKobo: r.wht_recorded_kobo,
    vatWithheldKobo: r.vat_withheld_kobo,
    creditedKobo: r.credited_kobo,
    releasedKobo: r.released_kobo,
    outstandingKobo: r.outstanding_kobo,
    byHand,
    settlement: settle(
      {
        totalKobo: r.total_kobo,
        paidKobo: r.paid_kobo,
        whtRecordedKobo: r.wht_recorded_kobo,
        vatWithheldKobo: r.vat_withheld_kobo,
        creditedKobo: r.credited_kobo,
        releasedKobo: r.released_kobo,
        expectedWhtKobo: r.expected_wht_kobo,
        clientDeductsWht: r.client_deducts_wht,
        dueDate: r.due_date,
      },
      today,
    ),
  };
}

const ID_CHUNK = 100;

function chunks<T>(list: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += ID_CHUNK) out.push(list.slice(i, i + ID_CHUNK));
  return out;
}

/** What each invoice was paid by hand and not seen on a statement, for the people who read balances. */
async function loadByHand(supabase: Client, organisationId: string): Promise<Map<string, ByHand>> {
  const { data, error } = await readAllPages(
    (after, limit) => {
      let query = supabase
        .rpc("invoice_hand_paid", { p_organisation_id: organisationId })
        .select("invoice_id, transfer_kobo::text, cash_kobo::text");
      if (after) query = query.gt("invoice_id", after);
      return query.order("invoice_id").limit(limit);
    },
    (r) => r.invoice_id,
  );
  // While a release is going out the app can be a moment ahead of its migration: with no such function
  // there are no entries either. Any other failure is a failure.
  if (error?.code === "PGRST202") return new Map();
  if (error) throw new PaymentsReadError("payments entered by hand", error.code);
  return new Map(
    data.map((r) => [
      r.invoice_id,
      { transferKobo: toKobo(r.transfer_kobo), cashKobo: toKobo(r.cash_kobo) },
    ]),
  );
}

/** Balances of posted invoices: all of them, those of some ids, of one client, or open ones. */
export async function loadInvoiceBalances(
  supabase: Client,
  organisationId: string,
  options: { today: string; invoiceIds?: readonly string[]; clientId?: string; openOnly?: boolean },
): Promise<InvoiceBalance[]> {
  if (options.invoiceIds && options.invoiceIds.length === 0) return [];
  // Long id lists go in chunks, so the query string stays short (money review L10).
  if (options.invoiceIds && options.invoiceIds.length > ID_CHUNK) {
    const parts = await Promise.all(
      chunks(options.invoiceIds).map((invoiceIds) =>
        loadInvoiceBalances(supabase, organisationId, { ...options, invoiceIds }),
      ),
    );
    return parts.flat().sort((a, b) => a.numberValue - b.numberValue);
  }
  // Every row (slice 6.10): the API returns at most 1,000 rows a request, so a company with more
  // posted invoices would otherwise see ageing and balances short. Keyset pages by invoice id,
  // then in number order here.
  const { data, error } = await readAllPages(
    (after, limit) => {
      let query = supabase
        .from("invoice_balances")
        .select(BALANCE_COLUMNS)
        .eq("organisation_id", organisationId);
      if (options.invoiceIds) query = query.in("invoice_id", [...options.invoiceIds]);
      if (options.clientId) query = query.eq("client_id", options.clientId);
      if (options.openOnly) query = query.gt("outstanding_kobo", 0);
      if (after) query = query.gt("invoice_id", after);
      return query.order("invoice_id", { ascending: true }).limit(limit);
    },
    (row) => row.invoice_id ?? "",
  );
  if (error) throw new PaymentsReadError("invoice balances", error.code);
  const byHand =
    data.length > 0 ? await loadByHand(supabase, organisationId) : new Map<string, ByHand>();
  return data
    .map((raw) => balanceOf(raw, options.today, byHand.get(raw.invoice_id ?? "") ?? NO_HAND))
    .sort((a, b) => a.numberValue - b.numberValue || compareKeys(a.invoiceId, b.invoiceId));
}

/** Every client of the company (id and name), read in full (slice 6.10). */
export async function loadClientRows(
  supabase: Client,
  organisationId: string,
): Promise<{ id: string; name: string }[]> {
  const { data, error } = await readAllPages(
    (after, limit) => {
      let query = supabase.from("clients").select("id, name").eq("organisation_id", organisationId);
      if (after) query = query.gt("id", after);
      return query.order("id").limit(limit);
    },
    (c) => c.id,
  );
  if (error) throw new PaymentsReadError("clients", error.code);
  return data;
}

/** Client names by id, for every client of the company. */
export async function loadClientNames(
  supabase: Client,
  organisationId: string,
): Promise<Map<string, string>> {
  return new Map((await loadClientRows(supabase, organisationId)).map((c) => [c.id, c.name]));
}

/** The company's clients by id: name, and legal name where the reader may see it. */
export async function loadMatchClients(
  supabase: Client,
  organisationId: string,
): Promise<MatchClient[]> {
  const [names, billing] = await Promise.all([
    loadClientRows(supabase, organisationId),
    readAllPages(
      (after, limit) => {
        let query = supabase.rpc("client_billing", { p_organisation_id: organisationId });
        if (after) query = query.gt("client_id", after);
        return query.order("client_id").limit(limit);
      },
      (b) => b.client_id,
    ),
  ]);
  const legal = new Map<string, string | null>(
    (billing.error ? [] : billing.data).map((b) => [b.client_id, b.legal_name ?? null]),
  );
  return names.map((c) => ({
    id: c.id,
    name: c.name,
    legalName: legal.get(c.id) ?? null,
  }));
}

/** Open invoices as the matcher reads them. */
export async function loadOpenInvoices(
  supabase: Client,
  organisationId: string,
  today: string,
  clients?: readonly MatchClient[],
): Promise<OpenInvoice[]> {
  const [balances, names] = await Promise.all([
    loadInvoiceBalances(supabase, organisationId, { today, openOnly: true }),
    clients ? Promise.resolve(clients) : loadMatchClients(supabase, organisationId),
  ]);
  const nameOf = new Map(names.map((c) => [c.id, c.name]));
  return balances.map((b) => ({
    id: b.invoiceId,
    numberValue: b.numberValue,
    clientId: b.clientId,
    clientName: nameOf.get(b.clientId) ?? "Client",
    totalKobo: b.totalKobo,
    outstandingKobo: b.outstandingKobo,
    expectedWhtKobo: b.expectedWhtKobo,
    expectedVatWithheldKobo: b.expectedVatWithheldKobo,
    whtRecordedKobo: b.whtRecordedKobo,
    vatWithheldKobo: b.vatWithheldKobo,
    clientDeductsWht: b.clientDeductsWht,
    clientWithholdsVat: b.clientWithholdsVat,
  }));
}

const matchInputs = z.object({
  clients: z.array(z.object({ id: z.uuid(), name: z.string(), legal_name: z.string().nullable() })),
  invoices: z.array(
    balanceRow.pick({
      invoice_id: true,
      number_value: true,
      client_id: true,
      total_kobo: true,
      outstanding_kobo: true,
      expected_wht_kobo: true,
      expected_vat_withheld_kobo: true,
      wht_recorded_kobo: true,
      vat_withheld_kobo: true,
      client_deducts_wht: true,
      client_withholds_vat: true,
    }),
  ),
});

/**
 * The same clients and open invoices read with the secret key (slice 12.0: billing switched on again
 * by an admin or by Metalira support, who may read neither). Nothing of it is shown to them.
 */
export async function loadMatchInputsAsSystem(
  admin: Client,
  organisationId: string,
): Promise<{ clients: MatchClient[]; invoices: OpenInvoice[] }> {
  const { data, error } = await admin.rpc("match_inputs", { p_organisation_id: organisationId });
  if (error) throw new PaymentsReadError("match inputs", error.code);
  const read = matchInputs.parse(data);
  const clients = read.clients.map((c) => ({ id: c.id, name: c.name, legalName: c.legal_name }));
  const nameOf = new Map(clients.map((c) => [c.id, c.name]));
  return {
    clients,
    invoices: read.invoices.map((b) => ({
      id: b.invoice_id,
      numberValue: b.number_value,
      clientId: b.client_id,
      clientName: nameOf.get(b.client_id) ?? "Client",
      totalKobo: b.total_kobo,
      outstandingKobo: b.outstanding_kobo,
      expectedWhtKobo: b.expected_wht_kobo,
      expectedVatWithheldKobo: b.expected_vat_withheld_kobo,
      whtRecordedKobo: b.wht_recorded_kobo,
      vatWithheldKobo: b.vat_withheld_kobo,
      clientDeductsWht: b.client_deducts_wht,
      clientWithholdsVat: b.client_withholds_vat,
    })),
  };
}

// ---------------------------------------------------------------------------
// Credit lines, proposals and payments
// ---------------------------------------------------------------------------

export interface CreditLineView {
  id: string;
  importId: string;
  accountId: string;
  valueDate: string;
  importedAt: string;
  narration: string;
  amountKobo: Kobo;
  bankReference: string | null;
  status: "new" | "suspected_duplicate" | "matched" | "ignored";
  statusReason: string | null;
}

const lineRow = z.object({
  id: z.uuid(),
  import_id: z.uuid(),
  organisation_bank_account_id: z.uuid(),
  value_date: z.string(),
  narration: z.string(),
  amount_kobo: kobo,
  bank_reference: z.string().nullable(),
  status: z.enum(["new", "suspected_duplicate", "matched", "ignored"]),
  status_reason: z.string().nullable(),
  created_at: z.string(),
});

const LINE_COLUMNS =
  "id, import_id, organisation_bank_account_id, value_date, narration, amount_kobo::text, bank_reference, status, status_reason, created_at";

function lineOf(raw: unknown): CreditLineView {
  const r = lineRow.parse(raw);
  return {
    id: r.id,
    importId: r.import_id,
    accountId: r.organisation_bank_account_id,
    valueDate: r.value_date,
    importedAt: r.created_at,
    narration: r.narration,
    amountKobo: r.amount_kobo,
    bankReference: r.bank_reference,
    status: r.status,
    statusReason: r.status_reason,
  };
}

/** Credit lines waiting for a decision (status new), oldest first. Owner and Finance. */
export async function loadWaitingCredits(
  supabase: Client,
  organisationId: string,
  options: { includeSuspected?: boolean } = {},
): Promise<CreditLineView[]> {
  const { data, error } = await supabase
    .from("bank_statement_lines")
    .select(LINE_COLUMNS)
    .eq("organisation_id", organisationId)
    .eq("direction", "credit")
    .in("status", options.includeSuspected ? ["new", "suspected_duplicate"] : ["new"])
    .order("value_date", { ascending: true })
    .order("position", { ascending: true })
    .limit(2000);
  if (error) throw new PaymentsReadError("statement credits", error.code);
  return (data ?? []).map(lineOf);
}

const allocationJson = z.object({
  invoice_id: z.uuid(),
  amount_kobo: z.string().regex(/^\d{1,15}$/),
  wht_kobo: z.string().regex(/^\d{1,15}$/),
  vat_withheld_kobo: z.string().regex(/^\d{1,15}$/),
});

const proposalRow = z.object({
  id: z.uuid(),
  statement_line_id: z.uuid(),
  level: z.enum(MATCH_LEVELS),
  reason: z.string(),
  candidates: z.array(z.object({ invoice_id: z.uuid(), pattern: z.string().nullable() })),
  allocations: z.array(allocationJson).nullable(),
  credit_kept_kobo: kobo,
  client_id: z.uuid().nullable(),
  made_at: z.string(),
});

export interface StoredProposal {
  id: string;
  lineId: string;
  level: MatchLevel;
  reason: string;
  candidateInvoiceIds: string[];
  allocations: ProposedAllocation[] | null;
  creditKeptKobo: Kobo;
  clientId: string | null;
  madeAt: string;
}

/** The newest proposal for each of the given lines. */
export async function loadLatestProposals(
  supabase: Client,
  organisationId: string,
  lineIds: readonly string[],
): Promise<Map<string, StoredProposal>> {
  const out = new Map<string, StoredProposal>();
  for (let i = 0; i < lineIds.length; i += 200) {
    const chunk = lineIds.slice(i, i + 200);
    const { data, error } = await supabase
      .from("match_proposals")
      .select(
        "id, statement_line_id, level, reason, candidates, allocations, credit_kept_kobo::text, client_id, made_at",
      )
      .eq("organisation_id", organisationId)
      .in("statement_line_id", chunk)
      .order("made_at", { ascending: false })
      .order("id", { ascending: false });
    if (error) throw new PaymentsReadError("match proposals", error.code);
    for (const raw of data ?? []) {
      const r = proposalRow.parse(raw);
      if (out.has(r.statement_line_id)) continue;
      out.set(r.statement_line_id, {
        id: r.id,
        lineId: r.statement_line_id,
        level: r.level,
        reason: r.reason,
        candidateInvoiceIds: r.candidates.map((c) => c.invoice_id),
        allocations:
          r.allocations?.map((a) => ({
            invoiceId: a.invoice_id,
            amountKobo: toKobo(a.amount_kobo),
            whtKobo: toKobo(a.wht_kobo),
            vatWithheldKobo: toKobo(a.vat_withheld_kobo),
          })) ?? null,
        creditKeptKobo: r.credit_kept_kobo,
        clientId: r.client_id,
        madeAt: r.made_at,
      });
    }
  }
  return out;
}

export interface AllocationView {
  id: string;
  source: "payment" | "credit";
  paymentId: string | null;
  clientId: string;
  invoiceId: string;
  entry: "allocation" | "reversal";
  reversesId: string | null;
  amountKobo: Kobo;
  whtKobo: Kobo;
  vatWithheldKobo: Kobo;
  confirmation: "auto" | "person";
  actorId: string | null;
  reason: string | null;
  createdAt: string;
  /** For an allocation: whether a reversal row names it. */
  reversed: boolean;
}

const allocationRow = z.object({
  id: z.uuid(),
  source: z.enum(["payment", "credit"]),
  payment_id: z.uuid().nullable(),
  client_id: z.uuid(),
  invoice_id: z.uuid(),
  entry: z.enum(["allocation", "reversal"]),
  reverses_id: z.uuid().nullable(),
  amount_kobo: kobo,
  wht_kobo: kobo,
  vat_withheld_kobo: kobo,
  confirmation: z.enum(["auto", "person"]),
  actor_id: z.uuid().nullable(),
  reason: z.string().nullable(),
  created_at: z.string(),
});

const ALLOCATION_COLUMNS =
  "id, source, payment_id, client_id, invoice_id, entry, reverses_id, amount_kobo::text, wht_kobo::text, vat_withheld_kobo::text, confirmation, actor_id, reason, created_at";

function allocationsOf(rows: unknown[]): AllocationView[] {
  const parsed = rows.map((raw) => allocationRow.parse(raw));
  const reversed = new Set(parsed.flatMap((r) => (r.reverses_id ? [r.reverses_id] : [])));
  return parsed.map((r) => ({
    id: r.id,
    source: r.source,
    paymentId: r.payment_id,
    clientId: r.client_id,
    invoiceId: r.invoice_id,
    entry: r.entry,
    reversesId: r.reverses_id,
    amountKobo: r.amount_kobo,
    whtKobo: r.wht_kobo,
    vatWithheldKobo: r.vat_withheld_kobo,
    confirmation: r.confirmation,
    actorId: r.actor_id,
    reason: r.reason,
    createdAt: r.created_at,
    reversed: reversed.has(r.id),
  }));
}

export interface PaymentView {
  id: string;
  clientId: string;
  /** The bank line it is on: its own, or the one an entry made by hand was linked to. */
  statementLineId: string | null;
  amountKobo: Kobo;
  /** The bank's date once a statement shows it, else the date typed. */
  valueDate: string;
  /** Slice 13.8: `hand` was entered by a person before any statement showed it. */
  source: "statement" | "hand";
  method: HandMethod | null;
  /** The date recorded with the payment. */
  paidOn: string;
  /** On a bank statement. */
  seen: boolean;
  /** An entry made by hand that was reversed: its money never came. */
  reversed: boolean;
  cashChecked: boolean;
  /** Said when it was linked to a credit that looked like another client's. */
  linkNote: string | null;
  confirmation: "auto" | "person";
  ruleVersion: string | null;
  confirmedBy: string | null;
  reason: string | null;
  createdAt: string;
  allocations: AllocationView[];
  creditKeptKobo: Kobo;
  /** Money a reversal put back, waiting to be allocated again. */
  unallocatedKobo: Kobo;
}

const paymentRow = z.object({
  id: z.uuid(),
  client_id: z.uuid(),
  statement_line_id: z.uuid().nullable(),
  source: z.enum(["statement", "hand"]),
  method: z.enum(HAND_METHODS).nullable(),
  paid_on: z.string(),
  seen: z.boolean(),
  reversed: z.boolean(),
  cash_checked: z.boolean(),
  link_note: z.string().nullable(),
  amount_kobo: kobo,
  value_date: z.string(),
  confirmation: z.enum(["auto", "person"]),
  rule_version: z.string().nullable(),
  confirmed_by: z.uuid().nullable(),
  reason: z.string().nullable(),
  created_at: z.string(),
});

/**
 * Payments (newest first) with their allocations and credit kept. Owner, admin and Finance. Those on a
 * bank statement unless `kind` says otherwise (slice 13.8): `open` is money entered by hand that no
 * statement shows and nobody reversed, `reversed` what was
 * entered by hand and taken back.
 */
export async function loadPayments(
  supabase: Client,
  organisationId: string,
  options: {
    clientId?: string;
    paymentIds?: readonly string[];
    limit?: number;
    /** Only payments the bank dates in this span, both days included (slice 13.11). */
    valued?: { from: string; to: string } | null;
    kind?: "seen" | "open" | "reversed";
  } = {},
): Promise<PaymentView[]> {
  if (options.paymentIds && options.paymentIds.length === 0) return [];
  if (options.paymentIds && options.paymentIds.length > ID_CHUNK) {
    const parts = await Promise.all(
      chunks(options.paymentIds).map((paymentIds) =>
        loadPayments(supabase, organisationId, { ...options, paymentIds }),
      ),
    );
    return parts.flat().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  let query = supabase
    .from("payment_facts")
    .select(
      "id, client_id, statement_line_id, source, method, paid_on, seen, reversed, cash_checked, link_note, amount_kobo::text, value_date, confirmation, rule_version, confirmed_by, reason, created_at",
    )
    .eq("organisation_id", organisationId);
  const kind = options.kind ?? "seen";
  if (kind === "seen") query = query.eq("seen", true);
  if (kind === "reversed") query = query.eq("reversed", true);
  if (kind === "open") query = query.eq("seen", false).eq("reversed", false);
  if (options.clientId) query = query.eq("client_id", options.clientId);
  if (options.paymentIds) query = query.in("id", [...options.paymentIds]);
  if (options.valued) {
    query = query.gte("value_date", options.valued.from).lte("value_date", options.valued.to);
  }
  const { data, error } = await query
    .order("created_at", { ascending: false })
    .limit(options.limit ?? 500);
  if (error) throw new PaymentsReadError("payments", error.code);
  const payments = (data ?? []).map((raw) => paymentRow.parse(raw));
  if (payments.length === 0) return [];
  const ids = payments.map((p) => p.id);
  const [allocs, credits] = await Promise.all([
    supabase
      .from("payment_allocations")
      .select(ALLOCATION_COLUMNS)
      .eq("organisation_id", organisationId)
      .in("payment_id", ids)
      .order("created_at"),
    supabase
      .from("client_credit_entries")
      .select("payment_id, amount_kobo::text, kind")
      .eq("organisation_id", organisationId)
      .eq("kind", "overpayment")
      .in("payment_id", ids),
  ]);
  if (allocs.error) throw new PaymentsReadError("allocations", allocs.error.code);
  if (credits.error) throw new PaymentsReadError("client credit", credits.error.code);
  const allocations = allocationsOf(allocs.data ?? []);
  const creditOf = new Map<string, Kobo>();
  for (const c of credits.data ?? []) {
    if (!c.payment_id) continue;
    creditOf.set(c.payment_id, (creditOf.get(c.payment_id) ?? 0n) + toKobo(c.amount_kobo));
  }
  return payments.map((p) => {
    const own = allocations.filter((a) => a.paymentId === p.id);
    const allocated = own.reduce((s, a) => s + a.amountKobo, 0n);
    const credit = creditOf.get(p.id) ?? 0n;
    return {
      id: p.id,
      clientId: p.client_id,
      statementLineId: p.statement_line_id,
      amountKobo: p.amount_kobo,
      valueDate: p.value_date,
      source: p.source,
      method: p.method,
      paidOn: p.paid_on,
      seen: p.seen,
      reversed: p.reversed,
      cashChecked: p.cash_checked,
      linkNote: p.link_note,
      confirmation: p.confirmation,
      ruleVersion: p.rule_version,
      confirmedBy: p.confirmed_by,
      reason: p.reason,
      createdAt: p.created_at,
      allocations: own,
      creditKeptKobo: credit,
      unallocatedKobo: p.reversed ? 0n : p.amount_kobo - allocated - credit,
    };
  });
}

/** Statement lines by id (owner and Finance), for the Matched tab's source line. */
export async function loadLinesById(
  supabase: Client,
  organisationId: string,
  ids: readonly string[],
): Promise<Map<string, CreditLineView>> {
  const out = new Map<string, CreditLineView>();
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await supabase
      .from("bank_statement_lines")
      .select(LINE_COLUMNS)
      .eq("organisation_id", organisationId)
      .in("id", ids.slice(i, i + 200));
    if (error) throw new PaymentsReadError("statement lines", error.code);
    for (const raw of data ?? []) {
      const l = lineOf(raw);
      out.set(l.id, l);
    }
  }
  return out;
}

/** The bank name and last four of each company account, for "GTBank statement". */
export async function loadAccountLabels(
  supabase: Client,
  organisationId: string,
): Promise<Map<string, { bankName: string; last4: string }>> {
  const { data, error } = await supabase
    .from("organisation_bank_accounts")
    .select("id, bank_name, bank_account_last4")
    .eq("organisation_id", organisationId);
  if (error) return new Map();
  return new Map(
    (data ?? []).map((a) => [a.id, { bankName: a.bank_name, last4: a.bank_account_last4 }]),
  );
}

/** A client's credit balance (owner, admin, Finance). */
export async function loadClientCredit(
  supabase: Client,
  organisationId: string,
  clientId?: string,
): Promise<Map<string, Kobo>> {
  // Every entry (slice 6.10, money review M1): a balance from the first 1,000 rows would be wrong.
  const { data, error } = await readAllPages(
    (after, limit) => {
      let query = supabase
        .from("client_credit_entries")
        .select("id, client_id, amount_kobo::text")
        .eq("organisation_id", organisationId);
      if (clientId) query = query.eq("client_id", clientId);
      if (after) query = query.gt("id", after);
      return query.order("id").limit(limit);
    },
    (r) => r.id,
  );
  if (error) throw new PaymentsReadError("client credit", error.code);
  const out = new Map<string, Kobo>();
  for (const r of data) {
    out.set(r.client_id, (out.get(r.client_id) ?? 0n) + toKobo(r.amount_kobo));
  }
  return out;
}

/** Allocations to one client's invoices (owner, admin, Finance, ops_manager). */
export async function loadClientAllocations(
  supabase: Client,
  organisationId: string,
  clientId: string,
): Promise<AllocationView[]> {
  // Every row (slice 6.10), then oldest first with the id as tie-breaker.
  const { data, error } = await readAllPages(
    (after, limit) => {
      let query = supabase
        .from("payment_allocations")
        .select(ALLOCATION_COLUMNS)
        .eq("organisation_id", organisationId)
        .eq("client_id", clientId);
      if (after) query = query.gt("id", after);
      return query.order("id").limit(limit);
    },
    (r) => r.id,
  );
  if (error) throw new PaymentsReadError("allocations", error.code);
  return allocationsOf(
    [...data].sort((a, b) =>
      compareByTime({ at: a.created_at, key: a.id }, { at: b.created_at, key: b.id }),
    ),
  );
}

/** "INV-0412" for an invoice id, from balances already read. */
export function numberOf(balances: ReadonlyMap<string, InvoiceBalance>, invoiceId: string): string {
  const b = balances.get(invoiceId);
  return b ? b.number : "an invoice";
}

export { formatInvoiceNumber };

// ---------------------------------------------------------------------------
// Summary (Lira): counts and totals only
// ---------------------------------------------------------------------------

/** A calendar month, "2026-12". */
export const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

/**
 * The month to read, given the company's `today` ("2026-12-03"): the asked month, or this month
 * when none is asked or the asked one is still to come (nothing has come in yet).
 */
export function monthUpTo(month: string | undefined, today: string): string {
  const thisMonth = today.slice(0, 7);
  return month && month <= thisMonth ? month : thisMonth;
}

export interface MonthIn {
  /** "2026-12". */
  month: string;
  /** Payments confirmed whose bank value date falls in the month. */
  paymentsConfirmed: number;
  paymentsConfirmedAutomatically: number;
  paymentsKobo: string;
}

/** Money entered by hand that no bank statement shows and nobody reversed (slice 13.8). */
export interface EnteredByHand {
  payments: number;
  kobo: string;
}

/**
 * What came in during one month (docs/LIRA.md stage 2 decision 40, L2.3): confirmed payments by
 * the value date on the bank statement, the same rows and the same sum as `paymentsKobo` below,
 * only those dated in `month`.
 */
export function paymentsInMonth(
  payments: readonly { confirmation: string; amount_kobo: string; value_date: string }[],
  month: string,
): MonthIn {
  if (!MONTH_PATTERN.test(month)) throw new RangeError("A month is written 2026-12");
  const inMonth = payments.filter((p) => p.value_date.slice(0, 7) === month);
  return {
    month,
    paymentsConfirmed: inMonth.length,
    paymentsConfirmedAutomatically: inMonth.filter((p) => p.confirmation === "auto").length,
    paymentsKobo: inMonth.reduce((s, p) => s + toKobo(p.amount_kobo), 0n).toString(),
  };
}

const paymentTotal = z.object({
  statement_line_id: z.uuid().nullable(),
  seen: z.boolean(),
  confirmation: z.string(),
  amount_kobo: z.string(),
  value_date: z.string(),
});

export async function loadPaymentsSummary(
  supabase: Client,
  organisationId: string,
  today: string,
  /** The month for "what came in" (L2.3); today's month when left out. */
  month: string = today.slice(0, 7),
) {
  const [balances, proposals, payments] = await Promise.all([
    loadInvoiceBalances(supabase, organisationId, { today }),
    // Every row (slice 6.10), newest proposal first per line below.
    readAllPages(
      (after, limit) => {
        let query = supabase
          .from("match_proposals")
          .select("id, statement_line_id, level, made_at")
          .eq("organisation_id", organisationId);
        if (after) query = query.gt("id", after);
        return query.order("id").limit(limit);
      },
      (p) => p.id,
    ),
    readAllPages(
      (after, limit) => {
        let query = supabase
          .from("payment_facts")
          .select("id, statement_line_id, seen, confirmation, amount_kobo::text, value_date")
          .eq("organisation_id", organisationId)
          .eq("reversed", false);
        if (after) query = query.gt("id", after);
        return query.order("id").limit(limit);
      },
      (p) => p.id ?? "",
    ),
  ]);
  if (proposals.error) throw new PaymentsReadError("match proposals", proposals.error.code);
  if (payments.error) throw new PaymentsReadError("payments", payments.error.code);
  proposals.data.sort((a, b) =>
    compareByTime({ at: b.made_at, key: b.id }, { at: a.made_at, key: a.id }),
  );
  const open = balances.filter((b) => b.outstandingKobo > 0n);
  const overdue = open.filter((b) => b.settlement.overdue);
  const sum = (list: readonly InvoiceBalance[]) =>
    list.reduce((s, b) => s + b.outstandingKobo, 0n).toString();
  // The newest proposal of each credit still waiting (no payment for its line yet).
  // Only money a statement shows is "came in"; what was entered by hand is said apart (slice 13.8).
  const facts = payments.data.map((p) => paymentTotal.parse(p));
  const seen = facts.filter((p) => p.seen);
  const byHand = facts.filter((p) => !p.seen);
  const confirmed = new Set(seen.map((p) => p.statement_line_id));
  const latest = new Map<string, string>();
  for (const p of proposals.data ?? []) {
    if (confirmed.has(p.statement_line_id) || latest.has(p.statement_line_id)) continue;
    latest.set(p.statement_line_id, p.level);
  }
  return {
    openInvoices: open.length,
    outstandingKobo: sum(open),
    overdueInvoices: overdue.length,
    overdueKobo: sum(overdue),
    paidInvoices: balances.filter((b) => b.settlement.status === "paid").length,
    whtVariances: balances.filter((b) => b.settlement.whtVarianceKobo !== null).length,
    paymentsConfirmed: seen.length,
    paymentsConfirmedAutomatically: seen.filter((p) => p.confirmation === "auto").length,
    paymentsKobo: seen.reduce((s, p) => s + toKobo(p.amount_kobo), 0n).toString(),
    /** Left out when there is none, so nothing is said about it. */
    ...(byHand.length > 0
      ? {
          enteredByHandNotOnStatement: {
            payments: byHand.length,
            kobo: byHand.reduce((s, p) => s + toKobo(p.amount_kobo), 0n).toString(),
          } satisfies EnteredByHand,
        }
      : {}),
    /** What came in during `month`, by bank value date (decision 40). */
    cameIn: paymentsInMonth(seen, month),
    /** Credits waiting, by the level of their newest proposal (an ignored line may still count). */
    waitingByLevel: Object.fromEntries(
      MATCH_LEVELS.map((l) => [l, [...latest.values()].filter((v) => v === l).length]),
    ),
  };
}
