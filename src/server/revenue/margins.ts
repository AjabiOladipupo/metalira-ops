import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { canSeeArea, hasAnyPack, type Access } from "@/lib/access";
import { toKobo } from "@/lib/money";
import { canReadPay } from "@/lib/pay-access";
import { COST_READERS, addMonths, type Month } from "@/lib/revenue/costs";
import {
  LABOUR_TOTAL_PARTIAL_TEXT,
  MARGIN_READERS,
  MARGIN_VIEWS,
  assignDimensions,
  costParts,
  labourParts,
  labourTotalParts,
  materialParts,
  overheadParts,
  revenueParts,
  summarise,
  type Figure,
  type LabourTotalInput,
  type MarginPart,
  type MarginRow,
  type MaterialMovementInput,
  type Measure,
  type RevenueLineInput,
} from "@/lib/revenue/margins";
import { allocateOverhead, type PoolPart } from "@/lib/revenue/overhead";
import { MutationError } from "@/server/identity/mutate";
import { readAllPages } from "@/server/supabase/read-all";
import type { Database } from "@/types/db";

import { costLinesInput, loadCostCategories, loadCostLines } from "./costs";
import { loadLabourCost } from "./labour-cost";
import { loadOverheadBasis, loadOverheadRules, monthList } from "./overhead";

/**
 * Slice 7.5: margin dashboards (docs/PHASE_7.md "What 7.5 built"; migration
 * 20261210150000_margins.sql). Every source is read as the signed-in person, never the secret
 * key, and only when the reader's role reads it and shows its area; otherwise it is "Not shown":
 *
 * - revenue: `revenue_lines` (invoice readers with Invoices shown);
 * - labour: 7.0's `labour_cost_lines` priced by the engine (pay readers with Payroll shown), or
 *   for the operations manager `site_labour_totals` (a site's total of 3 or more workers'
 *   released pay, none above half of it, correction pay that would show one person's left out
 *   and the total marked partial); nobody else sees labour (admin sees no pay);
 * - costs: 7.1's cost lines (cost readers with Costs shown);
 * - materials: 7.2's issues and returns under RLS (store readers with Stores shown);
 * - overhead: 7.3's rules and basis, the pool built here from the costs and office labour read
 *   above, so labour is priced once. A pool missing a part the reader can't see (overhead costs,
 *   office pay) gives no shares ("Not shown"), never a share of part of it.
 *
 * The joining and the maths are src/lib/revenue/margins.ts.
 */

type Client = SupabaseClient<Database>;

export type LabourAccess = "full" | "totals" | "none";

export interface MarginsSeen {
  revenue: boolean;
  labour: LabourAccess;
  costs: boolean;
  materials: boolean;
}

/** Which sources the reader sees, by their packs and the areas their role shows. */
export function marginsSeen(access: Access): MarginsSeen {
  return {
    revenue: hasAnyPack(access, MARGIN_READERS) && canSeeArea(access, "invoices"),
    labour:
      canReadPay(access) && canSeeArea(access, "payroll")
        ? "full"
        : hasAnyPack(access, ["ops_manager"])
          ? "totals"
          : "none",
    costs: hasAnyPack(access, COST_READERS) && canSeeArea(access, "costs"),
    materials:
      hasAnyPack(access, ["owner", "super_admin", "admin", "finance", "ops_manager"]) &&
      canSeeArea(access, "stores"),
  };
}

/** Measures the reader can't see at all: always "Not shown". */
export function hiddenMeasures(seen: MarginsSeen): Set<Measure> {
  const hidden = new Set<Measure>();
  if (!seen.revenue) hidden.add("revenue");
  if (seen.labour === "none") hidden.add("labour");
  if (!seen.costs) hidden.add("costs");
  if (!seen.materials) hidden.add("materials");
  // The pool holds overhead costs and office pay: without either, no share is shown.
  if (!seen.costs || seen.labour === "none") hidden.add("overhead");
  return hidden;
}

export const marginsInput = costLinesInput;

function lastDay(month: Month): string {
  const next = new Date(`${addMonths(month, 1)}T00:00:00Z`);
  next.setUTCDate(0);
  return next.toISOString().slice(0, 10);
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const kobo = z.union([z.number(), z.string()]).transform((v) => toKobo(v));

const revenueRow = z.object({
  line_key: z.string().min(1),
  month: z.string().regex(DATE),
  source: z.enum(["invoice", "credit_note"]),
  invoice_id: z.uuid(),
  invoice_number: z.string().nullable(),
  credit_note_number: z.string().nullable(),
  client_id: z.uuid(),
  contract_id: z.uuid(),
  site_id: z.uuid().nullable(),
  description: z.string(),
  amount_kobo: kobo,
  currency: z.literal("NGN"),
});

export async function loadRevenueLines(
  supabase: Client,
  organisationId: string,
  from: Month,
  to: Month,
): Promise<RevenueLineInput[]> {
  const { data, error } = await readAllPages(
    (after, limit) =>
      supabase.rpc("revenue_lines", {
        p_organisation_id: organisationId,
        p_from: from,
        p_to: lastDay(to),
        p_limit: limit,
        ...(after === null ? {} : { p_after: after }),
      }),
    (row) => row.line_key,
  );
  if (error) {
    if (error.code === "42501" || error.code === "MLAR1") {
      throw new MutationError("forbidden", "Your role can't read revenue.");
    }
    throw new Error(`Could not read revenue (${error.code})`);
  }
  return z
    .array(revenueRow)
    .parse(data)
    .map((r) => ({
      lineKey: r.line_key,
      month: r.month,
      source: r.source,
      invoiceId: r.invoice_id,
      invoiceNumber: r.invoice_number,
      creditNoteNumber: r.credit_note_number,
      clientId: r.client_id,
      contractId: r.contract_id,
      siteId: r.site_id,
      description: r.description,
      amountKobo: r.amount_kobo,
    }));
}

const totalsResult = z.object({
  rows: z.array(
    z.object({
      month: z.string().regex(/^\d{4}-\d{2}-01$/),
      bucket: z.enum(["site", "office", "unallocated"]),
      siteId: z.uuid().nullable(),
      costKobo: z
        .string()
        .regex(/^-?\d+$/)
        .nullable(),
      reason: z.enum(["few_workers", "estimate", "dominant"]).nullable(),
      partial: z.boolean(),
    }),
  ),
});

/**
 * The operations manager's labour: totals per site of 3 or more workers' released pay, none above
 * half of it; correction pay that would show one person's is left out and the total marked partial.
 */
export async function loadSiteLabourTotals(
  supabase: Client,
  organisationId: string,
  from: Month,
  to: Month,
): Promise<LabourTotalInput[]> {
  const { data, error } = await supabase.rpc("site_labour_totals", {
    p_organisation_id: organisationId,
    p_from: from,
    p_to: lastDay(to),
  });
  if (error) {
    if (error.code === "42501" || error.code === "MLAR1") {
      throw new MutationError("forbidden", "Your role can't read labour totals.");
    }
    throw new Error(`Could not read labour totals (${error.code})`);
  }
  return totalsResult.parse(data).rows.map((r) => ({
    month: r.month,
    bucket: r.bucket,
    siteId: r.siteId,
    costKobo: r.costKobo === null ? null : toKobo(r.costKobo),
    reason: r.reason,
    partial: r.partial,
  }));
}

type MovementRow = Pick<
  Database["public"]["Tables"]["stock_movements"]["Row"],
  | "id"
  | "kind"
  | "store_id"
  | "item_id"
  | "site_id"
  | "movement_date"
  | "qty_milli"
  | "value_kobo"
  | "cost_entry_id"
>;

/** Issues to sites and returns from them in the range, read page by page under RLS. */
export async function loadMaterialMovements(
  supabase: Client,
  organisationId: string,
  from: Month,
  to: Month,
): Promise<MaterialMovementInput[]> {
  const { data, error } = await readAllPages<MovementRow>(
    async (after, limit) => {
      let q = supabase
        .from("stock_movements")
        .select(
          "id, kind, store_id, item_id, site_id, movement_date, qty_milli, value_kobo, cost_entry_id",
        )
        .eq("organisation_id", organisationId)
        .in("kind", ["issue", "return"])
        .gte("movement_date", from)
        .lte("movement_date", lastDay(to))
        .order("id")
        .limit(limit);
      if (after) q = q.gt("id", after);
      return q;
    },
    (row) => row.id,
  );
  if (error) throw new Error(`Could not read stock movements (${error.code})`);
  return data
    .filter((m) => m.site_id !== null)
    .map((m) => ({
      id: m.id,
      kind: m.kind === "return" ? "return" : "issue",
      storeId: m.store_id,
      itemId: m.item_id,
      siteId: m.site_id ?? "",
      date: m.movement_date,
      qtyMilli: BigInt(m.qty_milli),
      valueKobo: toKobo(m.value_kobo),
      costEntryId: m.cost_entry_id,
    }));
}

export interface MarginNames {
  sites: Map<string, { name: string; clientId: string | null; office: boolean }>;
  clients: Map<string, string>;
  contracts: Map<string, { name: string; clientId: string }>;
  workers: Map<string, string>;
  categories: Map<string, string>;
  items: Map<string, { name: string; unit: string }>;
  stores: Map<string, string>;
  costs: Map<string, string>;
}

export interface MarginsResult {
  fromMonth: Month;
  toMonth: Month;
  months: Month[];
  seen: MarginsSeen;
  hidden: Set<Measure>;
  parts: MarginPart[];
  names: MarginNames;
  /** Workers whose open pay the engine couldn't estimate: labour may be short. */
  unpricedWorkers: number;
}

async function readNames(
  supabase: Client,
  organisationId: string,
  wanted: { workers: boolean; costs: boolean; materials: boolean },
): Promise<Omit<MarginNames, "costs">> {
  const [sites, clients, contracts, workers, categories, items, stores] = await Promise.all([
    supabase
      .from("sites")
      .select("id, name, client_id, kind")
      .eq("organisation_id", organisationId),
    supabase.from("clients").select("id, name").eq("organisation_id", organisationId),
    supabase.from("contracts").select("id, name, client_id").eq("organisation_id", organisationId),
    wanted.workers
      ? supabase
          .from("workers")
          .select("id, first_name, last_name")
          .eq("organisation_id", organisationId)
      : null,
    wanted.costs ? loadCostCategories(supabase, organisationId) : null,
    wanted.materials
      ? supabase.from("items").select("id, name, unit").eq("organisation_id", organisationId)
      : null,
    wanted.materials
      ? supabase.from("stores").select("id, name").eq("organisation_id", organisationId)
      : null,
  ]);
  // Names are only labels: a source the role can't read gives none ("Not found" on screen).
  return {
    sites: new Map(
      (sites.data ?? []).map((s) => [
        s.id,
        { name: s.name, clientId: s.client_id, office: s.kind === "office" },
      ]),
    ),
    clients: new Map((clients.data ?? []).map((c) => [c.id, c.name])),
    contracts: new Map(
      (contracts.data ?? []).map((c) => [c.id, { name: c.name, clientId: c.client_id }]),
    ),
    workers: new Map(
      (workers?.data ?? []).map((w) => [w.id, `${w.first_name} ${w.last_name}`.trim()]),
    ),
    categories: new Map((categories ?? []).map((c) => [c.id, c.name])),
    items: new Map((items?.data ?? []).map((i) => [i.id, { name: i.name, unit: i.unit }])),
    stores: new Map((stores?.data ?? []).map((s) => [s.id, s.name])),
  };
}

/**
 * Everything behind the margins for whole months `from`..`to` (1 to 12), as the reader may see
 * it. Labour is read once and feeds both the sites' labour and the overhead pool's office pay.
 */
export async function loadMargins(
  supabase: Client,
  organisationId: string,
  input: z.output<typeof marginsInput>,
  seen: MarginsSeen,
): Promise<MarginsResult> {
  const { from, to } = input;
  const months = monthList(from, to);
  const [revenue, labour, totals, costs, movements, rules, basis, names] = await Promise.all([
    seen.revenue ? loadRevenueLines(supabase, organisationId, from, to) : null,
    seen.labour === "full"
      ? loadLabourCost(supabase, organisationId, { from, to: lastDay(to) })
      : null,
    seen.labour === "totals" ? loadSiteLabourTotals(supabase, organisationId, from, to) : null,
    seen.costs ? loadCostLines(supabase, organisationId, { from, to }) : null,
    seen.materials ? loadMaterialMovements(supabase, organisationId, from, to) : null,
    loadOverheadRules(supabase, organisationId),
    loadOverheadBasis(supabase, organisationId, from, to),
    readNames(supabase, organisationId, {
      workers: seen.labour === "full",
      costs: seen.costs,
      materials: seen.materials,
    }),
  ]);

  // The overhead pool: overhead costs and office pay, each only as the reader sees it.
  const pool: PoolPart[] = [];
  const estimateMonths = new Set<Month>();
  const officeHiddenMonths = new Set<Month>();
  for (const line of costs?.lines ?? []) {
    if (line.tagKind !== "overhead") continue;
    pool.push({
      month: line.month,
      source: "cost",
      categoryId: line.categoryId,
      amountKobo: line.amountKobo,
    });
  }
  for (const line of labour?.lines ?? []) {
    if (line.bucket !== "office") continue;
    pool.push({
      month: line.month,
      source: "office_labour",
      categoryId: null,
      amountKobo: line.costKobo,
    });
    if (line.basis === "estimate") estimateMonths.add(line.month);
  }
  for (const row of totals ?? []) {
    if (row.bucket !== "office") continue;
    if (row.costKobo === null) officeHiddenMonths.add(row.month);
    else
      pool.push({
        month: row.month,
        source: "office_labour",
        categoryId: null,
        amountKobo: row.costKobo,
      });
  }
  const overhead = allocateOverhead(months, pool, basis.rows, rules, basis.shown);

  const reversed = new Set(
    (costs?.entries ?? []).flatMap((e) => (e.reversesId ? [e.reversesId] : [])),
  );
  const parts: MarginPart[] = [
    ...revenueParts(revenue ?? []),
    ...labourParts(
      (labour?.lines ?? []).map((l) => ({
        workerId: l.workerId,
        month: l.month,
        bucket: l.bucket,
        siteId: l.siteId,
        contractId: l.contractId,
        periodStart: l.periodStart,
        approvedMinutes: l.approvedMinutes,
        costKobo: l.costKobo,
        basis: l.basis,
        runId: l.runId,
      })),
    ),
    ...labourTotalParts(totals ?? []),
    ...costParts(costs?.lines ?? []),
    ...materialParts(movements ?? [], reversed),
    ...(seen.costs && seen.labour !== "none"
      ? overheadParts(overhead, estimateMonths, officeHiddenMonths)
      : []),
  ];
  const assigned = assignDimensions(parts, {
    siteClient: new Map([...names.sites].map(([id, s]) => [id, s.clientId])),
    contractClient: new Map([...names.contracts].map(([id, c]) => [id, c.clientId])),
  });
  return {
    fromMonth: from,
    toMonth: to,
    months,
    seen,
    hidden: hiddenMeasures(seen),
    parts: assigned,
    names: {
      ...names,
      costs: new Map((costs?.entries ?? []).map((e) => [e.id, e.description])),
    },
    unpricedWorkers: new Set((labour?.unpriced ?? []).map((u) => u.workerId)).size,
  };
}

// ---------------------------------------------------------------------------
// For the registry's read (Lira in slice 7.6): figures as digit strings, no lines.
// ---------------------------------------------------------------------------

const figureForRead = (f: Figure) => ({
  kobo: f.kobo === null ? null : f.kobo.toString(),
  estimate: f.estimate,
});

const rowForRead = (r: MarginRow) => ({
  key: r.key,
  revenue: figureForRead(r.figures.revenue),
  labour: figureForRead(r.figures.labour),
  costs: figureForRead(r.figures.costs),
  materials: figureForRead(r.figures.materials),
  overhead: figureForRead(r.figures.overhead),
  labourMargin: figureForRead(r.labourMargin),
  contributionMargin: figureForRead(r.contributionMargin),
  trueMargin: figureForRead(r.trueMargin),
});

/**
 * The notes under the margins (the Revenue page and Lira's revenue reads say the same): why a
 * figure is "Not shown" to this role, and when labour may be short.
 */
export function marginNotes(result: Pick<MarginsResult, "seen" | "parts" | "unpricedWorkers">): {
  id: string;
  text: string;
}[] {
  const notes: { id: string; text: string }[] = [];
  const { seen } = result;
  if (!seen.revenue) {
    notes.push({
      id: "revenue",
      text: "Invoices are hidden for your role, so revenue and the margins are not shown.",
    });
  }
  if (seen.labour === "none") {
    notes.push({
      id: "labour",
      text: "Pay is not shown to your role, so labour, overhead and the margins after them are not shown.",
    });
  } else if (seen.labour === "totals") {
    notes.push({
      id: "labour",
      text: "Labour shows only as a site's total of 3 or more people's released pay, when no one person is more than half of it. Other sites, office staff and pay not yet released are not shown.",
    });
    if (result.parts.some((p) => p.ref.kind === "labour_total" && p.ref.partial)) {
      notes.push({ id: "partial", text: `${LABOUR_TOTAL_PARTIAL_TEXT}.` });
    }
  }
  if (!seen.costs) {
    notes.push({
      id: "costs",
      text: "Costs are hidden for your role, so direct costs, overhead and the margins after them are not shown.",
    });
  }
  if (!seen.materials) {
    notes.push({
      id: "materials",
      text: "Stores are hidden for your role, so materials and the margins after them are not shown.",
    });
  }
  if (result.unpricedWorkers > 0) {
    notes.push({
      id: "unpriced",
      text: `${result.unpricedWorkers} ${result.unpricedWorkers === 1 ? "person's" : "people's"} open pay couldn't be estimated, so labour may be short.`,
    });
  }
  return notes;
}

export function marginsForRead(result: MarginsResult) {
  const byMonth = (month: Month) => result.parts.filter((p) => p.month === month);
  return {
    fromMonth: result.fromMonth,
    toMonth: result.toMonth,
    hidden: [...result.hidden],
    unpricedWorkers: result.unpricedWorkers,
    months: result.months.map((month) => ({
      month,
      ...Object.fromEntries(
        MARGIN_VIEWS.filter((v) => v !== "month").map((v) => [
          v,
          summarise(byMonth(month), v, result.hidden).map(rowForRead),
        ]),
      ),
    })),
    trend: summarise(result.parts, "month", result.hidden).map(rowForRead),
  };
}
