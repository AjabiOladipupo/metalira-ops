import "server-only";

import { createHash } from "node:crypto";

import { hasAnyPack } from "@/lib/access";
import { formatDate } from "@/lib/dates";
import {
  EQUIPMENT_SPREAD_MONTHS,
  STOCK_MANAGERS,
  STOCK_UNIT_LABELS,
  averageValue,
  formatQuantity,
  isCostedEquipment,
  type StockUnit,
} from "@/lib/materials/stock";
import { formatNaira, toKobo, type Kobo } from "@/lib/money";
import {
  addMonths,
  costMonthAmounts,
  monthLabel,
  monthOfDate,
  type CostCategoryKind,
} from "@/lib/revenue/costs";
import { organisationToday } from "@/server/business/contracts-data";
import { MutationError, accessOf, type MutationContext } from "@/server/identity/mutate";
import type { recordMovementSchema } from "@/server/materials/stock";
import type { logCostSchema } from "@/server/revenue/costs";

import type { CapabilityPreview, PreviewFn } from "./types";

/**
 * Slice 7.6 (docs/PHASE_7.md "What 7.6 built"): what Lira's two business cards read and show.
 *
 * - `costs.log`: one cost, priced and tagged exactly as the Costs page's form would log it
 *   (7.1's `log_cost_entry`). The card names the category, the amount, the month it counts from,
 *   the schedule, what it is for and whether it is rebillable, and warns when the same cost is
 *   already logged that day. Never a receipt (Lira can't attach a file).
 * - `stock.issue`: one issue of one item from one store to one site at the store's moving
 *   weighted average (7.2's `record_stock_movement`), with the on hand before and after and the
 *   value it will carry; equipment over ₦100,000 a unit says it goes to costs. Never below zero.
 *
 * Every read is as the person (their own client, under row-level security): a keeper sees only
 * the stores they keep, and a role hiding an area reads nothing there. Names only, never ids, on
 * the card; changes nothing.
 */

type ReadCtx = Pick<MutationContext, "supabase" | "organisationId">;

export const sha = (value: unknown) =>
  createHash("sha256")
    .update(
      JSON.stringify(value ?? null, (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v)),
      "utf8",
    )
    .digest("hex");

function refuse(summary: string): CapabilityPreview {
  return { summary, changes: [] };
}

/** Case, spacing and width folded, to compare names the way a person reads them. */
export function cardNameKey(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

// ---------------------------------------------------------------------------------------------
// Names, as the person reads them
// ---------------------------------------------------------------------------------------------

export interface CardSite {
  id: string;
  name: string;
  clientId: string | null;
  clientName: string | null;
  office: boolean;
  active: boolean;
}

export interface CardClient {
  id: string;
  name: string;
  active: boolean;
}

export interface CardContract {
  id: string;
  name: string;
  reference: string;
  clientId: string;
  clientName: string | null;
  status: string;
}

export async function loadCardClients(ctx: ReadCtx): Promise<CardClient[]> {
  const { data, error } = await ctx.supabase
    .from("clients")
    .select("id, name, status")
    .eq("organisation_id", ctx.organisationId)
    .limit(5000);
  if (error) throw new MutationError("failed", "Could not read the clients.", {}, { cause: error });
  return (data ?? []).map((c) => ({ id: c.id, name: c.name, active: c.status !== "archived" }));
}

/** Client sites and offices, never the hidden "No fixed site" placeholders. */
export async function loadCardSites(ctx: ReadCtx): Promise<CardSite[]> {
  const [{ data, error }, clients] = await Promise.all([
    ctx.supabase
      .from("sites")
      .select("id, name, client_id, kind, status, is_placeholder")
      .eq("organisation_id", ctx.organisationId)
      .limit(5000),
    loadCardClients(ctx),
  ]);
  if (error) throw new MutationError("failed", "Could not read the sites.", {}, { cause: error });
  const clientName = new Map(clients.map((c) => [c.id, c.name]));
  return (data ?? [])
    .filter((s) => s.is_placeholder !== true)
    .map((s) => ({
      id: s.id,
      name: s.name,
      clientId: s.client_id ?? null,
      clientName: s.client_id ? (clientName.get(s.client_id) ?? null) : null,
      office: s.kind === "office",
      active: s.status !== "archived",
    }));
}

export async function loadCardContracts(ctx: ReadCtx): Promise<CardContract[]> {
  const [{ data, error }, clients] = await Promise.all([
    ctx.supabase
      .from("contracts")
      .select("id, name, reference, client_id, status")
      .eq("organisation_id", ctx.organisationId)
      .limit(5000),
    loadCardClients(ctx),
  ]);
  if (error) {
    throw new MutationError("failed", "Could not read the contracts.", {}, { cause: error });
  }
  const clientName = new Map(clients.map((c) => [c.id, c.name]));
  return (data ?? []).map((c) => ({
    id: c.id,
    name: c.name,
    reference: c.reference,
    clientId: c.client_id,
    clientName: clientName.get(c.client_id) ?? null,
    status: c.status,
  }));
}

/** "Apapa Warehouse 1 (Harbour Freight)", or "Head office (office)": two sites can share a name. */
export function cardSiteLabel(site: Pick<CardSite, "name" | "clientName" | "office">): string {
  if (site.office) return `${site.name} (office)`;
  return site.clientName ? `${site.name} (${site.clientName})` : site.name;
}

export function cardContractLabel(contract: CardContract): string {
  return `${contract.reference} · ${contract.name}${contract.clientName ? ` (${contract.clientName})` : ""}`;
}

// ---------------------------------------------------------------------------------------------
// costs.log
// ---------------------------------------------------------------------------------------------

export interface CardCategory {
  id: string;
  name: string;
  kind: CostCategoryKind;
  active: boolean;
}

export async function loadCardCategories(ctx: ReadCtx): Promise<CardCategory[]> {
  const { data, error } = await ctx.supabase
    .from("cost_categories")
    .select("id, name, kind, status")
    .eq("organisation_id", ctx.organisationId)
    .limit(1000);
  if (error) {
    throw new MutationError("failed", "Could not read the cost categories.", {}, { cause: error });
  }
  return (data ?? []).map((c) => ({
    id: c.id,
    name: c.name,
    kind: c.kind === "overhead" ? "overhead" : "direct",
    active: c.status !== "archived",
  }));
}

type LogCostData = {
  categoryId: string;
  amount: Kobo;
  entryDate: string;
  schedule: "one_off" | "recurring_monthly" | "spread";
  endMonth: string | null;
  spreadMonths: number | null;
  tagKind: "site" | "contract" | "client" | "worker" | "overhead";
  tagId: string | null;
  rebillable: boolean;
  description: string;
};

/**
 * What the cost is for, as the card's "For" row, with its status: an archived site or client, or
 * a contract that is not active, gets a refusal (review L2). The status is part of the card's
 * pin, so one archived or ended after the card was made refuses at Confirm. Null when it can't
 * be read.
 */
export interface CostTag {
  label: string;
  status: string;
  refusal: string | null;
}

export async function costTagLabel(
  ctx: ReadCtx,
  data: Pick<LogCostData, "tagKind" | "tagId">,
): Promise<CostTag | null> {
  switch (data.tagKind) {
    case "overhead":
      return {
        label: "Overhead, shared across sites by the overhead rules",
        status: "active",
        refusal: null,
      };
    case "site": {
      const site = (await loadCardSites(ctx)).find((s) => s.id === data.tagId);
      if (!site) return null;
      const label = cardSiteLabel(site);
      return {
        label: `Site: ${label}`,
        status: site.active ? "active" : "archived",
        refusal: site.active ? null : `${label} is archived. Costs go on a site in use.`,
      };
    }
    case "contract": {
      const contract = (await loadCardContracts(ctx)).find((c) => c.id === data.tagId);
      if (!contract) return null;
      const label = cardContractLabel(contract);
      return {
        label: `Contract: ${label}`,
        status: contract.status,
        refusal:
          contract.status === "active"
            ? null
            : `${label} is ${contract.status === "draft" ? "still a draft" : "ended"}. Costs go on an active contract.`,
      };
    }
    case "client": {
      const client = (await loadCardClients(ctx)).find((c) => c.id === data.tagId);
      if (!client) return null;
      return {
        label: `Client: ${client.name}`,
        status: client.active ? "active" : "archived",
        refusal: client.active ? null : `${client.name} is archived. Costs go on a client in use.`,
      };
    }
    case "worker":
      return null;
  }
}

/** "One-off in December 2026", "Every month from December 2026 to March 2027", "Spread over …". */
export function costScheduleText(data: LogCostData): string {
  const start = monthOfDate(data.entryDate);
  switch (data.schedule) {
    case "one_off":
      return `One-off, in ${monthLabel(start)}`;
    case "recurring_monthly":
      return data.endMonth
        ? `Every month from ${monthLabel(start)} to ${monthLabel(data.endMonth)}`
        : `Every month from ${monthLabel(start)}, until it is reversed`;
    case "spread": {
      const n = data.spreadMonths ?? 1;
      const last = addMonths(start, n - 1);
      const amounts = costMonthAmounts(
        {
          amountKobo: data.amount,
          schedule: "spread",
          startMonth: start,
          endMonth: null,
          spreadMonths: n,
        },
        start,
        last,
      ).map((m) => m.amountKobo);
      const low = amounts.reduce((a, b) => (b < a ? b : a), amounts[0] ?? 0n);
      const high = amounts.reduce((a, b) => (b > a ? b : a), amounts[0] ?? 0n);
      const each =
        low === high
          ? `${formatNaira(low)} a month`
          : `${formatNaira(low)} to ${formatNaira(high)} a month`;
      return `Spread over ${n} ${n === 1 ? "month" : "months"} from ${monthLabel(start)} to ${monthLabel(last)}, ${each}`;
    }
  }
}

export interface SameDayCost {
  id: string;
  amountKobo: string;
  tagKind: string;
  tagId: string | null;
}

/**
 * Costs of the same category, day and amount for the same tag that still stand (no reversal
 * names them): the "Already logged" warning, and part of the card's pin.
 */
export async function loadSameDayCosts(
  ctx: ReadCtx,
  data: Pick<LogCostData, "categoryId" | "entryDate" | "amount" | "tagKind" | "tagId">,
): Promise<SameDayCost[]> {
  const { data: rows, error } = await ctx.supabase
    .from("cost_entries")
    .select("id, amount_kobo, tag_kind, site_id, contract_id, client_id, worker_id, reverses_id")
    .eq("organisation_id", ctx.organisationId)
    .eq("category_id", data.categoryId)
    .eq("entry_date", data.entryDate)
    .limit(1000);
  if (error) throw new MutationError("failed", "Could not read costs.", {}, { cause: error });
  const all = rows ?? [];
  const reversed = new Set(all.flatMap((r) => (r.reverses_id ? [r.reverses_id] : [])));
  const ids = all.filter((r) => !r.reverses_id).map((r) => r.id);
  if (ids.length > 0) {
    // A reversal is dated the day it was made, so look for reversals of these on any day.
    const { data: reversals, error: revError } = await ctx.supabase
      .from("cost_entries")
      .select("reverses_id")
      .eq("organisation_id", ctx.organisationId)
      .in("reverses_id", ids)
      .limit(1000);
    if (revError) {
      throw new MutationError("failed", "Could not read costs.", {}, { cause: revError });
    }
    for (const r of reversals ?? []) if (r.reverses_id) reversed.add(r.reverses_id);
  }
  return all
    .filter((r) => !r.reverses_id && !reversed.has(r.id))
    .map((r) => ({
      id: r.id,
      amountKobo: String(r.amount_kobo),
      tagKind: r.tag_kind,
      tagId:
        r.tag_kind === "site"
          ? r.site_id
          : r.tag_kind === "contract"
            ? r.contract_id
            : r.tag_kind === "client"
              ? r.client_id
              : r.tag_kind === "worker"
                ? r.worker_id
                : null,
    }))
    .filter(
      (r) =>
        r.amountKobo === data.amount.toString() &&
        r.tagKind === data.tagKind &&
        (r.tagId ?? null) === (data.tagId ?? null),
    )
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** What a cost card depends on: the category, what it is for and the same costs that day. */
export async function logCostPin(ctx: ReadCtx, data: LogCostData): Promise<string> {
  const [categories, tag, same] = await Promise.all([
    loadCardCategories(ctx),
    costTagLabel(ctx, data),
    loadSameDayCosts(ctx, data),
  ]);
  const category = categories.find((c) => c.id === data.categoryId) ?? null;
  return sha({ category, tag, same: same.map((s) => s.id) });
}

export const previewLogCost: PreviewFn<typeof logCostSchema> = async (ctx) => {
  const data = ctx.data as LogCostData;
  if (data.tagKind === "worker") {
    return refuse("Lira doesn't tag a cost to a person. Log it on the Costs page.");
  }
  const [categories, tag, same, today] = await Promise.all([
    loadCardCategories(ctx),
    costTagLabel(ctx, data),
    loadSameDayCosts(ctx, data),
    organisationToday(ctx.supabase, ctx.organisationId),
  ]);
  const category = categories.find((c) => c.id === data.categoryId);
  if (!category || !category.active) return refuse("That cost category wasn't found.");
  if (!tag) return refuse(`That ${data.tagKind} wasn't found.`);
  if (tag.refusal) return refuse(tag.refusal);
  if (data.entryDate > today) return refuse("A cost is logged once it is spent: today or earlier.");
  const schedule = costScheduleText(data);
  const forText = tag.label.replace(/^(Site|Contract|Client): /, "");
  const changes: CapabilityPreview["changes"] = [
    {
      label: "Category",
      after: `${category.name} · ${category.kind === "overhead" ? "Overhead" : "Direct"}`,
    },
    { label: "Amount", after: formatNaira(data.amount) },
    { label: "Date", after: formatDate(data.entryDate) },
    { label: "Schedule", after: schedule },
    { label: "For", after: tag.label },
    {
      label: "Rebillable",
      after: data.rebillable
        ? "Yes: it waits on Unbilled work for the client's next invoice"
        : "No",
    },
    { label: "Description", after: data.description },
    { label: "Receipt", after: "None. To attach one, log the cost on the Costs page instead." },
  ];
  if (same.length > 0) {
    changes.push({
      label: "Already logged",
      after: `${same.length} cost${same.length === 1 ? "" : "s"} of ${formatNaira(data.amount)} in ${category.name} on ${formatDate(data.entryDate)} for the same ${data.tagKind}. Check it isn't the same one.`,
    });
  }
  return {
    summary: `Logs ${formatNaira(data.amount)} of ${category.name} for ${forText}, ${schedule.charAt(0).toLowerCase()}${schedule.slice(1)}. Nothing is paid or sent; it counts in the margins.`,
    changes,
  };
};

// ---------------------------------------------------------------------------------------------
// stock.issue
// ---------------------------------------------------------------------------------------------

export interface CardStore {
  id: string;
  name: string;
  siteId: string;
  keeperMembershipId: string | null;
  active: boolean;
}

export interface CardItem {
  id: string;
  name: string;
  unit: StockUnit;
  isEquipment: boolean;
  active: boolean;
}

/** The stores the person reads (a keeper reads only the stores they keep). */
export async function loadCardStores(ctx: ReadCtx): Promise<CardStore[]> {
  const { data, error } = await ctx.supabase
    .from("stores")
    .select("id, name, site_id, keeper_membership_id, status")
    .eq("organisation_id", ctx.organisationId)
    .limit(1000);
  if (error) throw new MutationError("failed", "Could not read the stores.", {}, { cause: error });
  return (data ?? []).map((s) => ({
    id: s.id,
    name: s.name,
    siteId: s.site_id,
    keeperMembershipId: s.keeper_membership_id ?? null,
    active: s.status !== "archived",
  }));
}

export async function loadCardItems(ctx: ReadCtx): Promise<CardItem[]> {
  const { data, error } = await ctx.supabase
    .from("items")
    .select("id, name, unit, is_equipment, status")
    .eq("organisation_id", ctx.organisationId)
    .limit(2000);
  if (error) throw new MutationError("failed", "Could not read the items.", {}, { cause: error });
  return (data ?? []).map((i) => ({
    id: i.id,
    name: i.name,
    unit: i.unit as StockUnit,
    isEquipment: i.is_equipment === true,
    active: i.status !== "archived",
  }));
}

/** On hand and value of one item in one store, from the ledger (public.stock_on_hand). */
export async function loadCardOnHand(
  ctx: ReadCtx,
  storeId: string,
  itemId: string,
): Promise<{ qtyMilli: bigint; valueKobo: Kobo }> {
  const { data, error } = await ctx.supabase.rpc("stock_on_hand", {
    p_organisation_id: ctx.organisationId,
  });
  if (error) {
    throw new MutationError("failed", "Could not read stock on hand.", {}, { cause: error });
  }
  const row = (
    (data ?? []) as { store_id: string; item_id: string; qty_milli: unknown; value_kobo: unknown }[]
  ).find((r) => r.store_id === storeId && r.item_id === itemId);
  return row
    ? { qtyMilli: BigInt(String(row.qty_milli)), valueKobo: toKobo(row.value_kobo as string) }
    : { qtyMilli: 0n, valueKobo: 0n };
}

/** "2.5 L". */
export function qtyText(qtyMilli: bigint, unit: StockUnit): string {
  return `${formatQuantity(qtyMilli)} ${STOCK_UNIT_LABELS[unit] ?? unit}`;
}

type IssueData = {
  storeId: string;
  itemId: string;
  kind: string;
  quantity: bigint;
  movementDate: string;
  siteId: string | null;
  override: boolean;
};

/** What an issue card depends on: the store, the item, the site and what the store holds. */
export async function issueStockPin(ctx: ReadCtx, data: IssueData): Promise<string> {
  const [stores, items, sites, onHand] = await Promise.all([
    loadCardStores(ctx),
    loadCardItems(ctx),
    loadCardSites(ctx),
    loadCardOnHand(ctx, data.storeId, data.itemId),
  ]);
  return sha({
    store: stores.find((s) => s.id === data.storeId) ?? null,
    item: items.find((i) => i.id === data.itemId) ?? null,
    site: sites.find((s) => s.id === data.siteId) ?? null,
    onHand,
  });
}

/**
 * The Stores page's own words for MLSK5 (the database's refusal): equipment above ₦100,000 a unit
 * goes to costs, and only an owner, a super admin or an operations manager issues it (review L1).
 */
export const EQUIPMENT_TO_COSTS =
  "Equipment above ₦100,000 a unit goes to costs. Ask an owner or an operations manager to issue it.";

export const previewIssueStock: PreviewFn<typeof recordMovementSchema> = async (ctx) => {
  const data = ctx.data as IssueData;
  if (data.kind !== "issue" || data.override || !data.siteId) {
    return refuse("Lira only issues stock to a site, never below what is on hand.");
  }
  const [stores, items, sites, onHand, today] = await Promise.all([
    loadCardStores(ctx),
    loadCardItems(ctx),
    loadCardSites(ctx),
    loadCardOnHand(ctx, data.storeId, data.itemId),
    organisationToday(ctx.supabase, ctx.organisationId),
  ]);
  const store = stores.find((s) => s.id === data.storeId);
  const item = items.find((i) => i.id === data.itemId);
  const site = sites.find((s) => s.id === data.siteId);
  if (!store || !store.active) return refuse("That store wasn't found.");
  if (!item || !item.active) return refuse("That item wasn't found.");
  if (!site || !site.active) return refuse("That site wasn't found.");
  if (data.movementDate > today) return refuse("Stock is issued today or earlier, never ahead.");
  if (onHand.qtyMilli < data.quantity) {
    return refuse(
      `${store.name} has ${qtyText(onHand.qtyMilli < 0n ? 0n : onHand.qtyMilli, item.unit)} of ${item.name} on hand. Lira never issues below zero: an owner, super admin or operations manager can override on the Stores page with a reason.`,
    );
  }
  const value = averageValue(onHand, data.quantity, 0n);
  const after = onHand.qtyMilli - data.quantity;
  const toCosts = item.isEquipment && isCostedEquipment(data.quantity, value);
  if (toCosts && !hasAnyPack(accessOf(ctx), STOCK_MANAGERS)) return refuse(EQUIPMENT_TO_COSTS);
  const changes: CapabilityPreview["changes"] = [
    { label: "Store", after: store.name },
    { label: "Item", after: item.name },
    { label: "Quantity", after: qtyText(data.quantity, item.unit) },
    { label: "To site", after: cardSiteLabel(site) },
    { label: "Date", after: formatDate(data.movementDate) },
    {
      label: "On hand",
      before: qtyText(onHand.qtyMilli, item.unit),
      after: qtyText(after, item.unit),
    },
    { label: "Value at average cost", after: formatNaira(value) },
    toCosts
      ? {
          label: "Goes to costs",
          after: `Equipment over ₦100,000 a unit: ${formatNaira(value)} spread over ${EQUIPMENT_SPREAD_MONTHS} months on the site's costs, not materials`,
        }
      : {
          label: "Counts as",
          after: `Materials issued to ${site.name} in ${monthLabel(monthOfDate(data.movementDate))}`,
        },
  ];
  return {
    summary: `Issues ${qtyText(data.quantity, item.unit)} of ${item.name} from ${store.name} to ${cardSiteLabel(site)}, ${formatNaira(value)} at average cost. Nothing is bought, sold or billed now.`,
    changes,
  };
};
