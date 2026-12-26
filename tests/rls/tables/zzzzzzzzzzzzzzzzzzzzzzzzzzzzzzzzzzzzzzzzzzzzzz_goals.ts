/**
 * Isolation registry for slice 5.1a: goals. Written only by the database's own functions, so the seeds
 * write as the database owner, with Goals on.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient, type Client } from "../helpers/supabase";

async function firstId(
  admin: Client,
  table: "workers" | "goals" | "goal_updates",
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
    table: "goals",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ admin, side }) => {
      await asOwner("update public.organisations set goals_enabled = true where id = $1", [
        side.orgId,
      ]);
      await asOwner(
        `insert into public.goals (organisation_id, worker_id, title, due_on, status, created_by)
         values ($1, $2, 'On time', current_date + 30, 'active', $3)`,
        [side.orgId, await firstId(admin, "workers", side.orgId), side.id],
      );
    },
    rowOf: ({ admin, side }) => firstId(admin, "goals", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      worker_id: randomUUID(),
      title: "Planted",
      due_on: "2030-01-01",
      status: "active",
      created_by: randomUUID(),
    }),
    patch: { status: "done" },
  },
  {
    table: "goal_updates",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) =>
      asOwner(
        `insert into public.goal_updates (organisation_id, goal_id, worker_id, progress, recorded_by)
         select organisation_id, id, worker_id, 10, $2 from public.goals where organisation_id = $1 limit 1`,
        [side.orgId, side.id],
      ),
    rowOf: ({ admin, side }) => firstId(admin, "goal_updates", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      goal_id: randomUUID(),
      worker_id: randomUUID(),
      progress: 1,
      recorded_by: randomUUID(),
    }),
    patch: { progress: 99 },
  },
];
