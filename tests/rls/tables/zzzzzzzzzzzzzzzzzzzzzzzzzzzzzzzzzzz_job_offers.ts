/**
 * Isolation registry for slice 2.2b: job offers, what they say, their links and answers. Written only by the
 * database's own functions, so the seeds write as the database owner.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient, type Client } from "../helpers/supabase";

async function firstId(
  admin: Client,
  table:
    | "letter_templates"
    | "letter_template_versions"
    | "job_offers"
    | "letter_links"
    | "job_offer_answers",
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

const SHA = "encode(extensions.digest('An offer.', 'sha256'), 'hex')";
const byOrg = {
  key: "id",
  tenantColumn: "organisation_id",
  tenantValue: (side: { orgId: string }) => side.orgId,
} as const;

export const tables: TableSpec[] = [
  {
    table: "job_offers",
    ...byOrg,
    seed: async ({ admin, side }) => {
      await asOwner(
        `with offer as (
           insert into public.job_offers (organisation_id, template_id, template_version_id, name, is_contract, contains_pay,
             first_name, last_name, email, sent_by, signer_name, signer_role, signer_email)
           values ($1, $2, $3, 'Offer', false, false, 'Ada', 'Eze', 'ada@example.test', $4, 'Ada', 'Owner', 'o@example.test')
           returning id)
         insert into public.job_offer_contents (offer_id, organisation_id, body, body_sha256, company_name, person_name)
         select offer.id, $1, 'An offer.', ${SHA}, 'Company', 'Ada Eze' from offer`,
        [
          side.orgId,
          await firstId(admin, "letter_templates", side.orgId),
          await firstId(admin, "letter_template_versions", side.orgId),
          side.id,
        ],
      );
    },
    rowOf: ({ admin, side }) => firstId(admin, "job_offers", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      template_id: randomUUID(),
      template_version_id: randomUUID(),
      name: "Planted",
      is_contract: false,
      contains_pay: false,
      first_name: "Planted",
      last_name: "Planted",
      email: "planted@example.test",
      sent_by: randomUUID(),
      signer_name: "Planted",
      signer_role: "Owner",
      signer_email: "planted@example.test",
    }),
    patch: { status: "accepted" },
  },
  {
    table: "job_offer_contents",
    ...byOrg,
    key: "offer_id",
    // Nobody's session reads what an offer says: managers open the PDF, which is logged.
    membersReadNothing: true,
    rowOf: ({ admin, side }) => firstId(admin, "job_offers", side.orgId),
    attackInsert: ({ victim }) => ({
      offer_id: randomUUID(),
      organisation_id: victim.orgId,
      body: "Planted",
      body_sha256: "a".repeat(64),
      company_name: "Planted",
      person_name: "Planted",
    }),
    patch: { body: "Changed" },
  },
  {
    table: "letter_links",
    ...byOrg,
    // Never the fingerprint of a link's secret.
    selectColumns: "id, organisation_id, offer_id, expires_at, delivery",
    seed: async ({ admin, side }) => {
      await asOwner(
        "insert into public.letter_links (organisation_id, offer_id, created_by, token_hash) values ($1, $2, $3, encode(extensions.gen_random_bytes(32), 'hex'))",
        [side.orgId, await firstId(admin, "job_offers", side.orgId), side.id],
      );
    },
    rowOf: ({ admin, side }) => firstId(admin, "letter_links", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      offer_id: randomUUID(),
      created_by: randomUUID(),
      token_hash: "a".repeat(64),
    }),
    patch: { expires_at: "2099-01-01T00:00:00Z" },
  },
  {
    table: "job_offer_answers",
    ...byOrg,
    seed: async ({ admin, side }) => {
      await asOwner(
        `insert into public.job_offer_answers (organisation_id, offer_id, answer, statement, reason, link_id, link_sent_at, email, body_sha256)
         select $1, $2, 'declined', 'I don''t accept this offer', 'No', k.id, k.created_at, 'ada@example.test', ${SHA}
         from public.letter_links k where k.offer_id = $2`,
        [side.orgId, await firstId(admin, "job_offers", side.orgId)],
      );
    },
    rowOf: ({ admin, side }) => firstId(admin, "job_offer_answers", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      offer_id: randomUUID(),
      answer: "declined",
      statement: "Planted",
      reason: "Planted",
      link_id: randomUUID(),
      link_sent_at: "2026-01-01T00:00:00Z",
      email: "planted@example.test",
      body_sha256: "a".repeat(64),
    }),
    patch: { reason: "Changed" },
  },
];
