/**
 * Isolation registry for slice 14.0 (team chat). Members hold no write grants on any chat table
 * (only the chat functions write them), so every attack is refused. Rows are seeded as the database
 * owner, with chat on for the company: a person reads only chats they are in.
 *
 * Named to sort after the self details registry.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient, type TenantUser } from "../helpers/supabase";

const chats = new Map<string, { conversation: string; member: string; message: string }>();

async function seed(side: TenantUser) {
  const existing = chats.get(side.orgId);
  if (existing) return existing;
  const db = await pgClient();
  try {
    await db.query("update public.organisations set chat_mode = 'managers' where id = $1", [
      side.orgId,
    ]);
    const conversation = randomUUID();
    await db.query(
      `insert into public.chat_conversations (id, organisation_id, kind, title, created_by, last_seq)
       values ($1, $2, 'group', 'Isolation', $3, 1)`,
      [conversation, side.orgId, side.id],
    );
    const member = await db.query<{ id: string }>(
      `insert into public.chat_members (organisation_id, conversation_id, user_id, from_seq)
       values ($1, $2, $3, 1) returning id::text`,
      [side.orgId, conversation, side.id],
    );
    const message = await db.query<{ id: string }>(
      `insert into public.chat_messages
         (organisation_id, conversation_id, seq, sender_user_id, client_key, body)
       values ($1, $2, 1, $3, gen_random_uuid(), 'Hello') returning id::text`,
      [side.orgId, conversation, side.id],
    );
    await db.query(
      `insert into public.chat_reads (organisation_id, conversation_id, user_id, read_seq)
       values ($1, $2, $3, 1)`,
      [side.orgId, conversation, side.id],
    );
    await db.query(
      `insert into public.chat_mutes (organisation_id, conversation_id, user_id) values ($1, $2, $3)`,
      [side.orgId, conversation, side.id],
    );
    const made = { conversation, member: member.rows[0]!.id, message: message.rows[0]!.id };
    chats.set(side.orgId, made);
    return made;
  } finally {
    await db.end();
  }
}

const base = {
  tenantColumn: "organisation_id",
  tenantValue: (side: TenantUser) => side.orgId,
  seed: async ({ side }: { side: TenantUser }) => {
    await seed(side);
  },
};

export const tables: TableSpec[] = [
  {
    ...base,
    table: "chat_conversations",
    key: "id",
    rowOf: async ({ side }) => (await seed(side)).conversation,
    attackInsert: ({ victim, attacker }) => ({
      organisation_id: victim.orgId,
      kind: "group",
      title: "Mine",
      created_by: attacker.id,
    }),
    patch: { title: "Mine" },
  },
  {
    ...base,
    table: "chat_members",
    key: "id",
    rowOf: async ({ side }) => (await seed(side)).member,
    attackInsert: ({ victim, attacker }) => ({
      organisation_id: victim.orgId,
      conversation_id: chats.get(victim.orgId)?.conversation ?? randomUUID(),
      user_id: attacker.id,
      from_seq: 1,
    }),
    patch: { from_seq: 2 },
  },
  {
    ...base,
    table: "chat_messages",
    readAsOwner: true,
    key: "id",
    rowOf: async ({ side }) => (await seed(side)).message,
    attackInsert: ({ victim, attacker }) => ({
      organisation_id: victim.orgId,
      conversation_id: chats.get(victim.orgId)?.conversation ?? randomUUID(),
      seq: 2,
      sender_user_id: attacker.id,
      client_key: randomUUID(),
      body: "Mine",
    }),
    patch: { body: "Mine" },
  },
  {
    ...base,
    table: "chat_reads",
    key: "conversation_id",
    rowOf: async ({ side }) => (await seed(side)).conversation,
    attackInsert: ({ victim, attacker }) => ({
      organisation_id: victim.orgId,
      conversation_id: chats.get(victim.orgId)?.conversation ?? randomUUID(),
      user_id: attacker.id,
      read_seq: 1,
    }),
    patch: { read_seq: 9 },
  },
  {
    ...base,
    table: "chat_mutes",
    readAsOwner: true,
    key: "conversation_id",
    rowOf: async ({ side }) => (await seed(side)).conversation,
    attackInsert: ({ victim, attacker }) => ({
      organisation_id: victim.orgId,
      conversation_id: chats.get(victim.orgId)?.conversation ?? randomUUID(),
      user_id: attacker.id,
    }),
    patch: { muted_at: "2026-01-01T00:00:00Z" },
  },
];
