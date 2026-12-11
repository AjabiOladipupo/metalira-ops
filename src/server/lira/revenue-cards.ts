import "server-only";

import { z } from "zod";

import { formatNaira, parseNairaToKobo, type Kobo } from "@/lib/money";
import { hasAnyPack } from "@/lib/access";
import {
  STOCK_MANAGERS,
  averageValue,
  formatQuantity,
  isCostedEquipment,
  parseQuantityToMilli,
} from "@/lib/materials/stock";
import { MAX_COST_KOBO, MAX_SPREAD_MONTHS, monthLabel, monthOfDate } from "@/lib/revenue/costs";
import { organisationToday } from "@/server/business/contracts-data";
import {
  cardContractLabel,
  cardNameKey,
  cardSiteLabel,
  EQUIPMENT_TO_COSTS,
  issueStockPin,
  loadCardCategories,
  loadCardClients,
  loadCardContracts,
  loadCardItems,
  loadCardOnHand,
  loadCardSites,
  loadCardStores,
  logCostPin,
  qtyText,
  type CardSite,
} from "@/server/capabilities/revenue-card-previews";
import { MutationError, accessOf } from "@/server/identity/mutate";
import { recordMovementSpec } from "@/server/materials/stock";
import { logCostSpec } from "@/server/revenue/costs";

import type { CardConfig } from "./cards";
import { text } from "./onboarding-cards";

/**
 * Slice 7.6 (docs/PHASE_7.md "What 7.6 built"): Lira's two business cards, each one row, each
 * running the screen's own `mutate()` spec as the person through cards.ts, so roles, the CR.4
 * area, Zod, the database's own checks and the `lira` audit channel all apply.
 *
 * - `costs.log`: log one cost (one-off, every month or spread) for a site, a contract, a client or
 *   overhead, as the Costs page does (7.1's `log_cost_entry`). Never a receipt, never a person's
 *   tag, never a reversal: a posted cost is never edited or reversed through Lira.
 * - `stock.issue`: issue one item from one store to one site at the store's weighted average, as
 *   the Stores page does (7.2's `record_stock_movement`, kind `issue`). Never below what is on
 *   hand: Lira never overrides; the screen's override (owner, super admin, operations manager,
 *   with a reason) stays on the screen. No other movement kind.
 *
 * The model names the category, site, client, contract, store and item as the person said them;
 * the prepare step finds them as the person (row-level security: a keeper finds only their own
 * stores) and refuses a name that fits nobody or several. Ids never come from the model. Each card
 * pins what it showed (the category, what the cost is for and the same costs that day; the store,
 * item, site and what the store holds) and Confirm refuses if any of it moved.
 */

type Raw = Record<string, unknown>;
type Ctx = Parameters<NonNullable<CardConfig["prepare"]>>[0];

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const YEAR_MONTH = /^\d{4}-\d{2}$/;
const YES = new Set(["yes", "y", "true", "on"]);
const NO = new Set(["no", "n", "false", "off", ""]);

function yesNo(raw: Raw, key: string): boolean | null {
  const value = cardNameKey(text(raw, key));
  if (YES.has(value)) return true;
  if (NO.has(value)) return false;
  return null;
}

/** "₦45,000", "NGN 45000.50", "45,000" → kobo; null when it isn't a naira amount. */
export function liraNairaToKobo(value: string): Kobo | null {
  const cleaned = value.replace(/^\s*(?:NGN|N)\s?(?=\d)/i, "").trim();
  try {
    return parseNairaToKobo(cleaned);
  } catch {
    return null;
  }
}

/** Kobo as the form's naira text ("45000.50"): what the screen's schema parses. */
function nairaText(kobo: Kobo): string {
  const whole = kobo / 100n;
  const rest = (kobo % 100n).toString().padStart(2, "0");
  return `${whole}.${rest}`;
}

/** The one item of `list` whose name is `said`, else why not (a refusal the model relays). */
function one<T extends { name: string }>(
  list: readonly T[],
  said: string,
  what: string,
  options: readonly T[] = list,
): T | string {
  const k = cardNameKey(said);
  const found = list.filter((x) => cardNameKey(x.name) === k);
  if (found.length === 1) return found[0]!;
  if (found.length > 1) return `More than one ${what} is called ${said}. Ask the person which one.`;
  const names = options
    .map((x) => x.name)
    .slice(0, 12)
    .join(", ");
  return names
    ? `No ${what} is called ${said}. The ${what === "category" ? "categories" : `${what}s`} are: ${names}. Ask the person which one.`
    : `There is no ${what} called ${said}.`;
}

/**
 * A site by name, its client telling two apart (the pilot has two "Apapa Warehouse 1"). Offices
 * count as sites; the hidden "No fixed site" placeholders never do.
 */
export function findCardSite(
  sites: readonly CardSite[],
  siteSaid: string,
  clientSaid: string,
): CardSite | string {
  const k = cardNameKey(siteSaid);
  let found = sites.filter((s) => s.active && cardNameKey(s.name) === k);
  if (clientSaid) {
    const c = cardNameKey(clientSaid);
    const office = c === "office" || c === "head office" || c === "our office";
    found = found.filter((s) =>
      office ? s.office : s.clientName !== null && cardNameKey(s.clientName) === c,
    );
  }
  if (found.length === 1) return found[0]!;
  if (found.length === 0) {
    return clientSaid
      ? `No site called ${siteSaid} for ${clientSaid}. Ask the person which site.`
      : `No site is called ${siteSaid}. Ask the person which site.`;
  }
  const where = found.map((s) => cardSiteLabel(s)).join(" and ");
  return `${found.length} sites are called ${siteSaid}: ${where}. Ask the person which client's.`;
}

/** The company's today, as the database's `org_today` sees it. */
async function today(ctx: Ctx): Promise<string> {
  return organisationToday(ctx.supabase, ctx.organisationId);
}

/** A real calendar day: 2026-02-30 is refused, not rolled over to 2 March (review L4). */
export function isRealDay(day: string): boolean {
  if (!ISO_DATE.test(day)) return false;
  const t = Date.parse(`${day}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === day;
}

function dayRefusal(day: string, todayIs: string, what: string): string | null {
  if (!isRealDay(day)) return "Say the day like 2026-12-03.";
  if (day > todayIs) return `${what} today or earlier, never ahead.`;
  if (day < "2000-01-01") return "Choose a day from 2000.";
  return null;
}

// ---------------------------------------------------------------------------------------------
// costs.log
// ---------------------------------------------------------------------------------------------

const COST_INPUT = z.object({
  category: z.string().describe("The cost category, by name, like Transport to site."),
  amount: z.string().describe("The amount in naira, like 45000 or 45,000.50."),
  date: z
    .string()
    .optional()
    .describe("The day it was spent, YYYY-MM-DD, today or earlier; today if not said."),
  schedule: z
    .enum(["one-off", "every month", "spread"])
    .optional()
    .describe("one-off (default), every month, or spread over months."),
  endMonth: z
    .string()
    .optional()
    .describe("Every month only: the last month, YYYY-MM; leave out to keep it running."),
  spreadMonths: z.string().optional().describe("Spread only: over how many months, 1 to 60."),
  site: z.string().optional().describe("The site or office it was for, by name."),
  client: z
    .string()
    .optional()
    .describe(
      "The client it was for, by name; with a site, the site's client when two share a name.",
    ),
  contract: z
    .string()
    .optional()
    .describe("The contract it was for, by reference (CTR-0203) or name."),
  overhead: z
    .enum(["yes", "no"])
    .optional()
    .describe("yes for an overhead cost (an overhead category), shared across sites."),
  rebillable: z
    .enum(["yes", "no"])
    .optional()
    .describe("yes when the client is billed for it; no (default)."),
  description: z
    .string()
    .optional()
    .describe("What it was, in the person's words; the category's name if not said."),
});

const SCHEDULES: Readonly<Record<string, "one_off" | "recurring_monthly" | "spread">> = {
  "": "one_off",
  "one-off": "one_off",
  "one off": "one_off",
  once: "one_off",
  one_off: "one_off",
  "every month": "recurring_monthly",
  monthly: "recurring_monthly",
  recurring_monthly: "recurring_monthly",
  spread: "spread",
  "spread over months": "spread",
};

const ONE_THING =
  "A cost is for one thing: a site, a contract, a client or overhead. Ask the person which.";

async function prepareLogCost(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const categorySaid = text(raw, "category");
  if (!categorySaid) return "Say the cost category. Ask the person which one.";
  const categories = await loadCardCategories(ctx);
  const active = categories.filter((c) => c.active);
  const category = one(active, categorySaid, "category");
  if (typeof category === "string") return category;

  const kobo = liraNairaToKobo(text(raw, "amount"));
  if (kobo === null || kobo <= 0n || kobo > MAX_COST_KOBO) {
    return "Say the amount in naira, above ₦0, like 45000.";
  }

  const todayIs = await today(ctx);
  const day = text(raw, "date") || todayIs;
  const badDay = dayRefusal(day, todayIs, "A cost is logged once it is spent:");
  if (badDay) return badDay;

  const schedule = SCHEDULES[cardNameKey(text(raw, "schedule"))];
  if (!schedule) return "Say one-off, every month or spread.";
  const endSaid = text(raw, "endMonth");
  const spreadSaid = text(raw, "spreadMonths");
  if (schedule !== "recurring_monthly" && endSaid) {
    return "Only a cost every month has an end month.";
  }
  if (schedule !== "spread" && spreadSaid) return "Only a spread cost has a number of months.";
  if (endSaid && (!YEAR_MONTH.test(endSaid) || `${endSaid}-01` < monthOfDate(day))) {
    return `Say the last month like 2027-03, from ${monthLabel(monthOfDate(day))} on.`;
  }
  if (schedule === "spread") {
    const n = Number(spreadSaid);
    if (!/^\d{1,2}$/.test(spreadSaid) || n < 1 || n > MAX_SPREAD_MONTHS) {
      return "Say over how many months to spread it, 1 to 60.";
    }
  }

  // What the cost is for: exactly one of a contract, a site, a client or overhead.
  const contractSaid = text(raw, "contract");
  const siteSaid = text(raw, "site");
  const clientSaid = text(raw, "client");
  const overhead = yesNo(raw, "overhead");
  if (overhead === null) return "Say yes or no for overhead.";
  if (overhead && (contractSaid || siteSaid || clientSaid)) return ONE_THING;
  if (contractSaid && siteSaid) return ONE_THING;
  let tagKind: "site" | "contract" | "client" | "overhead";
  let tagId: string | null = null;
  if (overhead) {
    tagKind = "overhead";
  } else if (contractSaid) {
    const k = cardNameKey(contractSaid);
    const all = await loadCardContracts(ctx);
    const found = all.filter(
      (c) =>
        (cardNameKey(c.reference) === k || cardNameKey(c.name) === k) &&
        (!clientSaid ||
          (c.clientName !== null && cardNameKey(c.clientName) === cardNameKey(clientSaid))),
    );
    if (found.length !== 1) {
      return found.length === 0
        ? `No contract is called ${contractSaid}${clientSaid ? ` for ${clientSaid}` : ""}. Ask the person which contract.`
        : `${found.length} contracts fit ${contractSaid}: ${found.map(cardContractLabel).join(" and ")}. Ask the person which one.`;
    }
    if (found[0]!.status !== "active") {
      return `${cardContractLabel(found[0]!)} is ${found[0]!.status === "draft" ? "still a draft" : "ended"}. Costs go on an active contract. Ask the person which one.`;
    }
    tagKind = "contract";
    tagId = found[0]!.id;
  } else if (siteSaid) {
    const site = findCardSite(await loadCardSites(ctx), siteSaid, clientSaid);
    if (typeof site === "string") return site;
    tagKind = "site";
    tagId = site.id;
  } else if (clientSaid) {
    const clients = (await loadCardClients(ctx)).filter((c) => c.active);
    const client = one(clients, clientSaid, "client");
    if (typeof client === "string") return client;
    tagKind = "client";
    tagId = client.id;
  } else {
    return "Say what the cost was for: a site, a contract, a client, or overhead. Ask the person.";
  }

  if (category.kind === "overhead" && tagKind !== "overhead") {
    return `${category.name} is an overhead category, so it goes on overhead only. Ask the person for a direct category, or log it as overhead.`;
  }
  if (category.kind === "direct" && tagKind === "overhead") {
    return `${category.name} is a direct category, so it is for a site, contract or client. Ask the person for an overhead category, or what it was for.`;
  }
  const rebillable = yesNo(raw, "rebillable");
  if (rebillable === null) return "Say yes or no for rebillable.";
  if (rebillable && tagKind === "overhead") {
    return "An overhead cost can't be rebilled. Tag it to a site, contract or client.";
  }

  // The database wants 3 to 200 characters of description (review L4): a category name shorter
  // than 3 can't stand in for one.
  const described = text(raw, "description", 200);
  if (!described && Array.from(category.name.trim()).length < 3) {
    return `${category.name} is too short to describe the cost. Ask the person for a description, 3 to 200 characters.`;
  }

  return {
    categoryId: category.id,
    amount: nairaText(kobo),
    entryDate: day,
    schedule,
    endMonth: schedule === "recurring_monthly" ? endSaid : "",
    spreadMonths: schedule === "spread" ? spreadSaid : "",
    tagKind,
    tagId: tagId ?? "",
    rebillable: rebillable ? "on" : "",
    // Claude default under the owner's delegation, 11 Dec 2026: the category's name when the
    // person gave no description; the card shows it either way.
    description: described || category.name,
  };
}

const LIRA_NO_RECEIPT = "Lira can't attach a receipt. Log the cost on the Costs page to add one.";
/** Slice 8.0: projects come to Lira in 8.6; until then a project tag is set on screen only. */
const LIRA_NO_PROJECT =
  "Lira doesn't tag projects yet. Choose the project on the Costs or Stores page.";

/**
 * The Costs page's own spec, checked again at Confirm: never a receipt or a person's tag through
 * Lira, and never dated after today (the screen allows a year ahead for planned costs).
 */
const logCostCardSpec: typeof logCostSpec = {
  ...logCostSpec,
  run: async (mctx) => {
    if (mctx.data.fileId !== null) throw new MutationError("invalid", LIRA_NO_RECEIPT);
    if ((mctx.data.projectId ?? null) !== null) throw new MutationError("invalid", LIRA_NO_PROJECT);
    if (mctx.data.tagKind === "worker") {
      throw new MutationError("invalid", "Lira doesn't tag a cost to a person.");
    }
    if (mctx.data.entryDate > (await organisationToday(mctx.supabase, mctx.organisationId))) {
      throw new MutationError("invalid", "A cost is logged once it is spent: today or earlier.");
    }
    return logCostSpec.run(mctx);
  },
};

// ---------------------------------------------------------------------------------------------
// stock.issue
// ---------------------------------------------------------------------------------------------

const ISSUE_INPUT = z.object({
  store: z.string().describe("The store it comes from, by name."),
  item: z.string().describe("The item, by name, like Bleach."),
  quantity: z.string().describe("How many, in the item's unit, up to 3 decimals, like 2.5."),
  site: z.string().describe("The site or office it goes to, by name."),
  client: z
    .string()
    .optional()
    .describe("The site's client, when two clients have a site with that name."),
  date: z
    .string()
    .optional()
    .describe("The day it was issued, YYYY-MM-DD, today or earlier; today if not said."),
});

const BELOW_ZERO =
  "Lira never issues below what is on hand. An owner, super admin or operations manager can override on the Stores page with a reason.";
const ONLY_ISSUE =
  "Lira only issues stock to a site. Record purchases, returns, transfers, adjustments and write-offs on the Stores page.";

async function prepareIssueStock(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const storeSaid = text(raw, "store");
  const itemSaid = text(raw, "item");
  const siteSaid = text(raw, "site");
  if (!storeSaid || !itemSaid || !siteSaid) {
    return "Say the store, the item and the site it goes to. Ask the person.";
  }
  const [stores, items, sites] = await Promise.all([
    loadCardStores(ctx),
    loadCardItems(ctx),
    loadCardSites(ctx),
  ]);
  const activeStores = stores.filter((s) => s.active);
  if (activeStores.length === 0) {
    return "You keep no store Lira can issue from. Stores are set up on the Stores page.";
  }
  const store = one(activeStores, storeSaid, "store");
  if (typeof store === "string") return store;
  const item = one(
    items.filter((i) => i.active),
    itemSaid,
    "item",
  );
  if (typeof item === "string") return item;
  let qty: bigint;
  try {
    qty = parseQuantityToMilli(text(raw, "quantity"));
  } catch {
    return "Say how many as a number, up to 3 decimals, like 2.5.";
  }
  if (qty <= 0n) return "Say how many, above 0.";
  const site = findCardSite(sites, siteSaid, text(raw, "client"));
  if (typeof site === "string") return site;
  const todayIs = await today(ctx);
  const day = text(raw, "date") || todayIs;
  const badDay = dayRefusal(day, todayIs, "Stock is issued");
  if (badDay) return badDay;
  const onHand = await loadCardOnHand(ctx, store.id, item.id);
  if (onHand.qtyMilli < qty) {
    const has = onHand.qtyMilli < 0n ? 0n : onHand.qtyMilli;
    return `${store.name} has ${qtyText(has, item.unit)} of ${item.name} on hand, less than ${qtyText(qty, item.unit)}. ${BELOW_ZERO}`;
  }
  if (
    item.isEquipment &&
    isCostedEquipment(qty, averageValue(onHand, qty, 0n)) &&
    !hasAnyPack(accessOf(ctx), STOCK_MANAGERS)
  ) {
    return EQUIPMENT_TO_COSTS;
  }
  return {
    storeId: store.id,
    itemId: item.id,
    kind: "issue",
    quantity: formatQuantity(qty),
    movementDate: day,
    siteId: site.id,
    // Never an override through Lira (owner's 7.6 plan: "issue below zero refused, not
    // overridden"): the database refuses an issue beyond what is on hand (MLSK3).
    override: "",
  };
}

/**
 * The Stores page's own spec, checked again at Confirm: an issue to a site only, never an
 * override, so whatever the stored input says, Lira can't move stock any other way.
 */
const issueStockCardSpec: typeof recordMovementSpec = {
  ...recordMovementSpec,
  run: async (mctx) => {
    const d = mctx.data;
    if (d.kind !== "issue" || d.siteId === null) throw new MutationError("invalid", ONLY_ISSUE);
    if (d.override) throw new MutationError("invalid", BELOW_ZERO);
    if ((d.projectId ?? null) !== null) throw new MutationError("invalid", LIRA_NO_PROJECT);
    return recordMovementSpec.run(mctx);
  },
};

// ---------------------------------------------------------------------------------------------
// The cards
// ---------------------------------------------------------------------------------------------

export const REVENUE_CARDS: Readonly<Record<string, CardConfig>> = {
  "costs.log": {
    spec: logCostCardSpec,
    title: "Log a cost",
    toolInput: COST_INPUT,
    toolDescription:
      "Logs one cost (one-off, every month or spread over months) for a site, a contract, a client or overhead, by the category's name and the amount in naira. The card shows the month it counts from. No receipt; never a reversal or a change to a logged cost.",
    fields: {
      category: null,
      amount: null,
      date: null,
      schedule: null,
      endMonth: null,
      // The Schedule row shows the months a spread covers; this row is the person's own number.
      spreadMonths: "Months to spread over",
      site: null,
      client: null,
      // The card's "For" row names the contract found; this row is the person's own word.
      contract: "Contract asked for",
      overhead: "Overhead asked for",
      rebillable: null,
      description: null,
    },
    refuse: {
      categoryId: "Name the category; Lira finds it.",
      tagId: "Name the site, contract or client; Lira finds it.",
      tagKind: "Name the site, contract or client, or say overhead; Lira finds it.",
      entryDate: "Say the day; Lira checks it.",
      fileId: LIRA_NO_RECEIPT,
      fileExt: LIRA_NO_RECEIPT,
      fileName: LIRA_NO_RECEIPT,
      worker:
        "Lira tags a cost to a site, contract, client or overhead. Tag one to a person on the Costs page.",
      person:
        "Lira tags a cost to a site, contract, client or overhead. Tag one to a person on the Costs page.",
      entryId: "Lira never changes or reverses a logged cost. Reverse it on the Costs page.",
      projectId: LIRA_NO_PROJECT,
      reverses: "Lira never changes or reverses a logged cost. Reverse it on the Costs page.",
    },
    prepare: prepareLogCost,
    pin: logCostPin,
    pinMessage:
      "That cost's category, what it is for or the costs logged that day changed since the card was made. Ask Lira again.",
    done: (_result, input) => {
      const day = typeof input.entryDate === "string" ? input.entryDate : "";
      return {
        message: `Cost logged.${day ? ` It counts in the margins from ${monthLabel(monthOfDate(day))}.` : ""} If it's wrong, reverse it on the Costs page and log it again.`,
        link: { href: "/app/costs", label: "Open costs" },
      };
    },
    revalidate: [{ path: "/app/costs" }, { path: "/app/revenue", type: "layout" }],
  },
  "stock.issue": {
    spec: issueStockCardSpec,
    title: "Issue stock to a site",
    toolInput: ISSUE_INPUT,
    toolDescription:
      "Issues one item from one store to one site at the store's average cost, by names. The card shows on hand before and after and the value. Never below what is on hand, and no other movement (purchase, return, transfer, adjustment, write-off).",
    fields: {
      store: null,
      item: null,
      quantity: null,
      site: null,
      client: null,
      date: null,
    },
    refuse: {
      storeId: "Name the store; Lira finds it.",
      itemId: "Name the item; Lira finds it.",
      siteId: "Name the site (and its client if needed); Lira finds it.",
      movementDate: "Say the day; Lira checks it.",
      kind: ONLY_ISSUE,
      toStoreId: ONLY_ISSUE,
      total: ONLY_ISSUE,
      supplier: ONLY_ISSUE,
      direction: ONLY_ISSUE,
      override: BELOW_ZERO,
      reason: BELOW_ZERO,
      projectId: LIRA_NO_PROJECT,
    },
    prepare: prepareIssueStock,
    pin: issueStockPin,
    pinMessage:
      "That store's stock, the item or the site changed since the card was made. Ask Lira again.",
    done: (result) => {
      const r = (result ?? {}) as { valueKobo?: unknown; costEntryId?: unknown };
      // An issue is a movement out: the ledger stores its value negative.
      const kobo =
        typeof r.valueKobo === "string" && /^-?\d+$/.test(r.valueKobo) ? BigInt(r.valueKobo) : null;
      const value = kobo === null ? null : formatNaira(kobo < 0n ? -kobo : kobo);
      return {
        message: r.costEntryId
          ? "Issued. The equipment went to the site's costs, spread over 12 months."
          : `Issued${value ? ` at ${value}` : ""}. It counts as materials at the site.`,
        link: { href: "/app/stores", label: "Open stores" },
      };
    },
    revalidate: [
      { path: "/app/stores" },
      { path: "/app/costs" },
      { path: "/app/revenue", type: "layout" },
    ],
  },
};
