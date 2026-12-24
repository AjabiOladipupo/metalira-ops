/**
 * Isolation registry for two-step sign-in's rule (slice 2.6a). Members hold no write grants: only
 * set_two_step_rule writes it, for an owner.
 */
import type { TableSpec } from "../helpers/registry";
import { pgClient } from "../helpers/supabase";

const seeded = new Map<string, Promise<string>>();

function seed(orgId: string, userId: string): Promise<string> {
  const existing = seeded.get(orgId);
  if (existing) return existing;
  const made = (async () => {
    const db = await pgClient();
    try {
      const { rows } = await db.query<{ id: string }>(
        `insert into public.two_step_rules (organisation_id, who, created_by)
         values ($1, 'nobody', $2) returning id::text`,
        [orgId, userId],
      );
      return rows[0]!.id;
    } finally {
      await db.end();
    }
  })();
  seeded.set(orgId, made);
  return made;
}

export const tables: TableSpec[] = [
  {
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    table: "two_step_rules",
    seed: async ({ side }) => {
      await seed(side.orgId, side.id);
    },
    rowOf: ({ side }) => seed(side.orgId, side.id),
    attackInsert: ({ victim, attacker }) => ({
      organisation_id: victim.orgId,
      who: "everyone",
      created_by: attacker.id,
    }),
    patch: { who: "everyone" },
  },
];
