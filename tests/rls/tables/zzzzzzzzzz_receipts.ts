/**
 * Isolation registry for slice 6.6 (receipts, their lines, cancellations and PDFs). Each side
 * already has a payment for one of its invoices (zzzzzzzzz_payments.ts). Here one receipt for that
 * payment, its line, a cancellation and a PDF record are written as the database owner inside the
 * receipt functions' flag (the ENABLE ALWAYS guards still run). Signed-in roles have no write
 * grants (the functions write; the guards keep rows as written), so every attack is refused.
 *
 * Named to sort after the payments registry.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient } from "../helpers/supabase";

interface Seeded {
  receipt: string;
  line: string;
  cancellation: string;
  document: string;
}

const seeded = new Map<string, Seeded>();

async function seedReceipts(orgId: string): Promise<Seeded> {
  const existing = seeded.get(orgId);
  if (existing) return existing;
  const db = await pgClient();
  try {
    const { rows: payments } = await db.query<{
      id: string;
      client_id: string;
      invoice_id: string;
      number: string;
      actor: string;
    }>(
      `select p.id::text, p.client_id::text, a.invoice_id::text, coalesce(i.number, 'INV-9001') as number,
         p.confirmed_by::text as actor
       from public.payments p
       join public.payment_allocations a on a.payment_id = p.id
       join public.invoices i on i.id = a.invoice_id
       where p.organisation_id = $1 and p.confirmed_by is not null
       limit 1`,
      [orgId],
    );
    const payment = payments[0];
    if (!payment) throw new Error("receipts: no payment for this side");
    const ids: Seeded = {
      receipt: randomUUID(),
      line: randomUUID(),
      cancellation: randomUUID(),
      document: randomUUID(),
    };
    await db.query("begin");
    await db.query("select set_config('metalira.receipt_write', 'on', true)");
    await db.query(
      `insert into public.receipts (id, organisation_id, payment_id, client_id, number,
         number_value, amount_kobo, allocated_kobo, credit_kept_kobo, value_date, issued_by,
         supplier_legal_name, client_legal_name, bank_name, account_last4)
       values ($1, $2, $3, $4, 'RCT-9001', 9001, 1, 1, 0, '2026-10-30', $5,
         'Isolation Ltd', 'Isolation client', 'GTBank', '4410')`,
      [ids.receipt, orgId, payment.id, payment.client_id, payment.actor],
    );
    await db.query(
      `insert into public.receipt_lines (id, organisation_id, receipt_id, client_id, invoice_id,
         position, invoice_number, amount_kobo, outstanding_after_kobo)
       values ($1, $2, $3, $4, $5, 1, $6, 1, 0)`,
      [ids.line, orgId, ids.receipt, payment.client_id, payment.invoice_id, payment.number],
    );
    await db.query(
      `insert into public.receipt_cancellations (id, organisation_id, receipt_id, reason, actor_id)
       values ($1, $2, $3, 'Isolation seed', $4)`,
      [ids.cancellation, orgId, ids.receipt, payment.actor],
    );
    await db.query(
      `insert into public.receipt_documents (id, organisation_id, receipt_id, storage_path, sha256,
         size_bytes, made_by)
       values ($1, $2, $3, 'x', $4, 100, $5)`,
      [ids.document, orgId, ids.receipt, "d".repeat(64), payment.actor],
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
    table: "receipts",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) => {
      await seedReceipts(side.orgId);
    },
    rowOf: async ({ side }) => (await seedReceipts(side.orgId)).receipt,
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      payment_id: randomUUID(),
      client_id: randomUUID(),
      number: "RCT-9999",
      number_value: 9999,
      amount_kobo: 1,
      allocated_kobo: 0,
      credit_kept_kobo: 0,
      value_date: "2026-10-30",
      supplier_legal_name: "Hijack",
      client_legal_name: "Hijack",
      bank_name: "GTBank",
      account_last4: "0000",
    }),
    patch: { amount_kobo: 2 },
  },
  {
    table: "receipt_lines",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    rowOf: async ({ side }) => (await seedReceipts(side.orgId)).line,
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      receipt_id: randomUUID(),
      client_id: randomUUID(),
      invoice_id: randomUUID(),
      position: 1,
      invoice_number: "INV-9999",
      amount_kobo: 1,
      outstanding_after_kobo: 0,
    }),
    patch: { amount_kobo: 2 },
  },
  {
    table: "receipt_cancellations",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    rowOf: async ({ side }) => (await seedReceipts(side.orgId)).cancellation,
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      receipt_id: randomUUID(),
      reason: "Hijack",
      actor_id: victim.id,
    }),
    patch: { reason: "Changed" },
  },
  {
    table: "receipt_documents",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    rowOf: async ({ side }) => (await seedReceipts(side.orgId)).document,
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      receipt_id: randomUUID(),
      storage_path: "x",
      sha256: "e".repeat(64),
      size_bytes: 10,
    }),
    patch: { size_bytes: 1 },
  },
];
