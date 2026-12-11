/**
 * Isolation registry for slice 8.3 (project KPIs, KPI readings, risks and issues, and their
 * updates). Rows are written as the database owner: the tables are written only through the KPI
 * and risk functions, and members hold no write grants, so every attack is refused (readings,
 * risks and updates are insert-only, and a KPI is never deleted, MLKP1, whoever writes).
 *
 * Named to sort after the projects registry.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient } from "../helpers/supabase";

interface Seeded {
  project: string;
  kpi: string;
  reading: string;
  risk: string;
  update: string;
}

const seeded = new Map<string, Promise<Seeded>>();

function seedLog(orgId: string, actor: string): Promise<Seeded> {
  const existing = seeded.get(orgId);
  if (existing) return existing;
  const made = (async () => {
    const db = await pgClient();
    try {
      const project = await db.query<{ id: string }>(
        `insert into public.projects (organisation_id, name, project_type, client_id, status)
         values ($1, 'Isolation KPI project', 'internal', null, 'planning') returning id::text`,
        [orgId],
      );
      const projectId = project.rows[0]!.id;
      const kpi = await db.query<{ id: string }>(
        `insert into public.project_kpis
           (organisation_id, project_id, name, unit, direction, target_milli, created_by)
         values ($1, $2, 'Isolation KPI', '%', 'higher', 95000, $3) returning id::text`,
        [orgId, projectId, actor],
      );
      const reading = await db.query<{ id: string }>(
        `insert into public.project_kpi_measurements
           (organisation_id, project_id, kpi_id, measured_on, value_milli, direction,
            target_milli, status, recorded_by)
         values ($1, $2, $3, date '2026-12-01', 97000, 'higher', 95000, 'green', $4)
         returning id::text`,
        [orgId, projectId, kpi.rows[0]!.id, actor],
      );
      const risk = await db.query<{ id: string }>(
        `insert into public.project_risks (organisation_id, project_id, kind, title, created_by)
         values ($1, $2, 'issue', 'Isolation issue', $3) returning id::text`,
        [orgId, projectId, actor],
      );
      const update = await db.query<{ id: string }>(
        `insert into public.project_risk_updates
           (organisation_id, project_id, risk_id, kind, seq, status, severity, created_by)
         values ($1, $2, $3, 'issue', 1, 'open', 'high', $4) returning id::text`,
        [orgId, projectId, risk.rows[0]!.id, actor],
      );
      return {
        project: projectId,
        kpi: kpi.rows[0]!.id,
        reading: reading.rows[0]!.id,
        risk: risk.rows[0]!.id,
        update: update.rows[0]!.id,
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
    table: "project_kpis",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) => {
      await seedLog(side.orgId, side.id);
    },
    rowOf: async ({ side }) => (await seedLog(side.orgId, side.id)).kpi,
    attackInsert: ({ victim, attacker }) => ({
      organisation_id: victim.orgId,
      project_id: randomUUID(),
      name: "Attack",
      unit: "%",
      direction: "higher",
      target_milli: 1,
      created_by: attacker.id,
    }),
    patch: { name: "Patched" },
  },
  {
    table: "project_kpi_measurements",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) => {
      await seedLog(side.orgId, side.id);
    },
    rowOf: async ({ side }) => (await seedLog(side.orgId, side.id)).reading,
    attackInsert: ({ victim, attacker }) => ({
      organisation_id: victim.orgId,
      project_id: randomUUID(),
      kpi_id: randomUUID(),
      measured_on: "2026-12-01",
      value_milli: 1,
      direction: "higher",
      target_milli: 1,
      status: "green",
      recorded_by: attacker.id,
    }),
    patch: { note: "Patched" },
  },
  {
    table: "project_risks",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) => {
      await seedLog(side.orgId, side.id);
    },
    rowOf: async ({ side }) => (await seedLog(side.orgId, side.id)).risk,
    attackInsert: ({ victim, attacker }) => ({
      organisation_id: victim.orgId,
      project_id: randomUUID(),
      kind: "issue",
      title: "Attack",
      created_by: attacker.id,
    }),
    patch: { title: "Patched" },
  },
  {
    table: "project_risk_updates",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) => {
      await seedLog(side.orgId, side.id);
    },
    rowOf: async ({ side }) => (await seedLog(side.orgId, side.id)).update,
    attackInsert: ({ victim, attacker }) => ({
      organisation_id: victim.orgId,
      project_id: randomUUID(),
      risk_id: randomUUID(),
      kind: "issue",
      seq: 1,
      status: "open",
      severity: "high",
      created_by: attacker.id,
    }),
    patch: { reason: "Patched" },
  },
];
