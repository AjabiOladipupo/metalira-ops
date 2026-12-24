/**
 * Isolation registry for slice 2.4: the equipment register. Written only by the database's own functions,
 * so the seeds write as the database owner, with Equipment on.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient, type Client } from "../helpers/supabase";

type EquipmentTable =
  | "workers"
  | "equipment_kinds"
  | "equipment_items"
  | "equipment_movements"
  | "equipment_confirmations";

async function firstId(admin: Client, table: EquipmentTable, orgId: string): Promise<string> {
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
    table: "equipment_kinds",
    ...byOrg,
    seed: async ({ side }) => {
      await asOwner("update public.organisations set equipment_enabled = true where id = $1", [
        side.orgId,
      ]);
      await asOwner(
        "insert into public.equipment_kinds (organisation_id, name, created_by) values ($1, 'Radio', $2)",
        [side.orgId, side.id],
      );
    },
    rowOf: ({ admin, side }) => firstId(admin, "equipment_kinds", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      name: "Planted",
      created_by: randomUUID(),
    }),
    patch: { status: "archived" },
  },
  {
    table: "equipment_items",
    ...byOrg,
    seed: async ({ admin, side }) =>
      asOwner(
        `insert into public.equipment_items (organisation_id, kind_id, counted, tag, created_by)
         values ($1, $2, false, 'R-1', $3)`,
        [side.orgId, await firstId(admin, "equipment_kinds", side.orgId), side.id],
      ),
    rowOf: ({ admin, side }) => firstId(admin, "equipment_items", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      kind_id: randomUUID(),
      counted: false,
      tag: "Planted",
      created_by: randomUUID(),
    }),
    patch: { tag: "R-2" },
  },
  {
    table: "equipment_values",
    ...byOrg,
    key: "item_id",
    seed: async ({ admin, side }) =>
      asOwner(
        "insert into public.equipment_values (item_id, organisation_id, value_kobo, set_by) values ($1, $2, 100000, $3)",
        [await firstId(admin, "equipment_items", side.orgId), side.orgId, side.id],
      ),
    rowOf: ({ admin, side }) => firstId(admin, "equipment_items", side.orgId),
    attackInsert: ({ victim }) => ({
      item_id: randomUUID(),
      organisation_id: victim.orgId,
      value_kobo: 1,
      set_by: randomUUID(),
    }),
    patch: { value_kobo: 1 },
  },
  {
    table: "equipment_movements",
    ...byOrg,
    seed: async ({ admin, side }) =>
      asOwner(
        `insert into public.equipment_movements (organisation_id, item_id, kind, worker_id, recorded_by, request_id)
         values ($1, $2, 'given', $3, $4, gen_random_uuid())`,
        [
          side.orgId,
          await firstId(admin, "equipment_items", side.orgId),
          await firstId(admin, "workers", side.orgId),
          randomUUID(),
        ],
      ),
    rowOf: ({ admin, side }) => firstId(admin, "equipment_movements", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      item_id: randomUUID(),
      kind: "given",
      worker_id: randomUUID(),
      recorded_by: randomUUID(),
      request_id: randomUUID(),
    }),
    patch: { reason: "Changed" },
  },
  {
    table: "equipment_confirmations",
    ...byOrg,
    seed: async ({ admin, side }) =>
      asOwner(
        `insert into public.equipment_confirmations (organisation_id, movement_id, worker_id, answer, how, recorded_by)
         select $1, m.id, m.worker_id, 'received', 'app', $3 from public.equipment_movements m where m.id = $2`,
        [side.orgId, await firstId(admin, "equipment_movements", side.orgId), randomUUID()],
      ),
    rowOf: ({ admin, side }) => firstId(admin, "equipment_confirmations", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      movement_id: randomUUID(),
      worker_id: randomUUID(),
      answer: "received",
      how: "app",
      recorded_by: randomUUID(),
    }),
    patch: { note: "Changed" },
  },
];
