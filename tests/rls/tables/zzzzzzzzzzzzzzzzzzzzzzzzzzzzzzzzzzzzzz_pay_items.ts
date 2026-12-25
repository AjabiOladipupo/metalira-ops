/**
 * Isolation registry for slice 3.6: named allowances. Written only by the database's own functions,
 * so the seeds write as the database owner.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient, type Client } from "../helpers/supabase";

async function firstId(
  admin: Client,
  table: "pay_items" | "pay_rate_items" | "pay_rates" | "workers",
  orgId: string,
): Promise<string> {
  const { data, error } = await admin
    .from(table)
    .select("id")
    .eq("organisation_id", orgId)
    .order("id")
    .limit(1);
  if (error) throw new Error(error.message);
  const id = data?.[0]?.id;
  if (!id) throw new Error(`fixture row not found in ${table}`);
  return id;
}

async function asOwner(sql: string, params: unknown[]): Promise<void> {
  const db = await pgClient();
  try {
    await db.query(sql, params);
  } finally {
    await db.end();
  }
}

const byOrg = {
  key: "id",
  tenantColumn: "organisation_id",
  tenantValue: (side: { orgId: string }) => side.orgId,
} as const;

export const tables: TableSpec[] = [
  {
    table: "pay_items",
    ...byOrg,
    seed: async ({ side }) =>
      asOwner(
        `insert into public.pay_items (organisation_id, name) values ($1, 'Night allowance')`,
        [side.orgId],
      ),
    rowOf: ({ admin, side }) => firstId(admin, "pay_items", side.orgId),
    attackInsert: ({ victim }) => ({ organisation_id: victim.orgId, name: "Hazard allowance" }),
    patch: { retired_at: "2026-01-01T00:00:00Z" },
  },
  {
    table: "pay_rate_items",
    ...byOrg,
    seed: async ({ admin, side }) =>
      asOwner(
        `insert into public.pay_rate_items
           (organisation_id, worker_id, pay_rate_id, pay_item_id, amount_kobo)
         select organisation_id, worker_id, id, $2, 100 from public.pay_rates where id = $1`,
        [
          await firstId(admin, "pay_rates", side.orgId),
          await firstId(admin, "pay_items", side.orgId),
        ],
      ),
    rowOf: ({ admin, side }) => firstId(admin, "pay_rate_items", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      worker_id: randomUUID(),
      pay_rate_id: randomUUID(),
      pay_item_id: randomUUID(),
      amount_kobo: 1,
    }),
    patch: { amount_kobo: 2 },
  },
];
