/**
 * Isolation registry for slice 8.4 (project budget lines). Rows are written as the database
 * owner: the table is written only through save_project_budget_line and
 * remove_project_budget_line, and members hold no write grants, so every attack is refused (and
 * the rows are insert-only, MLBG1, whoever writes).
 *
 * Named to sort after the project scope and task registries.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient } from "../helpers/supabase";

const seeded = new Map<string, Promise<string>>();

function seedBudgetLine(orgId: string, actor: string): Promise<string> {
  const existing = seeded.get(orgId);
  if (existing) return existing;
  const made = (async () => {
    const db = await pgClient();
    try {
      const project = await db.query<{ id: string }>(
        `insert into public.projects (organisation_id, name, project_type, client_id, status)
         values ($1, 'Isolation budget project', 'internal', null, 'planning') returning id::text`,
        [orgId],
      );
      const id = randomUUID();
      await db.query(
        `insert into public.project_budget_lines
           (id, organisation_id, project_id, line_id, version, category, description, amount_kobo,
            created_by)
         values ($1, $2, $3, $1, 1, 'labour', 'Isolation labour', 100000, $4)`,
        [id, orgId, project.rows[0]!.id, actor],
      );
      return id;
    } finally {
      await db.end();
    }
  })();
  seeded.set(orgId, made);
  return made;
}

export const tables: TableSpec[] = [
  {
    table: "project_budget_lines",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) => {
      await seedBudgetLine(side.orgId, side.id);
    },
    rowOf: async ({ side }) => seedBudgetLine(side.orgId, side.id),
    attackInsert: ({ victim, attacker }) => {
      const id = randomUUID();
      return {
        id,
        organisation_id: victim.orgId,
        project_id: randomUUID(),
        line_id: id,
        version: 1,
        category: "labour",
        description: "Attack",
        amount_kobo: 1,
        created_by: attacker.id,
      };
    },
    patch: { amount_kobo: 999 },
  },
];
