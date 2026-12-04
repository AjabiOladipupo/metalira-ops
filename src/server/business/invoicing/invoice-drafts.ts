import "server-only";

import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import {
  computeDraft,
  draftCanonicalText,
  type ComputedDraft,
  type DraftInputs,
  type ManualLineRecord,
} from "@/lib/billing/drafts";
import type { BillingPeriod } from "@/lib/billing/periods";
import { VAT_OFF_BASES } from "@/lib/billing/vat";
import { toKobo } from "@/lib/money";
import { SERVICE_TYPES } from "@/lib/rate-cards";
import type { Database } from "@/types/db";

import {
  SmallBusinessReadError,
  loadInvoicedLast12Months,
  loadLatestDeclaration,
} from "./small-business-data";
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
  },
): Promise<PricedDraft> {
  const inputs = await loadDraftInputs(supabase, organisationId, args);
  const draft = computeDraft(inputs, {
    contractId: args.contractId,
    period: args.period,
    issueDate: args.issueDate,
    manualLines: args.manualLines ?? [],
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
