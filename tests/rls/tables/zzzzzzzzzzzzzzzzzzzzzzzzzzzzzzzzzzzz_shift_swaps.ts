/**
 * Isolation registry for slice 3.1: shift offers and claims. Written only by the database's own functions,
 * so the seeds write as the database owner. Loads after roster.ts (each organisation has an assignment).
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient, type Client } from "../helpers/supabase";

async function firstId(
  admin: Client,
  table: "shift_offers" | "shift_claims",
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
    if (result.rowCount !== 1) throw new Error("shift swap fixture: nothing to seed from");
  } finally {
    await db.end();
  }
}

export const tables: TableSpec[] = [
  {
    table: "shift_offers",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) =>
      seed(
        `insert into public.shift_offers (organisation_id, kind, site_id, post_id, shift_id, shift_date,
           starts_at, ends_at, created_by)
         select s.organisation_id, 'open', s.site_id, s.post_id, s.id, s.shift_date, s.starts_at, s.ends_at,
           gen_random_uuid()
         from public.shifts s where s.organisation_id = $1 limit 1`,
        side.orgId,
      ),
    rowOf: async ({ admin, side }) => firstId(admin, "shift_offers", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      kind: "open",
      site_id: randomUUID(),
      post_id: randomUUID(),
      shift_id: randomUUID(),
      shift_date: "2027-01-04",
      starts_at: "2027-01-04T06:00:00Z",
      ends_at: "2027-01-04T18:00:00Z",
      created_by: randomUUID(),
    }),
    patch: { status: "filled" },
  },
  {
    table: "shift_claims",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) =>
      seed(
        `insert into public.shift_claims (organisation_id, offer_id, worker_id, status)
         select o.organisation_id, o.id, w.id, 'waiting'
         from public.shift_offers o
         join public.workers w on w.organisation_id = o.organisation_id
         where o.organisation_id = $1 limit 1`,
        side.orgId,
      ),
    rowOf: async ({ admin, side }) => firstId(admin, "shift_claims", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      offer_id: randomUUID(),
      worker_id: randomUUID(),
      status: "waiting",
    }),
    patch: { status: "approved" },
  },
];
