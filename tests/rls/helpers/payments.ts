/**
 * Slice 6.5 seeding for the Playwright spec: the three golden October invoices as posted
 * invoices (INV-0412 Coastline ₦642,312.50, INV-0413 Marina ₦449,350, INV-0414 Greenfield
 * ₦425,700 with ₦7,920 expected WHT), for a company seeded with `seedGoldenUnbilled(...,
 * { forPosting })`. Written as the database owner inside the invoice functions' flag (a draft,
 * then posted, as post_invoice leaves it), without lines: the balances and matching read only the
 * invoice. The RLS suite posts through the real functions instead (tests/rls/payments.test.ts).
 * Test-only.
 */
import { randomUUID } from "node:crypto";

import type { GoldenUnbilled } from "./unbilled";
import { pgClient } from "./supabase";

const GOLDEN = [
  { key: "coastline", number: 412, subtotal: 59_750_000n, vat: 4_481_250n, wht: 1_195_000n },
  { key: "marina", number: 413, subtotal: 41_800_000n, vat: 3_135_000n, wht: 836_000n },
  { key: "greenfield", number: 414, subtotal: 39_600_000n, vat: 2_970_000n, wht: 792_000n },
] as const;

export async function seedPostedGoldenInvoices(
  orgId: string,
  seed: GoldenUnbilled,
  ownerId: string,
  /** Slice 6.8: the issue date (due 30 days later); today in the company's zone by default. */
  issueDate?: string,
): Promise<Record<412 | 413 | 414, string>> {
  const db = await pgClient();
  try {
    const { rows: acct } = await db.query<{ id: string }>(
      `select id::text from public.organisation_bank_accounts
       where organisation_id = $1 and status = 'active' limit 1`,
      [orgId],
    );
    const account = acct[0]?.id;
    if (!account) throw new Error("posted invoices: no active company account");
    const out = {} as Record<412 | 413 | 414, string>;
    for (const g of GOLDEN) {
      const id = randomUUID();
      const s = seed[g.key];
      await db.query("begin");
      await db.query("select set_config('metalira.invoice_write', 'on', true)");
      await db.query(
        `insert into public.invoices (id, organisation_id, client_id, contract_id, period_from,
           period_to, priced_on, vat_treatment, vat_rate_bps, client_deducts_wht,
           client_withholds_vat, subtotal_kobo, vatable_kobo, vat_kobo, total_kobo,
           expected_wht_kobo, expected_vat_withheld_kobo, inputs_sha256, created_by)
         values ($1, $2, $3, $4, '2026-10-01', '2026-10-31', private.org_today($2), 'standard',
           750, 'expected', false, $5::bigint, $5::bigint, $6::bigint, $5::bigint + $6::bigint,
           $7::bigint, 0, $8, $9)`,
        [
          id,
          orgId,
          s.clientId,
          s.contractId,
          g.subtotal.toString(),
          g.vat.toString(),
          g.wht.toString(),
          "c".repeat(64),
          ownerId,
        ],
      );
      await db.query(
        `update public.invoices
         set lifecycle = 'posted', number = $3, number_value = $4,
           issue_date = coalesce($7::date, private.org_today($2)),
           due_date = coalesce($7::date, private.org_today($2)) + 30,
           terms_days = 30, organisation_bank_account_id = $5, posted_by = $6, posted_at = now(),
           supplier_legal_name = 'Adebayo Facility Services Ltd', supplier_tin = '12345678-0001',
           client_legal_name = (select name from public.clients where id = client_id)
         where id = $1 and organisation_id = $2`,
        [id, orgId, `INV-0${g.number}`, g.number, account, ownerId, issueDate ?? null],
      );
      await db.query("commit");
      out[g.number] = id;
    }
    return out;
  } catch (error) {
    await db.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    await db.end();
  }
}
