/**
 * Slice 6.10 follow-up (PR #121's review lows) against the real database:
 * - Receipts (MLRT7): a payment allocated to more than 50 invoices is refused in plain words
 *   when it is confirmed, nothing is written and no receipt number is used: the next receipt the
 *   company issues is RCT-0001.
 * - Timesheet corrections: timesheet_corrections_day_total refuses 1,000 worked plus 441
 *   overtime minutes (23514) and takes 1,000 plus 440.
 * The record_punch day rule is in head-office-attendance.test.ts and the payment terms check on
 * posting in invoices.test.ts.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addDays, lagosToday } from "@/lib/dates";

import { statementCsv } from "./helpers/payout-matches";
import { addActiveAccount, recordImport } from "./helpers/statements";
import {
  adminClient,
  createTenantUser,
  pgClient,
  type Client,
  type TenantUser,
} from "./helpers/supabase";

const INVOICE_KOBO = 1_075_000n; // ₦10,000 + 7.5% VAT
const MANY = 51;

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let accountId: string;
let clientId: string;
const invoiceIds: string[] = [];

/** Runs `sql` as the database owner with ordinary triggers (and foreign keys) off. */
async function seedRaw(sql: string, params: unknown[]) {
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    await db.query(sql, params);
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

/**
 * A posted invoice of ₦10,750 for the client, one day's period each, written as the database
 * owner inside the invoice functions' flag (a draft, then posted, as post_invoice leaves it).
 */
async function postedInvoice(contractId: string, n: number): Promise<string> {
  const id = randomUUID();
  const day = addDays("2026-01-01", n);
  await db.query("begin");
  try {
    await db.query("select set_config('metalira.invoice_write', 'on', true)");
    await db.query(
      `insert into public.invoices (id, organisation_id, client_id, contract_id, period_from,
         period_to, priced_on, vat_treatment, vat_rate_bps, client_deducts_wht,
         client_withholds_vat, subtotal_kobo, vatable_kobo, vat_kobo, total_kobo,
         expected_wht_kobo, expected_vat_withheld_kobo, inputs_sha256, created_by)
       values ($1, $2, $3, $4, $5::date, $5::date, private.org_today($2), 'standard', 750,
         'not_deducted', false, 1000000, 1000000, 75000, 1075000, 0, 0, $6, $7)`,
      [id, owner.orgId, clientId, contractId, day, "c".repeat(64), owner.id],
    );
    await db.query(
      `update public.invoices
       set lifecycle = 'posted', number = 'INV-' || $3::bigint::text, number_value = $3::bigint,
         issue_date = private.org_today($2), due_date = private.org_today($2) + 30,
         terms_days = 30, organisation_bank_account_id = $4, posted_by = $5, posted_at = now(),
         supplier_legal_name = 'Adebayo Facility Services Ltd', supplier_tin = '12345678-0001',
         client_legal_name = 'Receipt Limit Client'
       where id = $1 and organisation_id = $2`,
      [id, owner.orgId, 2000 + n, accountId, owner.id],
    );
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
  return id;
}

const allocations = (ids: readonly string[]) =>
  ids.map((id) => ({
    invoice_id: id,
    amount_kobo: INVOICE_KOBO.toString(),
    wht_kobo: "0",
    vat_withheld_kobo: "0",
  }));

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("fu-owner", "Follow-ups Org");
  accountId = await addActiveAccount(admin, owner);
  clientId = randomUUID();
  const contractId = randomUUID();
  await seedRaw(
    `insert into public.clients (id, organisation_id, name) values ($1, $2, 'Receipt Limit Client')`,
    [clientId, owner.orgId],
  );
  await seedRaw(
    `insert into public.contracts (id, organisation_id, client_id, reference, name, type,
       start_date, go_live_date, billing_frequency, vat_applies, status, activated_at)
     values ($1, $2, $3, $4, 'Receipt limit guarding', 'manned_post', '2025-12-01', '2025-12-01',
       'monthly', true, 'active', now())`,
    [contractId, owner.orgId, clientId, `FU-${contractId.slice(0, 6)}`],
  );
  for (let n = 0; n < MANY; n += 1) invoiceIds.push(await postedInvoice(contractId, n));
}, 120_000);

afterAll(async () => {
  await db?.end();
});

describe("a receipt lists at most 50 invoices (MLRT7)", () => {
  it("refuses a payment to 51 invoices with no receipt number used, then numbers the next RCT-0001", async () => {
    const today = lagosToday();
    const made = await recordImport(
      admin,
      owner.orgId,
      accountId,
      owner.id,
      statementCsv([
        { date: today, narration: "RECEIPT LIMIT BULK PAYMENT", creditKobo: INVOICE_KOBO * 51n },
        { date: today, narration: "RECEIPT LIMIT TWO INVOICES", creditKobo: INVOICE_KOBO * 2n },
      ]),
    );
    expect(made.error).toBeNull();
    const { rows: lines } = await db.query<{ id: string; narration: string }>(
      `select id::text, narration from public.bank_statement_lines
       where organisation_id = $1 and direction = 'credit' order by position`,
      [owner.orgId],
    );
    const bulk = lines.find((l) => l.narration === "RECEIPT LIMIT BULK PAYMENT")!.id;
    const two = lines.find((l) => l.narration === "RECEIPT LIMIT TWO INVOICES")!.id;

    const refused = await owner.client.rpc("confirm_payment", {
      p_organisation_id: owner.orgId,
      p_line_id: bulk,
      p_client_id: clientId,
      p_allocations: allocations(invoiceIds),
      p_credit_kept_kobo: "0",
    });
    expect(refused.error?.code).toBe("MLRT7");
    expect(refused.error?.message).toMatch(/^One payment can pay at most 50 invoices/);

    // Nothing was written: no payment, no allocation, the line still waits, no receipt number.
    const { rows: written } = await db.query<{ payments: number; allocations: number }>(
      `select (select count(*)::int from public.payments where organisation_id = $1) as payments,
         (select count(*)::int from public.payment_allocations where organisation_id = $1)
           as allocations`,
      [owner.orgId],
    );
    expect(written).toEqual([{ payments: 0, allocations: 0 }]);
    const { rows: status } = await db.query<{ status: string }>(
      "select status from public.bank_statement_lines where id = $1",
      [bulk],
    );
    expect(status).toEqual([{ status: "new" }]);
    const { rows: seq } = await db.query(
      `select next_value from public.billing_sequences
       where organisation_id = $1 and kind = 'receipt'`,
      [owner.orgId],
    );
    expect(seq).toEqual([]);

    const paid = await owner.client.rpc("confirm_payment", {
      p_organisation_id: owner.orgId,
      p_line_id: two,
      p_client_id: clientId,
      p_allocations: allocations(invoiceIds.slice(0, 2)),
      p_credit_kept_kobo: "0",
    });
    expect(paid.error).toBeNull();
    const { rows: receipts } = await db.query<{ number: string; lines: number }>(
      `select r.number,
         (select count(*)::int from public.receipt_lines l where l.receipt_id = r.id) as lines
       from public.receipts r where r.organisation_id = $1`,
      [owner.orgId],
    );
    expect(receipts).toEqual([{ number: "RCT-0001", lines: 2 }]);
  });
});

describe("timesheet corrections stay within a day", () => {
  /** Inserts a "set minutes" correction as the database owner and returns its SQLSTATE. */
  async function correction(minutes: number, ot: number) {
    await db.query("begin");
    try {
      // Replica mode skips the ordinary triggers and foreign keys; check constraints still run.
      await db.query("set local session_replication_role = replica");
      await db.query(
        `insert into public.timesheet_corrections (organisation_id, line_id, worker_id, kind,
           minutes, ot_minutes, reason, actor_id)
         values ($1, $2, $3, 'set_minutes', $4, $5, 'Corrected after the supervisor called', $6)`,
        [owner.orgId, randomUUID(), randomUUID(), minutes, ot, owner.id],
      );
      return { code: undefined, constraint: undefined };
    } catch (error) {
      const e = error as { code?: string; constraint?: string };
      return { code: e.code, constraint: e.constraint };
    } finally {
      await db.query("rollback");
    }
  }

  it("refuses 1,000 worked plus 441 overtime minutes, and takes 1,000 plus 440", async () => {
    expect(await correction(1000, 441)).toEqual({
      code: "23514",
      constraint: "timesheet_corrections_day_total",
    });
    expect(await correction(1000, 440)).toEqual({ code: undefined, constraint: undefined });
  });
});
