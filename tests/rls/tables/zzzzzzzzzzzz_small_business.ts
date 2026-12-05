/**
 * Isolation registry for slice AC.2 (the small-business VAT declarations). One row per side is
 * written as the database owner (the declaration function needs a signed-in Finance user, and
 * the guard only refuses updates and deletes). Signed-in roles have no write grants, so every
 * attack is refused.
 *
 * Named to sort after the VAT proofs registry.
 */
import type { TableSpec } from "../helpers/registry";
import { pgClient } from "../helpers/supabase";

const seeded = new Map<string, string>();

async function seedDeclaration(orgId: string): Promise<string> {
  const existing = seeded.get(orgId);
  if (existing) return existing;
  const db = await pgClient();
  try {
    const owner = await db.query<{ user_id: string }>(
      `select user_id::text from public.memberships where organisation_id = $1 and role = 'owner' limit 1`,
      [orgId],
    );
    const { rows } = await db.query<{ id: string }>(
      `insert into public.small_business_declarations (organisation_id, turnover_within_limit,
         fixed_assets_within_limit, no_professional_services, declared_by)
       values ($1, true, true, true, $2)
       returning id::text`,
      [orgId, owner.rows[0]!.user_id],
    );
    const id = rows[0]!.id;
    seeded.set(orgId, id);
    return id;
  } finally {
    await db.end();
  }
}

export const tables: TableSpec[] = [
  {
    table: "small_business_declarations",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) => {
      await seedDeclaration(side.orgId);
    },
    rowOf: ({ side }) => seedDeclaration(side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      turnover_within_limit: true,
      fixed_assets_within_limit: true,
      no_professional_services: true,
      declared_by: victim.id,
    }),
    patch: { no_professional_services: false },
  },
];
