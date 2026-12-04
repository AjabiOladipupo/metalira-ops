/**
 * Phase 6 "done when" and slice 6.6 receipts, against the real database (migrations
 * 20261127160000_payments_matching and 20261127180000_receipts), through the server's own steps:
 * - The accept line: the golden October work is drafted and INV-0412, INV-0413 and INV-0414 are
 *   posted through the real functions; Finance imports fixtures/statements/generic-october-2026.csv
 *   and, with no further action, INV-0412 is Paid by the exact match, receipt RCT-0001 exists for
 *   its payment (issued by the server), its PDF is in the private bucket and recorded, and its email
 *   is an invoice_sends row of kind receipt naming the receipt (Mailpit isn't in this job, so the
 *   outcome is "not configured"; tests/e2e/collections-done-when.spec.ts reads the real email).
 *   INV-0414 (net of WHT) and INV-0413 (part payment) wait in Suggested.
 * - Receipts: Accept issues RCT-0002 naming the WHT; the part payment issues RCT-0003 saying what is
 *   still due; reversing its allocation cancels RCT-0003 (the receipt stays as written, the list
 *   shows Cancelled) and allocating the money again issues RCT-0004, which replaces it. A refused
 *   confirmation gives its number back: the numbers have no gaps.
 * - Kept as written: receipts, their lines, cancellations and documents refuse updates, deletes
 *   and truncation for everyone, the database owner in replica mode included; signed-in users have
 *   no write grant. Only the server records PDFs and claims receipt emails.
 * - Roles: owner, admin and Finance read receipts; operations managers, hr and line managers read
 *   none; only the owner and Finance open a receipt's PDF (audited).
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  allocatePaymentSpec,
  confirmPaymentSpec,
  keepAsCreditSpec,
  matchStatementCredits,
  reverseAllocationSpec,
} from "@/server/business/collections/payments";
import {
  cancelledReceiptPdfPath,
  cancelledReceiptPdfSpec,
  downloadReceiptPdfSpec,
  loadStoredReceipt,
  retryReceipts,
  sendReceipt,
} from "@/server/business/collections/receipts";
import { createDraftsSpec, postInvoiceSpec } from "@/server/business/invoicing/invoices";
import { MutationError, runMutation } from "@/server/identity/mutate";
import type { Database } from "@/types/db";

import { statementCsv } from "./helpers/payout-matches";
import { fixtureBytes, recordImport } from "./helpers/statements";
import { seedGoldenUnbilled, type GoldenUnbilled } from "./helpers/unbilled";
import {
  adminClient,
  type Client,
  createTenantUser,
  createTestUser,
  insertMembership,
  loadLocalEnv,
  pgClient,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

type Role = Database["public"]["Enums"]["membership_role"];

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let finance: TestUser;
let adminUser: TestUser;
let ops: TestUser;
let hr: TestUser;
let seed: GoldenUnbilled;
let importId: string;
let accountId: string;
const inv: Record<"412" | "413" | "414", string> = { "412": "", "413": "", "414": "" };

async function addMember(user: TestUser, role: Role) {
  const { error } = await insertMembership(admin, {
    organisation_id: owner.orgId,
    user_id: user.id,
    role,
  });
  expect(error).toBeNull();
}

const ctxOf = (user: TestUser, role: Role) => ({
  supabase: user.client,
  userId: user.id,
  organisationId: owner.orgId,
  role,
});

async function refusedCode(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
    return undefined;
  } catch (error) {
    if (error instanceof MutationError) {
      return (error.cause as { code?: string } | undefined)?.code ?? error.code;
    }
    return (error as { code?: string }).code;
  }
}

async function lineByNarration(narration: string, importOf = importId) {
  const { rows } = await db.query<{ id: string; status: string }>(
    `select id::text, status from public.bank_statement_lines
     where organisation_id = $1 and import_id = $2 and narration = $3 order by position limit 1`,
    [owner.orgId, importOf, narration],
  );
  return rows[0]!;
}

/** Imports CSV bytes for the company and runs the server's matching step. */
async function importAndMatch(bytes: Buffer): Promise<string> {
  const made = await recordImport(admin, owner.orgId, accountId, finance.id, bytes);
  if (made.error) throw new Error(`import: ${made.error.message}`);
  await matchStatementCredits(finance.client, owner.orgId, made.importId);
  return made.importId;
}

async function latestLevel(lineId: string) {
  const { rows } = await db.query<{ level: string }>(
    `select level from public.match_proposals where statement_line_id = $1
     order by made_at desc, id desc limit 1`,
    [lineId],
  );
  return rows[0]?.level;
}

interface ReceiptRow {
  id: string;
  number: string;
  payment_id: string;
  issued_by: string | null;
  replaces_receipt_id: string | null;
  cancelled: boolean;
}

async function receipts(): Promise<ReceiptRow[]> {
  const { rows } = await db.query<ReceiptRow>(
    `select r.id::text, r.number, r.payment_id::text, r.issued_by::text,
       r.replaces_receipt_id::text,
       exists (select 1 from public.receipt_cancellations c where c.receipt_id = r.id) as cancelled
     from public.receipts r where r.organisation_id = $1 order by r.number_value`,
    [owner.orgId],
  );
  return rows;
}

async function linesOf(receiptId: string) {
  const { rows } = await db.query(
    `select invoice_number, amount_kobo::text as amount, wht_kobo::text as wht,
       outstanding_after_kobo::text as after
     from public.receipt_lines where receipt_id = $1 order by position`,
    [receiptId],
  );
  return rows;
}

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("rct-owner", "Receipts Org");
  finance = await createTestUser("rct-fin");
  adminUser = await createTestUser("rct-admin");
  ops = await createTestUser("rct-ops");
  hr = await createTestUser("rct-hr");
  await addMember(finance, "finance");
  await addMember(adminUser, "admin");
  await addMember(ops, "ops_manager");
  await addMember(hr, "hr");
  seed = await seedGoldenUnbilled(owner.orgId, { forPosting: { ownerId: owner.id } });
  const { rows: today } = await db.query<{ d: string }>("select private.org_today($1)::text as d", [
    owner.orgId,
  ]);
  await runMutation(ctxOf(finance, "finance"), createDraftsSpec, {
    upTo: "2026-10-31",
    clientIds: [seed.coastline.clientId, seed.marina.clientId, seed.greenfield.clientId].join(","),
  });
  for (const [contractId, n] of [
    [seed.coastline.contractId, "412"],
    [seed.marina.contractId, "413"],
    [seed.greenfield.contractId, "414"],
  ] as const) {
    const { rows } = await db.query<{ id: string; sha: string }>(
      `select id::text, inputs_sha256 as sha from public.invoices
       where organisation_id = $1 and contract_id = $2 and lifecycle = 'draft'`,
      [owner.orgId, contractId],
    );
    const posted = await runMutation(ctxOf(finance, "finance"), postInvoiceSpec, {
      invoiceId: rows[0]!.id,
      expectedSha: rows[0]!.sha,
      issueDate: today[0]!.d,
    });
    expect(posted.number).toBe(`INV-0${n}`);
    inv[n] = rows[0]!.id;
  }
  const { rows: acct } = await db.query<{ id: string }>(
    `select id::text from public.organisation_bank_accounts
     where organisation_id = $1 and status = 'active' limit 1`,
    [owner.orgId],
  );
  accountId = acct[0]!.id;
  // Finance imports the October statement; the server's step runs with nobody touching it.
  const made = await recordImport(
    admin,
    owner.orgId,
    accountId,
    finance.id,
    fixtureBytes("generic-october-2026.csv"),
  );
  if (made.error) throw new Error(`import: ${made.error.message}`);
  importId = made.importId;
  const result = await matchStatementCredits(finance.client, owner.orgId, importId);
  expect(result).toEqual({ confirmed: 1, suggested: 2, unmatched: 3 });
}, 240_000);

afterAll(async () => {
  await db?.end();
});

describe("Phase 6 done when", () => {
  it("pays INV-0412 by its exact match and issues RCT-0001 with nobody touching it", async () => {
    const { rows: bal } = await db.query(
      `select private.invoice_outstanding($1, $2)::text as outstanding`,
      [owner.orgId, inv["412"]],
    );
    expect(bal[0]).toEqual({ outstanding: "0" });
    const coastline = await lineByNarration("TRF/COASTLINE LOGISTICS NIG LTD/INV-0412");
    expect(coastline.status).toBe("matched");
    const { rows: pay } = await db.query<{ id: string; confirmation: string }>(
      `select id::text, confirmation from public.payments where statement_line_id = $1`,
      [coastline.id],
    );
    expect(pay[0]!.confirmation).toBe("auto");

    const all = await receipts();
    expect(all).toHaveLength(1);
    const rct = all[0]!;
    expect(rct).toMatchObject({
      number: "RCT-0001",
      payment_id: pay[0]!.id,
      issued_by: null,
      cancelled: false,
    });
    expect(await linesOf(rct.id)).toEqual([
      { invoice_number: "INV-0412", amount: "64231250", wht: "0", after: "0" },
    ]);
    const { rows: head } = await db.query(
      `select amount_kobo::text as amount, bank_name, account_last4, client_legal_name
       from public.receipts where id = $1`,
      [rct.id],
    );
    expect(head[0]).toEqual({
      amount: "64231250",
      bank_name: "GTBank",
      account_last4: "4410",
      client_legal_name: "Coastline Logistics",
    });
  });

  it("makes RCT-0001's PDF in the private bucket and emails it through the billing caps", async () => {
    const { rows: rct } = await db.query<{ id: string }>(
      `select id::text from public.receipts where organisation_id = $1 and number = 'RCT-0001'`,
      [owner.orgId],
    );
    const id = rct[0]!.id;
    const { rows: docs } = await db.query<{ storage_path: string; size_bytes: number }>(
      `select storage_path, size_bytes from public.receipt_documents where receipt_id = $1`,
      [id],
    );
    expect(docs).toHaveLength(1);
    expect(docs[0]!.storage_path).toBe(`${owner.orgId}/receipts/${id}.pdf`);
    const file = await admin.storage.from("invoices").download(docs[0]!.storage_path);
    expect(file.error).toBeNull();
    const bytes = Buffer.from(await file.data!.arrayBuffer());
    expect(bytes.subarray(0, 4).toString()).toBe("%PDF");
    expect(bytes.length).toBe(docs[0]!.size_bytes);

    const { rows: sends } = await db.query(
      `select s.kind, s.status, s.sent_by, s.receipt_id::text as receipt, s.invoice_id = $2 as first_invoice,
         s.cc_invoice_email
       from public.invoice_sends s where s.organisation_id = $1 and s.kind = 'receipt'`,
      [owner.orgId, inv["412"]],
    );
    expect(sends).toHaveLength(1);
    expect(sends[0]).toMatchObject({
      kind: "receipt",
      sent_by: null,
      receipt: id,
      first_invoice: true,
    });
    expect(["sent", "not_configured"]).toContain(sends[0]!.status);
    // The server never sends the same receipt twice.
    const { issueReceiptDocuments } = await import("@/server/business/collections/receipts");
    await issueReceiptDocuments(owner.orgId, [(await receipts())[0]!.payment_id]);
    const { rows: again } = await db.query(
      `select count(*)::int as n from public.invoice_sends where receipt_id = $1`,
      [id],
    );
    expect(again[0]!.n).toBe(1);
  });

  it("leaves the net-of-WHT and part payments waiting in Suggested", async () => {
    for (const [narration, level] of [
      ["GREENFIELD ESTATES LTD INV 0414 OCT", "high"],
      ["MARINA HOLDINGS PART PYMT INV0413", "medium"],
    ] as const) {
      const line = await lineByNarration(narration);
      expect(line.status).toBe("new");
      expect(await latestLevel(line.id)).toBe(level);
    }
  });
});

describe("receipts for people's decisions", () => {
  let marinaPayment = "";

  it("Accept on INV-0414 issues RCT-0002 naming the ₦7,920 WHT", async () => {
    // RCT-0002 is issued while the company doesn't email receipts (role parity review M1, below).
    await db.query(`update public.organisations set auto_email_receipts = false where id = $1`, [
      owner.orgId,
    ]);
    const greenfield = await lineByNarration("GREENFIELD ESTATES LTD INV 0414 OCT");
    await runMutation(ctxOf(finance, "finance"), confirmPaymentSpec, {
      lineId: greenfield.id,
      invoice1: inv["414"],
      amount1: "417780.00",
      wht1: "7920.00",
    });
    const r = (await receipts()).find((x) => x.number === "RCT-0002")!;
    expect(r.issued_by).toBe(finance.id);
    expect(await linesOf(r.id)).toEqual([
      { invoice_number: "INV-0414", amount: "41778000", wht: "792000", after: "0" },
    ]);
  });

  it("a receipt issued with emailing off is recorded as off and never sent later (review M1)", async () => {
    const r = (await receipts()).find((x) => x.number === "RCT-0002")!;
    const sendsOf = async () =>
      (
        await db.query<{
          status: string;
          recipients: number;
          contacts: number;
          sent_by: string | null;
        }>(
          `select status, recipients, cardinality(contact_ids)::int as contacts, sent_by::text
           from public.invoice_sends where receipt_id = $1 order by created_at`,
          [r.id],
        )
      ).rows;
    expect(await sendsOf()).toEqual([{ status: "off", recipients: 0, contacts: 0, sent_by: null }]);
    // The company switches receipt emails on; the daily job and the server's own send skip it.
    await db.query(`update public.organisations set auto_email_receipts = true where id = $1`, [
      owner.orgId,
    ]);
    await retryReceipts();
    expect(await sendReceipt(owner.orgId, r.id, null)).toEqual({
      status: "skipped",
      reason: "already",
    });
    expect(await sendsOf()).toEqual([{ status: "off", recipients: 0, contacts: 0, sent_by: null }]);
    // Only a receipt's skipped server send is recorded as off: never an invoice's.
    await expect(
      db.query(
        `insert into public.invoice_sends (organisation_id, invoice_id, client_id, kind,
           contact_ids, cc_invoice_email, recipients, status)
         values ($1, $2, $3, 'invoice', '{}', false, 0, 'off')`,
        [owner.orgId, inv["414"], seed.greenfield.clientId],
      ),
    ).rejects.toMatchObject({ code: "MLINL" });
  });

  it("a refused confirmation gives its receipt number back", async () => {
    const marina = await lineByNarration("MARINA HOLDINGS PART PYMT INV0413");
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(finance, "finance"), confirmPaymentSpec, {
          lineId: marina.id,
          invoice1: inv["413"],
          amount1: "100,000",
        }),
      ),
    ).toBe("MLMA3");
  });

  it("the part payment issues RCT-0003 saying ₦249,350 is still due", async () => {
    const marina = await lineByNarration("MARINA HOLDINGS PART PYMT INV0413");
    const made = await runMutation(ctxOf(finance, "finance"), confirmPaymentSpec, {
      lineId: marina.id,
      invoice1: inv["413"],
      amount1: "200,000",
    });
    marinaPayment = made.paymentId;
    const r = (await receipts()).find((x) => x.number === "RCT-0003")!;
    expect(r.payment_id).toBe(marinaPayment);
    expect(await linesOf(r.id)).toEqual([
      { invoice_number: "INV-0413", amount: "20000000", wht: "0", after: "24935000" },
    ]);
  });

  it("reversing the allocation cancels RCT-0003, which stays; allocating again issues RCT-0004", async () => {
    const before = (await receipts()).find((x) => x.number === "RCT-0003")!;
    const { rows: before3 } = await db.query(
      `select to_jsonb(r) - 'id' as row from public.receipts r where r.id = $1`,
      [before.id],
    );
    const { rows: alloc } = await db.query<{ id: string }>(
      `select id::text from public.payment_allocations where payment_id = $1 and entry = 'allocation'`,
      [marinaPayment],
    );
    await runMutation(ctxOf(finance, "finance"), reverseAllocationSpec, {
      allocationId: alloc[0]!.id,
      reason: "Wrong invoice",
    });
    const cancelled = (await receipts()).find((x) => x.number === "RCT-0003")!;
    expect(cancelled.cancelled).toBe(true);
    const { rows: cancel } = await db.query(
      `select reason, actor_id::text as actor, reversal_id is not null as by_reversal
       from public.receipt_cancellations where receipt_id = $1`,
      [before.id],
    );
    expect(cancel).toEqual([{ reason: "Wrong invoice", actor: finance.id, by_reversal: true }]);
    const { rows: after3 } = await db.query(
      `select to_jsonb(r) - 'id' as row from public.receipts r where r.id = $1`,
      [before.id],
    );
    expect(after3).toEqual(before3);
    expect((await receipts()).filter((x) => !x.cancelled).map((x) => x.number)).toEqual([
      "RCT-0001",
      "RCT-0002",
    ]);

    await runMutation(ctxOf(finance, "finance"), allocatePaymentSpec, {
      paymentId: marinaPayment,
      invoice1: inv["413"],
      amount1: "200,000",
      reason: "Right invoice after all",
    });
    const all = await receipts();
    const r4 = all.find((x) => x.number === "RCT-0004")!;
    expect(r4).toMatchObject({ replaces_receipt_id: before.id, cancelled: false });
    expect(await linesOf(r4.id)).toEqual([
      { invoice_number: "INV-0413", amount: "20000000", wht: "0", after: "24935000" },
    ]);
    // Numbers have no gaps, the refused confirmation's included.
    expect(all.map((x) => x.number)).toEqual(["RCT-0001", "RCT-0002", "RCT-0003", "RCT-0004"]);
  });

  it("reversing part of a payment issues a replacement for what still stands", async () => {
    const imp = await importAndMatch(
      statementCsv([{ narration: "MARINA TOWERS BAL INV0413", creditKobo: 30_000_000n }]),
    );
    const line = await lineByNarration("MARINA TOWERS BAL INV0413", imp);
    const paid = await runMutation(ctxOf(finance, "finance"), confirmPaymentSpec, {
      lineId: line.id,
      invoice1: inv["413"],
      amount1: "249,350",
      creditKept: "50,650",
    });
    const r5 = (await receipts()).find((x) => x.number === "RCT-0005")!;
    expect(r5.payment_id).toBe(paid.paymentId);
    const { rows: alloc } = await db.query<{ id: string }>(
      `select id::text from public.payment_allocations where payment_id = $1 and entry = 'allocation'`,
      [paid.paymentId],
    );
    await runMutation(ctxOf(finance, "finance"), reverseAllocationSpec, {
      allocationId: alloc[0]!.id,
      reason: "Paid twice by mistake",
    });
    const all = await receipts();
    expect(all.find((x) => x.number === "RCT-0005")!.cancelled).toBe(true);
    const r6 = all.find((x) => x.number === "RCT-0006")!;
    expect(r6).toMatchObject({ replaces_receipt_id: r5.id, cancelled: false });
    expect(await linesOf(r6.id)).toEqual([]);
    const { rows } = await db.query(
      `select allocated_kobo::text as allocated, credit_kept_kobo::text as credit
       from public.receipts where id = $1`,
      [r6.id],
    );
    expect(rows[0]).toEqual({ allocated: "0", credit: "5065000" });
  });

  it("a confirmation rolled back after numbering gives the number back", async () => {
    const imp = await importAndMatch(
      statementCsv([{ narration: "TRANSFER 5555 MARINA", creditKobo: 1_000_000n }]),
    );
    const line = await lineByNarration("TRANSFER 5555 MARINA", imp);
    await db.query("begin");
    await db.query(
      `select private.apply_payment($1, $2, $3, '[]'::jsonb, '1000000', $4, 'Rolled back')`,
      [owner.orgId, line.id, seed.marina.clientId, finance.id],
    );
    const { rows: inside } = await db.query<{ number: string }>(
      `select number from public.receipts where organisation_id = $1 order by number_value desc limit 1`,
      [owner.orgId],
    );
    expect(inside[0]!.number).toBe("RCT-0007");
    await db.query("rollback");

    // Keep as credit: the same number again; a receipt that pays no invoice isn't emailed.
    const kept = await runMutation(ctxOf(finance, "finance"), keepAsCreditSpec, {
      lineId: line.id,
      clientId: seed.marina.clientId,
      reason: "Advance for November",
    });
    const r7 = (await receipts()).find((x) => x.number === "RCT-0007")!;
    expect(r7.payment_id).toBe(kept.paymentId);
    expect(await linesOf(r7.id)).toEqual([]);
    const { rows: sends } = await db.query(
      `select count(*)::int as n from public.invoice_sends where receipt_id = $1`,
      [r7.id],
    );
    expect(sends[0]!.n).toBe(0);
    const { rows: docs } = await db.query(
      `select count(*)::int as n from public.receipt_documents where receipt_id = $1`,
      [r7.id],
    );
    expect(docs[0]!.n).toBe(1);
    expect((await receipts()).map((x) => x.number)).toEqual([
      "RCT-0001",
      "RCT-0002",
      "RCT-0003",
      "RCT-0004",
      "RCT-0005",
      "RCT-0006",
      "RCT-0007",
    ]);
  });
});

describe("kept as written", () => {
  it("refuses changes to receipts, lines, cancellations and documents for everyone", async () => {
    for (const table of [
      "receipts",
      "receipt_lines",
      "receipt_cancellations",
      "receipt_documents",
    ]) {
      for (const sql of [
        `update public.${table} set organisation_id = organisation_id where organisation_id = $1`,
        `delete from public.${table} where organisation_id = $1`,
      ]) {
        await db.query("begin");
        await db.query("set local session_replication_role = replica");
        const refused = await db.query(sql, [owner.orgId]).then(
          () => null,
          (e: { code?: string }) => e.code,
        );
        await db.query("rollback");
        expect(refused, `${table}: ${sql}`).toBe("MLRT1");
      }
      const truncated = await db.query(`truncate public.${table} cascade`).then(
        () => null,
        (e: { code?: string }) => e.code,
      );
      expect(truncated).not.toBeNull();
    }
    // Without the functions' flag, even the database owner can't insert one.
    const forgedInsert = await db
      .query(
        `insert into public.receipt_cancellations (organisation_id, receipt_id, reason, actor_id)
         select organisation_id, id, 'Forged', $2 from public.receipts
         where organisation_id = $1 limit 1`,
        [owner.orgId, owner.id],
      )
      .then(
        () => null,
        (e: { code?: string }) => e.code,
      );
    expect(forgedInsert).toBe("MLRT1");
    const forged = await finance.client
      .from("receipts")
      .update({ amount_kobo: 1 })
      .eq("organisation_id", owner.orgId);
    expect(forged.error?.code).toBe("42501");
  });

  it("lets only the server record PDFs and claim receipt emails", async () => {
    const [r] = await receipts();
    const record = await finance.client.rpc("record_receipt_document", {
      p_organisation_id: owner.orgId,
      p_receipt_id: r!.id,
      p_actor: finance.id,
      p_sha256: "a".repeat(64),
      p_size_bytes: 10,
    });
    expect(record.error?.code).toBe("42501");
    const claim = await finance.client.rpc("claim_receipt_email", {
      p_organisation_id: owner.orgId,
      p_receipt_id: r!.id,
      p_contact_ids: [],
      p_cc_invoice_email: false,
      p_actor: finance.id,
      p_company_cap: 1000,
      p_client_cap: 1000,
      p_platform_cap: 1000,
    });
    expect(claim.error?.code).toBe("42501");
    // A cancelled receipt is never emailed.
    const cancelled = (await receipts()).find((x) => x.cancelled)!;
    const refused = await admin.rpc("claim_receipt_email", {
      p_organisation_id: owner.orgId,
      p_receipt_id: cancelled.id,
      p_contact_ids: [],
      p_cc_invoice_email: false,
      p_actor: null as unknown as string,
      p_company_cap: 1000,
      p_client_cap: 1000,
      p_platform_cap: 1000,
    });
    expect(refused.error?.code).toBe("MLRT3");
  });
});

describe("who reads receipts", () => {
  it("owner, admin and Finance read them; others read none", async () => {
    for (const [user, n] of [
      [owner, 7],
      [adminUser, 7],
      [finance, 7],
      [ops, 0],
      [hr, 0],
    ] as const) {
      const { data, error } = await user.client
        .from("receipts")
        .select("id")
        .eq("organisation_id", owner.orgId);
      expect(error).toBeNull();
      expect(data, user.id).toHaveLength(n);
    }
  });

  it("only the owner and Finance open a receipt's PDF, and it is audited", async () => {
    const [r] = await receipts();
    const denied = await adminUser.client.rpc("open_receipt_document", {
      p_organisation_id: owner.orgId,
      p_receipt_id: r!.id,
    });
    expect(denied.error?.code).toBe("42501");
    const link = await runMutation(ctxOf(finance, "finance"), downloadReceiptPdfSpec, {
      receiptId: r!.id,
    });
    expect(link.ok).toBe(true);
    const { rows } = await db.query(
      `select count(*)::int as n from public.audit_log
       where organisation_id = $1 and action = 'receipt.pdf_downloaded' and entity_id = $2`,
      [owner.orgId, r!.id],
    );
    expect(rows[0]!.n).toBe(1);
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(adminUser, "admin"), downloadReceiptPdfSpec, { receiptId: r!.id }),
      ),
    ).toBe("forbidden");
  });

  it("an operations manager reads invoice sends but no receipt sends (slice 6.10)", async () => {
    const { rows } = await db.query<{ kind: string; n: number }>(
      `select kind, count(*)::int as n from public.invoice_sends
       where organisation_id = $1 group by kind order by kind`,
      [owner.orgId],
    );
    const receiptSends = rows.find((r) => r.kind === "receipt")?.n ?? 0;
    expect(receiptSends).toBeGreaterThan(0);
    const read = async (user: typeof ops, kind: string) => {
      const { data, error } = await user.client
        .from("invoice_sends")
        .select("id")
        .eq("organisation_id", owner.orgId)
        .eq("kind", kind);
      expect(error).toBeNull();
      return data?.length ?? 0;
    };
    expect(await read(ops, "receipt")).toBe(0);
    expect(await read(finance, "receipt")).toBe(receiptSends);
    expect(await read(adminUser, "receipt")).toBe(receiptSends);
    expect(await read(hr, "receipt")).toBe(0);
    const invoiceSends = rows.find((r) => r.kind === "invoice")?.n ?? 0;
    expect(await read(ops, "invoice")).toBe(invoiceSends);
  });

  it("a cancelled receipt downloads as a marked copy, audited; a replacement names it (slice 6.10)", async () => {
    const all = await receipts();
    const r3 = all.find((x) => x.number === "RCT-0003")!;
    const r4 = all.find((x) => x.number === "RCT-0004")!;
    const link = await runMutation(ctxOf(finance, "finance"), downloadReceiptPdfSpec, {
      receiptId: r3.id,
    });
    expect(link).toEqual({ ok: true, url: cancelledReceiptPdfPath(r3.id) });
    const copy = await runMutation(ctxOf(finance, "finance"), cancelledReceiptPdfSpec, {
      receiptId: r3.id,
    });
    expect(copy.ok).toBe(true);
    if (copy.ok) {
      expect(Buffer.from(copy.bytes.slice(0, 5)).toString("latin1")).toBe("%PDF-");
      expect(copy.fileName).toBe("RCT-0003-cancelled.pdf");
    }
    const { rows } = await db.query(
      `select count(*)::int as n from public.audit_log
       where organisation_id = $1 and action = 'receipt.pdf_downloaded' and entity_id = $2`,
      [owner.orgId, r3.id],
    );
    expect(rows[0]!.n).toBe(1);
    // A receipt that stands has no marked copy, and only the owner and Finance get one.
    expect(
      await runMutation(ctxOf(finance, "finance"), cancelledReceiptPdfSpec, { receiptId: r4.id }),
    ).toEqual({ ok: false, reason: "not_cancelled" });
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(adminUser, "admin"), cancelledReceiptPdfSpec, { receiptId: r3.id }),
      ),
    ).toBe("forbidden");
    const stored3 = await loadStoredReceipt(admin, owner.orgId, r3.id);
    expect(stored3.document.cancelledOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const stored4 = await loadStoredReceipt(admin, owner.orgId, r4.id);
    expect(stored4.document.replacesNumber).toBe("RCT-0003");
    expect(stored4.document.cancelledOn).toBeNull();
  });
});

describe("receipts recorded as off after a failed send (migration review L2)", () => {
  it("a receipt whose only send failed is backfilled as off and never sent once emails are on", async () => {
    const marinaPayment = (await receipts()).find((x) => x.number === "RCT-0006")!.payment_id;
    // Marina has no contact when the money is allocated, so the server's own send records nothing.
    await db.query(
      `update public.client_contacts set status = 'removed'
       where organisation_id = $1 and client_id = $2`,
      [owner.orgId, seed.marina.clientId],
    );
    const before = new Set((await receipts()).map((x) => x.id));
    await runMutation(ctxOf(finance, "finance"), allocatePaymentSpec, {
      paymentId: marinaPayment,
      invoice1: inv["413"],
      amount1: "100,000",
      reason: "Part of the balance",
    });
    const r = (await receipts()).find((x) => !before.has(x.id))!;
    expect(await linesOf(r.id)).toHaveLength(1);
    const sendsOf = async () =>
      (
        await db.query<{ status: string }>(
          `select status from public.invoice_sends where receipt_id = $1 order by created_at, id`,
          [r.id],
        )
      ).rows.map((x) => x.status);
    expect(await sendsOf()).toEqual([]);

    // A new contact, then a person's "Send again" that fails.
    const { rows: contact } = await db.query<{ id: string }>(
      `insert into public.client_contacts (organisation_id, client_id, name, email, role, is_primary)
       values ($1, $2, 'Accounts', 'accounts-marina@example.com', 'billing', true)
       returning id::text`,
      [owner.orgId, seed.marina.clientId],
    );
    const claimed = await admin.rpc("claim_receipt_email", {
      p_organisation_id: owner.orgId,
      p_receipt_id: r.id,
      p_contact_ids: [contact[0]!.id],
      p_cc_invoice_email: false,
      p_actor: finance.id,
      p_company_cap: 30,
      p_client_cap: 20,
      p_platform_cap: 60,
    });
    expect(claimed.error).toBeNull();
    const sendId = (claimed.data as { send_id: string }).send_id;
    const finished = await admin.rpc("finish_invoice_send", {
      p_organisation_id: owner.orgId,
      p_send_id: sendId,
      p_status: "failed",
      p_message_id: null as unknown as string,
      p_error_name: "TestFailure",
    });
    expect(finished.error).toBeNull();
    expect(await sendsOf()).toEqual(["failed"]);

    // The company switches receipt emails off; the backfill records the receipt as off, once.
    await db.query(`update public.organisations set auto_email_receipts = false where id = $1`, [
      owner.orgId,
    ]);
    const { rows: first } = await db.query<{ n: number }>(
      `select private.backfill_receipts_off(15) as n`,
    );
    expect(first[0]!.n).toBeGreaterThanOrEqual(1);
    expect(await sendsOf()).toEqual(["failed", "off"]);
    await db.query(`select private.backfill_receipts_off(15)`);
    expect(await sendsOf()).toEqual(["failed", "off"]);

    // Emails on again: the daily job and the server's own send skip it.
    await db.query(`update public.organisations set auto_email_receipts = true where id = $1`, [
      owner.orgId,
    ]);
    await retryReceipts();
    expect(await sendReceipt(owner.orgId, r.id, null)).toEqual({
      status: "skipped",
      reason: "already",
    });
    expect(await sendsOf()).toEqual(["failed", "off"]);
    // The secret key can't run the backfill.
    const { rows: grants } = await db.query<{ ok: boolean }>(
      `select has_function_privilege('service_role', 'private.backfill_receipts_off(integer)', 'execute') as ok`,
    );
    expect(grants[0]!.ok).toBe(false);
  });
});
