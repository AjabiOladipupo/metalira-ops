import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import type { RebillableCost, RebillTermsVersion } from "@/lib/billing/rebill";
import { MAX_MARKUP_BPS } from "@/lib/billing/rebill";
import { toKobo } from "@/lib/money";
import { SERVICE_TYPES } from "@/lib/rate-cards";
import type { Database } from "@/types/db";

/**
 * Slice 7.4: the rebillable costs and materials issued that wait to be billed, and the contracts'
 * rebill terms (public.rebillable_cost_inputs, read with the signed-in user's own client: the
 * function checks the role and the Unbilled or Invoices area). Parsed strictly; amounts are text
 * of whole kobo read with `toKobo`, never through a number.
 */

type Client = SupabaseClient<Database>;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const itemSchema = z
  .object({
    source_kind: z.enum(["cost_entry", "stock_movement"]),
    cost_entry_id: z.uuid().nullable(),
    stock_movement_id: z.uuid().nullable(),
    cost_month: isoDate.nullable(),
    item_date: isoDate,
    bill_date: isoDate.nullable(),
    contract_id: z.uuid().nullable(),
    site_id: z.uuid().nullable(),
    cost_kobo: z
      .string()
      .regex(/^[1-9]\d{0,14}$/)
      .transform((v) => toKobo(v)),
    description: z.string().min(1).max(600),
    service_type: z.enum(SERVICE_TYPES),
    wht_rate_bps: z.number().int().min(0).max(10_000),
    waiting_reason: z
      .enum(["contract_not_live", "no_contract", "several_contracts", "worker"])
      .nullable(),
  })
  .refine(
    (i) =>
      i.source_kind === "cost_entry"
        ? i.cost_entry_id !== null && i.cost_month !== null && i.stock_movement_id === null
        : i.stock_movement_id !== null && i.cost_entry_id === null && i.cost_month === null,
    "A rebillable cost names one cost entry month or one materials issue.",
  )
  .refine(
    (i) =>
      i.waiting_reason === null
        ? i.contract_id !== null && i.bill_date !== null
        : i.contract_id === null || i.waiting_reason === "contract_not_live",
    "A rebillable cost waits or has its contract.",
  );

const inputsSchema = z.object({
  up_to: isoDate,
  items: z.array(itemSchema),
  terms: z.array(
    z.object({
      contract_id: z.uuid(),
      effective_from: isoDate,
      markup_bps: z.number().int().min(0).max(MAX_MARKUP_BPS),
      rebill_materials: z.boolean(),
      seq: z.number().int().min(1),
    }),
  ),
});

export interface RebillInputs {
  upTo: string;
  costs: RebillableCost[];
  terms: RebillTermsVersion[];
}

export function parseRebillInputs(raw: unknown): RebillInputs {
  const data = inputsSchema.parse(raw);
  return {
    upTo: data.up_to,
    costs: data.items.map((i) => ({
      sourceKind: i.source_kind,
      costEntryId: i.cost_entry_id,
      stockMovementId: i.stock_movement_id,
      costMonth: i.cost_month,
      itemDate: i.item_date,
      billDate: i.bill_date,
      contractId: i.contract_id,
      siteId: i.site_id,
      costKobo: i.cost_kobo,
      description: i.description,
      serviceType: i.service_type,
      whtRateBps: i.wht_rate_bps,
      waitingReason: i.waiting_reason,
    })),
    terms: data.terms.map((t) => ({
      contractId: t.contract_id,
      effectiveFrom: t.effective_from,
      markupBps: t.markup_bps,
      rebillMaterials: t.rebill_materials,
      seq: t.seq,
    })),
  };
}

export class RebillReadError extends Error {
  override name = "RebillReadError";
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/**
 * What waits up to `upTo`: every contract, or one contract's (with `invoiceId`, the costs already
 * on that draft count as waiting for it).
 */
export async function loadRebillInputs(
  supabase: Client,
  organisationId: string,
  options: { upTo: string; contractId?: string; invoiceId?: string },
): Promise<RebillInputs> {
  const { data, error } = await supabase.rpc("rebillable_cost_inputs", {
    p_organisation_id: organisationId,
    p_up_to: options.upTo,
    ...(options.contractId ? { p_contract_id: options.contractId } : {}),
    ...(options.invoiceId ? { p_invoice_id: options.invoiceId } : {}),
  });
  if (error) throw new RebillReadError(error.code, error.message);
  return parseRebillInputs(data);
}
