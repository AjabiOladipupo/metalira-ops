/**
 * Isolation registry for slice 3.2: expense claims. Written only by the database's own functions, so
 * the seeds write as the database owner.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient, type Client } from "../helpers/supabase";

type ExpenseTable =
  | "workers"
  | "expense_settings"
  | "expense_receipts"
  | "expense_claims"
  | "expense_claim_decisions";

async function firstId(admin: Client, table: ExpenseTable, orgId: string): Promise<string> {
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
    table: "expense_settings",
    ...byOrg,
    seed: async ({ side }) =>
      asOwner(
        `insert into public.expense_settings (organisation_id, seq, enabled, finance_limit_kobo, set_by)
         values ($1, 1, true, 5000000, $2)`,
        [side.orgId, side.id],
      ),
    rowOf: ({ admin, side }) => firstId(admin, "expense_settings", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      seq: 99,
      enabled: true,
      finance_limit_kobo: 1,
      set_by: randomUUID(),
    }),
    patch: { enabled: false },
  },
  {
    table: "expense_receipts",
    ...byOrg,
    seed: async ({ admin, side }) => {
      const id = randomUUID();
      await asOwner(
        `insert into public.expense_receipts
           (id, organisation_id, worker_id, storage_path, mime_type, size_bytes, sha256, uploaded_by)
         values ($1::uuid, $2::uuid, $3, $2::text || '/' || $1::text || '.jpg', 'image/jpeg', 10,
           encode(extensions.digest($1::text, 'sha256'), 'hex'), $4)`,
        [id, side.orgId, await firstId(admin, "workers", side.orgId), side.id],
      );
    },
    rowOf: ({ admin, side }) => firstId(admin, "expense_receipts", side.orgId),
    attackInsert: ({ victim }) => ({
      id: randomUUID(),
      organisation_id: victim.orgId,
      worker_id: randomUUID(),
      storage_path: "x",
      mime_type: "image/jpeg",
      size_bytes: 1,
      sha256: "a".repeat(64),
      uploaded_by: randomUUID(),
    }),
    patch: { size_bytes: 2 },
  },
  {
    table: "expense_claims",
    ...byOrg,
    seed: async ({ admin, side }) =>
      asOwner(
        `insert into public.expense_claims
           (organisation_id, worker_id, category, amount_kobo, spent_on, note, receipt_id,
            needs_finance, submitted_by)
         select r.organisation_id, r.worker_id, 'meals', 100, current_date, 'Lunch', r.id, false, $2
         from public.expense_receipts r where r.id = $1`,
        [await firstId(admin, "expense_receipts", side.orgId), side.id],
      ),
    rowOf: ({ admin, side }) => firstId(admin, "expense_claims", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      worker_id: randomUUID(),
      category: "meals",
      amount_kobo: 1,
      spent_on: "2026-01-01",
      note: "Planted",
      receipt_id: randomUUID(),
      needs_finance: false,
      submitted_by: randomUUID(),
    }),
    patch: { note: "Changed" },
  },
  {
    table: "expense_claim_decisions",
    ...byOrg,
    seed: async ({ admin, side }) =>
      asOwner(
        `insert into public.expense_claim_decisions
           (organisation_id, claim_id, worker_id, seq, step, decision, reason, decided_by)
         select c.organisation_id, c.id, c.worker_id, 1, 'manager', 'rejected', 'No receipt date', $2
         from public.expense_claims c where c.id = $1`,
        [await firstId(admin, "expense_claims", side.orgId), side.id],
      ),
    rowOf: ({ admin, side }) => firstId(admin, "expense_claim_decisions", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      claim_id: randomUUID(),
      worker_id: randomUUID(),
      seq: 9,
      step: "manager",
      decision: "approved",
      decided_by: randomUUID(),
    }),
    patch: { reason: "Changed" },
  },
];
