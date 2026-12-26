/**
 * Isolation registry for slice 6.3a: supplier bills. Written only by the database's own functions,
 * so the seeds write as the database owner.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient, type Client } from "../helpers/supabase";

async function firstId(
  admin: Client,
  table: "supplier_bills" | "supplier_bill_files",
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
];
