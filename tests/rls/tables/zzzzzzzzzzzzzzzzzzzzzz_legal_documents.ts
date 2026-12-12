/**
 * Isolation registry for slice 9.3 (DPA acceptances). Members hold no write grants on the table
 * (only accept_customer_dpa writes it), so every attack is refused. Rows are seeded as the
 * database owner.
 *
 * Named to sort after the project follow-ups registry.
 */
import type { TableSpec } from "../helpers/registry";
import { pgClient } from "../helpers/supabase";

const acceptances = new Map<string, string>();

async function seedAcceptance(orgId: string, actor: string): Promise<string> {
  const existing = acceptances.get(orgId);
  if (existing) return existing;
  const db = await pgClient();
  try {
    // Insert-only (MLLG3): take the row an earlier test made, else add one.
    const { rows } = await db.query<{ id: string }>(
      `with found as (
         select id from public.dpa_acceptances
         where organisation_id = $1 and document_version = '0.1'
       ), added as (
         insert into public.dpa_acceptances (organisation_id, document_version, accepted_by)
         select $1, '0.1', $2 where not exists (select 1 from found)
         returning id
       )
       select id::text from found union all select id::text from added`,
      [orgId, actor],
    );
    acceptances.set(orgId, rows[0]!.id);
    return rows[0]!.id;
  } finally {
    await db.end();
  }
}

export const tables: TableSpec[] = [
  {
    table: "dpa_acceptances",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) => {
      await seedAcceptance(side.orgId, side.id);
    },
    rowOf: ({ side }) => seedAcceptance(side.orgId, side.id),
    attackInsert: ({ victim, attacker }) => ({
      organisation_id: victim.orgId,
      document_version: "0.1",
      accepted_by: attacker.id,
    }),
    patch: { document_version: "0.2" },
  },
];
