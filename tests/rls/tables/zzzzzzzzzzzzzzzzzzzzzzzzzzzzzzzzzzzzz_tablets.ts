/**
 * Isolation registry for slice 3.4: shared clock-in tablets. Written only by the database's own
 * functions, so the seeds write as the database owner. Loads after punches.ts (each organisation has a
 * punch and a site).
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient, type Client } from "../helpers/supabase";

type TabletTable = "tablet_devices" | "tablet_punches" | "tablet_refusals";

async function firstId(admin: Client, table: TabletTable, orgId: string): Promise<string> {
  const column = table === "tablet_punches" ? "punch_id" : "id";
  const { data, error } = await admin
    .from(table)
    .select(column)
    .eq("organisation_id", orgId)
    .limit(1)
    .single();
  if (error) throw new Error(error.message);
  return (data as unknown as Record<string, string>)[column]!;
}

async function seed(sql: string, orgId: string): Promise<void> {
  const db = await pgClient();
  try {
    const result = await db.query(sql, [orgId]);
    if (result.rowCount !== 1) throw new Error("tablet fixture: nothing to seed from");
  } finally {
    await db.end();
  }
}

export const tables: TableSpec[] = [
  {
    table: "tablet_devices",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) =>
      seed(
        `insert into public.tablet_devices (organisation_id, site_id, name, created_by)
         select s.organisation_id, s.id, 'Gate tablet', gen_random_uuid()
         from public.sites s where s.organisation_id = $1 limit 1`,
        side.orgId,
      ),
    rowOf: async ({ admin, side }) => firstId(admin, "tablet_devices", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      site_id: randomUUID(),
      name: "Gate tablet",
      created_by: randomUUID(),
    }),
    patch: { name: "Taken" },
  },
  {
    table: "tablet_punches",
    key: "punch_id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) =>
      seed(
        `insert into public.tablet_punches (punch_id, organisation_id, device_id, worker_id, client_event_id)
         select p.id, p.organisation_id, d.id, p.worker_id, p.client_event_id
         from public.punches p
         join public.tablet_devices d on d.organisation_id = p.organisation_id
         where p.organisation_id = $1 limit 1`,
        side.orgId,
      ),
    rowOf: async ({ admin, side }) => firstId(admin, "tablet_punches", side.orgId),
    attackInsert: ({ victim }) => ({
      punch_id: randomUUID(),
      organisation_id: victim.orgId,
      device_id: randomUUID(),
      worker_id: randomUUID(),
      client_event_id: randomUUID(),
    }),
    patch: { client_event_id: randomUUID() },
  },
  {
    table: "tablet_refusals",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) =>
      seed(
        `insert into public.tablet_refusals (organisation_id, device_id, client_event_id, reason)
         select d.organisation_id, d.id, gen_random_uuid(), 'wrong_pin'
         from public.tablet_devices d where d.organisation_id = $1 limit 1`,
        side.orgId,
      ),
    rowOf: async ({ admin, side }) => firstId(admin, "tablet_refusals", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      device_id: randomUUID(),
      client_event_id: randomUUID(),
      reason: "wrong_pin",
    }),
    patch: { reason: "held" },
  },
];
