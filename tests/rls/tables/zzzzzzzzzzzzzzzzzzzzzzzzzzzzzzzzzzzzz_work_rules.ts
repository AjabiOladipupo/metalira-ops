/**
 * Isolation registry for slice 3.5: working time rules and break records. Written only by the
 * database's own functions, so the seeds write as the database owner. Loads after the timesheets
 * registry (each organisation has a timesheet line).
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient, type Client } from "../helpers/supabase";

async function firstId(
  admin: Client,
  table: "work_rules" | "break_records",
  orgId: string,
): Promise<string> {
  const { data, error } = await admin
    .from(table)
    .select("id")
    .eq("organisation_id", orgId)
    .limit(1)
    .single();
  if (error) throw new Error(error.message);
  return data.id;
}

async function seed(sql: string, orgId: string): Promise<void> {
  const db = await pgClient();
  try {
    const result = await db.query(sql, [orgId]);
    if (result.rowCount !== 1) throw new Error("work rules fixture: nothing to seed from");
  } finally {
    await db.end();
  }
}

export const tables: TableSpec[] = [
  {
    table: "work_rules",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) =>
      seed(
        `insert into public.work_rules (organisation_id, effective_from, created_by)
         values ($1, '2027-01-04', gen_random_uuid())`,
        side.orgId,
      ),
    rowOf: async ({ admin, side }) => firstId(admin, "work_rules", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      effective_from: "2027-01-05",
    }),
    patch: { break_minutes: 30 },
  },
  {
    table: "break_records",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) =>
      seed(
        `insert into public.break_records (organisation_id, worker_id, kind, line_id, happened_at,
           took, minutes, reason, actor_id)
         select l.organisation_id, l.worker_id, 'manager', l.id, now(), false, 0, 'Isolation test',
           gen_random_uuid()
         from public.timesheet_lines l where l.organisation_id = $1 limit 1`,
        side.orgId,
      ),
    rowOf: async ({ admin, side }) => firstId(admin, "break_records", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      worker_id: randomUUID(),
      kind: "manager",
      line_id: randomUUID(),
      happened_at: "2027-01-04T06:00:00Z",
      took: false,
      minutes: 0,
      reason: "Attack",
      actor_id: randomUUID(),
    }),
    patch: { reason: "Changed" },
  },
];
