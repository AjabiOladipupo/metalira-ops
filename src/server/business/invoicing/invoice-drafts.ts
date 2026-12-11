import "server-only";

import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import type { DeductionRecord, DepositFacts } from "@/lib/billing/deposits";
import {
  computeDraft,
  draftCanonicalText,
  type ComputedDraft,
  type DepositRecord,
  type DraftInputs,
  type ManualLineRecord,
} from "@/lib/billing/drafts";
import type { BillingPeriod } from "@/lib/billing/periods";
import { VAT_OFF_BASES, type InvoiceVatTreatment } from "@/lib/billing/vat";
import { toKobo } from "@/lib/money";
import { SERVICE_TYPES } from "@/lib/rate-cards";
import type { Database } from "@/types/db";

import {
  SmallBusinessReadError,
  loadInvoicedLast12Months,
  loadLatestDeclaration,
} from "./small-business-data";
import { loadMilestoneInputs, MilestoneReadError } from "./milestones";
import { loadRebillInputs, RebillReadError } from "./rebill";
import { parseUnbilledInputs } from "./unbilled";

/**
 * Invoice drafts on the server (slice 6.2). The inputs of one contract and period are read with
 * the signed-in user's own client through public.invoice_draft_inputs (it checks the role and
 * the trusted session), parsed strictly (kobo as text, never through a number), and priced with
 * the billing engine (`computeDraft`). The canonical inputs are hashed here (SHA-256 of key-sorted
 * JSON): a draft stores the hash and posting refuses a different one (decision 8).
 */

type Client = SupabaseClient<Database>;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const postingSchema = z.object({
  has_tin: z.boolean(),
  supplier_name: z.string().max(300),
  billing_contacts: z.number().int().min(0),
  ops_contacts: z.number().int().min(0),
  terms_days: z.number().int().min(0).max(365),
  bank_known: z.boolean(),
  bank_name: z.string().max(200).nullable(),
  bank_last4: z
    .string()
    .regex(/^\d{4}$/)
    .nullable(),
  latest_issue_date: isoDate.nullable(),
  next_number: z.number().int().min(1).max(999_999_999),
});

const extrasSchema = z.object({
  vat_rate_found: z.boolean(),
  vat_reference: z.string().max(100).nullable(),
  posting: postingSchema,
});

/** The read's JSON as a draft's inputs. Throws on anything unexpected. */
export function parseDraftInputs(raw: unknown): DraftInputs {
  const base = parseUnbilledInputs(raw);
  const extra = extrasSchema.parse(raw);
  const p = extra.posting;
  return {
    ...base,
    vatRateFound: extra.vat_rate_found,
    vatReference: extra.vat_reference,
    posting: {
      hasTin: p.has_tin,
      supplierName: p.supplier_name,
      billingContacts: p.billing_contacts,
      opsContacts: p.ops_contacts,
      termsDays: p.terms_days,
      bankKnown: p.bank_known,
      bankName: p.bank_name,
      bankLast4: p.bank_last4,
      latestIssueDate: p.latest_issue_date,
      nextNumber: p.next_number,
    },
  };
}

export class DraftReadError extends Error {
  override name = "DraftReadError";
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Reads the inputs of one contract and period as on `issueDate`. */
export async function loadDraftInputs(
  supabase: Client,
  organisationId: string,
  args: { contractId: string; period: BillingPeriod; issueDate: string; invoiceId?: string | null },
): Promise<DraftInputs> {
  const { data, error } = await supabase.rpc("invoice_draft_inputs", {
    p_organisation_id: organisationId,
    p_contract_id: args.contractId,
    p_period_from: args.period.from,
    p_period_to: args.period.to,
    p_issue_date: args.issueDate,
    ...(args.invoiceId ? { p_invoice_id: args.invoiceId } : {}),
  });
  if (error) throw new DraftReadError(error.code, error.message);
  const inputs = parseDraftInputs(data);
  // FP.3 (money review L2, M3): the account the invoice would print goes in the hash, and a
  // replaced issue-day account is warned about (post_invoice refuses it, MLINO).
  const { data: bank, error: bankError } = await supabase.rpc("invoice_issue_bank", {
    p_organisation_id: organisationId,
    p_issue_date: args.issueDate,
  });
  if (bankError) throw new DraftReadError(bankError.code, bankError.message);
  const row = issueBankSchema.parse(bank?.[0] ?? { account_id: null, replaced_on: null });
  inputs.posting.bankAccountId = row.account_id;
  inputs.posting.bankReplacedOn = row.replaced_on;
  // AC.1 (security review M1(c)): the reason a not_charged invoice prints is in the hash, so a
  // change after review makes the draft stale.
  const { data: off, error: offError } = await supabase
    .from("contracts")
    .select("vat_off_basis, vat_off_note")
    .eq("organisation_id", organisationId)
    .eq("id", args.contractId)
    .maybeSingle();
  if (offError) throw new DraftReadError(offError.code, offError.message);
  const offRow = vatOffSchema.parse(off ?? { vat_off_basis: null, vat_off_note: null });
  inputs.vatOff = offRow.vat_off_basis
    ? { basis: offRow.vat_off_basis, note: offRow.vat_off_note }
    : null;
  // AC.2: the small-business declaration decides a not_registered invoice's footer (in the hash);
  // what was invoiced in the 12 months to the issue date is a check only. The declaration is the
  // one in force on the issue date, as the posting trigger reads it (review L4).
  let declaration;
  try {
    declaration = await loadLatestDeclaration(supabase, organisationId, args.issueDate);
  } catch (error) {
    if (error instanceof SmallBusinessReadError) {
      throw new DraftReadError(error.code, error.message);
    }
    throw error;
  }
  inputs.smallBusiness = {
    declaration,
    invoicedLast12MonthsKobo: await loadInvoicedLast12Months(
      supabase,
      organisationId,
      args.issueDate,
    ),
  };
  // Slice 7.4: the contract's rebillable costs and materials up to the period's end (those on
  // this draft count as waiting for it), and its rebill terms; the markup is the issue date's.
  try {
    const rebill = await loadRebillInputs(supabase, organisationId, {
      upTo: args.period.to,
      contractId: args.contractId,
      ...(args.invoiceId ? { invoiceId: args.invoiceId } : {}),
    });
    inputs.rebill = { costs: rebill.costs, terms: rebill.terms };
  } catch (error) {
    if (error instanceof RebillReadError) throw new DraftReadError(error.code, error.message);
    throw error;
  }
  // Slice 8.5: the contract's approved milestones up to the period's end (those on this draft
  // count as waiting for it).
  try {
    const milestones = await loadMilestoneInputs(supabase, organisationId, {
      upTo: args.period.to,
      contractId: args.contractId,
      ...(args.invoiceId ? { invoiceId: args.invoiceId } : {}),
    });
    inputs.milestones = milestones.milestones;
  } catch (error) {
    if (error instanceof MilestoneReadError) throw new DraftReadError(error.code, error.message);
    throw error;
  }
  return inputs;
}

const vatOffSchema = z.object({
  vat_off_basis: z.enum(VAT_OFF_BASES).nullable(),
  vat_off_note: z.string().max(200).nullable(),
});

const issueBankSchema = z.object({
  account_id: z.uuid().nullable(),
  replaced_on: z.string().min(1).max(40).nullable(),
});

/** SHA-256 of the canonical inputs, as lowercase hex. */
export function draftSha256(draft: Pick<ComputedDraft, "canonical">): string {
  return createHash("sha256").update(draftCanonicalText(draft.canonical), "utf8").digest("hex");
}

export interface PricedDraft {
  draft: ComputedDraft;
  inputs: DraftInputs;
  inputsSha256: string;
}

/** Reads, prices and hashes one draft. */
export async function priceDraft(
  supabase: Client,
  organisationId: string,
  args: {
    contractId: string;
    period: BillingPeriod;
    issueDate: string;
    invoiceId?: string | null;
    manualLines?: readonly ManualLineRecord[];
    /** FP.5: a deposit invoice's deposit. */
    deposit?: DepositRecord | null;
    /** FP.5: the deposits a final invoice deducts. */
    deductions?: readonly DeductionRecord[];
  },
): Promise<PricedDraft> {
  const inputs = await loadDraftInputs(supabase, organisationId, args);
  // FP.5 (money review L2): a deposit received by transfer takes the VAT rate in force on its date
  // of payment, its tax point (confirm with the accountant), as the database checks.
  const paidOn = args.deposit?.paidOn ?? null;
  if (paidOn !== null && paidOn !== args.issueDate) {
    const { data, error } = await supabase.rpc("invoice_vat_rate_on", {
      p_organisation_id: organisationId,
      p_on: paidOn,
    });
    if (error) throw new DraftReadError(error.code, error.message);
    const rate = z
      .number()
      .int()
      .min(0)
      .max(10_000)
      .nullable()
      .parse(data ?? null);
    inputs.vat = { ...inputs.vat, rateBps: rate ?? 0 };
    inputs.vatRateFound = rate !== null;
  }
  const deductions = args.deductions ?? [];
  if (deductions.length > 0) {
    // What is left of each deposit for this draft (its own deductions not counted).
    inputs.deposits = await loadContractDeposits(
      supabase,
      organisationId,
      args.contractId,
      args.invoiceId ?? null,
    );
  }
  const draft = computeDraft(inputs, {
    contractId: args.contractId,
    period: args.period,
    issueDate: args.issueDate,
    manualLines: args.manualLines ?? [],
    deposit: args.deposit ?? null,
    deductions,
  });
  return { draft, inputs, inputsSha256: draftSha256(draft) };
}

const manualRowSchema = z.object({
  position: z.number().int(),
  description: z.string(),
  manual_quantity: z.number().int().min(1),
  unit_rate_kobo: z.string().regex(/^\d{1,15}$/),
  service_type: z.enum(SERVICE_TYPES),
  wht_rate_bps: z.number().int().min(0).max(2000),
  manual_reason: z.string(),
  disbursement: z.boolean(),
});

/** A draft's manual lines, in their order, as the engine takes them. */
export async function loadManualLines(
  supabase: Client,
  organisationId: string,
  invoiceId: string,
): Promise<ManualLineRecord[]> {
  const { data, error } = await supabase
    .from("invoice_lines")
    .select(
      "position, description, manual_quantity, unit_rate_kobo::text, service_type, wht_rate_bps, manual_reason, disbursement",
    )
    .eq("organisation_id", organisationId)
    .eq("invoice_id", invoiceId)
    .eq("kind", "manual")
    .order("position");
  if (error) throw new DraftReadError(error.code, error.message);
  return (data ?? []).map((raw) => {
    const r = manualRowSchema.parse(raw);
    return {
      description: r.description,
      quantity: r.manual_quantity,
      unitRateKobo: toKobo(r.unit_rate_kobo),
      serviceType: r.service_type,
      whtRateBps: r.wht_rate_bps,
      reason: r.manual_reason,
      disbursement: r.disbursement,
    };
  });
}

// ---------------------------------------------------------------------------
// FP.5: deposits
// ---------------------------------------------------------------------------

const koboText = z.string().regex(/^\d{1,15}$/);

const depositFactsSchema = z.object({
  invoice_id: z.uuid(),
  number: z.string().min(1).max(40),
  contract_id: z.uuid(),
  issue_date: isoDate,
  service: z.string().min(1).max(200),
  amount_kobo: koboText,
  wht_rate_bps: z.number().int().min(0).max(2000),
  wht_kobo: koboText,
  vat_kobo: koboText,
  service_type: z.enum(SERVICE_TYPES),
  vat_treatment: z.enum([
    "standard",
    "exempt",
    "zero_rated",
    "not_registered",
    "not_charged",
  ] as const satisfies readonly InvoiceVatTreatment[]),
  vat_rate_bps: z.number().int().min(0).max(10_000),
  available_kobo: koboText,
  vat_left_kobo: koboText,
  wht_left_kobo: koboText,
  client_deducts_wht: z.enum(["expected", "not_deducted"]),
  client_withholds_vat: z.boolean(),
  paid_kobo: koboText,
  deductible_kobo: koboText,
});

/** The read's JSON as deposit facts. Throws on anything unexpected. */
export function parseDepositFacts(raw: unknown): DepositFacts[] {
  return z
    .array(depositFactsSchema)
    .max(500)
    .parse(raw)
    .map((r) => ({
      invoiceId: r.invoice_id,
      number: r.number,
      contractId: r.contract_id,
      issueDate: r.issue_date,
      service: r.service,
      amountKobo: toKobo(r.amount_kobo),
      whtRateBps: r.wht_rate_bps,
      whtKobo: toKobo(r.wht_kobo),
      vatKobo: toKobo(r.vat_kobo),
      serviceType: r.service_type,
      vatTreatment: r.vat_treatment,
      vatRateBps: r.vat_rate_bps,
      availableKobo: toKobo(r.available_kobo),
      vatLeftKobo: toKobo(r.vat_left_kobo),
      whtLeftKobo: toKobo(r.wht_left_kobo),
      clientDeductsWht: r.client_deducts_wht,
      clientWithholdsVat: r.client_withholds_vat,
      paidKobo: toKobo(r.paid_kobo),
      deductibleKobo: toKobo(r.deductible_kobo),
    }));
}

/**
 * The contract's posted deposit invoices with what is left of each for `invoiceId` (null: for a
 * new invoice), read as the signed-in user (public.invoice_contract_deposits checks the role, the
 * trusted session and the Invoices area).
 */
export async function loadContractDeposits(
  supabase: Client,
  organisationId: string,
  contractId: string,
  invoiceId: string | null,
): Promise<DepositFacts[]> {
  const { data, error } = await supabase.rpc("invoice_contract_deposits", {
    p_organisation_id: organisationId,
    p_contract_id: contractId,
    ...(invoiceId ? { p_invoice_id: invoiceId } : {}),
  });
  if (error) throw new DraftReadError(error.code, error.message);
  return parseDepositFacts(data);
}

/** What a draft keeps besides its priced work: manual lines, its deposit, its deductions. */
export interface DraftExtras {
  manual: ManualLineRecord[];
  deposit: DepositRecord | null;
  deductions: DeductionRecord[];
}

const depositHeadSchema = z.object({
  kind: z.enum(["regular", "deposit"]),
  deposit_service: z.string().min(1).max(200).nullable(),
  deposit_base_kobo: koboText.nullable(),
  deposit_percent_bps: z.number().int().min(1).max(10_000).nullable(),
  deposit_paid_on: isoDate.nullable(),
  deposit_statement_line_id: z.uuid().nullable(),
});

const depositRowSchema = z.object({
  kind: z.enum(["deposit", "deposit_deduction"]),
  position: z.number().int(),
  amount_kobo: z.string().regex(/^-?\d{1,15}$/),
  service_type: z.enum(SERVICE_TYPES),
  wht_rate_bps: z.number().int().min(0).max(2000),
  deposit_invoice_id: z.uuid().nullable(),
});

/** A draft's manual lines, its deposit (a deposit invoice) and the deposits it deducts. */
export async function loadDraftExtras(
  supabase: Client,
  organisationId: string,
  invoiceId: string,
): Promise<DraftExtras> {
  const manual = await loadManualLines(supabase, organisationId, invoiceId);
  const { data: head, error: headError } = await supabase
    .from("invoices")
    .select(
      "kind, deposit_service, deposit_base_kobo::text, deposit_percent_bps, deposit_paid_on, deposit_statement_line_id",
    )
    .eq("organisation_id", organisationId)
    .eq("id", invoiceId)
    .maybeSingle();
  if (headError) throw new DraftReadError(headError.code, headError.message);
  if (!head) throw new DraftReadError("P0002", "That invoice wasn't found.");
  const h = depositHeadSchema.parse(head);
  const { data, error } = await supabase
    .from("invoice_lines")
    .select("kind, position, amount_kobo::text, service_type, wht_rate_bps, deposit_invoice_id")
    .eq("organisation_id", organisationId)
    .eq("invoice_id", invoiceId)
    .in("kind", ["deposit", "deposit_deduction"])
    .order("position");
  if (error) throw new DraftReadError(error.code, error.message);
  const rows = (data ?? []).map((r) => depositRowSchema.parse(r));
  let deposit: DepositRecord | null = null;
  if (h.kind === "deposit") {
    const line = rows.find((r) => r.kind === "deposit");
    if (!line || h.deposit_service === null) {
      throw new DraftReadError("MLDP2", "This deposit invoice has no deposit line. Discard it.");
    }
    deposit = {
      service: h.deposit_service,
      amountKobo: toKobo(line.amount_kobo),
      serviceType: line.service_type,
      whtRateBps: line.wht_rate_bps,
      baseKobo: h.deposit_base_kobo === null ? null : toKobo(h.deposit_base_kobo),
      percentBps: h.deposit_percent_bps,
      paidOn: h.deposit_paid_on,
      statementLineId: h.deposit_statement_line_id,
    };
  }
  const deductions = rows.flatMap((r): DeductionRecord[] =>
    r.kind === "deposit_deduction" && r.deposit_invoice_id
      ? [{ depositInvoiceId: r.deposit_invoice_id, amountKobo: -toKobo(r.amount_kobo) }]
      : [],
  );
  return { manual, deposit, deductions };
}
