/**
 * Isolation registry for slice 5.3b: pay reviews. Written only by the database's own functions, so
 * the seeds write as the database owner, with Pay reviews on.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient, type Client } from "../helpers/supabase";

type ReviewTable = "pay_reviews" | "pay_review_people" | "workers";

async function firstId(admin: Client, table: ReviewTable, orgId: string): Promise<string> {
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
    await db.query("update public.organisations set pay_reviews_enabled = true where id = $1", [
      params[0],
    ]);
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

const review = (organisation_id: string) => ({
  organisation_id,
  title: "Raise",
  effective_from: "2030-01-01",
  method: "percent",
  percent_bps: 500,
  people_count: 1,
  monthly_now_kobo: 100,
  monthly_new_kobo: 105,
  unpriced_count: 0,
  proposed_by: randomUUID(),
});

export const tables: TableSpec[] = [
  {
    table: "pay_reviews",
    ...byOrg,
    seed: async ({ side }) =>
      asOwner(
        `insert into public.pay_reviews (organisation_id, title, effective_from, method, percent_bps,
           people_count, monthly_now_kobo, monthly_new_kobo, unpriced_count, proposed_by)
         values ($1, 'Raise', '2030-01-01', 'percent', 500, 1, 100, 105, 0, gen_random_uuid())`,
        [side.orgId],
      ),
    rowOf: ({ admin, side }) => firstId(admin, "pay_reviews", side.orgId),
    attackInsert: ({ victim }) => review(victim.orgId),
    patch: { status: "approved" },
  },
  {
    table: "pay_review_people",
    ...byOrg,
    seed: async ({ admin, side }) =>
      asOwner(
        `insert into public.pay_review_people (organisation_id, review_id, worker_id, pay_type,
           pay_rate_id, now_rate, new_rate)
         values ($1, $2, $3, 'monthly', gen_random_uuid(), '{}', '{}')`,
        [
          side.orgId,
          await firstId(admin, "pay_reviews", side.orgId),
          await firstId(admin, "workers", side.orgId),
        ],
      ),
    rowOf: ({ admin, side }) => firstId(admin, "pay_review_people", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      review_id: randomUUID(),
      worker_id: randomUUID(),
      pay_type: "monthly",
      pay_rate_id: randomUUID(),
      now_rate: {},
      new_rate: {},
    }),
    patch: { written_rate_id: randomUUID() },
  },
];
