/**
 * Isolation registry for slice 6.7 (credit notes, their lines and PDFs, client credit refunds and
 * their statement matches, WHT credit notes, their items and voids). Each side already has an
 * invoice with a line (zzzzzzzz_invoices.ts), a statement with lines (zzzzzzz_statements.ts) and
 * an allocation (zzzzzzzzz_payments.ts). Here one row of each is written as the database owner
 * inside the functions' flag (the ENABLE ALWAYS guards still run). Signed-in roles have no write
 * grants, so every attack is refused.
 *
 * Named to sort after the payments registry.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient } from "../helpers/supabase";

interface Seeded {
  note: string;
  line: string;
  document: string;
  refund: string;
  match: string;
  wht: string;
  item: string;
  void: string;
}

const seeded = new Map<string, Seeded>();

async function seedCredits(orgId: string): Promise<Seeded> {
  const existing = seeded.get(orgId);
  if (existing) return existing;
  const db = await pgClient();
  try {
    const { rows: lines } = await db.query<{ id: string; invoice_id: string; client_id: string }>(
      `select l.id::text, l.invoice_id::text, i.client_id::text
       from public.invoice_lines l join public.invoices i on i.id = l.invoice_id
       where l.organisation_id = $1 limit 1`,
      [orgId],
    );
    const line = lines[0];
    if (!line) throw new Error("credit notes: no invoice line for this side");
    const { rows: allocations } = await db.query<{ id: string; client_id: string }>(
      `select id::text, client_id::text from public.payment_allocations
       where organisation_id = $1 and entry = 'allocation' limit 1`,
      [orgId],
    );
    const allocation = allocations[0];
    if (!allocation) throw new Error("credit notes: no allocation for this side");
    const { rows: debits } = await db.query<{ id: string }>(
      `select l.id::text from public.bank_statement_lines l
       where l.organisation_id = $1
         and not exists (select 1 from public.payments p where p.statement_line_id = l.id)
         and not exists (select 1 from public.credit_refund_matches m where m.statement_line_id = l.id)
       order by l.position desc limit 1`,
      [orgId],
    );
    const debit = debits[0];
    if (!debit) throw new Error("credit notes: no free statement line for this side");
    const owner = await db.query<{ user_id: string }>(
      `select user_id::text from public.memberships where organisation_id = $1 and role = 'owner' limit 1`,
      [orgId],
    );
    const actor = owner.rows[0]!.user_id;
    const ids: Seeded = {
      note: randomUUID(),
      line: randomUUID(),
      document: randomUUID(),
      refund: randomUUID(),
      match: randomUUID(),
      wht: randomUUID(),
      item: randomUUID(),
      void: randomUUID(),
    };
    const number = 9000 + seeded.size;
    await db.query("begin");
    await db.query("select set_config('metalira.credit_note_write', 'seed', true)");
    await db.query(
      `insert into public.credit_notes (id, organisation_id, invoice_id, client_id, number,
         number_value, issue_date, reason, subtotal_kobo, vatable_kobo, vat_rate_bps, vat_kobo,
         total_kobo, expected_wht_kobo, expected_vat_withheld_kobo, outstanding_before_kobo,
         created_by)
       values ($1, $2, $3, $4, $5, $6, current_date, 'Isolation seed', -1, -1, 0, 0, -1, 0, 0, 1,
         $7)`,
      [ids.note, orgId, line.invoice_id, line.client_id, `CN-${number}`, number, actor],
    );
    await db.query(
      `insert into public.credit_note_lines (id, organisation_id, credit_note_id, invoice_id,
         invoice_line_id, position, amount_kobo, expected_wht_kobo, vatable)
       values ($1, $2, $3, $4, $5, 1, -1, 0, false)`,
      [ids.line, orgId, ids.note, line.invoice_id, line.id],
    );
    await db.query(
      `insert into public.credit_note_documents (id, organisation_id, credit_note_id, storage_path,
         sha256, size_bytes)
       values ($1, $2, $3, $2::text || '/credit-notes/' || $3::text || '.pdf', $4, 1)`,
      [ids.document, orgId, ids.note, "d".repeat(64)],
    );
    await db.query(
      `insert into public.client_credit_refunds (id, organisation_id, client_id, amount_kobo,
         paid_on, reference, recorded_by)
       values ($1, $2, $3, 1, current_date, 'FT-ISOLATION', $4)`,
      [ids.refund, orgId, line.client_id, actor],
    );
    await db.query(
      `insert into public.credit_refund_matches (id, organisation_id, refund_id, statement_line_id,
         matched_by)
       values ($1, $2, $3, $4, $5)`,
      [ids.match, orgId, ids.refund, debit.id, actor],
    );
    await db.query(
      `insert into public.wht_credit_notes (id, organisation_id, client_id, reference, issued_on,
         amount_kobo, recorded_by)
       values ($1, $2, $3, 'WHT-ISOLATION', current_date, 1, $4)`,
      [ids.wht, orgId, allocation.client_id, actor],
    );
    await db.query(
      `insert into public.wht_credit_note_items (id, organisation_id, wht_credit_note_id, client_id,
         allocation_id, wht_kobo)
       values ($1, $2, $3, $4, $5, 1)`,
      [ids.item, orgId, ids.wht, allocation.client_id, allocation.id],
    );
    await db.query(
      `insert into public.wht_credit_note_voids (id, organisation_id, wht_credit_note_id, reason,
         voided_by)
       values ($1, $2, $3, 'Isolation seed', $4)`,
      [ids.void, orgId, ids.wht, actor],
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

const spec = (
  table: string,
  pick: (s: Seeded) => string,
  attackInsert: TableSpec["attackInsert"],
  patch: Record<string, unknown>,
  seed = false,
): TableSpec => ({
  table,
  key: "id",
  tenantColumn: "organisation_id",
  tenantValue: (side) => side.orgId,
  ...(seed
    ? {
        seed: async ({ side }) => {
          await seedCredits(side.orgId);
        },
      }
    : {}),
  rowOf: async ({ side }) => pick(await seedCredits(side.orgId)),
  attackInsert,
  patch,
});

export const tables: TableSpec[] = [
  spec(
    "credit_notes",
    (s) => s.note,
    ({ victim }) => ({
      organisation_id: victim.orgId,
      invoice_id: randomUUID(),
      client_id: randomUUID(),
      number: "CN-9999",
      number_value: 9999,
      issue_date: "2026-12-02",
      reason: "Hijack",
      subtotal_kobo: -1,
      vatable_kobo: 0,
      vat_rate_bps: 0,
      vat_kobo: 0,
      total_kobo: -1,
      expected_wht_kobo: 0,
      expected_vat_withheld_kobo: 0,
      outstanding_before_kobo: 1,
      created_by: victim.id,
    }),
    { reason: "Changed" },
    true,
  ),
  spec(
    "credit_note_lines",
    (s) => s.line,
    ({ victim }) => ({
      organisation_id: victim.orgId,
      credit_note_id: randomUUID(),
      invoice_id: randomUUID(),
      invoice_line_id: randomUUID(),
      position: 1,
      amount_kobo: -1,
      expected_wht_kobo: 0,
      vatable: false,
    }),
    { bill_again: true },
  ),
  spec(
    "credit_note_documents",
    (s) => s.document,
    ({ victim }) => ({
      organisation_id: victim.orgId,
      credit_note_id: randomUUID(),
      storage_path: `${victim.orgId}/credit-notes/x.pdf`,
      sha256: "e".repeat(64),
      size_bytes: 1,
    }),
    { size_bytes: 2 },
  ),
  spec(
    "client_credit_refunds",
    (s) => s.refund,
    ({ victim }) => ({
      organisation_id: victim.orgId,
      client_id: randomUUID(),
      amount_kobo: 1,
      paid_on: "2026-12-02",
      reference: "FT-HIJACK",
      recorded_by: victim.id,
    }),
    { reference: "Changed" },
  ),
  spec(
    "credit_refund_matches",
    (s) => s.match,
    ({ victim }) => ({
      organisation_id: victim.orgId,
      refund_id: randomUUID(),
      statement_line_id: randomUUID(),
      matched_by: victim.id,
    }),
    { matched_by: randomUUID() },
  ),
  spec(
    "wht_credit_notes",
    (s) => s.wht,
    ({ victim }) => ({
      organisation_id: victim.orgId,
      client_id: randomUUID(),
      reference: "WHT-HIJACK",
      issued_on: "2026-12-02",
      amount_kobo: 1,
      recorded_by: victim.id,
    }),
    { reference: "Changed" },
  ),
  spec(
    "wht_credit_note_items",
    (s) => s.item,
    ({ victim }) => ({
      organisation_id: victim.orgId,
      wht_credit_note_id: randomUUID(),
      client_id: randomUUID(),
      allocation_id: randomUUID(),
      wht_kobo: 1,
    }),
    { wht_kobo: 2 },
  ),
  spec(
    "wht_credit_note_voids",
    (s) => s.void,
    ({ victim }) => ({
      organisation_id: victim.orgId,
      wht_credit_note_id: randomUUID(),
      reason: "Hijack",
      voided_by: victim.id,
    }),
    { reason: "Changed" },
  ),
];
