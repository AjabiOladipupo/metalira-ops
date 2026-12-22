import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import {
  STOCK_ENTRY_KINDS,
  STOCK_MANAGERS,
  STOCK_MOVERS,
  STOCK_UNITS,
  MAX_STOCK_KOBO,
  parseQuantityToMilli,
  type StockMovementKind,
  type StockUnit,
} from "@/lib/materials/stock";
import { parseNairaToKobo, toKobo, type Kobo } from "@/lib/money";
import { PERSONAL_NUMBER_MESSAGE, hasPersonalNumber } from "@/lib/personal-number";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import type { Database } from "@/types/db";

/**
 * Slice 7.2: the materials store (docs/PHASE_7.md "What 7.2 built"; migration
 * 20261210120000_materials_store.sql).
 *
 * - Every write goes through `mutate()` (roles, the Stores area, Zod) and one definer function:
 *   `save_store`, `save_stock_item`, `seed_stock_items`, `record_stock_movement`,
 *   `post_stock_count`. The database checks the store's keeper, values every movement at the
 *   moving weighted average (private.stock_average_value) and audits each row.
 * - Quantities travel as thousandths of a unit in digit strings and money as kobo in digit
 *   strings: no JS number ever holds either above 2^53.
 * - Reads are under the person's own RLS: a keeper sees the stores they keep.
 */

type Client = SupabaseClient<Database>;

const NO_CONTROL = /^[^\p{Cc}<>]*$/u;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const plainText = (min: number, max: number, what: string) =>
  z
    .string()
    .trim()
    .min(min, `Say ${what}`)
    .max(max, `Keep it to ${max} characters`)
    .regex(NO_CONTROL, "Remove the special characters")
    .refine((v) => !/(:\/\/|www\.)/i.test(v), "Leave out web addresses")
    .refine((v) => !hasPersonalNumber(v), PERSONAL_NUMBER_MESSAGE);

const blankToNull = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);

const checkbox = z.preprocess(
  (v) => v === true || v === "on" || v === "true" || v === "yes",
  z.boolean(),
);

const realDate = z
  .string()
  .trim()
  .regex(DATE, "Use a date like 2026-10-01.")
  .refine((v) => {
    const t = Date.parse(`${v}T00:00:00Z`);
    return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === v;
  }, "Use a real date.");

/** "2.5" → 2500n thousandths, above 0. */
const quantity = (allowZero = false) =>
  z
    .string()
    .trim()
    .transform((v, ctx): bigint => {
      try {
        const q = parseQuantityToMilli(v);
        if ((!allowZero && q <= 0n) || q > 1_000_000_000_000n) throw new RangeError("range");
        return q;
      } catch {
        ctx.addIssue({
          code: "custom",
          message: allowZero
            ? "Enter 0 or more, up to 3 decimals"
            : "Enter a quantity above 0, up to 3 decimals",
        });
        return z.NEVER;
      }
    });

const naira = z
  .string()
  .trim()
  .transform((v, ctx): Kobo => {
    try {
      const k = parseNairaToKobo(v);
      if (k < 0n || k > MAX_STOCK_KOBO) throw new RangeError("range");
      return k;
    } catch {
      ctx.addIssue({ code: "custom", message: "Enter what was paid, ₦0 or more" });
      return z.NEVER;
    }
  });

// ---------------------------------------------------------------------------
// Refusals
// ---------------------------------------------------------------------------

/** Database refusals in plain English. */
export function fromStockDbError(error: { code: string; message: string }): never {
  if (
    /^MLSK[1-9A-C]$/.test(error.code) ||
    /^MLCS[1-9A]$/.test(error.code) ||
    /^MLPJ[1-9A-C]$/.test(error.code) ||
    error.code === "22023" ||
    error.code === "P0002"
  ) {
    throw new MutationError("invalid", error.message);
  }
  if (error.code === "MLAR1") throw new MutationError("forbidden", error.message);
  if (error.code === "42501") throw new MutationError("forbidden", error.message);
  if (error.code === "23505") {
    throw new MutationError("invalid", "That was already saved. Refresh the page.");
  }
  throw new Error(`Stock write failed (${error.code})`);
}

const idOf = (saved: unknown) => String((saved as { id?: string } | null)?.id ?? "");

// ---------------------------------------------------------------------------
// Stores and items (managers)
// ---------------------------------------------------------------------------

export const saveStoreSchema = z.object({
  storeId: z.preprocess(blankToNull, z.uuid().nullable().default(null)),
  name: z.preprocess(blankToNull, plainText(2, 80, "the store's name").nullable().default(null)),
  siteId: z.preprocess(blankToNull, z.uuid("Choose the site or office.").nullable().default(null)),
  keeperMembershipId: z.preprocess(
    blankToNull,
    z.uuid("Choose the keeper.").nullable().default(null),
  ),
  clearKeeper: checkbox.default(false),
  archived: z.preprocess(
    blankToNull,
    z
      .enum(["yes", "no"])
      .nullable()
      .default(null)
      .transform((v) => (v === null ? null : v === "yes")),
  ),
});

export const saveStoreSpec: MutationSpec<typeof saveStoreSchema, { id: string }> = {
  area: "stores",
  schema: saveStoreSchema,
  roles: STOCK_MANAGERS,
  run: async ({ supabase, organisationId, data }) => {
    if (data.storeId === null && (data.name === null || data.siteId === null)) {
      throw new MutationError("invalid", "Name the store and choose its site or office.");
    }
    const { data: saved, error } = await supabase.rpc("save_store", {
      p_organisation_id: organisationId,
      p_store_id: data.storeId ?? undefined,
      p_name: data.name ?? undefined,
      p_site_id: data.siteId ?? undefined,
      p_keeper_membership_id: data.keeperMembershipId ?? undefined,
      p_clear_keeper: data.clearKeeper,
      p_archived: data.archived ?? undefined,
    });
    if (error) fromStockDbError(error);
    return { id: idOf(saved) };
  },
};

export const saveItemSchema = z.object({
  itemId: z.preprocess(blankToNull, z.uuid().nullable().default(null)),
  name: z.preprocess(blankToNull, plainText(2, 80, "the item's name").nullable().default(null)),
  unit: z.preprocess(blankToNull, z.enum(STOCK_UNITS, "Choose a unit.").nullable().default(null)),
  isEquipment: z.preprocess(
    blankToNull,
    z
      .enum(["yes", "no"])
      .nullable()
      .default(null)
      .transform((v) => (v === null ? null : v === "yes")),
  ),
  reorderLevel: z.preprocess(blankToNull, quantity(true).nullable().default(null)),
  categoryId: z.preprocess(blankToNull, z.uuid().nullable().default(null)),
  clearCategory: checkbox.default(false),
  archived: z.preprocess(
    blankToNull,
    z
      .enum(["yes", "no"])
      .nullable()
      .default(null)
      .transform((v) => (v === null ? null : v === "yes")),
  ),
});

export const saveItemSpec: MutationSpec<typeof saveItemSchema, { id: string }> = {
  area: "stores",
  schema: saveItemSchema,
  roles: STOCK_MANAGERS,
  run: async ({ supabase, organisationId, data }) => {
    if (data.itemId === null && (data.name === null || data.unit === null)) {
      throw new MutationError("invalid", "Name the item and choose its unit.");
    }
    const { data: saved, error } = await supabase.rpc("save_stock_item", {
      p_organisation_id: organisationId,
      p_item_id: data.itemId ?? undefined,
      p_name: data.name ?? undefined,
      p_unit: data.unit ?? undefined,
      p_is_equipment: data.isEquipment ?? undefined,
      p_reorder_level_milli: data.reorderLevel === null ? undefined : data.reorderLevel.toString(),
      p_category_id: data.categoryId ?? undefined,
      p_clear_category: data.clearCategory,
      p_archived: data.archived ?? undefined,
    });
    if (error) fromStockDbError(error);
    return { id: idOf(saved) };
  },
};

export const seedItemsSchema = z.object({});

export const seedItemsSpec: MutationSpec<typeof seedItemsSchema, { added: number }> = {
  area: "stores",
  schema: seedItemsSchema,
  roles: STOCK_MANAGERS,
  run: async ({ supabase, organisationId }) => {
    const { data, error } = await supabase.rpc("seed_stock_items", {
      p_organisation_id: organisationId,
    });
    if (error) fromStockDbError(error);
    return { added: data ?? 0 };
  },
};

// ---------------------------------------------------------------------------
// Movements and counts (managers and the store's keeper)
// ---------------------------------------------------------------------------

export const recordMovementSchema = z
  .object({
    storeId: z.uuid("Choose the store."),
    itemId: z.uuid("Choose the item."),
    kind: z.enum(STOCK_ENTRY_KINDS, "Choose what happened."),
    quantity: quantity(),
    /** An adjustment only: "down" takes stock off. */
    direction: z.preprocess(blankToNull, z.enum(["up", "down"]).nullable().default(null)),
    movementDate: realDate,
    total: z.preprocess(blankToNull, naira.nullable().default(null)),
    siteId: z.preprocess(blankToNull, z.uuid("Choose the site.").nullable().default(null)),
    toStoreId: z.preprocess(blankToNull, z.uuid("Choose the store.").nullable().default(null)),
    reason: z.preprocess(blankToNull, plainText(3, 500, "why").nullable().default(null)),
    supplier: z.preprocess(blankToNull, plainText(2, 120, "the supplier").nullable().default(null)),
    override: checkbox.default(false),
    /** Slice 8.0: an issue or a return may name a project. */
    projectId: z.preprocess(blankToNull, z.uuid("Choose the project.").nullable().default(null)),
  })
  .superRefine((v, ctx) => {
    if (v.projectId !== null && v.kind !== "issue" && v.kind !== "return") {
      ctx.addIssue({
        code: "custom",
        path: ["projectId"],
        message: "Only an issue or a return names a project.",
      });
    }
    if (v.kind === "purchase" && v.total === null) {
      ctx.addIssue({ code: "custom", path: ["total"], message: "Enter what was paid." });
    }
    if ((v.kind === "issue" || v.kind === "return") && v.siteId === null) {
      ctx.addIssue({ code: "custom", path: ["siteId"], message: "Choose the site." });
    }
    if (v.kind === "transfer" && v.toStoreId === null) {
      ctx.addIssue({ code: "custom", path: ["toStoreId"], message: "Choose the store." });
    }
    if ((v.kind === "adjustment" || v.kind === "write_off" || v.override) && v.reason === null) {
      ctx.addIssue({ code: "custom", path: ["reason"], message: "Say why." });
    }
  });

export interface RecordedMovement {
  id: string;
  valueKobo: string;
  costEntryId: string | null;
}

export const recordMovementSpec: MutationSpec<typeof recordMovementSchema, RecordedMovement> = {
  area: "stores",
  schema: recordMovementSchema,
  roles: STOCK_MOVERS,
  run: async ({ supabase, organisationId, data }) => {
    const signed =
      data.kind === "adjustment" && data.direction === "down" ? -data.quantity : data.quantity;
    const { data: saved, error } = await supabase.rpc("record_stock_movement", {
      p_organisation_id: organisationId,
      p_store_id: data.storeId,
      p_item_id: data.itemId,
      p_kind: data.kind,
      // Thousandths as text: no number ever holds the quantity.
      p_qty_milli: signed.toString(),
      p_movement_date: data.movementDate,
      p_total_kobo: data.kind === "purchase" ? data.total?.toString() : undefined,
      p_site_id:
        data.kind === "issue" || data.kind === "return" ? (data.siteId ?? undefined) : undefined,
      p_to_store_id: data.kind === "transfer" ? (data.toStoreId ?? undefined) : undefined,
      p_reason: data.reason ?? undefined,
      p_override: data.override,
      p_supplier: data.kind === "purchase" ? (data.supplier ?? undefined) : undefined,
      p_project_id:
        data.kind === "issue" || data.kind === "return" ? (data.projectId ?? undefined) : undefined,
    });
    if (error) fromStockDbError(error);
    const row = (saved ?? {}) as { id?: string; value_kobo?: string; cost_entry_id?: string };
    return {
      id: String(row.id ?? ""),
      valueKobo: String(row.value_kobo ?? "0"),
      costEntryId: row.cost_entry_id ?? null,
    };
  },
};

export const postCountSchema = z.object({
  storeId: z.uuid("Choose the store."),
  countedOn: realDate,
  note: z.preprocess(blankToNull, plainText(3, 500, "a note").nullable().default(null)),
  lines: z
    .array(
      z.object({
        itemId: z.uuid(),
        // What the counter saw on hand, in thousandths (review M2: refused if the ledger moved).
        expected: z.string().regex(/^-?[0-9]{1,13}$/, "Open the count again."),
        counted: quantity(true),
      }),
    )
    .min(1, "Count at least one item.")
    .max(200, "Count up to 200 items at a time."),
});

export const postCountSpec: MutationSpec<typeof postCountSchema, { id: string; adjusted: number }> =
  {
    area: "stores",
    schema: postCountSchema,
    roles: STOCK_MOVERS,
    run: async ({ supabase, organisationId, data }) => {
      const { data: saved, error } = await supabase.rpc("post_stock_count", {
        p_organisation_id: organisationId,
        p_store_id: data.storeId,
        p_counted_on: data.countedOn,
        p_lines: data.lines.map((l) => ({
          item_id: l.itemId,
          expected_qty_milli: l.expected,
          counted_qty_milli: l.counted.toString(),
        })),
        p_note: data.note ?? undefined,
      });
      if (error) fromStockDbError(error);
      const row = (saved ?? {}) as { id?: string; adjusted?: number };
      return { id: String(row.id ?? ""), adjusted: Number(row.adjusted ?? 0) };
    },
  };

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export interface StoreView {
  id: string;
  name: string;
  siteId: string;
  keeperMembershipId: string | null;
  status: "active" | "archived";
}

export interface ItemView {
  id: string;
  name: string;
  unit: StockUnit;
  isEquipment: boolean;
  reorderLevelMilli: bigint;
  categoryId: string | null;
  status: "active" | "archived";
}

export interface OnHandRow {
  storeId: string;
  itemId: string;
  qtyMilli: bigint;
  valueKobo: Kobo;
  lastMovedOn: string;
}

export interface MovementView {
  id: string;
  storeId: string;
  itemId: string;
  kind: StockMovementKind;
  qtyMilli: bigint;
  valueKobo: Kobo;
  movementDate: string;
  siteId: string | null;
  reason: string | null;
  supplier: string | null;
  override: boolean;
  costEntryId: string | null;
  createdAt: string;
}

export async function loadStores(supabase: Client, organisationId: string): Promise<StoreView[]> {
  const { data, error } = await supabase
    .from("stores")
    .select("id, name, site_id, keeper_membership_id, status")
    .eq("organisation_id", organisationId)
    .order("name");
  if (error) throw new Error(`Could not read stores (${error.code})`);
  return (data ?? []).map((r) => ({
    id: r.id,
    name: r.name,
    siteId: r.site_id,
    keeperMembershipId: r.keeper_membership_id,
    status: r.status === "archived" ? "archived" : "active",
  }));
}

export async function loadItems(supabase: Client, organisationId: string): Promise<ItemView[]> {
  const { data, error } = await supabase
    .from("items")
    .select("id, name, unit, is_equipment, reorder_level_milli, category_id, status")
    .eq("organisation_id", organisationId)
    .order("name");
  if (error) throw new Error(`Could not read items (${error.code})`);
  return (data ?? []).map((r) => ({
    id: r.id,
    name: r.name,
    unit: r.unit as StockUnit,
    isEquipment: r.is_equipment,
    reorderLevelMilli: BigInt(r.reorder_level_milli),
    categoryId: r.category_id,
    status: r.status === "archived" ? "archived" : "active",
  }));
}

/** On hand and value per store and item: the ledger's sums (public.stock_on_hand). */
export async function loadOnHand(supabase: Client, organisationId: string): Promise<OnHandRow[]> {
  const { data, error } = await supabase.rpc("stock_on_hand", {
    p_organisation_id: organisationId,
  });
  if (error) throw new Error(`Could not read stock on hand (${error.code})`);
  return (data ?? []).map((r) => ({
    storeId: r.store_id,
    itemId: r.item_id,
    qtyMilli: BigInt(r.qty_milli),
    valueKobo: toKobo(r.value_kobo),
    lastMovedOn: r.last_moved_on,
  }));
}

/**
 * Slice 12.0 (money review M3): the client sites and projects whose part is switched off and that
 * still hold stock issued to them, for the return form. Nobody who can't move stock sees any.
 */
export async function loadReturnOptions(
  supabase: Client,
  organisationId: string,
): Promise<{
  sites: { value: string; label: string }[];
  projects: { value: string; label: string }[];
}> {
  const { data, error } = await supabase.rpc("stock_return_options", {
    p_organisation_id: organisationId,
  });
  if (error) {
    if (error.code === "42501" || error.code === "MLAR1") return { sites: [], projects: [] };
    throw new Error(`Could not read what can come back (${error.code})`);
  }
  const sites = new Map<string, string>();
  const projects = new Map<string, string>();
  for (const r of data ?? []) {
    sites.set(r.site_id, r.site_name);
    // Null from the database when no project of a switched-off part is named, despite the type.
    if (r.project_id) projects.set(r.project_id, r.project_name);
  }
  const options = (m: Map<string, string>) => [...m].map(([value, label]) => ({ value, label }));
  return { sites: options(sites), projects: options(projects) };
}

export async function loadRecentMovements(
  supabase: Client,
  organisationId: string,
  limit = 50,
): Promise<MovementView[]> {
  const { data, error } = await supabase
    .from("stock_movements")
    .select(
      "id, store_id, item_id, kind, qty_milli, value_kobo, movement_date, site_id, reason, supplier, below_zero_override, cost_entry_id, created_at",
    )
    .eq("organisation_id", organisationId)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit);
  if (error) throw new Error(`Could not read stock movements (${error.code})`);
  return (data ?? []).map((r) => ({
    id: r.id,
    storeId: r.store_id,
    itemId: r.item_id,
    kind: r.kind as StockMovementKind,
    qtyMilli: BigInt(r.qty_milli),
    valueKobo: toKobo(r.value_kobo),
    movementDate: r.movement_date,
    siteId: r.site_id,
    reason: r.reason,
    supplier: r.supplier,
    override: r.below_zero_override,
    costEntryId: r.cost_entry_id,
    createdAt: r.created_at,
  }));
}

/** For the registry's read: digit strings for quantities and kobo. */
export function onHandForRead(rows: readonly OnHandRow[]) {
  return {
    rows: rows.map((r) => ({
      storeId: r.storeId,
      itemId: r.itemId,
      qtyMilli: r.qtyMilli.toString(),
      valueKobo: r.valueKobo.toString(),
      lastMovedOn: r.lastMovedOn,
    })),
  };
}
