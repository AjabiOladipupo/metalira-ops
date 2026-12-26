/**
 * Isolation registry for slice 4.2b: stand-ins and what was decided as one. Written only by the
 * database's own functions, so the seed writes as the database owner.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient } from "../helpers/supabase";

async function seedStandIn(orgId: string): Promise<string> {
  const db = await pgClient();
  try {
    const { rows } = await db.query<{ id: string }>(
      `insert into public.stand_ins
         (organisation_id, principal_membership_id, principal_user_id, principal_name,
          stand_in_membership_id, stand_in_user_id, stand_in_name, start_date, end_date)
       values ($1, gen_random_uuid(), gen_random_uuid(), 'A', gen_random_uuid(), gen_random_uuid(),
         'B', current_date, current_date + 5)
       returning id`,
      [orgId],
    );
    return rows[0]!.id;
  } finally {
    await db.end();
  }
}

const first = async (
  admin: Parameters<TableSpec["rowOf"]>[0]["admin"],
  table: "stand_ins" | "stand_in_decisions",
  orgId: string,
) => {
  const { data, error } = await admin
    .from(table)
    .select("id")
    .eq("organisation_id", orgId)
    .limit(1);
  if (error) throw new Error(error.message);
  return data![0]!.id;
};

export const tables: TableSpec[] = [
  {
    table: "stand_ins",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) => {
      await seedStandIn(side.orgId);
    },
    rowOf: ({ admin, side }) => first(admin, "stand_ins", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      principal_membership_id: randomUUID(),
      principal_user_id: randomUUID(),
      principal_name: "A",
      stand_in_membership_id: randomUUID(),
      stand_in_user_id: randomUUID(),
      stand_in_name: "B",
      start_date: "2030-01-01",
      end_date: "2030-01-02",
    }),
    patch: { stand_in_name: "Mallory" },
  },
  {
    table: "stand_in_decisions",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) => {
      const standIn = await seedStandIn(side.orgId);
      const db = await pgClient();
      try {
        await db.query(
          `insert into public.stand_in_decisions
             (organisation_id, stand_in_id, kind, subject_id, approved, actor, principal_user_id,
              actor_name, principal_name)
           values ($1, $2, 'hours', gen_random_uuid(), true, gen_random_uuid(), gen_random_uuid(),
             'B', 'A')`,
          [side.orgId, standIn],
        );
      } finally {
        await db.end();
      }
    },
    rowOf: ({ admin, side }) => first(admin, "stand_in_decisions", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      stand_in_id: randomUUID(),
      kind: "hours",
      subject_id: randomUUID(),
      approved: true,
      actor: randomUUID(),
      principal_user_id: randomUUID(),
      actor_name: "B",
      principal_name: "A",
    }),
    patch: { approved: false },
  },
];
