/**
 * Isolation registry for slice 5.2: training. Written only by the database's own functions, so the
 * seeds write as the database owner, with Training on.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient, type Client } from "../helpers/supabase";

async function firstId(
  admin: Client,
  table: "workers" | "training_courses" | "training_assignments",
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

export const tables: TableSpec[] = [
  {
    table: "training_courses",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) => {
      await asOwner("update public.organisations set training_enabled = true where id = $1", [
        side.orgId,
      ]);
      await asOwner(
        "insert into public.training_courses (organisation_id, name, created_by) values ($1, 'Fire safety', $2)",
        [side.orgId, side.id],
      );
    },
    rowOf: ({ admin, side }) => firstId(admin, "training_courses", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      name: "Planted",
      created_by: randomUUID(),
    }),
    patch: { status: "archived" },
  },
  {
    table: "training_assignments",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ admin, side }) =>
      asOwner(
        `insert into public.training_assignments (organisation_id, course_id, worker_id, assigned_by)
         values ($1, $2, $3, $4)`,
        [
          side.orgId,
          await firstId(admin, "training_courses", side.orgId),
          await firstId(admin, "workers", side.orgId),
          randomUUID(),
        ],
      ),
    rowOf: ({ admin, side }) => firstId(admin, "training_assignments", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      course_id: randomUUID(),
      worker_id: randomUUID(),
      assigned_by: randomUUID(),
    }),
    patch: { status: "cancelled" },
  },
];
