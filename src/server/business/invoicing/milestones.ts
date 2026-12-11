import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import type { BillableMilestone } from "@/lib/billing/milestones";
import { toKobo } from "@/lib/money";
import { SERVICE_TYPES } from "@/lib/rate-cards";
import type { Database } from "@/types/db";

/**
 * Slice 8.5: the approved phase reviews whose milestones wait to be billed
 * (public.billable_milestone_inputs, read with the signed-in user's own client: the function
 * checks the role and the Unbilled or Invoices area). Parsed strictly; amounts are text of whole
 * kobo read with `toKobo`, never through a number.
 */

type Client = SupabaseClient<Database>;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const itemSchema = z
  .object({
    review_id: z.uuid(),
    milestone_id: z.uuid(),
    project_id: z.uuid(),
    phase_id: z.uuid(),
    approved_on: isoDate,
    route: z.enum(["manager", "client_link"]),
    bill_date: isoDate.nullable(),
    contract_id: z.uuid(),
    site_id: z.uuid().nullable(),
    amount_kobo: z
      .string()
      .regex(/^[1-9]\d{0,14}$/)
      .transform((v) => toKobo(v)),
    description: z.string().min(1).max(300),
    service_type: z.enum(SERVICE_TYPES),
    wht_rate_bps: z.number().int().min(0).max(2000),
    waiting_reason: z.enum(["contract_not_live"]).nullable(),
    link_made_by: z.string().min(1).max(200).nullable(),
    // Slice 8.7 (review L1): billed, then credited in full; back in the queue.
    returned: z.boolean().default(false),
  })
  .refine(
    (i) => (i.waiting_reason === null) === (i.bill_date !== null),
    "A milestone waits or has its bill date.",
  );

const inputsSchema = z.object({ up_to: isoDate, items: z.array(itemSchema) });

export interface MilestoneInputs {
  upTo: string;
  milestones: BillableMilestone[];
}

export function parseMilestoneInputs(raw: unknown): MilestoneInputs {
  const data = inputsSchema.parse(raw);
  return {
    upTo: data.up_to,
    milestones: data.items.map((i) => ({
      reviewId: i.review_id,
      milestoneId: i.milestone_id,
      projectId: i.project_id,
      phaseId: i.phase_id,
      approvedOn: i.approved_on,
      route: i.route,
      billDate: i.bill_date,
      contractId: i.contract_id,
      siteId: i.site_id,
      amountKobo: i.amount_kobo,
      description: i.description,
      serviceType: i.service_type,
      whtRateBps: i.wht_rate_bps,
      waitingReason: i.waiting_reason,
      linkMadeByName: i.link_made_by,
      returned: i.returned,
    })),
  };
}

export class MilestoneReadError extends Error {
  override name = "MilestoneReadError";
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/**
 * What waits up to `upTo`: every contract, or one contract's (with `invoiceId`, the milestones
 * already on that draft count as waiting for it).
 */
export async function loadMilestoneInputs(
  supabase: Client,
  organisationId: string,
  options: { upTo: string; contractId?: string; invoiceId?: string },
): Promise<MilestoneInputs> {
  const { data, error } = await supabase.rpc("billable_milestone_inputs", {
    p_organisation_id: organisationId,
    p_up_to: options.upTo,
    ...(options.contractId ? { p_contract_id: options.contractId } : {}),
    ...(options.invoiceId ? { p_invoice_id: options.invoiceId } : {}),
  });
  if (error) throw new MilestoneReadError(error.code, error.message);
  return parseMilestoneInputs(data);
}
