/**
 * Isolation registry for slice 8.1 (phases and tasks). Rows are written as the database owner:
 * every table is written only through definers (save_project_phase, save_project_task,
 * set_project_task_dependency, save_project_checklist_item, claim_project_task_reminders), and
 * members hold no write grants, so every attack is refused.
 *
 * Named to sort after the project members registry.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient } from "../helpers/supabase";

interface PlanRows {
  project: string;
  phase: string;
  task: string;
  otherTask: string;
  dependency: string;
  item: string;
  reminder: string;
}

const seeded = new Map<string, Promise<PlanRows>>();

function seedPlan(orgId: string): Promise<PlanRows> {
  const existing = seeded.get(orgId);
  if (existing) return existing;
  const made = (async () => {
    const db = await pgClient();
    try {
      const one = async (sql: string, params: unknown[]) =>
        (await db.query<{ id: string }>(sql, params)).rows[0]!.id;
      const project = await one(
        `insert into public.projects (organisation_id, name, project_type, client_id, status)
         values ($1, 'Isolation task plan', 'internal', null, 'active') returning id::text`,
        [orgId],
      );
      const phase = await one(
        `insert into public.project_phases (organisation_id, project_id, name, position)
         values ($1, $2, 'Survey', 1) returning id::text`,
        [orgId, project],
      );
      const task = await one(
        `insert into public.project_tasks (organisation_id, project_id, phase_id, title, due_date)
         values ($1, $2, $3, 'Walk the site', date '2026-12-01') returning id::text`,
        [orgId, project, phase],
      );
      const otherTask = await one(
        `insert into public.project_tasks (organisation_id, project_id, phase_id, title)
         values ($1, $2, $3, 'Agree the schedule') returning id::text`,
        [orgId, project, phase],
      );
      const dependency = await one(
        `insert into public.project_task_dependencies
           (organisation_id, project_id, task_id, depends_on_task_id)
         values ($1, $2, $3, $4) returning id::text`,
        [orgId, project, otherTask, task],
      );
      const item = await one(
        `insert into public.project_task_checklist_items
           (organisation_id, project_id, task_id, label, position)
         values ($1, $2, $3, 'Keys collected', 1) returning id::text`,
        [orgId, project, task],
      );
      const membership = await one(
        `select id::text from public.memberships where organisation_id = $1 limit 1`,
        [orgId],
      );
      const reminder = await one(
        `insert into public.project_task_reminders
           (organisation_id, task_id, reminded_on, assignee_membership_id)
         values ($1, $2, date '2026-12-02', $3) returning id::text`,
        [orgId, task, membership],
      );
      return { project, phase, task, otherTask, dependency, item, reminder };
    } finally {
      await db.end();
    }
  })();
  seeded.set(orgId, made);
  made.catch(() => seeded.delete(orgId));
  return made;
}

export const tables: TableSpec[] = [
  {
    table: "project_phases",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) => void (await seedPlan(side.orgId)),
    rowOf: async ({ side }) => (await seedPlan(side.orgId)).phase,
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      project_id: randomUUID(),
      name: "Attack phase",
      position: 99,
    }),
    patch: { name: "Patched phase" },
  },
  {
    table: "project_tasks",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) => void (await seedPlan(side.orgId)),
    rowOf: async ({ side }) => (await seedPlan(side.orgId)).task,
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      project_id: randomUUID(),
      title: "Attack task",
    }),
    patch: { title: "Patched task" },
  },
  {
    table: "project_task_dependencies",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) => void (await seedPlan(side.orgId)),
    rowOf: async ({ side }) => (await seedPlan(side.orgId)).dependency,
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      project_id: randomUUID(),
      task_id: randomUUID(),
      depends_on_task_id: randomUUID(),
    }),
    patch: { created_at: "2026-12-11T00:00:00Z" },
  },
  {
    table: "project_task_checklist_items",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) => void (await seedPlan(side.orgId)),
    rowOf: async ({ side }) => (await seedPlan(side.orgId)).item,
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      project_id: randomUUID(),
      task_id: randomUUID(),
      label: "Attack item",
      position: 9,
    }),
    patch: { label: "Patched item" },
  },
  {
    table: "project_task_reminders",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) => void (await seedPlan(side.orgId)),
    rowOf: async ({ side }) => (await seedPlan(side.orgId)).reminder,
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      task_id: randomUUID(),
      reminded_on: "2026-12-03",
      assignee_worker_id: randomUUID(),
    }),
    patch: { reminded_on: "2026-12-04" },
  },
];
