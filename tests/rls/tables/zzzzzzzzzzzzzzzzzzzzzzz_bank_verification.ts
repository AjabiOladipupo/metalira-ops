/**
 * Isolation registry for slice 9.5 (company bank-details verification). Members hold no write
 * grant on any of these tables (the definers and the server's secret-key record write them), so
 * every attack is refused. Each side gets one verification with its upload, document and decision,
 * written as the database owner on the company's own bank account row (company_bank.ts may have
 * seeded a request already; otherwise one like it).
 *
 * Named to sort after the 9.4 registry.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient } from "../helpers/supabase";

interface Seeded {
  uploadId: string;
  verificationId: string;
  fileId: string;
  decisionId: string;
}

const seeded = new Map<string, Promise<Seeded>>();

async function seed(orgId: string, actor: string): Promise<Seeded> {
  const db = await pgClient();
  try {
    const { rows: accounts } = await db.query<{ id: string }>(
      "select id::text from public.organisation_bank_accounts where organisation_id = $1 limit 1",
      [orgId],
    );
    let account = accounts[0]?.id;
    if (!account) {
      account = randomUUID();
      await db.query(
        `insert into public.organisation_bank_accounts (id, organisation_id, requested_by,
           bank_name, account_name, bank_account_enc, bank_account_last4)
         values ($1, $2, $3, 'GTBank', 'Isolation Ltd', decode('00', 'hex'), '4410')`,
        [account, orgId, actor],
      );
    }
    const uploadId = randomUUID();
    await db.query(
      `insert into public.bank_verification_uploads (id, organisation_id, uploaded_by, file_ext, storage_path)
       values ($1, $2, $3, 'pdf', $4)`,
      [uploadId, orgId, actor, `${orgId}/${uploadId}.pdf`],
    );
    const verificationId = randomUUID();
    await db.query(
      `insert into public.bank_verifications (id, organisation_id, account_id, version, business_type,
         document_name, bank_name, account_name, account_last4, lookup_status,
         compared_account_name, document_match, submitted_by)
       values ($1, $2, $3, 1, 'registered', 'Isolation Ltd', 'GTBank', 'Isolation Ltd', '4410',
         'not_available', 'Isolation Ltd', 'match', $4)`,
      [verificationId, orgId, account, actor],
    );
    await db.query(
      `insert into public.bank_verification_files (id, organisation_id, verification_id, document_kind,
         file_name, file_ext, mime_type, storage_path, size_bytes, sha256, uploaded_by)
       values ($1, $2, $3, 'registration_certificate', 'cac.pdf', 'pdf',
         'application/pdf', $5, 100, repeat('a', 64), $4)`,
      [uploadId, orgId, verificationId, actor, `${orgId}/${uploadId}.pdf`],
    );
    const { rows: decision } = await db.query<{ id: string }>(
      `insert into public.bank_verification_decisions (organisation_id, verification_id, decision, decided_by, note)
       values ($1, $2, 'rejected', $3, 'Isolation test') returning id::text`,
      [orgId, verificationId, actor],
    );
    return { uploadId, verificationId, fileId: uploadId, decisionId: decision[0]!.id };
  } finally {
    await db.end();
  }
}

function seededFor(side: { orgId: string; id: string }): Promise<Seeded> {
  let s = seeded.get(side.orgId);
  if (!s) {
    s = seed(side.orgId, side.id);
    seeded.set(side.orgId, s);
  }
  return s;
}

const byOrg = {
  key: "id",
  tenantColumn: "organisation_id",
  tenantValue: (side: { orgId: string }) => side.orgId,
} as const;

export const tables: TableSpec[] = [
  {
    table: "bank_verification_uploads",
    ...byOrg,
    seed: async ({ side }) => {
      await seededFor(side);
    },
    rowOf: async ({ side }) => (await seededFor(side)).uploadId,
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
    table: "bank_verifications",
    ...byOrg,
    seed: async ({ side }) => {
      await seededFor(side);
    },
    rowOf: async ({ side }) => (await seededFor(side)).verificationId,
    attackInsert: ({ victim, attacker }) => ({
      organisation_id: victim.orgId,
      account_id: randomUUID(),
      version: 9,
      business_type: "registered",
      document_name: "Hijack Ltd",
      bank_name: "Hijack Bank",
      account_name: "Hijack",
      account_last4: "0000",
      lookup_status: "not_available",
      compared_account_name: "Hijack",
      document_match: "match",
      submitted_by: attacker.id,
    }),
    patch: { document_name: "Hijack Ltd" },
  },
  {
    table: "bank_verification_files",
    ...byOrg,
    seed: async ({ side }) => {
      await seededFor(side);
    },
    rowOf: async ({ side }) => (await seededFor(side)).fileId,
    attackInsert: ({ victim, attacker }) => {
      const id = randomUUID();
      return {
        id,
        organisation_id: victim.orgId,
        verification_id: randomUUID(),
        document_kind: "other",
        file_name: "x.pdf",
        file_ext: "pdf",
        mime_type: "application/pdf",
        storage_path: `${victim.orgId}/${id}.pdf`,
        size_bytes: 1,
        sha256: "b".repeat(64),
        uploaded_by: attacker.id,
      };
    },
    patch: { file_name: "hijack.pdf" },
  },
  {
    table: "bank_verification_decisions",
    ...byOrg,
    seed: async ({ side }) => {
      await seededFor(side);
    },
    rowOf: async ({ side }) => (await seededFor(side)).decisionId,
    attackInsert: ({ victim, attacker }) => ({
      organisation_id: victim.orgId,
      verification_id: randomUUID(),
      decision: "approved",
      decided_by: attacker.id,
    }),
    patch: { decision: "approved" },
  },
];
