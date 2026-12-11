/**
 * Isolation registry for slice 7.3 (overhead rules). Rows are written as the database owner: the
 * table is written only through set_overhead_rule, and members hold no write grants, so every
 * attack is refused. The guard keeps a started version as written, even for the table owner.
 *
 * Named to sort after the materials registry.
 */
import type { TableSpec } from "../helpers/registry";
import { pgClient } from "../helpers/supabase";

const rules = new Map<string, string>();

async function seedRule(orgId: string, actor: string): Promise<string> {
  const existing = rules.get(orgId);
  if (existing) return existing;
  const db = await pgClient();
  try {
    const { rows } = await db.query<{ id: string }>(
      `insert into public.overhead_rules (organisation_id, basis, effective_from, created_by)
       values ($1, 'approved_hours', date '2026-10-01', $2) returning id::text`,
      [orgId, actor],
    );
    rules.set(orgId, rows[0]!.id);
    return rows[0]!.id;
  } finally {
    await db.end();
  }
}

export const tables: TableSpec[] = [
  {
    table: "overhead_rules",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) => {
      await seedRule(side.orgId, side.id);
    },
    rowOf: ({ side }) => seedRule(side.orgId, side.id),
    attackInsert: ({ victim, attacker }) => ({
      organisation_id: victim.orgId,
      basis: "revenue",
      effective_from: "2027-01-01",
      created_by: attacker.id,
    }),
    patch: { basis: "headcount" },
  },
];
