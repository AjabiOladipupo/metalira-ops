/**
 * Isolation registry for slice 11.14 (the morning email's per-person switch). Members hold no
 * write grants (only set_daily_email writes the table), so every attack is refused. Rows are
 * seeded as the database owner. A person reads only their own rows, so each side's row is its own
 * user's.
 *
 * Named to sort after the setup checklist registry.
 */
import type { TableSpec } from "../helpers/registry";
import { pgClient } from "../helpers/supabase";

const seeded = new Map<string, string>();

async function seed(orgId: string, userId: string): Promise<string> {
  const key = `${orgId}:${userId}`;
  const existing = seeded.get(key);
  if (existing) return existing;
  const db = await pgClient();
  try {
    const { rows } = await db.query<{ id: string }>(
      `with found as (
         select id from public.manager_email_preferences
         where organisation_id = $1 and user_id = $2 limit 1
       ), added as (
         insert into public.manager_email_preferences (organisation_id, user_id, daily_email)
         select $1, $2, false
         where not exists (select 1 from found)
         returning id
       )
       select id::text from found union all select id::text from added`,
      [orgId, userId],
    );
    seeded.set(key, rows[0]!.id);
    return rows[0]!.id;
  } finally {
    await db.end();
  }
}

export const tables: TableSpec[] = [
  {
    table: "manager_email_preferences",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) => {
      await seed(side.orgId, side.id);
    },
    rowOf: ({ side }) => seed(side.orgId, side.id),
    attackInsert: ({ victim, attacker }) => ({
      organisation_id: victim.orgId,
      user_id: attacker.id,
      daily_email: false,
    }),
    patch: { daily_email: true },
  },
];
