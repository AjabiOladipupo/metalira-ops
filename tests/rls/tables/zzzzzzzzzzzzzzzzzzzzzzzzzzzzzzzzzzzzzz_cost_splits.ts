/**
 * Isolation registry for slice 3.11: grants and cost splits. Written only by the database's own
 * functions, so the seeds write as the database owner. Loads after the people registry.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient, type Client } from "../helpers/supabase";

async function firstId(
  admin: Client,
  table: "cost_grants" | "worker_cost_splits",
  orgId: string,
): Promise<string> {
  const { data, error } = await admin
    .from(table)
    .select("id")
    .eq("organisation_id", orgId)
    .limit(1)
    .single();
  if (error) throw new Error(error.message);
  return data.id;
}

async function seed(sql: string, orgId: string): Promise<void> {
  const db = await pgClient();
  try {
    const result = await db.query(sql, [orgId]);
    if (result.rowCount !== 1) throw new Error("cost split fixture: nothing to seed from");
  } finally {
    await db.end();
  }
}

export const tables: TableSpec[] = [
  {
    table: "cost_grants",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) =>
      seed(
        `insert into public.cost_grants (organisation_id, name, created_by)
         values ($1, 'Isolation grant ' || gen_random_uuid(), gen_random_uuid())`,
        side.orgId,
      ),
    rowOf: async ({ admin, side }) => firstId(admin, "cost_grants", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      name: "Attack",
      created_by: randomUUID(),
    }),
    patch: { name: "Changed" },
  },
  {
    table: "worker_cost_splits",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) =>
      seed(
        `insert into public.worker_cost_splits
           (organisation_id, worker_id, version, effective_from, parts, reason, created_by)
         select w.organisation_id, w.id, 1, '2027-01-01',
           '[{"kind":"overhead","id":null,"bps":10000}]', 'Isolation test', gen_random_uuid()
         from public.workers w where w.organisation_id = $1 limit 1`,
        side.orgId,
      ),
    rowOf: async ({ admin, side }) => firstId(admin, "worker_cost_splits", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      worker_id: randomUUID(),
      version: 9,
      effective_from: "2027-02-01",
      parts: [],
      reason: "Attack",
      created_by: randomUUID(),
    }),
    patch: { reason: "Changed" },
  },
];
