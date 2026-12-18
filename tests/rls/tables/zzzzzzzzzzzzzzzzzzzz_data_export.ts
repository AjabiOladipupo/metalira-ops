/**
 * Isolation registry for slice 9.2 (data exports, data requests, closures). Members hold no write
 * grants on these tables (only the definers write them), so every attack is refused. Rows are
 * seeded as the database owner, except an export, which the side's owner begins as a member does.
 *
 * Named to sort after the project milestones registry.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient } from "../helpers/supabase";

const exportsByOrg = new Map<string, string>();
const requests = new Map<string, string>();
const closures = new Map<string, string>();

async function asOwner<T extends Record<string, unknown>>(
  sql: string,
  params: unknown[],
): Promise<T[]> {
  const db = await pgClient();
  try {
    return (await db.query<T>(sql, params)).rows;
  } finally {
    await db.end();
  }
}

async function seedExport(orgId: string, actor: string): Promise<string> {
  const existing = exportsByOrg.get(orgId);
  if (existing) return existing;
  const rows = await asOwner<{ id: string }>(
    `insert into public.data_exports (organisation_id, kind, with_files, built_by)
     values ($1, 'company', false, $2) returning id::text`,
    [orgId, actor],
  );
  exportsByOrg.set(orgId, rows[0]!.id);
  return rows[0]!.id;
}

async function seedRequest(orgId: string, actor: string): Promise<string> {
  const existing = requests.get(orgId);
  if (existing) return existing;
  const worker = await asOwner<{ id: string }>(
    `insert into public.workers (organisation_id, staff_id, first_name, last_name, employment_type, start_date)
     values ($1, $2, 'Isolation', 'Requester', 'permanent', date '2025-01-06') returning id::text`,
    [orgId, `DXI-${randomUUID().slice(0, 8)}`],
  );
  const rows = await asOwner<{ id: string }>(
    `insert into public.worker_data_requests (organisation_id, worker_id, requested_by)
     values ($1, $2, $3) returning id::text`,
    [orgId, worker[0]!.id, actor],
  );
  requests.set(orgId, rows[0]!.id);
  return rows[0]!.id;
}

async function seedClosure(orgId: string, actor: string): Promise<string> {
  const existing = closures.get(orgId);
  if (existing) return existing;
  const rows = await asOwner<{ id: string }>(
    `insert into public.company_closures (organisation_id, closed_by, closed_on, deletion_due_on, cancelled_by, cancelled_at)
     values ($1, $2, current_date, (current_date + interval '12 months')::date, $2, now())
     returning id::text`,
    [orgId, actor],
  );
  closures.set(orgId, rows[0]!.id);
  return rows[0]!.id;
}

const byOrg = {
  key: "id",
  tenantColumn: "organisation_id",
  tenantValue: (side: { orgId: string }) => side.orgId,
} as const;

export const tables: TableSpec[] = [
  {
    table: "data_exports",
    ...byOrg,
    seed: async ({ side }) => {
      await seedExport(side.orgId, side.id);
    },
    rowOf: ({ side }) => seedExport(side.orgId, side.id),
    attackInsert: ({ victim, attacker }) => ({
      organisation_id: victim.orgId,
      kind: "company",
      built_by: attacker.id,
    }),
    patch: { with_files: true },
  },
  {
    table: "worker_data_requests",
    ...byOrg,
    seed: async ({ side }) => {
      await seedRequest(side.orgId, side.id);
    },
    rowOf: ({ side }) => seedRequest(side.orgId, side.id),
    attackInsert: ({ victim, attacker }) => ({
      organisation_id: victim.orgId,
      worker_id: randomUUID(),
      requested_by: attacker.id,
    }),
    patch: { status: "fulfilled" },
  },
  {
    table: "company_closures",
    ...byOrg,
    seed: async ({ side }) => {
      await seedClosure(side.orgId, side.id);
    },
    rowOf: ({ side }) => seedClosure(side.orgId, side.id),
    attackInsert: ({ victim, attacker }) => ({
      organisation_id: victim.orgId,
      closed_by: attacker.id,
      closed_on: "2026-12-11",
      deletion_due_on: "2027-12-11",
    }),
    patch: { deletion_due_on: "2030-01-01" },
  },
];
