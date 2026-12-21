/**
 * Isolation registry for slice 11.5 (first-day answers and the setup checklist's dismissals).
 * Members hold no write grants on either table (only save_setup_answers and
 * dismiss_setup_checklist write them), so every attack is refused. Rows are seeded as the
 * database owner. A person reads only their own dismissal, so each side's row is its own user's.
 *
 * Named to sort after the document styles registry.
 */
import type { TableSpec } from "../helpers/registry";
import { pgClient } from "../helpers/supabase";

const answers = new Map<string, string>();
const dismissals = new Map<string, string>();

async function seedAnswers(orgId: string, actor: string): Promise<string> {
  const existing = answers.get(orgId);
  if (existing) return existing;
  const db = await pgClient();
  try {
    // Insert-only (MLSQ6): take a row an earlier test made, else add one.
    const { rows } = await db.query<{ id: string }>(
      `with found as (
         select id from public.company_setup_answers where organisation_id = $1 limit 1
       ), added as (
         insert into public.company_setup_answers
           (organisation_id, industry, staff_band, sends_invoices, runs_payroll, created_by)
         select $1, 'security', '11_50', true, false, $2
         where not exists (select 1 from found)
         returning id
       )
       select id::text from found union all select id::text from added`,
      [orgId, actor],
    );
    answers.set(orgId, rows[0]!.id);
    return rows[0]!.id;
  } finally {
    await db.end();
  }
}

async function seedDismissal(orgId: string, userId: string): Promise<string> {
  const key = `${orgId}:${userId}`;
  const existing = dismissals.get(key);
  if (existing) return existing;
  const db = await pgClient();
  try {
    const { rows } = await db.query<{ id: string }>(
      `with found as (
         select id from public.setup_checklist_dismissals
         where organisation_id = $1 and user_id = $2 limit 1
       ), added as (
         insert into public.setup_checklist_dismissals (organisation_id, user_id)
         select $1, $2
         where not exists (select 1 from found)
         returning id
       )
       select id::text from found union all select id::text from added`,
      [orgId, userId],
    );
    dismissals.set(key, rows[0]!.id);
    return rows[0]!.id;
  } finally {
    await db.end();
  }
}

export const tables: TableSpec[] = [
  {
    table: "company_setup_answers",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) => {
      await seedAnswers(side.orgId, side.id);
    },
    rowOf: ({ side }) => seedAnswers(side.orgId, side.id),
    attackInsert: ({ victim, attacker }) => ({
      organisation_id: victim.orgId,
      industry: "other",
      staff_band: "none",
      sends_invoices: false,
      runs_payroll: false,
      created_by: attacker.id,
    }),
    patch: { staff_band: "over_200" },
  },
  {
    table: "setup_checklist_dismissals",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) => {
      await seedDismissal(side.orgId, side.id);
    },
    rowOf: ({ side }) => seedDismissal(side.orgId, side.id),
    attackInsert: ({ victim, attacker }) => ({
      organisation_id: victim.orgId,
      user_id: attacker.id,
    }),
    patch: { dismissed_at: "2000-01-01T00:00:00Z" },
  },
];
