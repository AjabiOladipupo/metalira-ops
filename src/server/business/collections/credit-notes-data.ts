import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import {
  allocationExpectedWht,
  type CreditableInvoice,
  type CreditableLineKind,
  type WhtNoteState,
} from "@/lib/billing/credit-notes";
import { evidenceFigures } from "@/lib/billing/withholding-evidence";
import { toKobo, type Kobo } from "@/lib/money";
import { compareKeys, readAllPages, readAllById } from "@/server/supabase/read-all";
import type { Database } from "@/types/db";

import { parseDepositFacts } from "@/server/business/invoicing/invoice-drafts";

import { loadClientNames, loadInvoiceBalances, type InvoiceBalance } from "./payments-data";

/**
 * Reads for credit notes, client credit refunds and the WHT credit-note tracker (slice 6.7),
 * always with the signed-in user's own client under RLS: owner, admin and Finance read credit
 * notes, refunds and WHT credit notes; statement lines (refund matching) are the owner's and
 * Finance's. Kobo leave the database as text and stay `bigint`.
 */

type Client = SupabaseClient<Database>;

export class CreditReadError extends Error {
  constructor(what: string, code: string | undefined) {
    super(`Could not read ${what} (${code ?? "unknown"})`);
    this.name = "CreditReadError";
  }
}

const kobo = z
  .string()
  .regex(/^-?\d{1,15}$/)
  .transform((v) => toKobo(v));

// ---------------------------------------------------------------------------
// A posted invoice, as a credit note reads it
// ---------------------------------------------------------------------------

export interface CreditableInvoiceView {
  invoiceId: string;
  number: string;
  clientId: string;
  clientName: string;
  /** The invoice's kind: a deposit invoice is credited only for what no final invoice deducts. */
  invoiceKind: "regular" | "deposit";
  invoice: CreditableInvoice;
  /** Standing sources (Work Units and day ranges) per line, freed by "bill again". */
  standingSources: Map<string, number>;
  /** WHT and VAT withheld earlier credit notes kept (for the release preview). */
  whtKeptKobo: Kobo;
  vatKeptKobo: Kobo;
  balance: InvoiceBalance | null;
}

const invoiceRow = z.object({
  id: z.uuid(),
  lifecycle: z.enum(["draft", "posted", "discarded"]),
  number: z.string().nullable(),
  client_id: z.uuid(),
  vat_treatment: z.enum(["standard", "exempt", "zero_rated", "not_registered", "not_charged"]),
  vat_rate_bps: z.number().int(),
  vat_kobo: kobo,
  expected_wht_kobo: kobo,
  client_deducts_wht: z.enum(["expected", "not_deducted"]),
  client_withholds_vat: z.boolean(),
  clients: z.object({ name: z.string() }).nullable(),
  // FP.5: a deposit invoice is credited only as far as no final invoice deducts it.
  kind: z.enum(["regular", "deposit"]),
  contract_id: z.uuid(),
});

const lineRow = z.object({
  id: z.uuid(),
  position: z.number().int(),
  kind: z.enum([
    "work",
    "overtime",
    "fixed",
    "job",
    "manual",
    "deposit",
    "deposit_deduction",
    "cost",
    "milestone",
  ]),
  description: z.string(),
  amount_kobo: kobo,
  expected_wht_kobo: kobo,
  wht_rate_bps: z.number().int(),
  vatable: z.boolean(),
});

/** A posted invoice with what earlier credit notes took off each line, or null. */
export async function loadCreditableInvoice(
  supabase: Client,
  organisationId: string,
  invoiceId: string,
  today: string,
): Promise<CreditableInvoiceView | null> {
  const [head, lines, credited, notes, sources] = await Promise.all([
    supabase
      .from("invoices")
      .select(
        "id, lifecycle, number, client_id, vat_treatment, vat_rate_bps, vat_kobo::text, expected_wht_kobo::text, client_deducts_wht, client_withholds_vat, clients(name), kind, contract_id",
      )
      .eq("organisation_id", organisationId)
      .eq("id", invoiceId)
      .maybeSingle(),
    supabase
      .from("invoice_lines")
      .select(
        "id, position, kind, description, amount_kobo::text, expected_wht_kobo::text, wht_rate_bps, vatable",
      )
      .eq("organisation_id", organisationId)
      .eq("invoice_id", invoiceId)
      .order("position"),
    supabase
      .from("credit_note_lines")
      .select("invoice_line_id, amount_kobo::text, expected_wht_kobo::text")
      .eq("organisation_id", organisationId)
      .eq("invoice_id", invoiceId),
    supabase
      .from("credit_notes")
      .select("vat_kobo::text, expected_wht_kobo::text, wht_kept_kobo::text, vat_kept_kobo::text")
      .eq("organisation_id", organisationId)
      .eq("invoice_id", invoiceId),
    readAllById(() =>
      supabase
        .from("invoice_line_sources")
        .select("id, line_id")
        .eq("organisation_id", organisationId)
        .eq("invoice_id", invoiceId)
        .eq("stands", true),
    ),
  ]);
  if (head.error) throw new CreditReadError("the invoice", head.error.code);
  if (lines.error) throw new CreditReadError("the invoice lines", lines.error.code);
  if (credited.error) throw new CreditReadError("credit note lines", credited.error.code);
  if (notes.error) throw new CreditReadError("credit notes", notes.error.code);
  if (sources.error) throw new CreditReadError("invoice sources", sources.error.code);
  if (!head.data) return null;
  const h = invoiceRow.parse(head.data);
  if (h.lifecycle !== "posted" || !h.number) return null;

  const creditedOf = new Map<string, { amount: Kobo; wht: Kobo }>();
  for (const raw of credited.data ?? []) {
    const amount = toKobo(raw.amount_kobo);
    const wht = toKobo(raw.expected_wht_kobo);
    const prev = creditedOf.get(raw.invoice_line_id) ?? { amount: 0n, wht: 0n };
    creditedOf.set(raw.invoice_line_id, { amount: prev.amount - amount, wht: prev.wht - wht });
  }
  let creditedVat = 0n;
  let creditedWht = 0n;
  let whtKept = 0n;
  let vatKept = 0n;
  for (const n of notes.data ?? []) {
    creditedVat -= toKobo(n.vat_kobo);
    creditedWht -= toKobo(n.expected_wht_kobo);
    whtKept += toKobo(n.wht_kept_kobo);
    vatKept += toKobo(n.vat_kept_kobo);
  }
  const standingSources = new Map<string, number>();
  for (const s of sources.data ?? []) {
    standingSources.set(s.line_id, (standingSources.get(s.line_id) ?? 0) + 1);
  }
  const [balance] = await loadInvoiceBalances(supabase, organisationId, {
    today,
    invoiceIds: [h.id],
  });
  // FP.5: what is left of a deposit (not deducted on any final invoice). Read where the role
  // reads invoices; otherwise the database's own check (MLDP5) is the only one.
  let depositAvailableKobo: Kobo | undefined;
  let depositLeft: { depositVatLeftKobo: Kobo; depositWhtLeftKobo: Kobo } | undefined;
  if (h.kind === "deposit") {
    const { data, error } = await supabase.rpc("invoice_contract_deposits", {
      p_organisation_id: organisationId,
      p_contract_id: h.contract_id,
    });
    if (!error) {
      const mine = parseDepositFacts(data).find((f) => f.invoiceId === h.id);
      depositAvailableKobo = mine?.availableKobo ?? 0n;
      // Money review M1: the VAT and WHT left of it, which a credit of the rest takes exactly.
      depositLeft = {
        depositVatLeftKobo: mine?.vatLeftKobo ?? 0n,
        depositWhtLeftKobo: mine?.whtLeftKobo ?? 0n,
      };
    }
  }
  return {
    invoiceId: h.id,
    number: h.number,
    clientId: h.client_id,
    clientName: h.clients?.name ?? "the client",
    invoiceKind: h.kind,
    standingSources,
    whtKeptKobo: whtKept,
    vatKeptKobo: vatKept,
    balance: balance ?? null,
    invoice: {
      vatTreatment: h.vat_treatment,
      vatRateBps: h.vat_rate_bps,
      vatKobo: h.vat_kobo,
      expectedWhtKobo: h.expected_wht_kobo,
      clientDeductsWht: h.client_deducts_wht,
      clientWithholdsVat: h.client_withholds_vat,
      creditedVatKobo: creditedVat,
      creditedWhtKobo: creditedWht,
      ...(depositAvailableKobo !== undefined ? { depositAvailableKobo } : {}),
      ...(depositLeft ?? {}),
      lines: (lines.data ?? []).map((raw) => {
        const l = lineRow.parse(raw);
        const c = creditedOf.get(l.id) ?? { amount: 0n, wht: 0n };
        return {
          id: l.id,
          position: l.position,
          kind: l.kind as CreditableLineKind,
          description: l.description,
          amountKobo: l.amount_kobo,
          expectedWhtKobo: l.expected_wht_kobo,
          whtRateBps: l.wht_rate_bps,
          vatable: l.vatable,
          creditedKobo: c.amount,
          creditedWhtKobo: c.wht,
        };
      }),
    },
  };
}

// ---------------------------------------------------------------------------
// Credit notes
// ---------------------------------------------------------------------------

export interface CreditNoteView {
  id: string;
  number: string;
  invoiceId: string;
  invoiceNumber: string;
  clientId: string;
  clientName: string;
  issueDate: string;
  reason: string;
  subtotalKobo: Kobo;
  vatKobo: Kobo;
  totalKobo: Kobo;
  expectedWhtKobo: Kobo;
  whtKeptKobo: Kobo;
  vatKeptKobo: Kobo;
  toCreditKobo: Kobo;
  linesCredited: number;
  billedAgain: number;
  hasPdf: boolean;
  createdAt: string;
}

const noteRow = z.object({
  id: z.uuid(),
  number: z.string(),
  invoice_id: z.uuid(),
  client_id: z.uuid(),
  issue_date: z.string(),
  reason: z.string(),
  subtotal_kobo: kobo,
  vat_kobo: kobo,
  total_kobo: kobo,
  expected_wht_kobo: kobo,
  wht_kept_kobo: kobo,
  vat_kept_kobo: kobo,
  to_credit_kobo: kobo,
  created_at: z.string(),
  // Credit notes reach their client through the invoice (no direct foreign key to clients).
  invoices: z
    .object({
      number: z.string().nullable(),
      clients: z.object({ name: z.string() }).nullable(),
    })
    .nullable(),
});

/** Credit notes, newest first: all, of one invoice or of one client. Owner, admin, Finance. */
export async function listCreditNotes(
  supabase: Client,
  organisationId: string,
  options: { invoiceId?: string; clientId?: string; limit?: number } = {},
): Promise<CreditNoteView[]> {
  let query = supabase
    .from("credit_notes")
    .select(
      "id, number, invoice_id, client_id, issue_date, reason, subtotal_kobo::text, vat_kobo::text, total_kobo::text, expected_wht_kobo::text, wht_kept_kobo::text, vat_kept_kobo::text, to_credit_kobo::text, created_at, invoices(number, clients(name))",
    )
    .eq("organisation_id", organisationId);
  if (options.invoiceId) query = query.eq("invoice_id", options.invoiceId);
  if (options.clientId) query = query.eq("client_id", options.clientId);
  const { data, error } = await query
    .order("number_value", { ascending: false })
    .limit(options.limit ?? 200);
  if (error) throw new CreditReadError("credit notes", error.code);
  const notes = (data ?? []).map((raw) => noteRow.parse(raw));
  if (notes.length === 0) return [];
  const ids = notes.map((n) => n.id);
  const [lines, docs] = await Promise.all([
    supabase
      .from("credit_note_lines")
      .select("credit_note_id, bill_again")
      .eq("organisation_id", organisationId)
      .in("credit_note_id", ids),
    supabase
      .from("credit_note_documents")
      .select("credit_note_id")
      .eq("organisation_id", organisationId)
      .in("credit_note_id", ids),
  ]);
  if (lines.error) throw new CreditReadError("credit note lines", lines.error.code);
  if (docs.error) throw new CreditReadError("credit note documents", docs.error.code);
  const withPdf = new Set((docs.data ?? []).map((d) => d.credit_note_id));
  return notes.map((n) => {
    const own = (lines.data ?? []).filter((l) => l.credit_note_id === n.id);
    return {
      id: n.id,
      number: n.number,
      invoiceId: n.invoice_id,
      invoiceNumber: n.invoices?.number ?? "",
      clientId: n.client_id,
      clientName: n.invoices?.clients?.name ?? "Client",
      issueDate: n.issue_date,
      reason: n.reason,
      subtotalKobo: n.subtotal_kobo,
      vatKobo: n.vat_kobo,
      totalKobo: n.total_kobo,
      expectedWhtKobo: n.expected_wht_kobo,
      whtKeptKobo: n.wht_kept_kobo,
      vatKeptKobo: n.vat_kept_kobo,
      toCreditKobo: n.to_credit_kobo,
      linesCredited: own.length,
      billedAgain: own.filter((l) => l.bill_again).length,
      hasPdf: withPdf.has(n.id),
      createdAt: n.created_at,
    };
  });
}

// ---------------------------------------------------------------------------
// Client credit: ledger and refunds
// ---------------------------------------------------------------------------

export interface RefundView {
  id: string;
  clientId: string;
  amountKobo: Kobo;
  paidOn: string;
  reference: string;
  reason: string | null;
  createdAt: string;
  matchedLineId: string | null;
}

const refundRow = z.object({
  id: z.uuid(),
  client_id: z.uuid(),
  amount_kobo: kobo,
  paid_on: z.string(),
  reference: z.string(),
  reason: z.string().nullable(),
  created_at: z.string(),
});

/** A client's refunds of credit, newest first, with the debit each was matched to. */
export async function loadRefunds(
  supabase: Client,
  organisationId: string,
  options: { clientId?: string; refundIds?: readonly string[] } = {},
): Promise<RefundView[]> {
  let query = supabase
    .from("client_credit_refunds")
    .select("id, client_id, amount_kobo::text, paid_on, reference, reason, created_at")
    .eq("organisation_id", organisationId);
  if (options.clientId) query = query.eq("client_id", options.clientId);
  if (options.refundIds) query = query.in("id", [...options.refundIds]);
  const { data, error } = await query.order("created_at", { ascending: false }).limit(200);
  if (error) throw new CreditReadError("refunds", error.code);
  const refunds = (data ?? []).map((raw) => refundRow.parse(raw));
  if (refunds.length === 0) return [];
  const { data: matches, error: matchError } = await supabase
    .from("credit_refund_matches")
    .select("refund_id, statement_line_id")
    .eq("organisation_id", organisationId)
    .in(
      "refund_id",
      refunds.map((r) => r.id),
    );
  if (matchError) throw new CreditReadError("refund matches", matchError.code);
  const lineOf = new Map((matches ?? []).map((m) => [m.refund_id, m.statement_line_id]));
  return refunds.map((r) => ({
    id: r.id,
    clientId: r.client_id,
    amountKobo: r.amount_kobo,
    paidOn: r.paid_on,
    reference: r.reference,
    reason: r.reason,
    createdAt: r.created_at,
    matchedLineId: lineOf.get(r.id) ?? null,
  }));
}

export interface DebitCandidate {
  id: string;
  valueDate: string;
  amountKobo: Kobo;
}

/**
 * Debits that could pay a refund: money out, waiting, the same amount, dated on the day paid or
 * up to 10 days after. Owner and Finance (statement lines); nothing for anyone else. No narration.
 */
export async function loadRefundDebits(
  supabase: Client,
  organisationId: string,
  refund: Pick<RefundView, "amountKobo" | "paidOn">,
  addDays: (date: string, days: number) => string,
): Promise<DebitCandidate[]> {
  const { data, error } = await supabase
    .from("bank_statement_lines")
    .select("id, value_date, amount_kobo::text")
    .eq("organisation_id", organisationId)
    .eq("direction", "debit")
    .eq("status", "new")
    // A bank charge is never matched (slice 6.4c).
    .neq("kind", "bank_charge")
    // Kobo go to PostgREST as text, never through a number.
    .eq("amount_kobo", refund.amountKobo.toString() as unknown as number)
    .gte("value_date", refund.paidOn)
    .lte("value_date", addDays(refund.paidOn, 10))
    .order("value_date")
    .limit(20);
  if (error) return [];
  return (data ?? []).map((d) => ({
    id: d.id,
    valueDate: d.value_date,
    amountKobo: toKobo(d.amount_kobo),
  }));
}

// ---------------------------------------------------------------------------
// The WHT credit-note tracker
// ---------------------------------------------------------------------------

export interface WhtTrackerRow {
  allocationId: string;
  clientId: string;
  clientName: string;
  invoiceId: string;
  invoiceNumber: string;
  /** The day the client's payment reached the bank (or the day credit was applied). */
  date: string;
  whtKobo: Kobo;
  /** The share of the standing WHT credit note that covers it (AC.1 money review M2), else 0. */
  receivedKobo: Kobo;
  /** The WHT recorded less that share, never below 0. */
  awaitedKobo: Kobo;
  /** The WHT expected on what this allocation settled (part payments), or null. */
  expectedWhtKobo: Kobo | null;
  state: WhtNoteState;
  /** For "waiting_on_note": the invoice's whole-invoice note to spread. */
  waitingNoteId: string | null;
  whtCreditNoteId: string | null;
  whtCreditNoteReference: string | null;
}

export interface WhtCreditNoteView {
  id: string;
  clientId: string;
  clientName: string;
  reference: string;
  issuedOn: string;
  amountKobo: Kobo;
  /** The note's shares given to the payments it covers (AC.1). */
  coveredKobo: Kobo;
  /** The WHT recorded on the payments it covers. */
  recordedKobo: Kobo;
  /** Set when the note covers an invoice, spread in proportion (AC.1). */
  invoiceId: string | null;
  invoiceNumber: string | null;
  /** An invoice-wide note's share for the part of the invoice not paid yet. */
  awaitingPaymentKobo: Kobo;
  allocations: number;
  hasScan: boolean;
  voided: boolean;
  voidReason: string | null;
  createdAt: string;
}

export interface WhtTracker {
  rows: WhtTrackerRow[];
  notes: WhtCreditNoteView[];
  totals: { deductedKobo: Kobo; receivedKobo: Kobo; awaitedKobo: Kobo; awaitedCount: number };
  /** By month (of the payment) and client: deducted, received, awaited. */
  byMonth: {
    month: string;
    clientId: string;
    clientName: string;
    deductedKobo: Kobo;
    receivedKobo: Kobo;
    awaitedKobo: Kobo;
  }[];
}

const trackerAllocationRow = z.object({
  id: z.uuid(),
  client_id: z.uuid(),
  invoice_id: z.uuid(),
  payment_id: z.uuid().nullable(),
  entry: z.enum(["allocation", "reversal"]),
  reverses_id: z.uuid().nullable(),
  amount_kobo: kobo,
  wht_kobo: kobo,
  vat_withheld_kobo: kobo,
  created_at: z.string(),
});

const whtNoteRow = z.object({
  id: z.uuid(),
  client_id: z.uuid(),
  invoice_id: z.uuid().nullable(),
  reference: z.string(),
  issued_on: z.string(),
  amount_kobo: kobo,
  scan_path: z.string().nullable(),
  created_at: z.string(),
});

/**
 * Every standing allocation with WHT the client deducted, awaited until a WHT credit note that
 * stands covers it, and the WHT credit notes recorded. Owner, admin and Finance.
 */
export async function loadWhtTracker(
  supabase: Client,
  organisationId: string,
  today: string,
  options: { clientId?: string } = {},
): Promise<WhtTracker> {
  // Every row of each read (slice 6.10, money review M2): the API returns at most 1,000 rows a
  // request, and a tracker from the first 1,000 would understate what is awaited.
  const [allocs, notes, nameOf] = await Promise.all([
    readAllPages(
      (after, limit) => {
        let query = supabase
          .from("payment_allocations")
          .select(
            "id, client_id, invoice_id, payment_id, entry, reverses_id, amount_kobo::text, wht_kobo::text, vat_withheld_kobo::text, created_at",
          )
          .eq("organisation_id", organisationId);
        if (options.clientId) query = query.eq("client_id", options.clientId);
        if (after) query = query.gt("id", after);
        return query.order("id").limit(limit);
      },
      (r) => r.id,
    ),
    readAllPages(
      (after, limit) => {
        let query = supabase
          .from("wht_credit_notes")
          .select(
            "id, client_id, invoice_id, reference, issued_on, amount_kobo::text, scan_path, created_at",
          )
          .eq("organisation_id", organisationId);
        if (options.clientId) query = query.eq("client_id", options.clientId);
        if (after) query = query.gt("id", after);
        return query.order("id").limit(limit);
      },
      (n) => n.id,
    ),
    loadClientNames(supabase, organisationId),
  ]);
  if (allocs.error) throw new CreditReadError("allocations", allocs.error.code);
  if (notes.error) throw new CreditReadError("WHT credit notes", notes.error.code);

  const parsed = allocs.data.map((raw) => trackerAllocationRow.parse(raw));
  const reversed = new Set(parsed.flatMap((r) => (r.reverses_id ? [r.reverses_id] : [])));
  const standing = parsed.filter((a) => a.entry === "allocation" && !reversed.has(a.id));
  // Newest issue date first, as the tracker lists them.
  const noteRows = notes.data
    .map((raw) => whtNoteRow.parse(raw))
    .sort((x, y) => compareKeys(y.issued_on, x.issued_on) || compareKeys(y.id, x.id));
  const noteIds = new Set(noteRows.map((n) => n.id));
  const paymentIds = [...new Set(standing.flatMap((a) => (a.payment_id ? [a.payment_id] : [])))];

  const [items, voids, payments, balances] = await Promise.all([
    noteIds.size
      ? readAllPages(
          (after, limit) => {
            let query = supabase
              .from("wht_credit_note_items")
              .select("id, wht_credit_note_id, allocation_id, wht_kobo::text")
              .eq("organisation_id", organisationId);
            if (after) query = query.gt("id", after);
            return query.order("id").limit(limit);
          },
          (r) => r.id,
        )
      : Promise.resolve({ data: [], error: null }),
    noteIds.size
      ? readAllPages(
          (after, limit) => {
            let query = supabase
              .from("wht_credit_note_voids")
              .select("id, wht_credit_note_id, reason")
              .eq("organisation_id", organisationId);
            if (after) query = query.gt("id", after);
            return query.order("id").limit(limit);
          },
          (r) => r.id,
        )
      : Promise.resolve({ data: [], error: null }),
    // In chunks of 100 ids (one row each), so the query string stays short.
    Promise.all(
      Array.from({ length: Math.ceil(paymentIds.length / 100) }, (_, i) =>
        supabase
          .from("payment_facts")
          .select("id, value_date")
          .eq("organisation_id", organisationId)
          .in("id", paymentIds.slice(i * 100, i * 100 + 100)),
      ),
    ).then((parts) => ({
      data: parts.flatMap((p) => p.data ?? []),
      error: parts.find((p) => p.error)?.error ?? null,
    })),
    loadInvoiceBalances(supabase, organisationId, {
      today,
      invoiceIds: [
        ...new Set([
          ...standing.map((a) => a.invoice_id),
          ...noteRows.flatMap((n) => (n.invoice_id ? [n.invoice_id] : [])),
        ]),
      ],
    }),
  ]);
  if (items.error) throw new CreditReadError("WHT credit note items", items.error.code);
  if (voids.error) throw new CreditReadError("WHT credit note voids", voids.error.code);
  if (payments.error) throw new CreditReadError("payments", payments.error.code);
  const itemRows = items.data.filter((it) => noteIds.has(it.wht_credit_note_id));
  const voidOf = new Map(
    voids.data
      .filter((v) => noteIds.has(v.wht_credit_note_id))
      .map((v) => [v.wht_credit_note_id, v.reason]),
  );
  const noteById = new Map(noteRows.map((n) => [n.id, n]));
  const coverOf = new Map<string, string>();
  const shareOf = new Map<string, Kobo>();
  const coveredKobo = new Map<string, Kobo>();
  const recordedKobo = new Map<string, Kobo>();
  const countOf = new Map<string, number>();
  const whtOfAllocation = new Map(parsed.map((a) => [a.id, a.wht_kobo]));
  for (const it of itemRows) {
    countOf.set(it.wht_credit_note_id, (countOf.get(it.wht_credit_note_id) ?? 0) + 1);
    coveredKobo.set(
      it.wht_credit_note_id,
      (coveredKobo.get(it.wht_credit_note_id) ?? 0n) + toKobo(it.wht_kobo),
    );
    recordedKobo.set(
      it.wht_credit_note_id,
      (recordedKobo.get(it.wht_credit_note_id) ?? 0n) +
        (whtOfAllocation.get(it.allocation_id) ?? 0n),
    );
    if (!voidOf.has(it.wht_credit_note_id)) {
      coverOf.set(it.allocation_id, it.wht_credit_note_id);
      shareOf.set(it.allocation_id, (shareOf.get(it.allocation_id) ?? 0n) + toKobo(it.wht_kobo));
    }
  }
  // Money review M1: an invoice whose standing whole-invoice note still has a share to spread.
  const waitingNoteOf = new Map<string, string>();
  for (const n of noteRows) {
    if (n.invoice_id && !voidOf.has(n.id) && n.amount_kobo > (coveredKobo.get(n.id) ?? 0n)) {
      waitingNoteOf.set(n.invoice_id, n.id);
    }
  }
  const numberOfInvoice = new Map(balances.map((b) => [b.invoiceId, b.number]));
  const valueDateOf = new Map(payments.data.map((p) => [p.id, p.value_date]));
  const balanceOf = new Map(balances.map((b) => [b.invoiceId, b]));

  // Payments with WHT recorded, and any other a standing note gave a share (a whole-invoice
  // note shares over every payment of its invoice).
  const tracked = standing.filter((a) => a.wht_kobo !== 0n || (shareOf.get(a.id) ?? 0n) > 0n);
  const rows: WhtTrackerRow[] = tracked.map((a) => {
    const b = balanceOf.get(a.invoice_id);
    const covering = coverOf.get(a.id) ?? null;
    const waitingNoteId = covering ? null : (waitingNoteOf.get(a.invoice_id) ?? null);
    const figures = evidenceFigures({
      recordedKobo: a.wht_kobo,
      shareKobo: covering ? (shareOf.get(a.id) ?? 0n) : null,
      waitingOnNote: waitingNoteId !== null,
    });
    return {
      allocationId: a.id,
      clientId: a.client_id,
      clientName: nameOf.get(a.client_id) ?? "Client",
      invoiceId: a.invoice_id,
      invoiceNumber: b?.number ?? "",
      date: (a.payment_id ? valueDateOf.get(a.payment_id) : null) ?? a.created_at.slice(0, 10),
      whtKobo: a.wht_kobo,
      receivedKobo: figures.receivedKobo,
      awaitedKobo: figures.awaitedKobo,
      waitingNoteId,
      expectedWhtKobo: b
        ? allocationExpectedWht({
            settledKobo: a.amount_kobo + a.wht_kobo + a.vat_withheld_kobo,
            invoiceTotalKobo: b.totalKobo - b.creditedKobo + b.releasedKobo,
            expectedWhtKobo: b.expectedWhtKobo,
          })
        : null,
      state: figures.state,
      whtCreditNoteId: covering,
      whtCreditNoteReference: covering ? (noteById.get(covering)?.reference ?? null) : null,
    };
  });
  rows.sort(
    (x, y) => y.date.localeCompare(x.date) || x.invoiceNumber.localeCompare(y.invoiceNumber),
  );

  const totals = { deductedKobo: 0n, receivedKobo: 0n, awaitedKobo: 0n, awaitedCount: 0 };
  const months = new Map<string, WhtTracker["byMonth"][number]>();
  for (const r of rows) {
    totals.deductedKobo += r.whtKobo;
    totals.receivedKobo += r.receivedKobo;
    totals.awaitedKobo += r.awaitedKobo;
    if (r.state !== "received") totals.awaitedCount += 1;
    const key = `${r.date.slice(0, 7)}|${r.clientId}`;
    const m = months.get(key) ?? {
      month: r.date.slice(0, 7),
      clientId: r.clientId,
      clientName: r.clientName,
      deductedKobo: 0n,
      receivedKobo: 0n,
      awaitedKobo: 0n,
    };
    m.deductedKobo += r.whtKobo;
    m.receivedKobo += r.receivedKobo;
    m.awaitedKobo += r.awaitedKobo;
    months.set(key, m);
  }

  return {
    rows,
    totals,
    byMonth: [...months.values()].sort(
      (x, y) => y.month.localeCompare(x.month) || x.clientName.localeCompare(y.clientName),
    ),
    notes: noteRows.map((n) => ({
      id: n.id,
      clientId: n.client_id,
      clientName: nameOf.get(n.client_id) ?? "Client",
      reference: n.reference,
      issuedOn: n.issued_on,
      amountKobo: n.amount_kobo,
      coveredKobo: coveredKobo.get(n.id) ?? 0n,
      recordedKobo: recordedKobo.get(n.id) ?? 0n,
      invoiceId: n.invoice_id,
      invoiceNumber: n.invoice_id ? (numberOfInvoice.get(n.invoice_id) ?? null) : null,
      awaitingPaymentKobo: n.invoice_id ? n.amount_kobo - (coveredKobo.get(n.id) ?? 0n) : 0n,
      allocations: countOf.get(n.id) ?? 0,
      hasScan: n.scan_path !== null,
      voided: voidOf.has(n.id),
      voidReason: voidOf.get(n.id) ?? null,
      createdAt: n.created_at,
    })),
  };
}

// ---------------------------------------------------------------------------
// One invoice, for an invoice-wide WHT credit note (AC.1)
// ---------------------------------------------------------------------------

export interface InvoiceWhtBasis {
  invoiceId: string;
  invoiceNumber: string;
  clientId: string;
  /** What the invoice stands for: its total less credit notes, plus what they released. */
  basisKobo: Kobo;
  /** Expected WHT net of credit notes, and WHT recorded on its standing payments. */
  expectedWhtKobo: Kobo;
  recordedWhtKobo: Kobo;
  /** What every standing payment settled (cash + WHT + VAT withheld). */
  settledAllKobo: Kobo;
  /** Standing payments the note (or, with no note, any standing note) doesn't cover yet. */
  newPayments: { allocationId: string; settledKobo: Kobo; whtKobo: Kobo; date: string }[];
  /** Another standing WHT credit note covers one of its standing payments. */
  coveredByAnother: boolean;
  /** The shares the note has given already (0 with no note). */
  givenKobo: Kobo;
}

/**
 * A posted invoice's figures for spreading one WHT credit note over its part payments, as
 * `private.wht_note_spread` reads them. Null when the invoice isn't a posted one of this company.
 */
export async function loadInvoiceWhtBasis(
  supabase: Client,
  organisationId: string,
  invoiceId: string,
  today: string,
  noteId: string | null = null,
): Promise<InvoiceWhtBasis | null> {
  const [balances, allocs] = await Promise.all([
    loadInvoiceBalances(supabase, organisationId, { today, invoiceIds: [invoiceId] }),
    readAllPages(
      (after, limit) => {
        let query = supabase
          .from("payment_allocations")
          .select(
            "id, client_id, invoice_id, payment_id, entry, reverses_id, amount_kobo::text, wht_kobo::text, vat_withheld_kobo::text, created_at",
          )
          .eq("organisation_id", organisationId)
          .eq("invoice_id", invoiceId);
        if (after) query = query.gt("id", after);
        return query.order("id").limit(limit);
      },
      (r) => r.id,
    ),
  ]);
  const b = balances[0];
  if (!b) return null;
  if (allocs.error) throw new CreditReadError("allocations", allocs.error.code);
  const parsed = allocs.data.map((raw) => trackerAllocationRow.parse(raw));
  const reversed = new Set(parsed.flatMap((r) => (r.reverses_id ? [r.reverses_id] : [])));
  const standing = parsed.filter((a) => a.entry === "allocation" && !reversed.has(a.id));
  const ids = standing.map((a) => a.id);
  const [items, payments] = await Promise.all([
    ids.length
      ? supabase
          .from("wht_credit_note_items")
          .select("wht_credit_note_id, allocation_id, wht_kobo::text")
          .eq("organisation_id", organisationId)
          .in("allocation_id", ids)
      : Promise.resolve({ data: [], error: null }),
    supabase
      .from("payment_facts")
      .select("id, value_date")
      .eq("organisation_id", organisationId)
      .in(
        "id",
        standing.flatMap((a) => (a.payment_id ? [a.payment_id] : [])),
      ),
  ]);
  if (items.error) throw new CreditReadError("WHT credit note items", items.error.code);
  if (payments.error) throw new CreditReadError("payments", payments.error.code);
  const noteIds = [...new Set((items.data ?? []).map((i) => i.wht_credit_note_id))];
  const voids = noteIds.length
    ? await supabase
        .from("wht_credit_note_voids")
        .select("wht_credit_note_id")
        .eq("organisation_id", organisationId)
        .in("wht_credit_note_id", noteIds)
    : { data: [], error: null };
  if (voids.error) throw new CreditReadError("WHT credit note voids", voids.error.code);
  const voided = new Set((voids.data ?? []).map((v) => v.wht_credit_note_id));
  const live = (items.data ?? []).filter((i) => !voided.has(i.wht_credit_note_id));
  const mine = new Set(
    live.filter((i) => i.wht_credit_note_id === noteId).map((i) => i.allocation_id),
  );
  let given = 0n;
  if (noteId) {
    const all = await supabase
      .from("wht_credit_note_items")
      .select("wht_kobo::text")
      .eq("organisation_id", organisationId)
      .eq("wht_credit_note_id", noteId);
    if (all.error) throw new CreditReadError("WHT credit note items", all.error.code);
    given = (all.data ?? []).reduce((s, i) => s + toKobo(i.wht_kobo), 0n);
  }
  const valueDateOf = new Map((payments.data ?? []).map((p) => [p.id, p.value_date]));
  return {
    invoiceId,
    invoiceNumber: b.number,
    clientId: b.clientId,
    basisKobo: b.totalKobo - b.creditedKobo + b.releasedKobo,
    expectedWhtKobo: b.expectedWhtKobo,
    recordedWhtKobo: standing.reduce((s, a) => s + a.wht_kobo, 0n),
    settledAllKobo: standing.reduce(
      (s, a) => s + a.amount_kobo + a.wht_kobo + a.vat_withheld_kobo,
      0n,
    ),
    newPayments: standing
      .filter((a) => !mine.has(a.id))
      .map((a) => ({
        allocationId: a.id,
        settledKobo: a.amount_kobo + a.wht_kobo + a.vat_withheld_kobo,
        whtKobo: a.wht_kobo,
        date: (a.payment_id ? valueDateOf.get(a.payment_id) : null) ?? a.created_at.slice(0, 10),
      })),
    coveredByAnother: live.some((i) => i.wht_credit_note_id !== noteId),
    givenKobo: given,
  };
}

// ---------------------------------------------------------------------------
// Lira's summary: counts and totals only
// ---------------------------------------------------------------------------

export async function loadCreditNotesSummary(
  supabase: Client,
  organisationId: string,
  today: string,
) {
  const month = today.slice(0, 7);
  const [notes, credit, tracker] = await Promise.all([
    // Every row of each (slice 6.10, money review M2).
    readAllPages(
      (after, limit) => {
        let query = supabase
          .from("credit_notes")
          .select("id, total_kobo::text, issue_date")
          .eq("organisation_id", organisationId)
          .gte("issue_date", `${month}-01`);
        if (after) query = query.gt("id", after);
        return query.order("id").limit(limit);
      },
      (n) => n.id,
    ),
    readAllPages(
      (after, limit) => {
        let query = supabase
          .from("client_credit_entries")
          .select("id, amount_kobo::text")
          .eq("organisation_id", organisationId);
        if (after) query = query.gt("id", after);
        return query.order("id").limit(limit);
      },
      (c) => c.id,
    ),
    loadWhtTracker(supabase, organisationId, today),
  ]);
  if (notes.error) throw new CreditReadError("credit notes", notes.error.code);
  if (credit.error) throw new CreditReadError("client credit", credit.error.code);
  const credited = notes.data.reduce((s, n) => s - toKobo(n.total_kobo), 0n);
  const held = credit.data.reduce((s, c) => s + toKobo(c.amount_kobo), 0n);
  return {
    creditNotesThisMonth: notes.data.length,
    creditedThisMonthKobo: credited.toString(),
    clientCreditHeldKobo: held.toString(),
    whtDeductedKobo: tracker.totals.deductedKobo.toString(),
    whtCreditNotesAwaited: tracker.totals.awaitedCount,
    whtAwaitedKobo: tracker.totals.awaitedKobo.toString(),
  };
}
