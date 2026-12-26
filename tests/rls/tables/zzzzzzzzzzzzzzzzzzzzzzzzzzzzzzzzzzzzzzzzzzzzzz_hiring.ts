/**
 * Isolation registry for slice 5.4a: hiring. Written only by the database's own functions, so the seeds
 * write as the database owner, with Hiring on.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient, type Client } from "../helpers/supabase";

async function firstId(
  admin: Client,
  table: "job_openings" | "job_applicants" | "job_applicant_notes",
  orgId: string,
): Promise<string> {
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

export const tables: TableSpec[] = [
  {
    table: "job_openings",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) => {
      await asOwner("update public.organisations set hiring_enabled = true where id = $1", [
        side.orgId,
      ]);
      await asOwner(
        "insert into public.job_openings (organisation_id, title, created_by) values ($1, 'Guard', $2)",
        [side.orgId, side.id],
      );
    },
    rowOf: ({ admin, side }) => firstId(admin, "job_openings", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      title: "Planted",
      created_by: randomUUID(),
    }),
    patch: { status: "closed" },
  },
  {
    table: "job_applicants",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ admin, side }) =>
      asOwner(
        `insert into public.job_applicants (organisation_id, opening_id, first_name, last_name, email, created_by)
         values ($1, $2, 'Ada', 'Applicant', 'ada.applicant@example.test', $3)`,
        [side.orgId, await firstId(admin, "job_openings", side.orgId), side.id],
      ),
    rowOf: ({ admin, side }) => firstId(admin, "job_applicants", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      opening_id: randomUUID(),
      first_name: "Planted",
      last_name: "Person",
      email: "planted@example.test",
    }),
    patch: { stage: "hired" },
  },
  {
    table: "job_applicant_notes",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ admin, side }) =>
      asOwner(
        `insert into public.job_applicant_notes (organisation_id, applicant_id, body, created_by)
         values ($1, $2, 'A note', $3)`,
        [side.orgId, await firstId(admin, "job_applicants", side.orgId), side.id],
      ),
    rowOf: ({ admin, side }) => firstId(admin, "job_applicant_notes", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      applicant_id: randomUUID(),
      body: "Planted",
      created_by: randomUUID(),
    }),
    patch: { body: "Changed" },
  },
];
