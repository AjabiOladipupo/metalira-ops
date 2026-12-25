/**
 * Isolation registry for slice 3.7: pay grades. Written only by the database's own functions, so
 * the seeds write as the database owner.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient, type Client } from "../helpers/supabase";

type GradeTable =
  "pay_grades" | "pay_grade_steps" | "pay_grade_changes" | "pay_grade_assignments" | "pay_rates";

async function firstId(admin: Client, table: GradeTable, orgId: string): Promise<string> {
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
    table: "pay_grades",
    ...byOrg,
    seed: async ({ side }) =>
      asOwner(`insert into public.pay_grades (organisation_id, name) values ($1, 'Grade 4')`, [
        side.orgId,
      ]),
    rowOf: ({ admin, side }) => firstId(admin, "pay_grades", side.orgId),
    attackInsert: ({ victim }) => ({ organisation_id: victim.orgId, name: "Grade 9" }),
    patch: { name: "Changed" },
  },
  {
    table: "pay_grade_steps",
    ...byOrg,
    seed: async ({ admin, side }) =>
      asOwner(
        `insert into public.pay_grade_steps (organisation_id, grade_id, step, effective_from,
           basic_kobo, housing_kobo, transport_kobo, other_allowances_kobo)
         values ($1, $2, 1, '2026-01-01', 100, 0, 0, 0)`,
        [side.orgId, await firstId(admin, "pay_grades", side.orgId)],
      ),
    rowOf: ({ admin, side }) => firstId(admin, "pay_grade_steps", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      grade_id: randomUUID(),
      step: 1,
      effective_from: "2026-01-01",
      basic_kobo: 1,
      housing_kobo: 0,
      transport_kobo: 0,
      other_allowances_kobo: 0,
    }),
    patch: { basic_kobo: 2 },
  },
  {
    table: "pay_grade_changes",
    ...byOrg,
    seed: async ({ admin, side }) =>
      asOwner(
        `insert into public.pay_grade_changes (organisation_id, grade_id, step, effective_from,
           basic_kobo, housing_kobo, transport_kobo, other_allowances_kobo, proposed_by)
         values ($1, $2, 1, '2030-01-01', 200, 0, 0, 0, gen_random_uuid())`,
        [side.orgId, await firstId(admin, "pay_grades", side.orgId)],
      ),
    rowOf: ({ admin, side }) => firstId(admin, "pay_grade_changes", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      grade_id: randomUUID(),
      step: 1,
      effective_from: "2030-01-01",
      basic_kobo: 1,
      housing_kobo: 0,
      transport_kobo: 0,
      other_allowances_kobo: 0,
      proposed_by: randomUUID(),
    }),
    patch: { status: "approved" },
  },
  {
    table: "pay_grade_assignments",
    ...byOrg,
    seed: async ({ admin, side }) =>
      asOwner(
        `insert into public.pay_grade_assignments (organisation_id, worker_id, grade_id, step,
           step_version_id, pay_rate_id, effective_from)
         select r.organisation_id, r.worker_id, s.grade_id, s.step, s.id, r.id, r.effective_from
         from public.pay_rates r, public.pay_grade_steps s where r.id = $1 and s.id = $2`,
        [
          await firstId(admin, "pay_rates", side.orgId),
          await firstId(admin, "pay_grade_steps", side.orgId),
        ],
      ),
    rowOf: ({ admin, side }) => firstId(admin, "pay_grade_assignments", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      worker_id: randomUUID(),
      grade_id: randomUUID(),
      step: 1,
      step_version_id: randomUUID(),
      pay_rate_id: randomUUID(),
      effective_from: "2026-01-01",
    }),
    patch: { step: 2 },
  },
];
