/**
 * Isolation registry for slice 6.2: purchase requests. Written only by the database's own
 * functions, so the seeds write as the database owner.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient, type Client } from "../helpers/supabase";

type PurchaseTable =
  | "purchase_quotes"
  | "purchase_requests"
  | "purchase_request_versions"
  | "purchase_request_decisions";

async function firstId(admin: Client, table: PurchaseTable, orgId: string): Promise<string> {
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
    table: "purchase_quotes",
    ...byOrg,
    seed: async ({ side }) => {
      const id = randomUUID();
      await asOwner(
        `insert into public.purchase_quotes (id, organisation_id, file_ext, storage_path, uploaded_by)
         values ($1::uuid, $2::uuid, 'pdf', $2::text || '/' || $1::text || '.pdf', $3)`,
        [id, side.orgId, side.id],
      );
    },
    rowOf: ({ admin, side }) => firstId(admin, "purchase_quotes", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      file_ext: "pdf",
      storage_path: "x",
      uploaded_by: randomUUID(),
    }),
    patch: { file_ext: "png" },
  },
  {
    table: "purchase_requests",
    ...byOrg,
    seed: async ({ side }) =>
      asOwner(
        `insert into public.purchase_requests (organisation_id, requested_by) values ($1, $2)`,
        [side.orgId, side.id],
      ),
    rowOf: ({ admin, side }) => firstId(admin, "purchase_requests", side.orgId),
    attackInsert: ({ victim }) => ({ organisation_id: victim.orgId, requested_by: randomUUID() }),
    patch: { status: "approved" },
  },
  {
    table: "purchase_request_versions",
    ...byOrg,
    seed: async ({ admin, side }) =>
      asOwner(
        `insert into public.purchase_request_versions
           (organisation_id, request_id, version, title, reason, amount_kobo, needed_by, by_owner, created_by)
         values ($1, $2, 1, 'Boots', 'For the new guards', 100, current_date, true, $3)`,
        [side.orgId, await firstId(admin, "purchase_requests", side.orgId), side.id],
      ),
    rowOf: ({ admin, side }) => firstId(admin, "purchase_request_versions", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      request_id: randomUUID(),
      version: 9,
      title: "Planted",
      reason: "Planted",
      amount_kobo: 1,
      needed_by: "2026-01-01",
      by_owner: false,
      created_by: randomUUID(),
    }),
    patch: { title: "Changed" },
  },
  {
    table: "purchase_request_decisions",
    ...byOrg,
    seed: async ({ admin, side }) =>
      asOwner(
        `insert into public.purchase_request_decisions
           (organisation_id, request_id, version, step, decision, decided_by)
         values ($1, $2, 1, 'final', 'approved', $3)`,
        [side.orgId, await firstId(admin, "purchase_requests", side.orgId), side.id],
      ),
    rowOf: ({ admin, side }) => firstId(admin, "purchase_request_decisions", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      request_id: randomUUID(),
      version: 1,
      step: "final",
      decision: "approved",
      decided_by: randomUUID(),
    }),
    patch: { decision: "rejected" },
  },
];
