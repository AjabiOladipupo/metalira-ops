/**
 * Isolation registry for slice 6.2 (invoices, lines and sources). Signed-in roles have no write
 * grants on these tables (the server writes figures with the secret key through the drafting and
 * posting functions), so every attack is refused. Seeds: one draft per company with one fixed-monthly
 * line and its day-range source, written as the database owner inside the drafting flag on a
 * fixed-monthly contract seeded with ordinary triggers off (the ENABLE ALWAYS guards still run).
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient, type Client } from "../helpers/supabase";

const seeded = new Map<string, { invoice: string; line: string; source: string }>();

async function seedInvoice(orgId: string, ownerId: string) {
  const existing = seeded.get(orgId);
  if (existing) return existing;
  const db = await pgClient();
  try {
    const client = randomUUID();
    const contract = randomUUID();
    const card = randomUUID();
    const rateLine = randomUUID();
    const invoice = randomUUID();
    const line = randomUUID();
    const source = randomUUID();
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query(
      `insert into public.clients (id, organisation_id, name) values ($1, $2, 'Isolation client')`,
      [client, orgId],
    );
    await db.query(
      `insert into public.contracts (id, organisation_id, client_id, reference, name, type,
         start_date, go_live_date, billing_frequency, vat_applies, status, activated_at)
       values ($1, $2, $3, $4, 'Isolation FM', 'fixed_monthly', '2026-09-01', '2026-09-01',
         'monthly', true, 'draft', now())`,
      [contract, orgId, client, `ISO-${contract.slice(0, 6)}`],
    );
    await db.query(
      `insert into public.rate_cards (id, organisation_id, contract_id, effective_from)
       values ($1, $2, $3, '2026-09-01')`,
      [card, orgId, contract],
    );
    await db.query(
      `insert into public.rate_card_lines (id, organisation_id, rate_card_id, role, band, unit,
         rate_kobo, service_type, wht_rate_bps, sort_order)
       values ($1, $2, $3, 'Facility management', 'standard', 'month', 10000000, 'services', 200, 0)`,
      [rateLine, orgId, card],
    );
    // The rate card guard runs even in replica mode (slice 6.10): a past-dated card goes on while
    // the contract is a draft, then the contract goes live.
    await db.query(`update public.contracts set status = 'active' where id = $1`, [contract]);
    await db.query("commit");
    await db.query("begin");
    await db.query("select set_config('metalira.invoice_write', 'on', true)");
    await db.query(
      `insert into public.invoices (id, organisation_id, client_id, contract_id, period_from,
         period_to, priced_on, vat_treatment, vat_rate_bps, client_deducts_wht,
         client_withholds_vat, subtotal_kobo, vatable_kobo, vat_kobo, total_kobo,
         expected_wht_kobo, expected_vat_withheld_kobo, inputs_sha256, created_by)
       values ($1, $2, $3, $4, '2026-10-01', '2026-10-31', current_date, 'not_registered', 750,
         'expected', false, 10000000, 0, 0, 10000000, 200000, 0, $5, $6)`,
      [invoice, orgId, client, contract, "a".repeat(64), ownerId],
    );
    await db.query(
      `insert into public.invoice_lines (id, organisation_id, invoice_id, position, kind,
         description, source_summary, rate_line_id, rate_card_id, unit, quantity, unit_rate_kobo,
         amount_kobo, vatable, service_type, wht_rate_bps, expected_wht_kobo)
       values ($1, $2, $3, 1, 'fixed', 'Facility management, 1–31 Oct 2026', '1 month', $4, $5,
         'month', '1 month', 10000000, 10000000, true, 'services', 200, 200000)`,
      [line, orgId, invoice, rateLine, card],
    );
    await db.query(
      `insert into public.invoice_line_sources (id, organisation_id, invoice_id, line_id,
         contract_id, kind, period_from, period_to)
       values ($1, $2, $3, $4, $5, 'fixed_period', '2026-10-01', '2026-10-31')`,
      [source, orgId, invoice, line, contract],
    );
    await db.query("commit");
    const ids = { invoice, line, source };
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
    table: "invoices",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ admin, side }) => {
      await seedInvoice(side.orgId, await ownerOf(admin, side.orgId));
    },
    rowOf: async ({ admin, side }) =>
      (await seedInvoice(side.orgId, await ownerOf(admin, side.orgId))).invoice,
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      client_id: randomUUID(),
      contract_id: randomUUID(),
      period_from: "2026-10-01",
      period_to: "2026-10-31",
      priced_on: "2026-10-31",
      vat_treatment: "standard",
      vat_rate_bps: 750,
      client_deducts_wht: "expected",
      client_withholds_vat: false,
      subtotal_kobo: 0,
      vatable_kobo: 0,
      vat_kobo: 0,
      total_kobo: 0,
      expected_wht_kobo: 0,
      expected_vat_withheld_kobo: 0,
      inputs_sha256: "b".repeat(64),
      created_by: victim.id,
    }),
    patch: { total_kobo: 1 },
  },
  {
    table: "invoice_lines",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    rowOf: async ({ admin, side }) =>
      (await seedInvoice(side.orgId, await ownerOf(admin, side.orgId))).line,
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      invoice_id: randomUUID(),
      position: 9,
      kind: "manual",
      description: "Hijack",
      source_summary: "Added by hand",
      unit: "manual",
      quantity: "1",
      manual_quantity: 1,
      unit_rate_kobo: 1,
      amount_kobo: 1,
      vatable: true,
      service_type: "services",
      wht_rate_bps: 0,
      expected_wht_kobo: 0,
      manual_reason: "Hijack",
    }),
    patch: { amount_kobo: 1 },
  },
  {
    table: "invoice_line_sources",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    rowOf: async ({ admin, side }) =>
      (await seedInvoice(side.orgId, await ownerOf(admin, side.orgId))).source,
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      invoice_id: randomUUID(),
      line_id: randomUUID(),
      contract_id: randomUUID(),
      kind: "fixed_period",
      period_from: "2026-10-01",
      period_to: "2026-10-31",
    }),
    patch: { stands: false },
  },
];
