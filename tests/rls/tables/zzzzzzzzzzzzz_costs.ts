/**
 * Isolation registry for slice 7.1 (costs). Rows are written as the database owner: the tables are
 * written only through definer functions (log_cost_entry and the rest), and members hold no write
 * grants, so every attack is refused. The guards refuse updates and deletes of entries and files
 * even for the table owner.
 *
 * Named to sort after the small-business registry.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient } from "../helpers/supabase";

const categories = new Map<string, string>();
const files = new Map<string, string>();
const entries = new Map<string, string>();
const uploads = new Map<string, string>();

async function asOwner<T extends Record<string, unknown>>(
  sql: string,
  params: unknown[],
): Promise<T[]> {
  const db = await pgClient();
  try {
    return (await db.query<T>(sql, params)).rows;
  } finally {
    await db.end();
  }
}

async function seedCategory(orgId: string, actor: string): Promise<string> {
  const existing = categories.get(orgId);
  if (existing) return existing;
  const rows = await asOwner<{ id: string }>(
    `insert into public.cost_categories (organisation_id, name, kind, created_by)
     values ($1, 'Isolation supplies', 'overhead', $2) returning id::text`,
    [orgId, actor],
  );
  categories.set(orgId, rows[0]!.id);
  return rows[0]!.id;
}

async function seedFile(orgId: string, actor: string): Promise<string> {
  const existing = files.get(orgId);
  if (existing) return existing;
  const id = randomUUID();
  await asOwner(
    `insert into public.cost_evidence_files
       (id, organisation_id, file_name, file_ext, mime_type, storage_path, size_bytes, sha256,
        uploaded_by)
     values ($1, $2, 'receipt.pdf', 'pdf', 'application/pdf', $3, 1024, $4, $5)`,
    [id, orgId, `${orgId}/${id}.pdf`, "a".repeat(64), actor],
  );
  files.set(orgId, id);
  return id;
}

async function seedUpload(orgId: string, actor: string): Promise<string> {
  const existing = uploads.get(orgId);
  if (existing) return existing;
  const id = randomUUID();
  await asOwner(
    `insert into public.cost_evidence_uploads (id, organisation_id, uploaded_by, file_ext, storage_path)
     values ($1, $2, $3, 'pdf', $4)`,
    [id, orgId, actor, `${orgId}/${id}.pdf`],
  );
  uploads.set(orgId, id);
  return id;
}

async function seedEntry(orgId: string, actor: string): Promise<string> {
  const existing = entries.get(orgId);
  if (existing) return existing;
  const categoryId = await seedCategory(orgId, actor);
  const fileId = await seedFile(orgId, actor);
  const rows = await asOwner<{ id: string }>(
    `insert into public.cost_entries (organisation_id, category_id, amount_kobo, entry_date,
       schedule, start_month, tag_kind, description, evidence_file_id, created_by)
     values ($1, $2, 500000, date '2026-10-15', 'one_off', date '2026-10-01', 'overhead',
       'Isolation receipt', $3, $4)
     returning id::text`,
    [orgId, categoryId, fileId, actor],
  );
  entries.set(orgId, rows[0]!.id);
  return rows[0]!.id;
}

const byOrg = {
  key: "id",
  tenantColumn: "organisation_id",
  tenantValue: (side: { orgId: string }) => side.orgId,
} as const;

export const tables: TableSpec[] = [
  {
    table: "cost_categories",
    ...byOrg,
    seed: async ({ side }) => {
      await seedCategory(side.orgId, side.id);
    },
    rowOf: ({ side }) => seedCategory(side.orgId, side.id),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      name: "Attack category",
      kind: "overhead",
    }),
    patch: { status: "archived" },
  },
  {
    table: "cost_evidence_files",
    ...byOrg,
    seed: async ({ side }) => {
      await seedFile(side.orgId, side.id);
    },
    rowOf: ({ side }) => seedFile(side.orgId, side.id),
    attackInsert: ({ victim, attacker }) => {
      const id = randomUUID();
      return {
        id,
        organisation_id: victim.orgId,
        file_name: "attack.pdf",
        file_ext: "pdf",
        mime_type: "application/pdf",
        storage_path: `${victim.orgId}/${id}.pdf`,
        size_bytes: 10,
        sha256: "b".repeat(64),
        uploaded_by: attacker.id,
      };
    },
    patch: { file_name: "renamed.pdf" },
  },
  {
    table: "cost_evidence_uploads",
    ...byOrg,
    seed: async ({ side }) => {
      await seedUpload(side.orgId, side.id);
    },
    rowOf: ({ side }) => seedUpload(side.orgId, side.id),
    attackInsert: ({ victim, attacker }) => {
      const id = randomUUID();
      return {
        id,
        organisation_id: victim.orgId,
        uploaded_by: attacker.id,
        file_ext: "pdf",
        storage_path: `${victim.orgId}/${id}.pdf`,
      };
    },
    patch: { file_ext: "png" },
  },
  {
    table: "cost_entries",
    ...byOrg,
    seed: async ({ side }) => {
      await seedEntry(side.orgId, side.id);
    },
    rowOf: ({ side }) => seedEntry(side.orgId, side.id),
    attackInsert: ({ victim, attacker }) => ({
      organisation_id: victim.orgId,
      category_id: categories.get(victim.orgId),
      amount_kobo: 100,
      entry_date: "2026-10-01",
      schedule: "one_off",
      start_month: "2026-10-01",
      tag_kind: "overhead",
      description: "Attack cost",
      created_by: attacker.id,
    }),
    patch: { description: "Changed by an attacker" },
  },
];
