/**
 * Isolation registry for slice 8.8 (budget approval decisions). Rows are written as the database
 * owner: the table is written only through decide_project_budget_line, and members hold no write
 * grants, so every attack is refused (and the rows are insert-only, MLBG1, and two-person, MLBGB,
 * whoever writes).
 *
 * Named to sort after the project milestone registry.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient } from "../helpers/supabase";

const seeded = new Map<string, Promise<string>>();

function seedDecision(orgId: string, actor: string): Promise<string> {
  const existing = seeded.get(orgId);
  if (existing) return existing;
  const made = (async () => {
    const db = await pgClient();
    try {
      const project = await db.query<{ id: string }>(
        `insert into public.projects (organisation_id, name, project_type, client_id, status)
         values ($1, 'Isolation approval project', 'internal', null, 'planning') returning id::text`,
        [orgId],
      );
      const projectId = project.rows[0]!.id;
      const lineId = randomUUID();
      await db.query(
        `insert into public.project_budget_lines
           (id, organisation_id, project_id, line_id, version, category, description, amount_kobo,
            created_by)
         values ($1, $2, $3, $1, 1, 'labour', 'Isolation approval line', 100000, $4)`,
        [lineId, orgId, projectId, actor],
      );
      const decision = await db.query<{ id: string }>(
        `insert into public.project_budget_line_decisions
           (organisation_id, project_id, budget_line_id, decision, decided_by)
         values ($1, $2, $3, 'approved', $4) returning id::text`,
        [orgId, projectId, lineId, randomUUID()],
      );
      return decision.rows[0]!.id;
    } finally {
      await db.end();
    }
  })();
  seeded.set(orgId, made);
  return made;
}

export const tables: TableSpec[] = [
  {
    table: "project_budget_line_decisions",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) => {
      await seedDecision(side.orgId, side.id);
    },
    rowOf: async ({ side }) => seedDecision(side.orgId, side.id),
    attackInsert: ({ victim, attacker }) => ({
      organisation_id: victim.orgId,
      project_id: randomUUID(),
      budget_line_id: randomUUID(),
      decision: "approved",
      decided_by: attacker.id,
    }),
    patch: { decision: "rejected" },
  },
];
