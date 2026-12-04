/**
 * Isolation registry for slice L2.16: certificate and licence types, the post roles that need
 * them, certificate files, workers' certificates and renewal reminders. Named so it loads after
 * people.ts and worker-consents-inbox.ts, whose workers and inbox items the seeds point at.
 * certificate_files and certificate_reminders are written only by the database's own functions,
 * so their seeds write as the database owner.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient, type Client } from "../helpers/supabase";

type CertTable =
  | "workers"
  | "inbox_items"
  | "certificate_types"
  | "certificate_role_requirements"
  | "certificate_files"
  | "worker_certificates"
  | "certificate_reminders";

async function firstId(admin: Client, table: CertTable, orgId: string): Promise<string> {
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
    table: "certificate_types",
    ...byOrg,
    seed: async ({ admin, side }) => {
      const { error } = await admin.from("certificate_types").insert({
        organisation_id: side.orgId,
        name: "Guard licence",
        sector: "security",
        needs_file: false,
      });
      if (error) throw new Error(error.message);
    },
    rowOf: ({ admin, side }) => firstId(admin, "certificate_types", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      name: "Planted type",
      sector: "other",
    }),
    patch: { warn_days: 99 },
  },
  {
    table: "certificate_role_requirements",
    ...byOrg,
    seed: async ({ admin, side }) => {
      const typeId = await firstId(admin, "certificate_types", side.orgId);
      const { error } = await admin.from("certificate_role_requirements").insert({
        organisation_id: side.orgId,
        certificate_type_id: typeId,
        role_label: "Guard",
      });
      if (error) throw new Error(error.message);
    },
    rowOf: ({ admin, side }) => firstId(admin, "certificate_role_requirements", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      certificate_type_id: randomUUID(),
      role_label: "Planted",
    }),
    patch: { role_label: "Changed" },
  },
  {
    table: "certificate_files",
    ...byOrg,
    seed: async ({ admin, side }) => {
      const workerId = await firstId(admin, "workers", side.orgId);
      const id = randomUUID();
      await asOwner(
        `insert into public.certificate_files
           (id, organisation_id, worker_id, file_name, file_ext, mime_type, storage_path,
            size_bytes, sha256, uploaded_by)
         values ($1, $2, $3, 'licence.pdf', 'pdf', 'application/pdf', $4, 1024, $5, $6)`,
        [id, side.orgId, workerId, `${side.orgId}/${workerId}/${id}.pdf`, "a".repeat(64), side.id],
      );
    },
    rowOf: ({ admin, side }) => firstId(admin, "certificate_files", side.orgId),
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
    table: "worker_certificates",
    ...byOrg,
    seed: async ({ admin, side }) => {
      const [workerId, typeId] = await Promise.all([
        firstId(admin, "workers", side.orgId),
        firstId(admin, "certificate_types", side.orgId),
      ]);
      const { error } = await admin.from("worker_certificates").insert({
        id: randomUUID(),
        organisation_id: side.orgId,
        worker_id: workerId,
        certificate_type_id: typeId,
        expires_on: "2099-01-31",
        source: "manager",
        created_by: side.id,
      });
      if (error) throw new Error(error.message);
    },
    rowOf: ({ admin, side }) => firstId(admin, "worker_certificates", side.orgId),
    attackInsert: ({ victim }) => ({
      id: randomUUID(),
      organisation_id: victim.orgId,
      worker_id: randomUUID(),
      certificate_type_id: randomUUID(),
      source: "manager",
      created_by: randomUUID(),
    }),
    patch: { expires_on: "2099-12-31" },
  },
  {
    table: "certificate_reminders",
    ...byOrg,
    seed: async ({ admin, side }) => {
      const certId = await firstId(admin, "worker_certificates", side.orgId);
      const { data: cert, error } = await admin
        .from("worker_certificates")
        .select("worker_id")
        .eq("id", certId)
        .single();
      if (error) throw new Error(error.message);
      const item = await admin
        .from("inbox_items")
        .insert({
          organisation_id: side.orgId,
          worker_id: cert.worker_id,
          kind: "certificate_renewal",
          title: "Renew your Guard licence",
          body: "Upload the renewed one in the app.",
          link_path: "/m/me/certificates",
        })
        .select("id")
        .single();
      if (item.error) throw new Error(item.error.message);
      await asOwner(
        `insert into public.certificate_reminders
           (organisation_id, certificate_id, worker_id, inbox_item_id, sent_by)
         values ($1, $2, $3, $4, $5)`,
        [side.orgId, certId, cert.worker_id, item.data.id, side.id],
      );
    },
    rowOf: ({ admin, side }) => firstId(admin, "certificate_reminders", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      certificate_id: randomUUID(),
      worker_id: randomUUID(),
      inbox_item_id: randomUUID(),
      sent_by: randomUUID(),
    }),
    patch: { created_at: "2000-01-01T00:00:00Z" },
  },
];
