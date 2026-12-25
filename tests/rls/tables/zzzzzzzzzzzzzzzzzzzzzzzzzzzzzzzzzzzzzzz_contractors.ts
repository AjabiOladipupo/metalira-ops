/**
 * Isolation registry for slice 3.10: contractor payments. Written only by the database's own
 * functions, so the seeds write as the database owner.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient, type Client } from "../helpers/supabase";

type ContractorTable =
  | "contractors"
  | "contractor_bank_changes"
  | "contractor_batches"
  | "contractor_payments"
  | "contractor_payment_bounces";

async function firstId(admin: Client, table: ContractorTable, orgId: string): Promise<string> {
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
    table: "contractors",
    ...byOrg,
    seed: async ({ side }) =>
      asOwner(
        `insert into public.contractors (organisation_id, name, kind)
         values ($1, 'Contractor ' || gen_random_uuid(), 'company')`,
        [side.orgId],
      ),
    rowOf: ({ admin, side }) => firstId(admin, "contractors", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      name: "Planted",
      kind: "company",
    }),
    patch: { name: "Changed" },
  },
  {
    table: "contractor_bank_changes",
    ...byOrg,
    seed: async ({ admin, side }) =>
      asOwner(
        `insert into public.contractor_bank_changes (organisation_id, contractor_id, bank_code,
           bank_name, account_name, account_number_enc, account_number_last4, requested_by)
         values ($1, $2, '044', 'Access Bank', 'Name', '\\x01', '1234', gen_random_uuid())`,
        [side.orgId, await firstId(admin, "contractors", side.orgId)],
      ),
    rowOf: ({ admin, side }) => firstId(admin, "contractor_bank_changes", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      contractor_id: randomUUID(),
      account_name: "Planted",
    }),
    patch: { account_name: "Changed" },
  },
  {
    table: "contractor_batches",
    ...byOrg,
    seed: async ({ side }) =>
      asOwner(
        `insert into public.contractor_batches (id, organisation_id, bank_format, file_path,
           file_sha256, payment_count, total_net_kobo, made_by)
         values (gen_random_uuid(), $1, 'generic-csv', 'x', repeat('a', 64), 1, 1,
           gen_random_uuid())`,
        [side.orgId],
      ),
    rowOf: ({ admin, side }) => firstId(admin, "contractor_batches", side.orgId),
    attackInsert: ({ victim }) => ({ organisation_id: victim.orgId, id: randomUUID() }),
    patch: { status: "paid" },
  },
  {
    table: "contractor_payments",
    ...byOrg,
    seed: async ({ admin, side }) =>
      asOwner(
        `insert into public.contractor_payments (organisation_id, contractor_id, description,
           service, pay_on, gross_kobo, wht_rate_bps, wht_kobo, net_kobo, payee_name, authority,
           created_by)
         values ($1, $2, 'Work', 'other', '2026-01-01', 100, 200, 2, 98, 'Name',
           'Nigeria Revenue Service', gen_random_uuid())`,
        [side.orgId, await firstId(admin, "contractors", side.orgId)],
      ),
    rowOf: ({ admin, side }) => firstId(admin, "contractor_payments", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      contractor_id: randomUUID(),
      description: "Planted",
    }),
    patch: { description: "Changed" },
  },
  {
    table: "contractor_payment_bounces",
    ...byOrg,
    seed: async ({ admin, side }) =>
      asOwner(
        `insert into public.contractor_payment_bounces (organisation_id, payment_id, reason,
           recorded_by)
         values ($1, $2, 'Account closed', gen_random_uuid())`,
        [side.orgId, await firstId(admin, "contractor_payments", side.orgId)],
      ),
    rowOf: ({ admin, side }) => firstId(admin, "contractor_payment_bounces", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      payment_id: randomUUID(),
      reason: "Planted",
    }),
    patch: { reason: "Changed" },
  },
];
