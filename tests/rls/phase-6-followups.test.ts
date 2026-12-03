/**
 * Slice 6.10 follow-up (PR #121's review lows) against the real database:
 * - Receipts (MLRT7): a payment that would stand on a 51st invoice is refused in plain words when
 *   it is allocated again (one call allocates at most 50), nothing is written and no receipt
 *   number is used: the next receipt takes the next number.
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
  /** The company's receipts in number order, with their line counts and whether cancelled. */
  async function receipts() {
    const { rows } = await db.query<{ number: string; lines: number; cancelled: boolean }>(
      `select r.number,
         (select count(*)::int from public.receipt_lines l where l.receipt_id = r.id) as lines,
         exists (select 1 from public.receipt_cancellations c where c.receipt_id = r.id)
           as cancelled
       from public.receipts r where r.organisation_id = $1 order by r.number_value`,
      [owner.orgId],
    );
    return rows;
  }

  async function standingAllocations(): Promise<number> {
    const { rows } = await db.query<{ n: number }>(
      `select count(*)::int as n from (
         select invoice_id from public.payment_allocations where organisation_id = $1
         group by invoice_id having sum(amount_kobo) > 0) s`,
      [owner.orgId],
    );
    return rows[0]!.n;
  }

  async function receiptNextValue(): Promise<string | undefined> {
    const { rows } = await db.query<{ v: string }>(
      `select next_value::text as v from public.billing_sequences
       where organisation_id = $1 and kind = 'receipt'`,
      [owner.orgId],
    );
    return rows[0]?.v;
  }

  it("refuses a 51st invoice on one payment's receipt, using no receipt number", async () => {
    // One call allocates at most 50 invoices, so a payment reaches 51 by allocating again after a
    // reversal: 50 paid in full, #1 reversed, then #1 and #51 half each.
    const made = await recordImport(
      admin,
      owner.orgId,
      accountId,
      owner.id,
      statementCsv([
        {
          date: lagosToday(),
          narration: "RECEIPT LIMIT BULK PAYMENT",
          creditKobo: INVOICE_KOBO * 50n,
        },
      ]),
    );
    expect(made.error).toBeNull();
    const { rows: lines } = await db.query<{ id: string }>(
      `select id::text from public.bank_statement_lines
       where organisation_id = $1 and narration = 'RECEIPT LIMIT BULK PAYMENT'`,
      [owner.orgId],
    );
    const confirmed = await owner.client.rpc("confirm_payment", {
      p_organisation_id: owner.orgId,
      p_line_id: lines[0]!.id,
      p_client_id: clientId,
      p_allocations: allocations(invoiceIds.slice(0, 50)),
      p_credit_kept_kobo: "0",
    });
    expect(confirmed.error).toBeNull();
    const paymentId = confirmed.data!;
    expect(await receipts()).toEqual([{ number: "RCT-0001", lines: 50, cancelled: false }]);

    const { rows: first } = await db.query<{ id: string }>(
      `select id::text from public.payment_allocations
       where organisation_id = $1 and payment_id = $2 and invoice_id = $3 and entry = 'allocation'`,
      [owner.orgId, paymentId, invoiceIds[0]],
    );
    const reversed = await owner.client.rpc("reverse_allocation", {
      p_organisation_id: owner.orgId,
      p_allocation_id: first[0]!.id,
      p_reason: "Allocated to the wrong invoice",
    });
    expect(reversed.error).toBeNull();
    // RCT-0001 is cancelled and RCT-0002 lists the 49 that stand.
    expect(await receipts()).toEqual([
      { number: "RCT-0001", lines: 50, cancelled: true },
      { number: "RCT-0002", lines: 49, cancelled: false },
    ]);
    expect(await receiptNextValue()).toBe("3");

    const half = (INVOICE_KOBO / 2n).toString();
    const refused = await owner.client.rpc("allocate_payment", {
      p_organisation_id: owner.orgId,
      p_payment_id: paymentId,
      p_allocations: [invoiceIds[0]!, invoiceIds[50]!].map((id) => ({
        invoice_id: id,
        amount_kobo: half,
        wht_kobo: "0",
        vat_withheld_kobo: "0",
      })),
      p_credit_kept_kobo: "0",
    });
    expect(refused.error?.code).toBe("MLRT7");
    expect(refused.error?.message).toMatch(/^One payment can pay at most 50 invoices/);

    // Nothing was written: still 49 invoices, RCT-0002 stands, and no receipt number was used.
    expect(await standingAllocations()).toBe(49);
    expect(await receipts()).toEqual([
      { number: "RCT-0001", lines: 50, cancelled: true },
      { number: "RCT-0002", lines: 49, cancelled: false },
    ]);
    expect(await receiptNextValue()).toBe("3");

    // Allocating the freed money to one invoice works and takes the next number, RCT-0003.
    const allocated = await owner.client.rpc("allocate_payment", {
      p_organisation_id: owner.orgId,
      p_payment_id: paymentId,
      p_allocations: allocations([invoiceIds[50]!]),
      p_credit_kept_kobo: "0",
    });
    expect(allocated.error).toBeNull();
    expect((await receipts()).at(-1)).toEqual({ number: "RCT-0003", lines: 50, cancelled: false });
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
