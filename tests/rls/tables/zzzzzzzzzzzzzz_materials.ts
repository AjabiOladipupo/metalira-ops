/**
 * Isolation registry for slice 7.2 (materials store). Rows are written as the database owner: the
 * tables are written only through definer functions (record_stock_movement and the rest), and
 * members hold no write grants, so every attack is refused. The guards refuse updates and deletes
 * of movements, counts and lines, and deletes of stores and items, even for the table owner.
 *
 * Named to sort after the costs registry.
 */
import type { TableSpec } from "../helpers/registry";
import { pgClient } from "../helpers/supabase";

const sites = new Map<string, string>();
const stores = new Map<string, string>();
const items = new Map<string, string>();
const counts = new Map<string, string>();
const lines = new Map<string, string>();
const movements = new Map<string, string>();

async function asOwner<T extends Record<string, unknown>>(
  sql: string,
  params: unknown[],
): Promise<T[]> {
  const db = await pgClient();
  try {
    return (await db.query<T>(sql, params)).rows;
  } finally {
    await db.end();
  }
}

/** The company's head office (made with the company), or a client site made here. */
async function seedSite(orgId: string): Promise<string> {
  const existing = sites.get(orgId);
  if (existing) return existing;
  const office = await asOwner<{ id: string }>(
    `select id::text from public.sites where organisation_id = $1 and kind = 'office' limit 1`,
    [orgId],
  );
  let id = office[0]?.id;
  if (!id) {
    const client = await asOwner<{ id: string }>(
      `insert into public.clients (organisation_id, name) values ($1, 'Isolation client')
       returning id::text`,
      [orgId],
    );
    const site = await asOwner<{ id: string }>(
      `insert into public.sites (organisation_id, client_id, name) values ($1, $2, 'Isolation site')
       returning id::text`,
      [orgId, client[0]!.id],
    );
    id = site[0]!.id;
  }
  sites.set(orgId, id);
  return id;
}

async function seedStore(orgId: string, actor: string): Promise<string> {
  const existing = stores.get(orgId);
  if (existing) return existing;
  const siteId = await seedSite(orgId);
  const rows = await asOwner<{ id: string }>(
    `insert into public.stores (organisation_id, name, site_id, created_by)
     values ($1, 'Isolation store', $2, $3) returning id::text`,
    [orgId, siteId, actor],
  );
  stores.set(orgId, rows[0]!.id);
  return rows[0]!.id;
}

async function seedItem(orgId: string, actor: string): Promise<string> {
  const existing = items.get(orgId);
  if (existing) return existing;
  const rows = await asOwner<{ id: string }>(
    `insert into public.items (organisation_id, name, unit, created_by)
     values ($1, 'Isolation bleach', 'litre', $2) returning id::text`,
    [orgId, actor],
  );
  items.set(orgId, rows[0]!.id);
  return rows[0]!.id;
}

async function seedCount(orgId: string, actor: string): Promise<string> {
  const existing = counts.get(orgId);
  if (existing) return existing;
  const storeId = await seedStore(orgId, actor);
  const rows = await asOwner<{ id: string }>(
    `insert into public.stock_counts (organisation_id, store_id, counted_on, created_by)
     values ($1, $2, date '2026-10-15', $3) returning id::text`,
    [orgId, storeId, actor],
  );
  counts.set(orgId, rows[0]!.id);
  return rows[0]!.id;
}

async function seedLine(orgId: string, actor: string): Promise<string> {
  const existing = lines.get(orgId);
  if (existing) return existing;
  const countId = await seedCount(orgId, actor);
  const itemId = await seedItem(orgId, actor);
  const rows = await asOwner<{ id: string }>(
    `insert into public.stock_count_lines (organisation_id, count_id, item_id, expected_qty_milli,
       counted_qty_milli)
     values ($1, $2, $3, 0, 0) returning id::text`,
    [orgId, countId, itemId],
  );
  lines.set(orgId, rows[0]!.id);
  return rows[0]!.id;
}

async function seedMovement(orgId: string, actor: string): Promise<string> {
  const existing = movements.get(orgId);
  if (existing) return existing;
  const storeId = await seedStore(orgId, actor);
  const itemId = await seedItem(orgId, actor);
  const rows = await asOwner<{ id: string }>(
    `insert into public.stock_movements (organisation_id, store_id, item_id, kind, qty_milli,
       unit_cost_kobo, value_kobo, movement_date, created_by)
     values ($1, $2, $3, 'purchase', 10000, 150000, 1500000, date '2026-10-15', $4)
     returning id::text`,
    [orgId, storeId, itemId, actor],
  );
  movements.set(orgId, rows[0]!.id);
  return rows[0]!.id;
}

const byOrg = {
  key: "id",
  tenantColumn: "organisation_id",
  tenantValue: (side: { orgId: string }) => side.orgId,
} as const;

export const tables: TableSpec[] = [
  {
    table: "stores",
    ...byOrg,
    seed: async ({ side }) => {
      await seedStore(side.orgId, side.id);
    },
    rowOf: ({ side }) => seedStore(side.orgId, side.id),
    attackInsert: ({ victim, attacker }) => ({
      organisation_id: victim.orgId,
      name: "Attack store",
      site_id: sites.get(victim.orgId),
      created_by: attacker.id,
    }),
    patch: { status: "archived" },
  },
  {
    table: "items",
    ...byOrg,
    seed: async ({ side }) => {
      await seedItem(side.orgId, side.id);
    },
    rowOf: ({ side }) => seedItem(side.orgId, side.id),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      name: "Attack item",
      unit: "piece",
    }),
    patch: { reorder_level_milli: 99000 },
  },
  {
    table: "stock_counts",
    ...byOrg,
    seed: async ({ side }) => {
      await seedCount(side.orgId, side.id);
    },
    rowOf: ({ side }) => seedCount(side.orgId, side.id),
    attackInsert: ({ victim, attacker }) => ({
      organisation_id: victim.orgId,
      store_id: stores.get(victim.orgId),
      counted_on: "2026-10-16",
      created_by: attacker.id,
    }),
    patch: { counted_on: "2026-10-01" },
  },
  {
    table: "stock_count_lines",
    ...byOrg,
    seed: async ({ side }) => {
      await seedLine(side.orgId, side.id);
    },
    rowOf: ({ side }) => seedLine(side.orgId, side.id),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      count_id: counts.get(victim.orgId),
      item_id: items.get(victim.orgId),
      expected_qty_milli: 0,
      counted_qty_milli: 5000,
    }),
    patch: { counted_qty_milli: 1 },
  },
  {
    table: "stock_movements",
    ...byOrg,
    seed: async ({ side }) => {
      await seedMovement(side.orgId, side.id);
    },
    rowOf: ({ side }) => seedMovement(side.orgId, side.id),
    attackInsert: ({ victim, attacker }) => ({
      organisation_id: victim.orgId,
      store_id: stores.get(victim.orgId),
      item_id: items.get(victim.orgId),
      kind: "purchase",
      qty_milli: 1000,
      unit_cost_kobo: 1,
      value_kobo: 1,
      movement_date: "2026-10-15",
      created_by: attacker.id,
    }),
    patch: { value_kobo: 0 },
  },
];
