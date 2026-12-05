/**
 * Isolation registry for slice LW.1 (the employment lawyer's payroll answers): the company's
 * annual working days, set-off agreement scans, workers' signed set-off agreements and their
 * voids. Each side's owner writes through the SQL functions; the scan row is written as the
 * database owner, as the server's secret-key function does. Signed-in roles have no write grants
 * and every table is insert-only, so every attack is refused.
 */
import { randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { TableSpec } from "../helpers/registry";
import { addPayrollWorker } from "../helpers/payroll";
import { pgClient, type Client } from "../helpers/supabase";

async function firstId(admin: Client, table: string, orgId: string): Promise<string> {
  const { data, error } = await (admin as unknown as SupabaseClient)
    .from(table)
    .select("id")
    .eq("organisation_id", orgId)
    .order("id")
    .limit(1);
  if (error) throw new Error(`${table}: ${error.message}`);
  const id = (data as { id: string }[] | null)?.[0]?.id;
  if (!id) throw new Error(`fixture row not found in ${table}`);
  return id;
}

const base = (table: string) => ({
  table,
  key: "id",
  tenantColumn: "organisation_id",
  tenantValue: (side: { orgId: string }) => side.orgId,
  rowOf: ({ admin, side }: { admin: Client; side: { orgId: string } }) =>
    firstId(admin, table, side.orgId),
});

export const tables: TableSpec[] = [
  {
    ...base("payroll_annual_working_days"),
    seed: async ({ side }) => {
      const { error } = await side.client.rpc("set_annual_working_days", {
        p_organisation_id: side.orgId,
        p_days: 250,
        p_effective_from: "2099-01-01",
      });
      if (error) throw new Error(`payroll_annual_working_days: ${error.message}`);
    },
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      days: 200,
      effective_from: "2099-01-01",
      created_by: randomUUID(),
    }),
    patch: { days: 366 },
  },
  {
    ...base("set_off_agreement_files"),
    seed: async ({ admin, side }) => {
      const { workerId } = await addPayrollWorker(admin, side.orgId);
      const id = randomUUID();
      const db = await pgClient();
      try {
        await db.query(
          `insert into public.set_off_agreement_files
             (id, organisation_id, worker_id, file_name, file_ext, mime_type, storage_path,
              size_bytes, sha256, uploaded_by)
           values ($1, $2, $3, 'agreement.pdf', 'pdf', 'application/pdf', $4, 1024, $5, $6)`,
          [
            id,
            side.orgId,
            workerId,
            `${side.orgId}/${workerId}/${id}.pdf`,
            "a".repeat(64),
            side.id,
          ],
        );
      } finally {
        await db.end();
      }
    },
    attackInsert: ({ victim }) => {
      const id = randomUUID();
      const worker = randomUUID();
      return {
        id,
        organisation_id: victim.orgId,
        worker_id: worker,
        file_name: "planted.pdf",
        file_ext: "pdf",
        mime_type: "application/pdf",
        storage_path: `${victim.orgId}/${worker}/${id}.pdf`,
        size_bytes: 10,
        sha256: "b".repeat(64),
        uploaded_by: randomUUID(),
      };
    },
    patch: { file_name: "changed.pdf" },
  },
  {
    ...base("worker_set_off_agreements"),
    seed: async ({ admin, side }) => {
      const { workerId } = await addPayrollWorker(admin, side.orgId);
      const { error } = await side.client.rpc("add_set_off_agreement", {
        p_organisation_id: side.orgId,
        p_worker_id: workerId,
        p_kind: "property",
        p_signed_on: "2026-03-02",
        p_description: "Company laptop; its value off final pay if not returned",
        // LW.1 review (money H2): a property agreement carries its agreed value.
        p_amount_kobo: "25000000",
      });
      if (error) throw new Error(`worker_set_off_agreements: ${error.message}`);
    },
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      worker_id: randomUUID(),
      kind: "property",
      signed_on: "2026-03-02",
      description: "Planted",
      amount_kobo: 100,
      attested_by: randomUUID(),
    }),
    patch: { description: "Changed" },
  },
  {
    ...base("worker_set_off_agreement_voids"),
    seed: async ({ admin, side }) => {
      const agreementId = await firstId(admin, "worker_set_off_agreements", side.orgId);
      const { error } = await side.client.rpc("void_set_off_agreement", {
        p_organisation_id: side.orgId,
        p_agreement_id: agreementId,
        p_reason: "Recorded in error",
      });
      if (error) throw new Error(`worker_set_off_agreement_voids: ${error.message}`);
    },
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      agreement_id: randomUUID(),
      reason: "Planted",
      voided_by: randomUUID(),
    }),
    patch: { reason: "Changed" },
  },
];
