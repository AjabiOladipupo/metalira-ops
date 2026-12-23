import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { daysBetweenInclusive } from "@/lib/billing/periods";
import { toKobo } from "@/lib/money";
import { RATE_UNITS, SERVICE_TYPES } from "@/lib/rate-cards";
import type { ManagerRole } from "@/lib/roles";
import {
  buildUnbilledQueue,
  type UnbilledInputs,
  type UnbilledQueue,
} from "@/lib/billing/unbilled";
import type { Database } from "@/types/db";

import { loadMilestoneInputs, MilestoneReadError } from "./milestones";
import { loadRebillInputs, RebillReadError } from "./rebill";

/**
 * The unbilled queue (slice 6.1). Reads public.unbilled_inputs with the signed-in user's own
 * client (the function checks the role: owner, admin, finance, ops_manager), parses it strictly
 * (amounts are text of whole kobo, read with `toKobo`, never through a number), and prices it
 * with the billing engine through `buildUnbilledQueue`. Nothing is stored: unbilled work is a
 * query, and the pending-days estimate is worked out here on every read.
 */

type Client = SupabaseClient<Database>;

/** Who sees unbilled work (docs/PHASE_6.md "Roles and access"). */
export const UNBILLED_READERS = [
  "owner",
  "super_admin",
  "admin",
  "finance",
  "ops_manager",
] as const satisfies readonly ManagerRole[];

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const koboText = z
  .string()
  .regex(/^\d{1,15}$/)
  .transform((v) => toKobo(v));
const minutes = z.number().int().min(0).max(1440);
const text = z.string().min(1).max(300);

const contractSchema = z.object({
  id: z.uuid(),
  client_id: z.uuid(),
  client_name: z.string().min(1).max(200),
  client_deducts_wht: z.enum(["expected", "not_deducted"]),
  client_withholds_vat: z.boolean(),
  reference: z.string().min(1).max(40),
  name: z.string().min(1).max(200),
  type: z.enum(["manned_post", "per_visit", "fixed_monthly", "per_job"]),
  billing_frequency: z.enum(["monthly", "fortnightly", "weekly", "on_completion"]),
  start_date: isoDate,
  go_live_date: isoDate,
  end_date: isoDate.nullable(),
  vat_applies: z.boolean(),
  vat_treatment: z.enum(["standard", "exempt", "zero_rated"]),
  billed_ranges: z.array(z.object({ from: isoDate, to: isoDate })),
  sites: z.array(z.object({ id: z.uuid(), name: z.string().min(1).max(200) })),
});

const rateCardSchema = z.object({
  id: z.uuid(),
  contract_id: z.uuid(),
  effective_from: isoDate,
  effective_to: isoDate.nullable(),
  lines: z.array(
    z.object({
      id: z.uuid(),
      role: text,
      band: text,
      unit: z.enum(RATE_UNITS),
      rate_kobo: koboText,
      ot_rate_kobo: koboText.nullable(),
      currency: z.literal("NGN"),
      service_type: z.enum(SERVICE_TYPES),
      wht_rate_bps: z.number().int().min(0).max(2000),
    }),
  ),
});

const unitSchema = z.object({
  id: z.uuid(),
  contract_id: z.uuid(),
  site_id: z.uuid(),
  kind: z.enum(["shift_post", "job"]),
  work_date: isoDate,
  unit: z.enum(["shift", "hour", "visit", "job"]),
  quantity_minutes: minutes,
  ot_minutes: minutes,
  quantity: z.number().int().min(1).max(10_000).nullable(),
  role: text,
  band: text,
  description: z.string().max(300).nullable(),
});

const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const pendingSchema = z.object({
  contract_id: z.uuid(),
  site_id: z.uuid(),
  role: text,
  band: text,
  unit: z.enum(["shift", "hour", "visit"]),
  days: count,
  days_with_minutes: count,
  worked_minutes: count,
  ot_minutes: count,
});

const inputsSchema = z.object({
  today: isoDate,
  vat_registered: z.boolean(),
  vat_registered_from: isoDate.nullable(),
  vat_rate_bps: z.number().int().min(0).max(2500),
  contracts: z.array(contractSchema),
  rate_cards: z.array(rateCardSchema),
  units: z.array(unitSchema),
  pending: z.array(pendingSchema),
  open_drafts: z.number().int().min(0).optional(),
});

/** The read's JSON as the queue's inputs. Throws on anything unexpected. */
export function parseUnbilledInputs(raw: unknown): UnbilledInputs {
  const data = inputsSchema.parse(raw);
  return {
    today: data.today,
    vat: {
      registered: data.vat_registered,
      registeredFrom: data.vat_registered_from,
      rateBps: data.vat_rate_bps,
    },
    contracts: data.contracts.map((c) => ({
      id: c.id,
      clientId: c.client_id,
      clientName: c.client_name,
      clientTax: { deductsWht: c.client_deducts_wht, withholdsVat: c.client_withholds_vat },
      reference: c.reference,
      name: c.name,
      type: c.type,
      billingFrequency: c.billing_frequency,
      startDate: c.start_date,
      goLiveDate: c.go_live_date,
      endDate: c.end_date,
      vatApplies: c.vat_applies,
      vatTreatment: c.vat_treatment,
      billedRanges: c.billed_ranges,
      sites: c.sites,
    })),
    rateCards: data.rate_cards.map((r) => ({
      id: r.id,
      contractId: r.contract_id,
      effectiveFrom: r.effective_from,
      effectiveTo: r.effective_to,
      lines: r.lines.map((l) => ({
        id: l.id,
        role: l.role,
        band: l.band,
        unit: l.unit,
        rateKobo: l.rate_kobo,
        currency: l.currency,
        otRateKobo: l.ot_rate_kobo,
        otMultiplierBps: null,
        serviceType: l.service_type,
        whtRateBps: l.wht_rate_bps,
      })),
    })),
    units: data.units.map((u) => ({
      id: u.id,
      contractId: u.contract_id,
      siteId: u.site_id,
      kind: u.kind,
      workDate: u.work_date,
      unit: u.unit,
      quantityMinutes: u.quantity_minutes,
      otMinutes: u.ot_minutes,
      quantity: u.quantity,
      role: u.role,
      band: u.band,
    })),
    ...(data.open_drafts !== undefined ? { openDrafts: data.open_drafts } : {}),
    pending: data.pending.map((p) => ({
      contractId: p.contract_id,
      siteId: p.site_id,
      role: p.role,
      band: p.band,
      unit: p.unit,
      days: p.days,
      daysWithMinutes: p.days_with_minutes,
      workedMinutes: p.worked_minutes,
      otMinutes: p.ot_minutes,
    })),
  };
}

export class UnbilledReadError extends Error {
  override name = "UnbilledReadError";
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Reads and prices the unbilled work up to `upTo` (today or earlier). */
export async function loadUnbilledQueue(
  supabase: Client,
  organisationId: string,
  options: { upTo: string; billToToday: boolean; clientIds?: string[] },
): Promise<UnbilledQueue> {
  return (await loadUnbilledInputsAndQueue(supabase, organisationId, options)).queue;
}

/** The queue with the inputs it was priced from (Lira's invoice readiness, L2.3). */
export async function loadUnbilledInputsAndQueue(
  supabase: Client,
  organisationId: string,
  options: { upTo: string; billToToday: boolean; clientIds?: string[]; workOnly?: boolean },
): Promise<{ inputs: UnbilledInputs; queue: UnbilledQueue }> {
  const [{ data, error }, rebill, milestones] = await Promise.all([
    supabase.rpc("unbilled_inputs", {
      p_organisation_id: organisationId,
      p_up_to: options.upTo,
      ...(options.clientIds ? { p_client_ids: options.clientIds } : {}),
    }),
    // Slice 7.4: rebillable costs and materials issued, and the contracts' rebill terms.
    loadRebillInputs(supabase, organisationId, { upTo: options.upTo }).catch((e: unknown) => {
      if (e instanceof RebillReadError) return e;
      throw e;
    }),
    // Slice 8.5: approved phase reviews' milestones not billed yet.
    loadMilestoneInputs(supabase, organisationId, { upTo: options.upTo }).catch((e: unknown) => {
      if (e instanceof MilestoneReadError) return e;
      throw e;
    }),
  ]);
  if (error) throw new UnbilledReadError(error.code, error.message);
  if (rebill instanceof RebillReadError) throw new UnbilledReadError(rebill.code, rebill.message);
  if (milestones instanceof MilestoneReadError) {
    throw new UnbilledReadError(milestones.code, milestones.message);
  }
  const parsed = parseUnbilledInputs(data);
  // Slice 12.0: the work alone, for what waits when Clients and billing is switched off (the costs
  // and the stage amounts are counted apart there).
  if (options.workOnly) {
    const inputs = { ...parsed, rebill: { costs: [], terms: rebill.terms }, milestones: [] };
    return {
      inputs,
      queue: buildUnbilledQueue(inputs, { upTo: options.upTo, billToToday: options.billToToday }),
    };
  }
  const inputs: UnbilledInputs = {
    ...parsed,
    rebill: {
      // A client filter leaves out the costs waiting without a contract.
      costs: options.clientIds
        ? rebill.costs.filter((c) => c.waitingReason === null)
        : rebill.costs,
      terms: rebill.terms,
    },
    // A client filter leaves out the milestones waiting for their contract.
    milestones: options.clientIds
      ? milestones.milestones.filter((m) => m.waitingReason === null)
      : milestones.milestones,
  };
  return {
    inputs,
    queue: buildUnbilledQueue(inputs, { upTo: options.upTo, billToToday: options.billToToday }),
  };
}

const daysOf = (g: { from: string; to: string }) => daysBetweenInclusive(g.from, g.to);

/**
 * The summary the ops agent reads (Lira groundwork): counts and totals per client, no worker
 * names, no lines, no descriptions. Amounts as whole-kobo text.
 */
export function summariseQueue(queue: UnbilledQueue) {
  return {
    upTo: queue.upTo,
    invoicesToCreate: queue.invoiceCount,
    subtotalKobo: queue.subtotalKobo.toString(),
    vatKobo: queue.vatKobo.toString(),
    totalKobo: queue.totalKobo.toString(),
    heldOutWorkUnits: queue.heldOutCount,
    pendingDays: queue.pending.days,
    pendingEstimateKobo: queue.pending.estimateKobo.toString(),
    // Slice 13.7: work whose price isn't agreed yet: days, never an amount.
    noRateAgreedYet: queue.clients.flatMap((c) =>
      c.contracts
        .filter((k) => !k.ratesAgreed)
        .map((k) => ({
          client: c.clientName,
          sites: k.siteNames,
          ...(k.type === "fixed_monthly"
            ? { calendarDaysWaiting: k.rateGaps.reduce((n, g) => n + daysOf(g), 0) }
            : { approvedDaysWaiting: k.heldOut.reduce((n, g) => n + g.workUnitIds.length, 0) }),
        })),
    ),
    clients: queue.clients.filter((c) => c.invoiceCount > 0 || c.contracts.some((k) => k.ratesAgreed)).map((c) => ({
      client: c.clientName,
      invoices: c.invoiceCount,
      subtotalKobo: c.subtotalKobo.toString(),
      totalKobo: c.totalKobo.toString(),
      ageDays: c.ageDays,
      heldOutWorkUnits: c.contracts.reduce(
        (s, k) => s + k.heldOut.reduce((t, g) => t + g.workUnitIds.length, 0),
        0,
      ),
    })),
  };
}
