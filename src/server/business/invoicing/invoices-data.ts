import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import type { ComputedDraft } from "@/lib/billing/drafts";
import { toKobo, type Kobo } from "@/lib/money";
import type { Database } from "@/types/db";

import { DraftReadError, loadManualLines, priceDraft } from "./invoice-drafts";

/**
 * Invoice reads (slice 6.2), with the signed-in user's own client: RLS lets owner, admin, finance
 * and ops_manager read invoices, lines and sources. Kobo leave the database as text and are read
 * with `toKobo`, never through a number. Settlement (paid, part paid) arrives with 6.5; until then
 * a posted invoice's outstanding amount is its total.
 */

type Client = SupabaseClient<Database>;

export type InvoiceLifecycle = "draft" | "posted" | "discarded";

/** The status chip (DESIGN_SYSTEM "Status"): a word and a dot. */
export type InvoiceStatus = "Draft" | "Unpaid" | "Overdue" | "Discarded";

export function invoiceStatus(
  row: { lifecycle: InvoiceLifecycle; dueDate: string | null },
  today: string,
): InvoiceStatus {
  if (row.lifecycle === "draft") return "Draft";
  if (row.lifecycle === "discarded") return "Discarded";
  return row.dueDate !== null && today > row.dueDate ? "Overdue" : "Unpaid";
}

const kobo = z
  .string()
  .regex(/^\d{1,15}$/)
  .transform((v) => toKobo(v));

const listRow = z.object({
  id: z.uuid(),
  lifecycle: z.enum(["draft", "posted", "discarded"]),
  number: z.string().nullable(),
  period_from: z.string(),
  period_to: z.string(),
  issue_date: z.string().nullable(),
  due_date: z.string().nullable(),
  total_kobo: kobo,
  client_id: z.uuid(),
  contract_id: z.uuid(),
  created_at: z.string(),
  clients: z.object({ name: z.string() }).nullable(),
  contracts: z.object({ reference: z.string(), name: z.string() }).nullable(),
});

export interface InvoiceListRow {
  id: string;
  lifecycle: InvoiceLifecycle;
  number: string | null;
  clientId: string;
  clientName: string;
  contractReference: string;
  periodFrom: string;
  periodTo: string;
  issueDate: string | null;
  dueDate: string | null;
  totalKobo: Kobo;
  /** Until 6.5 records payments, a posted invoice's whole total; a draft's nothing. */
  outstandingKobo: Kobo;
  createdAt: string;
}

export const INVOICE_FILTERS = ["all", "draft", "posted", "overdue", "discarded"] as const;
export type InvoiceFilter = (typeof INVOICE_FILTERS)[number];

/** The invoice list, newest first (drafts by creation, posted by number). */
export async function listInvoices(
  supabase: Client,
  organisationId: string,
  options: { filter?: InvoiceFilter; clientId?: string | null; today: string; limit?: number },
): Promise<InvoiceListRow[]> {
  let query = supabase
    .from("invoices")
    .select(
      "id, lifecycle, number, period_from, period_to, issue_date, due_date, total_kobo::text, client_id, contract_id, created_at, clients(name), contracts(reference, name)",
    )
    .eq("organisation_id", organisationId);
  const filter = options.filter ?? "all";
  if (filter === "draft") query = query.eq("lifecycle", "draft");
  else if (filter === "posted") query = query.eq("lifecycle", "posted");
  else if (filter === "discarded") query = query.eq("lifecycle", "discarded");
  else if (filter === "overdue")
    query = query.eq("lifecycle", "posted").lt("due_date", options.today);
  else query = query.neq("lifecycle", "discarded");
  if (options.clientId) query = query.eq("client_id", options.clientId);
  const { data, error } = await query
    .order("number_value", { ascending: false, nullsFirst: true })
    .order("created_at", { ascending: false })
    .limit(options.limit ?? 500);
  if (error) throw new DraftReadError(error.code, error.message);
  return (data ?? []).map((raw) => {
    const r = listRow.parse(raw);
    return {
      id: r.id,
      lifecycle: r.lifecycle,
      number: r.number,
      clientId: r.client_id,
      clientName: r.clients?.name ?? "Client",
      contractReference: r.contracts?.reference ?? "",
      periodFrom: r.period_from,
      periodTo: r.period_to,
      issueDate: r.issue_date,
      dueDate: r.due_date,
      totalKobo: r.total_kobo,
      outstandingKobo: r.lifecycle === "posted" ? r.total_kobo : 0n,
      createdAt: r.created_at,
    };
  });
}

const lineRow = z.object({
  id: z.uuid(),
  position: z.number().int(),
  kind: z.enum(["work", "overtime", "fixed", "job", "manual"]),
  description: z.string(),
  source_summary: z.string(),
  unit: z.enum(["shift", "hour", "visit", "month", "job", "overtime_hour", "manual"]),
  quantity: z.string(),
  unit_rate_kobo: kobo,
  amount_kobo: kobo,
  vatable: z.boolean(),
  wht_rate_bps: z.number().int(),
  expected_wht_kobo: kobo,
  manual_reason: z.string().nullable(),
  disbursement: z.boolean(),
  invoice_line_sources: z.array(z.object({ count: z.number() })),
});

const detailRow = z.object({
  id: z.uuid(),
  lifecycle: z.enum(["draft", "posted", "discarded"]),
  number: z.string().nullable(),
  client_id: z.uuid(),
  contract_id: z.uuid(),
  period_from: z.string(),
  period_to: z.string(),
  billed_early_reason: z.string().nullable(),
  priced_on: z.string(),
  issue_date: z.string().nullable(),
  due_date: z.string().nullable(),
  terms_days: z.number().int().nullable(),
  vat_treatment: z.enum(["standard", "exempt", "zero_rated", "not_registered", "not_charged"]),
  vat_rate_bps: z.number().int(),
  vat_reference: z.string().nullable(),
  client_deducts_wht: z.enum(["expected", "not_deducted"]),
  client_withholds_vat: z.boolean(),
  subtotal_kobo: kobo,
  vatable_kobo: kobo,
  vat_kobo: kobo,
  total_kobo: kobo,
  expected_wht_kobo: kobo,
  expected_vat_withheld_kobo: kobo,
  inputs_sha256: z.string(),
  supplier_legal_name: z.string().nullable(),
  supplier_trading_name: z.string().nullable(),
  supplier_rc_number: z.string().nullable(),
  supplier_tin: z.string().nullable(),
  supplier_address: z.string().nullable(),
  client_legal_name: z.string().nullable(),
  client_address: z.string().nullable(),
  client_tin: z.string().nullable(),
  contract_reference: z.string().nullable(),
  contract_name: z.string().nullable(),
  created_at: z.string(),
  posted_at: z.string().nullable(),
  discarded_at: z.string().nullable(),
  discard_reason: z.string().nullable(),
  clients: z.object({ name: z.string() }).nullable(),
  contracts: z.object({ reference: z.string(), name: z.string() }).nullable(),
});

export interface InvoiceLineView {
  id: string;
  position: number;
  kind: "work" | "overtime" | "fixed" | "job" | "manual";
  unit: "shift" | "hour" | "visit" | "month" | "job" | "overtime_hour" | "manual";
  description: string;
  sourceSummary: string;
  quantity: string;
  unitRateKobo: Kobo;
  amountKobo: Kobo;
  vatable: boolean;
  whtRateBps: number;
  expectedWhtKobo: Kobo;
  manualReason: string | null;
  disbursement: boolean;
  sourceCount: number;
}

export interface InvoiceDetail {
  id: string;
  lifecycle: InvoiceLifecycle;
  number: string | null;
  clientId: string;
  clientName: string;
  contractId: string;
  contractReference: string;
  contractName: string;
  periodFrom: string;
  periodTo: string;
  billedEarlyReason: string | null;
  pricedOn: string;
  issueDate: string | null;
  dueDate: string | null;
  termsDays: number | null;
  vatTreatment: ComputedDraft["vatTreatment"];
  vatRateBps: number;
  vatReference: string | null;
  clientDeductsWht: "expected" | "not_deducted";
  clientWithholdsVat: boolean;
  subtotalKobo: Kobo;
  vatKobo: Kobo;
  totalKobo: Kobo;
  expectedWhtKobo: Kobo;
  expectedVatWithheldKobo: Kobo;
  inputsSha256: string;
  supplier: {
    legalName: string | null;
    tradingName: string | null;
    rcNumber: string | null;
    tin: string | null;
    address: string | null;
  };
  billTo: { legalName: string | null; address: string | null; tin: string | null };
  createdAt: string;
  postedAt: string | null;
  discardedAt: string | null;
  discardReason: string | null;
  lines: InvoiceLineView[];
}

export async function loadInvoice(
  supabase: Client,
  organisationId: string,
  invoiceId: string,
): Promise<InvoiceDetail | null> {
  const [head, lines] = await Promise.all([
    supabase
      .from("invoices")
      .select(
        "id, lifecycle, number, client_id, contract_id, period_from, period_to, billed_early_reason, priced_on, issue_date, due_date, terms_days, vat_treatment, vat_rate_bps, vat_reference, client_deducts_wht, client_withholds_vat, subtotal_kobo::text, vatable_kobo::text, vat_kobo::text, total_kobo::text, expected_wht_kobo::text, expected_vat_withheld_kobo::text, inputs_sha256, supplier_legal_name, supplier_trading_name, supplier_rc_number, supplier_tin, supplier_address, client_legal_name, client_address, client_tin, contract_reference, contract_name, created_at, posted_at, discarded_at, discard_reason, clients(name), contracts(reference, name)",
      )
      .eq("organisation_id", organisationId)
      .eq("id", invoiceId)
      .maybeSingle(),
    supabase
      .from("invoice_lines")
      .select(
        "id, position, kind, description, source_summary, unit, quantity, unit_rate_kobo::text, amount_kobo::text, vatable, wht_rate_bps, expected_wht_kobo::text, manual_reason, disbursement, invoice_line_sources(count)",
      )
      .eq("organisation_id", organisationId)
      .eq("invoice_id", invoiceId)
      .order("position"),
  ]);
  if (head.error) throw new DraftReadError(head.error.code, head.error.message);
  if (lines.error) throw new DraftReadError(lines.error.code, lines.error.message);
  if (!head.data) return null;
  const r = detailRow.parse(head.data);
  return {
    id: r.id,
    lifecycle: r.lifecycle,
    number: r.number,
    clientId: r.client_id,
    clientName: r.clients?.name ?? "Client",
    contractId: r.contract_id,
    contractReference: r.contract_reference ?? r.contracts?.reference ?? "",
    contractName: r.contract_name ?? r.contracts?.name ?? "",
    periodFrom: r.period_from,
    periodTo: r.period_to,
    billedEarlyReason: r.billed_early_reason,
    pricedOn: r.priced_on,
    issueDate: r.issue_date,
    dueDate: r.due_date,
    termsDays: r.terms_days,
    vatTreatment: r.vat_treatment,
    vatRateBps: r.vat_rate_bps,
    vatReference: r.vat_reference,
    clientDeductsWht: r.client_deducts_wht,
    clientWithholdsVat: r.client_withholds_vat,
    subtotalKobo: r.subtotal_kobo,
    vatKobo: r.vat_kobo,
    totalKobo: r.total_kobo,
    expectedWhtKobo: r.expected_wht_kobo,
    expectedVatWithheldKobo: r.expected_vat_withheld_kobo,
    inputsSha256: r.inputs_sha256,
    supplier: {
      legalName: r.supplier_legal_name,
      tradingName: r.supplier_trading_name,
      rcNumber: r.supplier_rc_number,
      tin: r.supplier_tin,
      address: r.supplier_address,
    },
    billTo: {
      // A draft reads the legal name through client_billing (the page); clients grants no billing column.
      legalName: r.client_legal_name ?? null,
      address: r.client_address,
      tin: r.client_tin,
    },
    createdAt: r.created_at,
    postedAt: r.posted_at,
    discardedAt: r.discarded_at,
    discardReason: r.discard_reason,
    lines: (lines.data ?? []).map((raw) => {
      const l = lineRow.parse(raw);
      return {
        id: l.id,
        position: l.position,
        kind: l.kind,
        unit: l.unit,
        description: l.description,
        sourceSummary: l.source_summary,
        quantity: l.quantity,
        unitRateKobo: l.unit_rate_kobo,
        amountKobo: l.amount_kobo,
        vatable: l.vatable,
        whtRateBps: l.wht_rate_bps,
        expectedWhtKobo: l.expected_wht_kobo,
        manualReason: l.manual_reason,
        disbursement: l.disbursement,
        sourceCount: l.invoice_line_sources[0]?.count ?? 0,
      };
    }),
  };
}

export interface DraftCheck {
  /** The draft priced again now, as if issued today. */
  draft: ComputedDraft;
  stale: boolean;
  nextNumber: number;
  latestIssueDate: string | null;
  /** The account in force, masked, for owner, admin and Finance; null for others or none. */
  bank: { name: string; last4: string } | null;
  /** Whether the company has an account in force on the issue date (every reader). */
  bankKnown: boolean;
}

/** A draft priced again as of `issueDate`: whether it is stale, its warnings and held-out units. */
export async function checkDraft(
  supabase: Client,
  organisationId: string,
  invoice: Pick<InvoiceDetail, "id" | "contractId" | "periodFrom" | "periodTo" | "inputsSha256">,
  issueDate: string,
): Promise<DraftCheck> {
  const manual = await loadManualLines(supabase, organisationId, invoice.id);
  const priced = await priceDraft(supabase, organisationId, {
    contractId: invoice.contractId,
    period: { from: invoice.periodFrom, to: invoice.periodTo },
    issueDate,
    invoiceId: invoice.id,
    manualLines: manual,
  });
  const p = priced.inputs.posting;
  return {
    draft: priced.draft,
    stale: priced.inputsSha256 !== invoice.inputsSha256,
    nextNumber: p.nextNumber,
    latestIssueDate: p.latestIssueDate,
    bank: p.bankName && p.bankLast4 ? { name: p.bankName, last4: p.bankLast4 } : null,
    bankKnown: p.bankKnown,
  };
}

/**
 * The summary the ops agent reads (Lira groundwork): counts and totals only, no client contact
 * details, no account numbers, no line descriptions.
 */
export async function loadInvoiceSummary(supabase: Client, organisationId: string, today: string) {
  const rows = await listInvoices(supabase, organisationId, { filter: "all", today, limit: 2000 });
  const drafts = rows.filter((r) => r.lifecycle === "draft");
  const posted = rows.filter((r) => r.lifecycle === "posted");
  const month = today.slice(0, 7);
  const thisMonth = posted.filter((r) => (r.issueDate ?? "").startsWith(month));
  const overdue = posted.filter((r) => r.dueDate !== null && today > r.dueDate);
  const sum = (list: InvoiceListRow[]) => list.reduce((s, r) => s + r.totalKobo, 0n).toString();
  return {
    drafts: drafts.length,
    draftTotalKobo: sum(drafts),
    postedThisMonth: thisMonth.length,
    postedThisMonthKobo: sum(thisMonth),
    overdue: overdue.length,
    overdueKobo: sum(overdue),
    latestNumber: posted.find((r) => r.number !== null)?.number ?? null,
  };
}

// ---------------------------------------------------------------------------
// The PDF and the sends (slice 6.3)
// ---------------------------------------------------------------------------

export interface InvoiceSendView {
  id: string;
  kind: "invoice" | "credit_note" | "receipt" | "reminder";
  status: "pending" | "sent" | "failed" | "not_configured" | "refused_cap";
  refusedBy: "company" | "client" | "invoice" | "platform" | null;
  /** Contacts by role ("2 billing contacts"), never their addresses. */
  to: string;
  ccInvoiceEmail: boolean;
  createdAt: string;
}

export interface InvoiceSending {
  /** Whether the PDF is made. */
  hasPdf: boolean;
  /** Who a send would go to now: the client's billing contacts, else its ops contacts. */
  recipients: { count: number; role: "billing" | "ops" } | null;
  sends: InvoiceSendView[];
}

const sendRow = z.object({
  id: z.uuid(),
  kind: z.enum(["invoice", "credit_note", "receipt", "reminder"]),
  status: z.enum(["pending", "sent", "failed", "not_configured", "refused_cap"]),
  refused_by: z.enum(["company", "client", "invoice", "platform"]).nullable(),
  contact_ids: z.array(z.uuid()),
  cc_invoice_email: z.boolean(),
  created_at: z.string(),
});

function rolesLabel(roles: string[]): string {
  const counts = new Map<string, number>();
  for (const role of roles) counts.set(role, (counts.get(role) ?? 0) + 1);
  return [...counts.entries()]
    .map(([role, n]) => `${n} ${role === "ops" ? "ops" : role} ${n === 1 ? "contact" : "contacts"}`)
    .join(" and ");
}

/** A posted invoice's PDF state, its sends (newest first) and who a send would go to now. */
export async function loadInvoiceSending(
  supabase: Client,
  organisationId: string,
  invoice: Pick<InvoiceDetail, "id" | "clientId">,
): Promise<InvoiceSending> {
  const [doc, sends, contacts] = await Promise.all([
    supabase
      .from("invoice_documents")
      .select("id")
      .eq("organisation_id", organisationId)
      .eq("invoice_id", invoice.id)
      .limit(1),
    supabase
      .from("invoice_sends")
      .select("id, kind, status, refused_by, contact_ids, cc_invoice_email, created_at")
      .eq("organisation_id", organisationId)
      .eq("invoice_id", invoice.id)
      .order("created_at", { ascending: false })
      .limit(50),
    supabase
      .from("client_contacts")
      .select("id, role, status")
      .eq("organisation_id", organisationId)
      .eq("client_id", invoice.clientId),
  ]);
  if (doc.error) throw new DraftReadError(doc.error.code, doc.error.message);
  if (sends.error) throw new DraftReadError(sends.error.code, sends.error.message);
  if (contacts.error) throw new DraftReadError(contacts.error.code, contacts.error.message);
  const roleOf = new Map((contacts.data ?? []).map((c) => [c.id, c.role]));
  const active = (contacts.data ?? []).filter((c) => c.status === "active");
  const billing = active.filter((c) => c.role === "billing").length;
  const ops = active.filter((c) => c.role === "ops").length;
  return {
    hasPdf: (doc.data ?? []).length > 0,
    recipients:
      billing > 0
        ? { count: Math.min(billing, 10), role: "billing" }
        : ops > 0
          ? { count: Math.min(ops, 10), role: "ops" }
          : null,
    sends: (sends.data ?? []).map((raw) => {
      const r = sendRow.parse(raw);
      return {
        id: r.id,
        kind: r.kind,
        status: r.status,
        refusedBy: r.refused_by,
        to: rolesLabel(r.contact_ids.map((id) => roleOf.get(id) ?? "client")),
        ccInvoiceEmail: r.cc_invoice_email,
        createdAt: r.created_at,
      };
    }),
  };
}
