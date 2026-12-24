/**
 * Isolation registry for slice 2.3: the lists a company keeps, a person's list, its tasks and what happened
 * to them. Every one is written only by the database's own functions, so the seeds write as the database
 * owner, with Checklists on.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient, type Client } from "../helpers/supabase";

type ChecklistTable =
  | "workers"
  | "checklist_templates"
  | "checklist_template_tasks"
  | "worker_checklists"
  | "worker_checklist_tasks"
  | "worker_checklist_events";

async function firstId(admin: Client, table: ChecklistTable, orgId: string): Promise<string> {
  const { data, error } = await admin
    .from(table)
    .select("id")
    .eq("organisation_id", orgId)
    .order("id")
    .limit(1);
  if (error) throw new Error(error.message);
  const id = data?.[0]?.id;
  if (!id) throw new Error(`fixture row not found in ${table}`);
  return id;
}

async function asOwner(sql: string, params: unknown[]): Promise<void> {
  const db = await pgClient();
  try {
    await db.query(sql, params);
  } finally {
    await db.end();
  }
}

const byOrg = {
  key: "id",
  tenantColumn: "organisation_id",
  tenantValue: (side: { orgId: string }) => side.orgId,
} as const;

export const tables: TableSpec[] = [
  {
    table: "checklist_templates",
    ...byOrg,
    seed: async ({ side }) => {
      await asOwner("update public.organisations set checklists_enabled = true where id = $1", [
        side.orgId,
      ]);
      await asOwner(
        "insert into public.checklist_templates (organisation_id, kind, name, created_by) values ($1, 'joiner', 'Joining', $2)",
        [side.orgId, side.id],
      );
    },
    rowOf: ({ admin, side }) => firstId(admin, "checklist_templates", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      kind: "joiner",
      name: "Planted",
      created_by: randomUUID(),
    }),
    patch: { name: "Changed" },
  },
  {
    table: "checklist_template_tasks",
    ...byOrg,
    seed: async ({ admin, side }) => {
      await asOwner(
        `insert into public.checklist_template_tasks (organisation_id, template_id, version, position, title, responsible, offset_days)
         values ($1, $2, 1, 1, 'Order a uniform', 'hr', 0)`,
        [side.orgId, await firstId(admin, "checklist_templates", side.orgId)],
      );
    },
    rowOf: ({ admin, side }) => firstId(admin, "checklist_template_tasks", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      template_id: randomUUID(),
      version: 9,
      position: 9,
      title: "Planted",
      responsible: "hr",
      offset_days: 0,
    }),
    patch: { title: "Changed" },
  },
  {
    table: "worker_checklists",
    ...byOrg,
    seed: async ({ admin, side }) => {
      await asOwner(
        `insert into public.worker_checklists (organisation_id, worker_id, kind, template_id, template_version, name, counts_from, chosen_date)
         values ($1, $2, 'joiner', $3, 1, 'Joining', current_date, true)`,
        [
          side.orgId,
          await firstId(admin, "workers", side.orgId),
          await firstId(admin, "checklist_templates", side.orgId),
        ],
      );
    },
    rowOf: ({ admin, side }) => firstId(admin, "worker_checklists", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      worker_id: randomUUID(),
      kind: "joiner",
      template_id: randomUUID(),
      template_version: 1,
      name: "Planted",
      counts_from: "2026-12-24",
    }),
    patch: { counts_from: "2020-01-01" },
  },
  {
    table: "worker_checklist_tasks",
    ...byOrg,
    seed: async ({ admin, side }) => {
      await asOwner(
        `insert into public.worker_checklist_tasks (organisation_id, checklist_id, worker_id, position, title, responsible, offset_days, not_before)
         select $1, l.id, l.worker_id, 1, 'Order a uniform', 'hr', 0, current_date from public.worker_checklists l where l.id = $2`,
        [side.orgId, await firstId(admin, "worker_checklists", side.orgId)],
      );
    },
    rowOf: ({ admin, side }) => firstId(admin, "worker_checklist_tasks", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      checklist_id: randomUUID(),
      worker_id: randomUUID(),
      position: 9,
      title: "Planted",
      responsible: "hr",
      offset_days: 0,
    }),
    patch: { title: "Changed" },
  },
  {
    table: "worker_checklist_events",
    ...byOrg,
    seed: async ({ admin, side }) => {
      await asOwner(
        `insert into public.worker_checklist_events (organisation_id, checklist_id, task_id, worker_id, kind, by_user_id)
         select $1, t.checklist_id, t.id, t.worker_id, 'ticked', $3 from public.worker_checklist_tasks t where t.id = $2`,
        [side.orgId, await firstId(admin, "worker_checklist_tasks", side.orgId), side.id],
      );
    },
    rowOf: ({ admin, side }) => firstId(admin, "worker_checklist_events", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      checklist_id: randomUUID(),
      worker_id: randomUUID(),
      kind: "started",
    }),
    patch: { note: "Changed" },
  },
];
