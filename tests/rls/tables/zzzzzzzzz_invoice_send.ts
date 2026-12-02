/**
 * Isolation registry for slice 6.3 (invoice PDFs and sends). Signed-in roles have no write grants
 * on these tables (the server records PDFs and claims sends with the secret key), so every attack
 * is refused. Seeds: one posted invoice per company (a draft written inside the drafting flag on
 * a contract seeded with ordinary triggers off, then posted the same way, with a bank account and
 * a billing contact), its PDF record and one send, written as the database owner (the ENABLE
 * ALWAYS guards still run: posted invoice, the client's own contact).
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient, type Client } from "../helpers/supabase";

const seeded = new Map<string, { document: string; send: string }>();

async function seedPosted(orgId: string, ownerId: string) {
  const existing = seeded.get(orgId);
  if (existing) return existing;
  const db = await pgClient();
  try {
    const client = randomUUID();
    const contract = randomUUID();
    const contact = randomUUID();
    const invoice = randomUUID();
    const document = randomUUID();
    const send = randomUUID();
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query(
      `insert into public.clients (id, organisation_id, name, legal_name)
       values ($1, $2, 'Send isolation client', 'Send isolation client')`,
      [client, orgId],
    );
    await db.query(
      `insert into public.client_contacts (id, organisation_id, client_id, name, email, role)
       values ($1, $2, $3, 'Billing', $4, 'billing')`,
      [contact, orgId, client, `billing-${contact.slice(0, 8)}@example.com`],
    );
    await db.query(
      `insert into public.contracts (id, organisation_id, client_id, reference, name, type,
         start_date, go_live_date, billing_frequency, vat_applies, status, activated_at)
       values ($1, $2, $3, $4, 'Send isolation FM', 'fixed_monthly', '2026-08-01', '2026-08-01',
         'monthly', true, 'active', now())`,
      [contract, orgId, client, `SND-${contract.slice(0, 6)}`],
    );
    // Any of the company's account rows will do for the foreign key (company_bank.ts may have
    // seeded a request already); otherwise a request like that one.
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
        [account, orgId, ownerId],
      );
    }
    await db.query("commit");
    await db.query("begin");
    await db.query("select set_config('metalira.invoice_write', 'on', true)");
    await db.query(
      `insert into public.invoices (id, organisation_id, client_id, contract_id, period_from,
         period_to, priced_on, vat_treatment, vat_rate_bps, client_deducts_wht,
         client_withholds_vat, subtotal_kobo, vatable_kobo, vat_kobo, total_kobo,
         expected_wht_kobo, expected_vat_withheld_kobo, inputs_sha256, created_by)
       values ($1, $2, $3, $4, '2026-08-01', '2026-08-31', current_date, 'not_registered', 750,
         'expected', false, 10000000, 0, 0, 10000000, 200000, 0, $5, $6)`,
      [invoice, orgId, client, contract, "c".repeat(64), ownerId],
    );
    await db.query(
      `update public.invoices
       set lifecycle = 'posted', number = 'INV-9001', number_value = 9001,
         issue_date = '2026-09-01', terms_days = 30, due_date = '2026-10-01',
         organisation_bank_account_id = $3, posted_by = $4, posted_at = now(),
         supplier_legal_name = 'Isolation Ltd', supplier_tin = '12345678-0001',
         client_legal_name = 'Send isolation client'
       where organisation_id = $1 and id = $2`,
      [orgId, invoice, account, ownerId],
    );
    await db.query("commit");
    await db.query(
      `insert into public.invoice_documents (id, organisation_id, invoice_id, storage_path, sha256,
         size_bytes, made_by)
       values ($1, $2, $3, 'x', $4, 100, $5)`,
      [document, orgId, invoice, "d".repeat(64), ownerId],
    );
    await db.query(
      `insert into public.invoice_sends (id, organisation_id, invoice_id, client_id, kind,
         contact_ids, cc_invoice_email, recipients, status, sent_by)
       values ($1, $2, $3, $4, 'invoice', array[$5::uuid], false, 1, 'pending', $6)`,
      [send, orgId, invoice, client, contact, ownerId],
    );
    const ids = { document, send };
    seeded.set(orgId, ids);
    return ids;
  } catch (error) {
    await db.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    await db.end();
  }
}

async function ownerOf(admin: Client, orgId: string): Promise<string> {
  const { data, error } = await admin
    .from("memberships")
    .select("user_id")
    .eq("organisation_id", orgId)
    .eq("role", "owner")
    .limit(1)
    .single();
  if (error) throw new Error(`owner: ${error.message}`);
  return data.user_id;
}

export const tables: TableSpec[] = [
  {
    table: "invoice_documents",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ admin, side }) => {
      await seedPosted(side.orgId, await ownerOf(admin, side.orgId));
    },
    rowOf: async ({ admin, side }) =>
      (await seedPosted(side.orgId, await ownerOf(admin, side.orgId))).document,
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      invoice_id: randomUUID(),
      storage_path: "x",
      sha256: "e".repeat(64),
      size_bytes: 10,
    }),
    patch: { size_bytes: 1 },
  },
  {
    table: "invoice_sends",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    rowOf: async ({ admin, side }) =>
      (await seedPosted(side.orgId, await ownerOf(admin, side.orgId))).send,
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      invoice_id: randomUUID(),
      client_id: randomUUID(),
      kind: "invoice",
      contact_ids: [randomUUID()],
      cc_invoice_email: false,
      recipients: 1,
      status: "pending",
      sent_by: victim.id,
    }),
    patch: { status: "sent" },
  },
];
