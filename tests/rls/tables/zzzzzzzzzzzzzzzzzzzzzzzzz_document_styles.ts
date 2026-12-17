/**
 * Isolation registry for slice PDF.1 (company PDF styles). Members hold no write grants on the
 * table (only set_company_document_style writes it), so every attack is refused. Rows are seeded
 * as the database owner.
 *
 * Named to sort after the worker Lira registry.
 */
import type { TableSpec } from "../helpers/registry";
import { pgClient } from "../helpers/supabase";

const styles = new Map<string, string>();

async function seedStyle(orgId: string, actor: string): Promise<string> {
  const existing = styles.get(orgId);
  if (existing) return existing;
  const db = await pgClient();
  try {
    // Insert-only (MLDS7): take a row an earlier test made, else add one.
    const { rows } = await db.query<{ id: string }>(
      `with found as (
         select id from public.company_document_styles where organisation_id = $1 limit 1
       ), added as (
         insert into public.company_document_styles
           (organisation_id, style, main_colour, accent_colour, soft_colour, set_by)
         select $1, 'bold', '#0F4C5C', '#C2410C', '#EEF6F4', $2
         where not exists (select 1 from found)
         returning id
       )
       select id::text from found union all select id::text from added`,
      [orgId, actor],
    );
    styles.set(orgId, rows[0]!.id);
    return rows[0]!.id;
  } finally {
    await db.end();
  }
}

export const tables: TableSpec[] = [
  {
    table: "company_document_styles",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) => {
      await seedStyle(side.orgId, side.id);
    },
    rowOf: ({ side }) => seedStyle(side.orgId, side.id),
    // Members never read who set it (security review nit): set_by is granted to no member.
    selectColumns: "id, organisation_id, style, main_colour, accent_colour, soft_colour, set_at",
    attackInsert: ({ victim, attacker }) => ({
      organisation_id: victim.orgId,
      style: "minimal",
      main_colour: "#000000",
      accent_colour: "#6D4CFF",
      soft_colour: "#FFFFFF",
      set_by: attacker.id,
    }),
    patch: { main_colour: "#111111" },
  },
];
