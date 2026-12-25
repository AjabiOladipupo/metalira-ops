/**
 * Isolation registry for slice 3.8: the health plan register and pension file layouts. Written only
 * by the database's own functions, so the seeds write as the database owner.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient, type Client } from "../helpers/supabase";

type HealthTable = "workers" | "hmo_plans" | "worker_hmo_enrolments" | "pension_file_layouts";

async function firstId(admin: Client, table: HealthTable, orgId: string): Promise<string> {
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
    table: "hmo_plans",
    ...byOrg,
    seed: async ({ side }) =>
      asOwner(
        `insert into public.hmo_plans (organisation_id, provider_name, plan_name)
         values ($1, 'Provider', 'Plan ' || gen_random_uuid())`,
        [side.orgId],
      ),
    rowOf: ({ admin, side }) => firstId(admin, "hmo_plans", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      provider_name: "Planted",
      plan_name: "Planted",
    }),
    patch: { plan_name: "Changed" },
  },
  {
    table: "worker_hmo_enrolments",
    ...byOrg,
    seed: async ({ admin, side }) =>
      asOwner(
        `insert into public.worker_hmo_enrolments (organisation_id, worker_id, plan_id, starts_on)
         values ($1, $2, $3, '2026-01-01')`,
        [
          side.orgId,
          await firstId(admin, "workers", side.orgId),
          await firstId(admin, "hmo_plans", side.orgId),
        ],
      ),
    rowOf: ({ admin, side }) => firstId(admin, "worker_hmo_enrolments", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      worker_id: randomUUID(),
      plan_id: randomUUID(),
      starts_on: "2026-01-01",
    }),
    patch: { starts_on: "2026-02-01" },
  },
  {
    table: "pension_file_layouts",
    ...byOrg,
    seed: async ({ side }) =>
      asOwner(
        `insert into public.pension_file_layouts
           (organisation_id, pfa_key, pfa_name, columns, totals_row)
         values ($1, 'pfa', 'PFA', array['staff_id', 'total'], true)`,
        [side.orgId],
      ),
    rowOf: ({ admin, side }) => firstId(admin, "pension_file_layouts", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      pfa_key: "planted",
      pfa_name: "Planted",
      columns: ["total"],
      totals_row: true,
    }),
    patch: { totals_row: false },
  },
];
