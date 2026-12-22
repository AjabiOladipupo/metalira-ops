import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { billingOff, canSeeArea, hasAnyPack, type Access } from "@/lib/access";
import type { RebillableCost } from "@/lib/billing/rebill";
import { errorSummary } from "@/lib/observability/scrub";
import type { Kobo } from "@/lib/money";
import { addMonths, type Month } from "@/lib/revenue/costs";
import { fitWithOverview, type FitLine } from "@/lib/revenue/cost-dashboard";
import { buildOverview } from "@/lib/revenue/overview";
import { loadRebillInputs, RebillReadError } from "@/server/business/invoicing/rebill";
import { UNBILLED_READERS } from "@/server/business/invoicing/unbilled";
import { readAllPages } from "@/server/supabase/read-all";
import type { Database } from "@/types/db";

import { loadMargins, loadPayStates, marginNotes, marginsSeen } from "./margins";

/**
 * Slice 13.12: what the Costs dashboard reads besides the costs themselves, each as the signed-in
 * person. The figures are worked out in src/lib/revenue/cost-dashboard.ts.
 */

type Client = SupabaseClient<Database>;

export interface CostNames {
  sites: Map<string, { name: string; clientId: string | null; office: boolean }>;
  clients: Map<string, string>;
  contracts: Map<string, { name: string; reference: string }>;
  workers: Map<string, { name: string; staffId: string; ended: boolean }>;
}

/** Every name a cost may carry, page by page: past 1,000 the rest would read "Not found". */
export async function loadCostNames(supabase: Client, organisationId: string): Promise<CostNames> {
  const byId = (row: { id: string }) => row.id;
  const [sites, clients, contracts, workers] = await Promise.all([
    readAllPages((after, limit) => {
      let q = supabase
        .from("sites")
        .select("id, name, client_id, kind")
        .eq("organisation_id", organisationId);
      if (after !== null) q = q.gt("id", after);
      return q.order("id").limit(limit);
    }, byId),
    readAllPages((after, limit) => {
      let q = supabase.from("clients").select("id, name").eq("organisation_id", organisationId);
      if (after !== null) q = q.gt("id", after);
      return q.order("id").limit(limit);
    }, byId),
    readAllPages((after, limit) => {
      let q = supabase
        .from("contracts")
        .select("id, name, reference")
        .eq("organisation_id", organisationId);
      if (after !== null) q = q.gt("id", after);
      return q.order("id").limit(limit);
    }, byId),
    readAllPages((after, limit) => {
      let q = supabase
        .from("workers")
        .select("id, first_name, last_name, staff_id, status")
        .eq("organisation_id", organisationId);
      if (after !== null) q = q.gt("id", after);
      return q.order("id").limit(limit);
    }, byId),
  ]);
  for (const r of [sites, clients, contracts, workers]) {
    if (r.error) throw new Error(`Could not read names (${r.error.code})`);
  }
  return {
    sites: new Map(
      sites.data.map((s) => [
        s.id,
        { name: s.name, clientId: s.client_id, office: s.kind === "office" },
      ]),
    ),
    clients: new Map(clients.data.map((c) => [c.id, c.name])),
    contracts: new Map(contracts.data.map((c) => [c.id, { name: c.name, reference: c.reference }])),
    workers: new Map(
      workers.data.map((w) => [
        w.id,
        {
          name: `${w.first_name} ${w.last_name}`.trim(),
          staffId: w.staff_id,
          ended: w.status === "ended",
        },
      ]),
    ),
  };
}

export type Waiting =
  /** Clients and billing is off: nothing is rebilled. */
  | { state: "off" }
  /** The role reads neither Ready to bill nor Invoices. */
  | { state: "hidden" }
  | { state: "failed" }
  | { state: "future" }
  | { state: "read"; costs: RebillableCost[] };

/** 7.4's waiting list up to the end of the month, or today when that is sooner. */
export async function loadWaitingToRebill(
  supabase: Client,
  organisationId: string,
  access: Access,
  month: Month,
  today: string,
): Promise<Waiting> {
  if (billingOff(access)) return { state: "off" };
  if (
    !hasAnyPack(access, UNBILLED_READERS) ||
    !(canSeeArea(access, "unbilled") || canSeeArea(access, "invoices"))
  ) {
    return { state: "hidden" };
  }
  if (month > today) return { state: "future" };
  const end = new Date(`${addMonths(month, 1)}T00:00:00Z`);
  end.setUTCDate(0);
  const last = end.toISOString().slice(0, 10);
  try {
    const inputs = await loadRebillInputs(supabase, organisationId, {
      upTo: last < today ? last : today,
    });
    return { state: "read", costs: inputs.costs };
  } catch (error) {
    if (error instanceof RebillReadError && ["42501", "MLAR1"].includes(error.code)) {
      return { state: "hidden" };
    }
    console.error("costs: what waits to be billed could not be read", errorSummary(error));
    return { state: "failed" };
  }
}

export interface CostFit {
  /** Null: the parts didn't add up to Money overview's figure, or a read failed. */
  lines: FitLine[] | null;
  notes: { id: string; text: string }[];
}

/** Money overview's "Other costs" for the month (and one client's site), and what it holds. */
export async function loadCostFit(
  supabase: Client,
  organisationId: string,
  access: Access,
  input: { month: Month; siteId: string | null; logged: Kobo; thisMonth: Month },
): Promise<CostFit> {
  const { month, siteId, logged, thisMonth } = input;
  try {
    const result = await loadMargins(
      supabase,
      organisationId,
      { from: month, to: month },
      marginsSeen(access),
    );
    const pay = await loadPayStates(supabase, organisationId, result, access, thisMonth);
    const overview = buildOverview({
      parts: result.parts,
      hidden: result.hidden,
      months: [month],
      month,
      view: "site",
      filter: { siteId, clientId: null },
      pay,
    });
    const offices = result.offices.get(month) ?? { materialsKobo: null, payKobo: null };
    const lines = fitWithOverview({ logged, overview, offices, siteId });
    if (!lines) console.error("costs: the parts don't add up to Money overview's other costs");
    return { lines, notes: marginNotes(result) };
  } catch (error) {
    console.error("costs: Money overview's figures could not be read", errorSummary(error));
    return { lines: null, notes: [] };
  }
}
