/**
 * Isolation registry for slice 6.5 (payments, allocations, client credit and match proposals) and 13.8.
 * Each side already has an imported statement (zzzzzzz_statements.ts) and an invoice with its
 * client (zzzzzzzz_invoices.ts). Here one payment for a credit line, its allocation, a credit
 * entry and a proposal are written as the database owner inside the functions' flags (the
 * ENABLE ALWAYS guards still run). Signed-in roles have no write grants (the functions write;
 * the guards keep rows as written), so every attack is refused.
 *
 * Named to sort after the payout matches registry.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient } from "../helpers/supabase";

interface Seeded {
  payment: string;
  allocation: string;
  credit: string;
  proposal: string;
  /** Slice 13.8: an entry made by hand and reversed. */
  event: string;
}

const seeded = new Map<string, Seeded>();

async function seedPayments(orgId: string): Promise<Seeded> {
  const existing = seeded.get(orgId);
  if (existing) return existing;
  const db = await pgClient();
  try {
    const { rows: invoices } = await db.query<{ id: string; client_id: string }>(
      `select id::text, client_id::text from public.invoices where organisation_id = $1 limit 1`,
      [orgId],
    );
    const invoice = invoices[0];
    if (!invoice) throw new Error("payments: no invoice for this side");
    const { rows: lines } = await db.query<{
      id: string;
      account: string;
      amount: string;
      value_date: string;
    }>(
      `select l.id::text, l.organisation_bank_account_id::text as account,
         l.amount_kobo::text as amount, l.value_date::text
       from public.bank_statement_lines l
       where l.organisation_id = $1 and l.direction = 'credit'
         and not exists (select 1 from public.payments p where p.statement_line_id = l.id)
       order by l.position limit 1`,
      [orgId],
    );
    const line = lines[0];
    if (!line) throw new Error("payments: no credit line for this side");
    const ids: Seeded = {
      payment: randomUUID(),
      allocation: randomUUID(),
      credit: randomUUID(),
      proposal: randomUUID(),
      event: randomUUID(),
    };
    const owner = await db.query<{ user_id: string }>(
      `select user_id::text from public.memberships where organisation_id = $1 and role = 'owner' limit 1`,
      [orgId],
    );
    const actor = owner.rows[0]!.user_id;
    await db.query("begin");
    await db.query("select set_config('metalira.payment_write', 'on', true)");
    await db.query(
      `insert into public.payments (id, organisation_id, client_id, statement_line_id,
         organisation_bank_account_id, amount_kobo, value_date, confirmation, confirmed_by, reason)
       values ($1, $2, $3, $4, $5, $6, $7, 'person', $8, 'Isolation seed')`,
      [
        ids.payment,
        orgId,
        invoice.client_id,
        line.id,
        line.account,
        line.amount,
        line.value_date,
        actor,
      ],
    );
    await db.query(
      `insert into public.payment_allocations (id, organisation_id, source, payment_id, client_id,
         invoice_id, entry, amount_kobo, confirmation, actor_id)
       values ($1, $2, 'payment', $3, $4, $5, 'allocation', 1, 'person', $6)`,
      [ids.allocation, orgId, ids.payment, invoice.client_id, invoice.id, actor],
    );
    await db.query(
      `insert into public.client_credit_entries (id, organisation_id, client_id, kind, payment_id,
         amount_kobo, actor_id)
       values ($1, $2, $3, 'overpayment', $4, $5, $6)`,
      [ids.credit, orgId, invoice.client_id, ids.payment, BigInt(line.amount) - 1n, actor],
    );
    await db.query("select set_config('metalira.match_proposal', 'on', true)");
    await db.query(
      `insert into public.match_proposals (id, organisation_id, statement_line_id, level, reason,
         candidates, rule_version)
       values ($1, $2, $3, 'none', 'Isolation seed', '[]'::jsonb, 'exact_v1')`,
      [ids.proposal, orgId, line.id],
    );
    await db.query("select set_config('metalira.hand_write', 'on', true)");
    const byHand = randomUUID();
    await db.query(
      `insert into public.payments (id, organisation_id, client_id, source, method, amount_kobo,
         value_date, confirmation, confirmed_by)
       values ($1, $2, $3, 'hand', 'cash', 1, $4, 'person', $5)`,
      [byHand, orgId, invoice.client_id, line.value_date, actor],
    );
    await db.query(
      `insert into public.hand_payment_events (id, organisation_id, payment_id, kind, reason, actor_id)
       values ($1, $2, $3, 'reversed', 'Isolation seed', $4)`,
      [ids.event, orgId, byHand, actor],
    );
    await db.query("commit");
    seeded.set(orgId, ids);
    return ids;
  } catch (error) {
    await db.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    await db.end();
  }
}

export const tables: TableSpec[] = [
  {
    table: "payments",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) => {
      await seedPayments(side.orgId);
    },
    rowOf: async ({ side }) => (await seedPayments(side.orgId)).payment,
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      client_id: randomUUID(),
      statement_line_id: randomUUID(),
      organisation_bank_account_id: randomUUID(),
      amount_kobo: 1,
      value_date: "2026-10-30",
      confirmation: "person",
      confirmed_by: victim.id,
    }),
    patch: { reason: "Changed" },
  },
  {
    table: "payment_allocations",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    rowOf: async ({ side }) => (await seedPayments(side.orgId)).allocation,
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      source: "credit",
      client_id: randomUUID(),
      invoice_id: randomUUID(),
      entry: "allocation",
      amount_kobo: 1,
      confirmation: "person",
      actor_id: victim.id,
    }),
    patch: { amount_kobo: 2 },
  },
  {
    table: "client_credit_entries",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    rowOf: async ({ side }) => (await seedPayments(side.orgId)).credit,
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      client_id: randomUUID(),
      kind: "refunded",
      amount_kobo: -1,
    }),
    patch: { amount_kobo: 2 },
  },
  {
    table: "match_proposals",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    rowOf: async ({ side }) => (await seedPayments(side.orgId)).proposal,
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      statement_line_id: randomUUID(),
      level: "exact",
      reason: "Hijack",
      candidates: [],
      rule_version: "exact_v1",
    }),
    patch: { reason: "Changed" },
  },
  // Slice 13.8.
  {
    table: "hand_payment_events",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    rowOf: async ({ side }) => (await seedPayments(side.orgId)).event,
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      payment_id: randomUUID(),
      kind: "checked",
      actor_id: victim.id,
    }),
    patch: { reason: "Changed" },
  },
];
