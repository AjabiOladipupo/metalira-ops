/**
 * Isolation registry for the company's own fields (slice 2.5). Members hold no write grants on either
 * table (only the slice's functions write them), so every attack is refused.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient } from "../helpers/supabase";

interface Seeded {
  worker: string;
  field: string;
  value: string;
}

const seeded = new Map<string, Promise<Seeded>>();
/** The same, once made: an attack is built without waiting. */
const ready = new Map<string, Seeded>();

function seed(orgId: string, userId: string): Promise<Seeded> {
  const existing = seeded.get(orgId);
  if (existing) return existing;
  const made = (async () => {
    const db = await pgClient();
    try {
      const one = async (sql: string, params: unknown[]) =>
        (await db.query<{ id: string }>(sql, params)).rows[0]!.id;
      const worker = await one(
        `insert into public.workers
           (organisation_id, staff_id, first_name, last_name, employment_type, start_date)
         values ($1, $2, 'Own', 'Fields', 'permanent', '2025-01-06') returning id::text`,
        [orgId, `OF-${randomUUID().slice(0, 8)}`],
      );
      const field = await one(
        `insert into public.person_fields (organisation_id, name, kind, visibility, created_by)
         values ($1, 'Uniform size', 'text', 'open', $2) returning id::text`,
        [orgId, userId],
      );
      const value = await one(
        `insert into public.person_field_values
           (organisation_id, worker_id, field_id, value, created_by)
         values ($1, $2, $3, 'Large', $4) returning id::text`,
        [orgId, worker, field, userId],
      );
      const rows = { worker, field, value };
      ready.set(orgId, rows);
      return rows;
    } finally {
      await db.end();
    }
  })();
  seeded.set(orgId, made);
  return made;
}

const base = {
  key: "id",
  tenantColumn: "organisation_id",
  tenantValue: (side: { orgId: string }) => side.orgId,
} as const;

export const tables: TableSpec[] = [
  {
    ...base,
    table: "person_fields",
    seed: async ({ side }) => {
      await seed(side.orgId, side.id);
    },
    rowOf: async ({ side }) => (await seed(side.orgId, side.id)).field,
    attackInsert: ({ victim, attacker }) => ({
      organisation_id: victim.orgId,
      name: "Attack",
      kind: "text",
      visibility: "open",
      created_by: attacker.id,
    }),
    patch: { name: "Tampered" },
  },
  {
    ...base,
    table: "person_field_values",
    seed: async ({ side }) => {
      await seed(side.orgId, side.id);
    },
    rowOf: async ({ side }) => (await seed(side.orgId, side.id)).value,
    attackInsert: ({ victim, attacker }) => ({
      organisation_id: victim.orgId,
      worker_id: ready.get(victim.orgId)!.worker,
      field_id: ready.get(victim.orgId)!.field,
      value: "Attack",
      created_by: attacker.id,
    }),
    patch: { value: "Tampered" },
  },
];
