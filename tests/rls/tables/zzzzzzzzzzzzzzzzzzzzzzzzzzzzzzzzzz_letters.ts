/**
 * Isolation registry for slice 2.2a: letters, their wording, what they say, the answers and the sends to
 * a group. Every one is written only by the database's own functions, so the seeds write as the database
 * owner, with Letters on.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient, type Client } from "../helpers/supabase";

type LetterTable =
  | "workers"
  | "letter_templates"
  | "letter_template_versions"
  | "policy_sends"
  | "letters"
  | "letter_signatures";

async function firstId(admin: Client, table: LetterTable, orgId: string): Promise<string> {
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

const SHA = "encode(extensions.digest('Read this.', 'sha256'), 'hex')";

export const tables: TableSpec[] = [
  {
    table: "letter_templates",
    ...byOrg,
    seed: async ({ side }) => {
      await asOwner("update public.organisations set letters_enabled = true where id = $1", [
        side.orgId,
      ]);
      await asOwner(
        `insert into public.letter_templates (organisation_id, name, kind, private, created_by)
         values ($1, 'Leave policy', 'confirm', true, $2)`,
        [side.orgId, side.id],
      );
    },
    rowOf: ({ admin, side }) => firstId(admin, "letter_templates", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      name: "Planted",
      kind: "confirm",
      created_by: randomUUID(),
    }),
    patch: { private: false },
  },
  {
    table: "letter_template_versions",
    ...byOrg,
    seed: async ({ admin, side }) => {
      await asOwner(
        `insert into public.letter_template_versions
           (organisation_id, template_id, version, body, blanks, contains_pay, created_by)
         values ($1, $2, 1, 'Read this.', '{}', false, $3)`,
        [side.orgId, await firstId(admin, "letter_templates", side.orgId), side.id],
      );
    },
    rowOf: ({ admin, side }) => firstId(admin, "letter_template_versions", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      template_id: randomUUID(),
      version: 9,
      body: "Planted",
      blanks: [],
      contains_pay: false,
      created_by: randomUUID(),
    }),
    patch: { body: "Changed" },
  },
  {
    table: "policy_sends",
    ...byOrg,
    seed: async ({ admin, side }) => {
      await asOwner(
        `insert into public.policy_sends (organisation_id, template_id, template_version_id, private, audience,
           sent_by, signer_name, signer_role, people)
         values ($1, $2, $3, true, 'everyone', $4, 'Ada', 'Owner', 1)`,
        [
          side.orgId,
          await firstId(admin, "letter_templates", side.orgId),
          await firstId(admin, "letter_template_versions", side.orgId),
          side.id,
        ],
      );
    },
    rowOf: ({ admin, side }) => firstId(admin, "policy_sends", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      template_id: randomUUID(),
      template_version_id: randomUUID(),
      private: false,
      audience: "everyone",
      sent_by: randomUUID(),
      signer_name: "Planted",
      signer_role: "Owner",
      people: 1,
    }),
    patch: { people: 99 },
  },
  {
    table: "letters",
    ...byOrg,
    seed: async ({ admin, side }) => {
      await asOwner(
        `with item as (
           insert into public.inbox_items (organisation_id, worker_id, kind, title, body)
           values ($1, $2, 'letter', 'You have a letter to read', 'Open it in the app.') returning id),
         letter as (
           insert into public.letters (organisation_id, worker_id, template_id, template_version_id, name, kind,
             private, contains_pay, is_contract, sent_by, signer_name, signer_role, signer_email, inbox_item_id)
           select $1, $2, $3, $4, 'Leave policy', 'confirm', true, false, false, $5, 'Ada', 'Owner', 'ada@example.test', item.id from item
           returning id)
         insert into public.letter_contents (letter_id, organisation_id, worker_id, body, body_sha256, company_name,
           person_name, staff_id)
         select letter.id, $1, $2, 'Read this.', ${SHA}, 'Company', 'Person', 'S-1' from letter`,
        [
          side.orgId,
          await firstId(admin, "workers", side.orgId),
          await firstId(admin, "letter_templates", side.orgId),
          await firstId(admin, "letter_template_versions", side.orgId),
          side.id,
        ],
      );
    },
    rowOf: ({ admin, side }) => firstId(admin, "letters", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      worker_id: randomUUID(),
      template_id: randomUUID(),
      template_version_id: randomUUID(),
      name: "Planted",
      kind: "confirm",
      private: false,
      contains_pay: false,
      is_contract: false,
      sent_by: randomUUID(),
      signer_name: "Planted",
      signer_role: "Owner",
      signer_email: "planted@example.test",
      inbox_item_id: randomUUID(),
    }),
    patch: { status: "withdrawn" },
  },
  {
    table: "letter_contents",
    ...byOrg,
    key: "letter_id",
    // A manager's session never reads what a letter says: only the person's own does (tests/rls/letters.test.ts).
    membersReadNothing: true,
    rowOf: ({ admin, side }) => firstId(admin, "letters", side.orgId),
    attackInsert: ({ victim }) => ({
      letter_id: randomUUID(),
      organisation_id: victim.orgId,
      worker_id: randomUUID(),
      body: "Planted",
      body_sha256: "a".repeat(64),
      company_name: "Planted",
      person_name: "Planted",
      staff_id: "S-9",
    }),
    patch: { body: "Changed" },
  },
  {
    table: "letter_signatures",
    ...byOrg,
    seed: async ({ admin, side }) => {
      await asOwner(
        `insert into public.letter_signatures (organisation_id, letter_id, worker_id, answer, statement, user_id,
           session_id, body_sha256)
         select $1, $2, $3, 'confirmed', 'I have read this', $4, gen_random_uuid(), ${SHA}`,
        [
          side.orgId,
          await firstId(admin, "letters", side.orgId),
          await firstId(admin, "workers", side.orgId),
          side.id,
        ],
      );
    },
    rowOf: ({ admin, side }) => firstId(admin, "letter_signatures", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      letter_id: randomUUID(),
      worker_id: randomUUID(),
      answer: "confirmed",
      statement: "Planted",
      user_id: randomUUID(),
      session_id: randomUUID(),
      body_sha256: "a".repeat(64),
    }),
    patch: { typed_name: "Someone Else" },
  },
];
