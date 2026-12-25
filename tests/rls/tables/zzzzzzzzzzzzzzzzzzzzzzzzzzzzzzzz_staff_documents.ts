/**
 * Isolation registry for slice 2.1: document types, staff documents, their files and the requests for
 * them. Every one is written only by the database's own functions, so the seeds write as the database
 * owner, with Documents on.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient, type Client } from "../helpers/supabase";

type DocTable =
  | "workers"
  | "inbox_items"
  | "document_types"
  | "worker_document_files"
  | "worker_documents"
  | "worker_document_requests"
  | "document_expiry_reminders";

async function firstId(admin: Client, table: DocTable, orgId: string): Promise<string> {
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
    table: "document_types",
    ...byOrg,
    seed: async ({ side }) => {
      await asOwner("update public.organisations set documents_enabled = true where id = $1", [
        side.orgId,
      ]);
      await asOwner(
        "insert into public.document_types (organisation_id, name, created_by) values ($1, 'ID copy', $2)",
        [side.orgId, side.id],
      );
    },
    rowOf: ({ admin, side }) => firstId(admin, "document_types", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      name: "Planted",
      created_by: randomUUID(),
    }),
    patch: { restricted: false },
  },
  {
    table: "worker_document_files",
    ...byOrg,
    seed: async ({ admin, side }) => {
      const id = randomUUID();
      // A file is recorded only with the paper it is.
      await asOwner(
        `with file as (
           insert into public.worker_document_files
             (id, organisation_id, file_ext, mime_type, storage_path, size_bytes, sha256, uploaded_by)
           values ($1, $2, 'pdf', 'application/pdf', $3, 1024, $4, $5) returning id)
         insert into public.worker_documents
           (organisation_id, worker_id, document_type_id, file_id, source, status, created_by)
         select $2, $6, $7, file.id, 'manager', 'active', $5 from file`,
        [
          id,
          side.orgId,
          `${side.orgId}/${id}.pdf`,
          "a".repeat(64),
          side.id,
          await firstId(admin, "workers", side.orgId),
          await firstId(admin, "document_types", side.orgId),
        ],
      );
    },
    rowOf: ({ admin, side }) => firstId(admin, "worker_document_files", side.orgId),
    attackInsert: ({ victim }) => {
      const id = randomUUID();
      return {
        id,
        organisation_id: victim.orgId,
        file_ext: "pdf",
        mime_type: "application/pdf",
        storage_path: `${victim.orgId}/${id}.pdf`,
        size_bytes: 10,
        sha256: "b".repeat(64),
        uploaded_by: randomUUID(),
      };
    },
    patch: { size_bytes: 1 },
  },
  {
    table: "worker_documents",
    ...byOrg,
    rowOf: ({ admin, side }) => firstId(admin, "worker_documents", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      worker_id: randomUUID(),
      document_type_id: randomUUID(),
      file_id: randomUUID(),
      source: "manager",
      status: "active",
      created_by: randomUUID(),
    }),
    patch: { expires_on: "2099-12-31" },
  },
  {
    table: "worker_document_requests",
    ...byOrg,
    seed: async ({ admin, side }) => {
      const worker = await firstId(admin, "workers", side.orgId);
      await asOwner(
        `with item as (
           insert into public.inbox_items (organisation_id, worker_id, kind, title, body)
           values ($1, $2, 'document_request', 'Your company asks for a document', 'Please upload it.')
           returning id)
         insert into public.worker_document_requests
           (organisation_id, worker_id, document_type_id, inbox_item_id, requested_by)
         select $1, $2, $3, item.id, $4 from item`,
        [side.orgId, worker, await firstId(admin, "document_types", side.orgId), side.id],
      );
    },
    rowOf: ({ admin, side }) => firstId(admin, "worker_document_requests", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      worker_id: randomUUID(),
      document_type_id: randomUUID(),
      inbox_item_id: randomUUID(),
      requested_by: randomUUID(),
    }),
    patch: { created_at: "2000-01-01T00:00:00Z" },
  },
  // Slice 4.5: written only by the daily reminder's function.
  {
    table: "document_expiry_reminders",
    ...byOrg,
    seed: async ({ admin, side }) => {
      const document = await firstId(admin, "worker_documents", side.orgId);
      await asOwner(
        `with item as (
           insert into public.inbox_items (organisation_id, worker_id, kind, title, body)
           select $1, d.worker_id, 'document_expiring', 'A document of yours expires soon',
             'Open My documents.'
           from public.worker_documents d where d.id = $2
           returning id)
         insert into public.document_expiry_reminders (organisation_id, document_id, inbox_item_id)
         select $1, $2, item.id from item`,
        [side.orgId, document],
      );
    },
    rowOf: ({ admin, side }) => firstId(admin, "document_expiry_reminders", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      document_id: randomUUID(),
      inbox_item_id: randomUUID(),
    }),
    patch: { created_at: "2000-01-01T00:00:00Z" },
  },
];
