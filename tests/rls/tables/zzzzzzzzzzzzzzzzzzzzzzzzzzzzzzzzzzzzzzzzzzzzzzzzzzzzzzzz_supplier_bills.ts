/**
 * Isolation registry for slice 6.3a: supplier bills. Written only by the database's own functions,
 * so the seeds write as the database owner.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient, type Client } from "../helpers/supabase";

async function firstId(
  admin: Client,
  table:
    | "supplier_bills"
    | "supplier_bill_files"
    | "supplier_bill_batches"
    | "supplier_bill_payments"
    | "supplier_bill_bounces",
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

const byOrg = {
  key: "id",
  tenantColumn: "organisation_id",
  tenantValue: (side: { orgId: string }) => side.orgId,
} as const;

/** Slice 6.3b: one bill in a file, and its "not paid" record. */
const paid = async (orgId: string) =>
  asOwner(
    `with s as (
           insert into public.contractors (organisation_id, name, kind)
           values ($1, 'Payee ' || gen_random_uuid(), 'company') returning id
         ), a as (
           insert into public.contractor_bank_changes (organisation_id, contractor_id, bank_code,
             bank_name, account_name, account_number_enc, account_number_last4, requested_by)
           select $1, s.id, '044', 'Access Bank', 'Payee', ('\\x01' || repeat('ab', 38)::text)::bytea, '6789',
             gen_random_uuid() from s returning id
         ), b as (
           insert into public.supplier_bills (id, organisation_id, supplier_id, invoice_number,
             invoice_date, due_date, amount_kobo, category, tax_basis, wht_kobo, payee_name,
             payee_resident, authority, created_by, touched_by)
           select gen_random_uuid(), $1, s.id, 'INV-P', '2026-12-01', '2026-12-31', 100000,
             'utility', 'exempt', 0, 'Payee', true, 'Nigeria Revenue Service', gen_random_uuid(), '{}'
           from s returning id
         ), f as (
           insert into public.supplier_bill_batches (id, organisation_id, bank_format, file_path,
             file_sha256, payment_count, total_net_kobo, made_by)
           select gen_random_uuid(), $1, 'generic-csv', 'planted/' || gen_random_uuid(),
             repeat('a', 64), 1, 100000, gen_random_uuid() returning id
         ), p as (
           insert into public.supplier_bill_payments (organisation_id, batch_id, bill_id, net_kobo,
             wht_kobo, vat_kobo, cost_kobo, bank_change_id)
           select $1, f.id, b.id, 100000, 0, 0, 100000, a.id from f, b, a returning id
         )
         insert into public.supplier_bill_bounces (organisation_id, payment_id, reason, recorded_by)
         select $1, p.id, 'Seed', gen_random_uuid() from p`,
    [orgId],
  );

export const tables: TableSpec[] = [
  {
    table: "supplier_bill_files",
    ...byOrg,
    seed: async ({ side }) => {
      const id = randomUUID();
      await asOwner(
        `insert into public.supplier_bill_files (id, organisation_id, uploaded_by, file_ext, storage_path)
         values ($1::uuid, $2::uuid, gen_random_uuid(), 'pdf', $2::uuid::text || '/' || $1::uuid::text || '.pdf')`,
        [id, side.orgId],
      );
    },
    rowOf: ({ admin, side }) => firstId(admin, "supplier_bill_files", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      file_ext: "pdf",
      storage_path: "planted",
    }),
    patch: { file_ext: "png" },
  },
  {
    table: "supplier_bills",
    ...byOrg,
    seed: async ({ side }) =>
      asOwner(
        `with s as (
           insert into public.contractors (organisation_id, name, kind)
           values ($1, 'Supplier ' || gen_random_uuid(), 'company') returning id
         )
         insert into public.supplier_bills (id, organisation_id, supplier_id, invoice_number,
           invoice_date, due_date, amount_kobo, category, tax_basis, wht_kobo, payee_name, payee_resident,
           authority, created_by, touched_by)
         select gen_random_uuid(), $1, s.id, 'INV-1', '2026-12-01', '2026-12-31', 100000,
           'utility', 'exempt', 0, 'Supplier', true, 'Nigeria Revenue Service', gen_random_uuid(), '{}'
         from s`,
        [side.orgId],
      ),
    rowOf: ({ admin, side }) => firstId(admin, "supplier_bills", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      id: randomUUID(),
      supplier_id: randomUUID(),
      invoice_number: "Planted",
    }),
    patch: { invoice_number: "Changed" },
  },
  {
    table: "supplier_bill_batches",
    ...byOrg,
    seed: async ({ side }) => paid(side.orgId),
    rowOf: ({ admin, side }) => firstId(admin, "supplier_bill_batches", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      file_path: "planted",
      bank_format: "generic-csv",
    }),
    patch: { payment_count: 9 },
  },
  {
    table: "supplier_bill_payments",
    ...byOrg,
    seed: async ({ side }) => paid(side.orgId),
    rowOf: ({ admin, side }) => firstId(admin, "supplier_bill_payments", side.orgId),
    attackInsert: ({ victim }) => ({ organisation_id: victim.orgId, net_kobo: 1, wht_kobo: 0 }),
    patch: { net_kobo: 1 },
  },
  {
    table: "supplier_bill_bounces",
    ...byOrg,
    seed: async ({ side }) => paid(side.orgId),
    rowOf: ({ admin, side }) => firstId(admin, "supplier_bill_bounces", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      payment_id: randomUUID(),
      reason: "Planted",
    }),
    patch: { reason: "Changed" },
  },
];
