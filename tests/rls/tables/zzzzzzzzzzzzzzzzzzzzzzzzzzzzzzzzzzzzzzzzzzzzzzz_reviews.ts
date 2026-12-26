/**
 * Isolation registry for slice 5.1b: review rounds. Written only by the database's own functions, so the
 * seeds write as the database owner, with Review rounds on.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient, type Client } from "../helpers/supabase";

type Table =
  "workers" | "review_forms" | "review_rounds" | "reviews" | "review_words" | "review_notes";

async function firstId(admin: Client, table: Table, orgId: string): Promise<string> {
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
    table: "review_forms",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) => {
      await asOwner("update public.organisations set reviews_enabled = true where id = $1", [
        side.orgId,
      ]);
      await asOwner(
        `insert into public.review_forms (organisation_id, name, questions, created_by)
         values ($1, 'Form', '[{"id":"q1","text":"How?","scored":false}]', $2)`,
        [side.orgId, side.id],
      );
    },
    rowOf: ({ admin, side }) => firstId(admin, "review_forms", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      name: "Planted",
      questions: [],
      created_by: randomUUID(),
    }),
    patch: { name: "Changed" },
  },
  {
    table: "review_rounds",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) =>
      asOwner(
        `insert into public.review_rounds
           (organisation_id, form_id, name, questions, self_due_on, due_on, created_by)
         select organisation_id, id, 'Round', questions, current_date + 7, current_date + 14, $2
         from public.review_forms where organisation_id = $1 limit 1`,
        [side.orgId, side.id],
      ),
    rowOf: ({ admin, side }) => firstId(admin, "review_rounds", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      form_id: randomUUID(),
      name: "Planted",
      questions: [],
      self_due_on: "2030-01-01",
      due_on: "2030-01-02",
      created_by: randomUUID(),
    }),
    patch: { name: "Changed" },
  },
  {
    table: "reviews",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ admin, side }) =>
      asOwner(
        `insert into public.reviews (organisation_id, round_id, worker_id, created_by)
         select organisation_id, id, $2, $3 from public.review_rounds where organisation_id = $1 limit 1`,
        [side.orgId, await firstId(admin, "workers", side.orgId), side.id],
      ),
    rowOf: ({ admin, side }) => firstId(admin, "reviews", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      round_id: randomUUID(),
      worker_id: randomUUID(),
      created_by: randomUUID(),
    }),
    patch: { status: "cancelled" },
  },
  {
    table: "review_words",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) =>
      asOwner(
        `insert into public.review_words (organisation_id, review_id, worker_id, kind, saved_by)
         select organisation_id, id, worker_id, 'manager', $2
         from public.reviews where organisation_id = $1 limit 1`,
        [side.orgId, side.id],
      ),
    rowOf: ({ admin, side }) => firstId(admin, "review_words", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      review_id: randomUUID(),
      worker_id: randomUUID(),
      kind: "manager",
      saved_by: randomUUID(),
    }),
    patch: { summary: "Changed" },
  },
  {
    table: "review_notes",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) => {
      // A note goes on a signed review, so a second one is signed by hand for it.
      await asOwner(
        `with done as (
           update public.reviews set status = 'cancelled', cancelled_at = now(), cancelled_by = $2
           where organisation_id = $1 returning id, organisation_id, worker_id
         )
         insert into public.review_notes (organisation_id, review_id, worker_id, kind, reason, written_by)
         select organisation_id, id, worker_id, 'cancelled', 'Duplicate', $2 from done`,
        [side.orgId, side.id],
      );
    },
    rowOf: ({ admin, side }) => firstId(admin, "review_notes", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      review_id: randomUUID(),
      worker_id: randomUUID(),
      kind: "correction",
      reason: "x",
      written_by: randomUUID(),
    }),
    patch: { reason: "Changed" },
  },
];
