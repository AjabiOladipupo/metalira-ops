/**
 * Isolation registry for slice 8.2 (project scope versions, change requests and decisions). Rows
 * are written as the database owner: the tables are written only through the scope functions,
 * and members hold no write grants, so every attack is refused (and the rows are insert-only,
 * MLSC1, whoever writes).
 *
 * Named to sort after the projects registry.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient } from "../helpers/supabase";

interface Seeded {
  project: string;
  version: string;
  change: string;
  decision: string;
}

const seeded = new Map<string, Promise<Seeded>>();

function seedScope(orgId: string, actor: string): Promise<Seeded> {
  const existing = seeded.get(orgId);
  if (existing) return existing;
  const made = (async () => {
    const db = await pgClient();
    try {
      const project = await db.query<{ id: string }>(
        `insert into public.projects (organisation_id, name, project_type, client_id, status)
         values ($1, 'Isolation scope project', 'internal', null, 'planning') returning id::text`,
        [orgId],
      );
      const projectId = project.rows[0]!.id;
      const version = await db.query<{ id: string }>(
        `insert into public.project_scope_versions
           (organisation_id, project_id, version, deliverables, created_by)
         values ($1, $2, 1, 'Isolation deliverables', $3) returning id::text`,
        [orgId, projectId, actor],
      );
      const change = await db.query<{ id: string }>(
        `insert into public.project_scope_changes
           (organisation_id, project_id, base_version_id, summary, reason, impact, deliverables,
            raised_by)
         values ($1, $2, $3, 'Isolation change', 'Isolation reason', 'Isolation impact',
            'Isolation deliverables, more', $4) returning id::text`,
        [orgId, projectId, version.rows[0]!.id, actor],
      );
      const decision = await db.query<{ id: string }>(
        `insert into public.project_scope_decisions
           (organisation_id, project_id, change_id, decision, reason, decided_by)
         values ($1, $2, $3, 'rejected', 'Isolation rejection', $4) returning id::text`,
        [orgId, projectId, change.rows[0]!.id, actor],
      );
      return {
        project: projectId,
        version: version.rows[0]!.id,
        change: change.rows[0]!.id,
        decision: decision.rows[0]!.id,
      };
    } finally {
      await db.end();
    }
  })();
  seeded.set(orgId, made);
  return made;
}

export const tables: TableSpec[] = [
  {
    table: "project_scope_versions",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) => {
      await seedScope(side.orgId, side.id);
    },
    rowOf: async ({ side }) => (await seedScope(side.orgId, side.id)).version,
    attackInsert: ({ victim, attacker }) => ({
      organisation_id: victim.orgId,
      project_id: randomUUID(),
      version: 1,
      deliverables: "Attack",
      created_by: attacker.id,
    }),
    patch: { deliverables: "Patched" },
  },
  {
    table: "project_scope_changes",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) => {
      await seedScope(side.orgId, side.id);
    },
    rowOf: async ({ side }) => (await seedScope(side.orgId, side.id)).change,
    attackInsert: ({ victim, attacker }) => ({
      organisation_id: victim.orgId,
      project_id: randomUUID(),
      base_version_id: randomUUID(),
      summary: "Attack",
      reason: "Attack",
      impact: "Attack",
      deliverables: "Attack",
      raised_by: attacker.id,
    }),
    patch: { reason: "Patched" },
  },
  {
    table: "project_scope_decisions",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) => {
      await seedScope(side.orgId, side.id);
    },
    rowOf: async ({ side }) => (await seedScope(side.orgId, side.id)).decision,
    attackInsert: ({ victim, attacker }) => ({
      organisation_id: victim.orgId,
      project_id: randomUUID(),
      change_id: randomUUID(),
      decision: "approved",
      decided_by: attacker.id,
    }),
    patch: { reason: "Patched" },
  },
];
