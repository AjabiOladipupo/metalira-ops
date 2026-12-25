import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { canSeeArea, hasAnyPack, type Access } from "@/lib/access";
import { sumKobo, toKobo } from "@/lib/money";
import { canReadPay } from "@/lib/pay-access";
import { exclusionOn } from "@/lib/payroll/left-out";
import { COST_READERS, addMonths, type Month } from "@/lib/revenue/costs";
import type { OfficeMonth } from "@/lib/revenue/cost-dashboard";
import {
  LABOUR_TOTAL_PARTIAL_TEXT,
  MARGIN_READERS,
  MARGIN_VIEWS,
  assignDimensions,
  costParts,
  costPoolParts,
  labourParts,
  labourTotalParts,
  materialParts,
  overheadParts,
  revenueParts,
  summarise,
  unpricedDaysOf,
  unpricedParts,
  type Figure,
  type LabourTotalInput,
  type MarginPart,
  type MarginRow,
  type Measure,
  type RevenueLineInput,
  type UnpricedDaysInput,
} from "@/lib/revenue/margins";
import { monthsWithPay, payStates, type PayState } from "@/lib/revenue/pay-state";
import { allocateOverhead, type PoolPart } from "@/lib/revenue/overhead";
import { MutationError } from "@/server/identity/mutate";
import { loadExclusionVersions } from "@/server/payroll/pay-exclusions";
import { readAllPages } from "@/server/supabase/read-all";
import type { Database } from "@/types/db";

import { costLinesInput, loadCostCategories, loadCostLines } from "./costs";
import { loadLabourCost, type LabourCostResult } from "./labour-cost";
import { loadMaterialMovements } from "./material-movements";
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
  const costs = hasAnyPack(access, COST_READERS) && canSeeArea(access, "costs");
  return {
    revenue: hasAnyPack(access, MARGIN_READERS) && canSeeArea(access, "invoices"),
    labour:
      canReadPay(access) && canSeeArea(access, "payroll")
        ? "full"
        : hasAnyPack(access, ["ops_manager"])
          ? "totals"
          : "none",
    costs,
    // 7.7 review L4: materials are valued at cost, so a role that hides Costs doesn't see them
    // either, even when it shows Stores (Claude default under the owner's delegation, 11 Dec 2026).
    materials:
      costs &&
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
  // The pool holds overhead costs, costs and materials at offices (7.7 review M1) and office
  // pay: without any of them, no share is shown.
  if (!seen.costs || !seen.materials || seen.labour === "none") hidden.add("overhead");
  return hidden;
}

export const marginsInput = costLinesInput;

export { loadMaterialMovements } from "./material-movements";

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

/**
 * Slice 13.7: worked days with no agreed price, or that won't be billed, by month, contract and
 * site. Only contracts that started without rates have any. Read with the invoices' own rule, so it
 * is empty where revenue isn't seen.
 */
export async function loadUnpricedDays(
  supabase: Client,
  organisationId: string,
  from: Month,
  to: Month,
): Promise<UnpricedDaysInput[]> {
  // In pages, past the API's 1,000 rows: by month, contract and site, which name one row. A contract
  // charged by the month has one row a month, with no site.
  const { data, error } = await readAllPages(
    (after, limit) => {
      const q = supabase
        .rpc("unpriced_days", {
          p_organisation_id: organisationId,
          p_from: from,
          p_to: lastDay(to),
        })
        .order("month")
        .order("contract_id")
        .order("site_id")
        .limit(limit);
      if (after === null) return q;
      const [month, contract, site] = after.split("|");
      return q.or(
        [
          `month.gt.${month}`,
          `and(month.eq.${month},contract_id.gt.${contract})`,
          ...(site ? [`and(month.eq.${month},contract_id.eq.${contract},site_id.gt.${site})`] : []),
        ].join(","),
      );
    },
    (r) => `${r.month}|${r.contract_id}|${(r.site_id as string | null) ?? ""}`,
  );
  if (error) {
    // Clients and billing switched off: there is nobody to bill.
    if (error.code === "MLAR1" || error.code === "42501") return [];
    throw new Error(`Could not read days with no rate (${error.code})`);
  }
  const rows = data;
  // The generated type can't say it: a contract charged by the month has no single site.
  const siteOf = (r: (typeof rows)[number]) => r.site_id as string | null;
  const monthly = [...new Set(rows.filter((r) => siteOf(r) === null).map((r) => r.contract_id))];
  const sites = new Map<string, string[]>();
  // A hundred contracts at a time, so the address stays short.
  for (let i = 0; i < monthly.length; i += 100) {
    const ids = monthly.slice(i, i + 100);
    const read = await readAllPages(
      (after, limit) => {
        let q = supabase
          .from("contract_sites")
          .select("id, contract_id, site_id")
          .eq("organisation_id", organisationId)
          .in("contract_id", ids);
        if (after !== null) q = q.gt("id", after);
        return q.order("id").limit(limit);
      },
      (r) => r.id,
    );
    if (read.error) throw new Error(`Could not read a contract's sites (${read.error.code})`);
    for (const s of read.data) {
      sites.set(s.contract_id, [...(sites.get(s.contract_id) ?? []), s.site_id]);
    }
  }
  return rows.map((r) => ({
    month: r.month,
    clientId: r.client_id,
    contractId: r.contract_id,
    siteId: siteOf(r),
    siteIds: sites.get(r.contract_id) ?? [],
    waitingDays: r.waiting_days,
    writtenOffDays: r.written_off_days,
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
  /**
   * What the overhead pool holds from the offices, by month (slice 13.12): the materials issued to
   * them, the office staff pay as the reader may see it, and the whole pool. Null: not shown.
   */
  offices: Map<Month, OfficeMonth>;
  /** Workers whose open pay the engine couldn't estimate: labour may be short. */
  unpricedWorkers: number;
  /** The same people by the months that hold their days. */
  unpriced: readonly Pick<
    LabourCostResult["unpriced"][number],
    "workerId" | "periodStart" | "months"
  >[];
}

async function readNames(
  supabase: Client,
  organisationId: string,
  wanted: { workers: boolean; costs: boolean; materials: boolean },
): Promise<Omit<MarginNames, "costs">> {
  const byId = (row: { id: string }) => row.id;
  // Page by page: past 1,000 names the rest would read "Not found", and an office would count as a
  // client's site.
  const [sites, clients, contracts, workers, categories, items, stores] = await Promise.all([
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
        .select("id, name, client_id")
        .eq("organisation_id", organisationId);
      if (after !== null) q = q.gt("id", after);
      return q.order("id").limit(limit);
    }, byId),
    wanted.workers
      ? readAllPages((after, limit) => {
          let q = supabase
            .from("workers")
            .select("id, first_name, last_name")
            .eq("organisation_id", organisationId);
          if (after !== null) q = q.gt("id", after);
          return q.order("id").limit(limit);
        }, byId)
      : null,
    wanted.costs ? loadCostCategories(supabase, organisationId) : null,
    wanted.materials
      ? readAllPages((after, limit) => {
          let q = supabase
            .from("items")
            .select("id, name, unit")
            .eq("organisation_id", organisationId);
          if (after !== null) q = q.gt("id", after);
          return q.order("id").limit(limit);
        }, byId)
      : null,
    wanted.materials
      ? readAllPages((after, limit) => {
          let q = supabase.from("stores").select("id, name").eq("organisation_id", organisationId);
          if (after !== null) q = q.gt("id", after);
          return q.order("id").limit(limit);
        }, byId)
      : null,
  ]);
  // Which sites are offices decides where a cost counts, so this one is never guessed.
  if (sites.error) throw new Error(`Could not read sites (${sites.error.code})`);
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
  const [revenue, unpricedDays, labour, totals, costs, movements, rules, basis, names] =
    await Promise.all([
      seen.revenue ? loadRevenueLines(supabase, organisationId, from, to) : null,
      seen.revenue ? loadUnpricedDays(supabase, organisationId, from, to) : [],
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

  // Offices (from the names read): their costs and materials are overhead (7.7 review M1).
  const officeSiteIds = new Set(
    [...names.sites].flatMap(([id, site]) => (site.office ? [id] : [])),
  );
  const reversed = new Set(
    (costs?.entries ?? []).flatMap((e) => (e.reversesId ? [e.reversesId] : [])),
  );

  // The overhead pool: overhead costs, costs and materials at offices, and office pay, each only
  // as the reader sees it.
  const pool: PoolPart[] = costPoolParts(
    costs?.lines ?? [],
    movements ?? [],
    reversed,
    officeSiteIds,
  );
  const estimateMonths = new Set<Month>();
  const officeHiddenMonths = new Set<Month>();
  const officePartialMonths = new Set<Month>();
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
    else {
      pool.push({
        month: row.month,
        source: "office_labour",
        categoryId: null,
        amountKobo: row.costKobo,
      });
      // 7.7 review L2: office pay that leaves correction pay out makes the shares partial.
      if (row.partial) officePartialMonths.add(row.month);
    }
  }
  const officeMaterials = costPoolParts([], movements ?? [], reversed, officeSiteIds);
  const inMonth = (list: readonly PoolPart[], month: Month) =>
    sumKobo(list.filter((p) => p.month === month).map((p) => p.amountKobo));
  const officePay = pool.filter((p) => p.source === "office_labour");
  const overhead = allocateOverhead(months, pool, basis.rows, rules, basis.shown);
  const hidden = hiddenMeasures(seen);
  const offices = new Map(
    months.map((m, i) => [
      m,
      {
        materialsKobo: seen.materials ? inMonth(officeMaterials, m) : null,
        payKobo: seen.labour === "none" || officeHiddenMonths.has(m) ? null : inMonth(officePay, m),
        poolKobo:
          hidden.has("overhead") || officeHiddenMonths.has(m)
            ? null
            : (overhead[i]?.poolKobo ?? null),
        byHours: (overhead[i]?.pools ?? []).every((p) => p.basis === "approved_hours"),
      },
    ]),
  );

  const parts: MarginPart[] = [
    ...revenueParts(revenue ?? []),
    ...unpricedParts(unpricedDays),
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
        costTag: l.costTag,
        splitBps: l.splitBps,
      })),
    ),
    ...labourTotalParts(totals ?? []),
    ...costParts(costs?.lines ?? [], officeSiteIds),
    ...materialParts(movements ?? [], reversed, officeSiteIds),
    ...(hidden.has("overhead")
      ? []
      : overheadParts(overhead, estimateMonths, officeHiddenMonths, officePartialMonths)),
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
    hidden,
    parts: assigned,
    names: {
      ...names,
      costs: new Map((costs?.entries ?? []).map((e) => [e.id, e.description])),
    },
    offices,
    unpricedWorkers: new Set((labour?.unpriced ?? []).map((u) => u.workerId)).size,
    unpriced: labour?.unpriced ?? [],
  };
}

/** Who reads every timesheet day in the company (the table's own policy; a line manager doesn't). */
const TIMESHEET_DAY_READERS = ["owner", "super_admin", "admin", "hr", "ops_manager"] as const;

/**
 * Slice 13.4 (money review M1): the months with a day still waiting for approval, a yes or no each,
 * read as the signed-in person. Null when their role can't read the company's timesheets (Finance,
 * or a custom role hiding Timesheets): the page then claims nothing about waiting days.
 */
export async function loadWaitingMonths(
  supabase: Client,
  organisationId: string,
  months: readonly Month[],
  access: Access,
): Promise<Set<Month> | null> {
  if (!hasAnyPack(access, TIMESHEET_DAY_READERS) || !canSeeArea(access, "timesheets")) return null;
  const found = await Promise.all(
    months.map(async (month) => {
      const { data, error } = await supabase
        .from("timesheet_lines")
        .select("id")
        .eq("organisation_id", organisationId)
        .in("status", ["pending", "disputed"])
        .gte("work_date", month)
        .lte("work_date", lastDay(month))
        .limit(1);
      if (error) throw new Error(`Could not read waiting days (${error.code})`);
      return data.length > 0 ? [month] : [];
    }),
  );
  return new Set(found.flat());
}

/** Everyone employed on a day of the range, with their dates. */
async function loadEmployed(supabase: Client, organisationId: string, from: string, to: string) {
  const { data, error } = await readAllPages(
    (after, limit) => {
      let q = supabase
        .from("workers")
        .select("id, start_date, end_date")
        .eq("organisation_id", organisationId)
        .lte("start_date", to)
        .or(`end_date.is.null,end_date.gte.${from}`);
      if (after !== null) q = q.gt("id", after);
      return q.order("id", { ascending: true }).limit(limit);
    },
    (row) => row.id,
  );
  if (error) throw new Error(`Could not read who was employed (${error.code})`);
  return data.map((w) => ({ id: w.id, startDate: w.start_date, endDate: w.end_date }));
}

/**
 * How each month's pay stands, for the marks on its margins. Empty when pay isn't seen at all.
 *
 * People not paid through payroll here (slice 12.4) never keep a month an estimate. Who they are is
 * read under the person's own row-level security, by exactly the roles that see pay by person; an
 * operations manager can't read it, so for them such a person still counts as someone to pay.
 */
export async function loadPayStates(
  supabase: Client,
  organisationId: string,
  result: Pick<MarginsResult, "months" | "seen" | "parts" | "unpriced">,
  access: Access,
  thisMonth: Month,
): Promise<Map<Month, PayState>> {
  if (result.seen.labour === "none") return new Map();
  // Only an ended month with something in it and no wages at all asks who there was to pay.
  const monthsOf = (measure?: string) =>
    new Set(result.parts.filter((p) => !measure || p.measure === measure).map((p) => p.month));
  const [any, paid] = [monthsOf(), monthsOf("labour")];
  const unsure = result.months.filter((m) => m < thisMonth && any.has(m) && !paid.has(m));
  const [first, last] = [unsure[0], unsure.at(-1)];
  const [waiting, people, versions] = await Promise.all([
    loadWaitingMonths(supabase, organisationId, result.months, access),
    first && last ? loadEmployed(supabase, organisationId, first, lastDay(last)) : [],
    result.seen.labour === "full" && (first || result.unpriced.length > 0)
      ? loadExclusionVersions(supabase, organisationId, lastDay(result.months.at(-1) ?? thisMonth))
      : [],
  ]);
  const paidHere = result.unpriced.filter(
    (u) =>
      !exclusionOn(
        versions.filter((v) => v.workerId === u.workerId),
        u.periodStart,
      )?.excluded,
  );
  return payStates({
    months: result.months,
    thisMonth,
    waiting,
    unpriced: new Map(
      result.months.map((m) => [
        m,
        new Set(paidHere.filter((u) => u.months.includes(m)).map((u) => u.workerId)).size,
      ]),
    ),
    parts: result.parts,
    toPay: monthsWithPay(unsure, people, versions),
  });
}

// ---------------------------------------------------------------------------
// For the registry's read (Lira in slice 7.6): figures as digit strings, no lines.
// ---------------------------------------------------------------------------

const figureForRead = (f: Figure) => ({
  kobo: f.kobo === null ? null : f.kobo.toString(),
  estimate: f.estimate,
  ...(f.noRate ? { noRateAgreedYet: true } : {}),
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

/** 7.7 review L2: the note when the overhead share holds partial office pay. */
export const OVERHEAD_PARTIAL_TEXT = `Overhead shares hold office staff pay with some correction pay left out so one person's pay can't be worked out.`;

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
  const unpriced = unpricedDaysOf(result.parts);
  if (unpriced.waitingDays > 0) {
    notes.push({
      id: "no_rate",
      text: `${unpriced.waitingDays} ${unpriced.waitingDays === 1 ? "day has" : "days have"} no rate agreed yet in the months shown. Their wages count; what they will bill doesn't until the rates are agreed and the invoice is posted.`,
    });
  }
  if (unpriced.writtenOffDays > 0) {
    notes.push({
      id: "written_off",
      text: `${unpriced.writtenOffDays} ${unpriced.writtenOffDays === 1 ? "day" : "days"} in the months shown won't be billed. Their wages count as a cost.`,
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
    // 7.7 review L2: office pay in the overhead pool is a total like a site's, and may be partial.
    if (result.parts.some((p) => p.ref.kind === "overhead" && p.ref.partial)) {
      notes.push({ id: "overhead_partial", text: OVERHEAD_PARTIAL_TEXT });
    }
  }
  if (!seen.costs) {
    notes.push({
      id: "costs",
      text: "Costs are hidden for your role, so direct costs, materials (valued at cost), overhead and the margins after them are not shown.",
    });
  } else if (!seen.materials) {
    notes.push({
      id: "materials",
      text: "Stores are hidden for your role, so materials, overhead (it holds stock issued to offices) and the margins after them are not shown.",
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
