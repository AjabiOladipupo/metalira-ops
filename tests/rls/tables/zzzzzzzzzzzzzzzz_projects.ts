/**
 * Isolation registry for slice 8.0 (project members). Rows are written as the database owner:
 * the table is written only through set_project_member, and members hold no write grants, so
 * every attack is refused. The project (`projects`) is registered in people.ts.
 *
 * Named to sort after the overhead registry.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient } from "../helpers/supabase";

const members = new Map<string, string>();
const projects = new Map<string, string>();

async function seedMember(orgId: string, actor: string): Promise<string> {
  const existing = members.get(orgId);
  if (existing) return existing;
  const db = await pgClient();
  try {
    const project = await db.query<{ id: string }>(
      `insert into public.projects (organisation_id, name, project_type, client_id, status)
       values ($1, 'Isolation office move', 'internal', null, 'planning') returning id::text`,
      [orgId],
    );
    const membership = await db.query<{ id: string }>(
      `select id::text from public.memberships where organisation_id = $1 and user_id = $2`,
      [orgId, actor],
    );
    const { rows } = await db.query<{ id: string }>(
      `insert into public.project_members (organisation_id, project_id, membership_id, added_by)
       values ($1, $2, $3, $4) returning id::text`,
      [orgId, project.rows[0]!.id, membership.rows[0]!.id, actor],
    );
    projects.set(orgId, project.rows[0]!.id);
    members.set(orgId, rows[0]!.id);
    return rows[0]!.id;
  } finally {
    await db.end();
  }
}

export const tables: TableSpec[] = [
  {
    table: "project_members",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) => {
      await seedMember(side.orgId, side.id);
    },
    rowOf: ({ side }) => seedMember(side.orgId, side.id),
    attackInsert: ({ victim, attacker }) => ({
      organisation_id: victim.orgId,
      // A real project of the victim's, so the insert fails only on the missing grant.
      project_id: projects.get(victim.orgId) ?? randomUUID(),
      membership_id: randomUUID(),
      added_by: attacker.id,
    }),
    patch: { removed_at: "2026-12-11T00:00:00Z" },
  },
];
