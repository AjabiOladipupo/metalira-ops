/**
 * Slice 6.4c: bank charges split into statement lines of their own, against the real database
 * (migration 20261127210000_statement_charge_lines), through the server's own steps.
 * - A row whose settlement amount folds in a charge (Moniepoint: debit = amount + charge, credit
 *   = amount − charge) is stored as two lines at one position: the transaction (part main, kind
 *   transaction) at its own amount and the charge (part charge, kind bank_charge). The database
 *   works out the same line hashes as the TypeScript twin.
 * - A payroll debit with a ₦50 charge is matched to its bank file by the exact rule with nobody
 *   touching it; the charge stays new and is never matched (the automatic step skips it, a
 *   person's confirmation is refused, and so is the database owner's).
 * - part and kind are kept as written.
 * - The same file again is refused; an overlapping file skips both parts of each repeated row.
 * - The stored balance check agrees with the server's per-row check: rows whose own balances
 *   fail are stored, and the flag is failed although opening + credits − debits = closing.
 * - An invoice paid in full with a ₦50 charge on the way in is confirmed by the exact rule on
 *   what the client sent, and the invoice is paid.
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { lagosToday } from "@/lib/dates";
import { hashStatementLines } from "@/lib/billing/statement-dedupe";
import { statementColumnMapSchema, type StatementColumnMap } from "@/lib/billing/statement-format";
import { parseStatementRows, statementLinesPayload } from "@/lib/billing/statement-parse";
import { matchStatementCredits } from "@/server/business/collections/payments";
import { loadDebitLine, loadMoneyOut } from "@/server/business/collections/payout-matches-data";
import { createDraftsSpec, postInvoiceSpec } from "@/server/business/invoicing/invoices";
import { runMutation } from "@/server/identity/mutate";
import { decodeCsvBytes, parseCsv } from "@/server/people/import/csv";
import type { Database, Json } from "@/types/db";

import { NET } from "./helpers/payout";
import { releasedRun } from "./helpers/payout-matches";
import { addActiveAccount, recordImport } from "./helpers/statements";
import { seedGoldenUnbilled } from "./helpers/unbilled";
import {
  adminClient,
  createTenantUser,
  createTestUser,
  loadLocalEnv,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
  insertMembership,
} from "./helpers/supabase";

type Role = Database["public"]["Enums"]["membership_role"];

let admin: Client;
let db: pg.Client;

/** Moniepoint's money columns in a CSV: amount (L), debit (N), credit (O), before, after, charge. */
const HEADER = "Date,Reference,Narration,Amount,Debit,Credit,Before,After,Charge";
const MAP: StatementColumnMap = statementColumnMapSchema.parse({
  version: 1,
  headerRow: 3,
  dateColumn: 0,
  dateOrder: "dmy",
  narrationColumn: 2,
  amount: { mode: "split", creditColumn: 5, debitColumn: 4 },
  balanceColumn: 7,
  balanceBeforeColumn: 6,
  transactionAmountColumn: 3,
  chargeColumn: 8,
  referenceColumn: 1,
  headers: HEADER.split(","),
});

interface Row {
  ref: string;
  narration: string;
  direction: "debit" | "credit";
  amountKobo: bigint;
  chargeKobo?: bigint;
  /** Kobo added to the balance after, to break the row's own check. */
  afterOff?: bigint;
}

const naira = (kobo: bigint) => {
  const sign = kobo < 0n ? "-" : "";
  const k = kobo < 0n ? -kobo : kobo;
  const whole = (k / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `"${sign}${whole}.${(k % 100n).toString().padStart(2, "0")}"`;
};

/** A statement in the CSV layout above, the rows in order from `openingKobo`, dated today. */
function chargedCsv(rows: readonly Row[], openingKobo = 5_000_000_000n): Buffer {
  const today = lagosToday();
  const date = `${today.slice(8, 10)}/${today.slice(5, 7)}/${today.slice(0, 4)}`;
  let balance = openingKobo;
  const lines = rows.map((r) => {
    const charge = r.chargeKobo ?? 0n;
    const debit = r.direction === "debit" ? r.amountKobo + charge : 0n;
    const credit = r.direction === "credit" ? r.amountKobo - charge : 0n;
    const before = balance;
    balance = before - debit + credit + (r.afterOff ?? 0n);
    return [
      date,
      r.ref,
      r.narration,
      naira(r.amountKobo),
      debit ? naira(debit) : "",
      credit ? naira(credit) : "",
      naira(before),
      naira(balance),
      naira(charge),
    ].join(",");
  });
  return Buffer.from(["Account Number,0123454410", "", HEADER, ...lines, ""].join("\r\n"), "utf8");
}

function parsed(bytes: Buffer) {
  const csv = parseCsv(decodeCsvBytes(bytes));
  if (!csv.ok) throw new Error("csv");
  const out = parseStatementRows(csv.rows, MAP);
  if (!out.ok) throw new Error(out.message);
  return out.statement;
}

async function linesOf(importId: string) {
  const { rows } = await db.query<{
    id: string;
    position: number;
    part: string;
    kind: string;
    direction: string;
    amount: string;
    balance: string;
    narration: string;
    status: string;
    line_hash: string;
  }>(
    `select id::text, position, part, kind, direction, amount_kobo::text as amount,
       balance_kobo::text as balance, narration, status, line_hash
     from public.bank_statement_lines where import_id = $1 order by position, part desc`,
    [importId],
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
});

afterAll(async () => {
  await db?.end();
});

describe("a payroll debit with a ₦50 charge", () => {
  let owner: TenantUser;
  let finance: TestUser;
  let accountId: string;
  let importId: string;
  let bytes: Buffer;
  const rows: Row[] = [
    {
      ref: "MPT0001",
      narration: "BULK TRF SALARY OCT 2026 PILOT FACILITY",
      direction: "debit",
      amountKobo: BigInt(NET * 2),
      chargeKobo: 5_000n,
    },
    { ref: "MPT0002", narration: "SMS ALERT CHARGES", direction: "debit", amountKobo: 150_000n },
    {
      ref: "MPT0003",
      narration: "TRANSFER FROM A CUSTOMER",
      direction: "credit",
      amountKobo: 1_000_000n,
      chargeKobo: 5_000n,
    },
  ];

  beforeAll(async () => {
    owner = await createTenantUser("charge-owner", "Charge Lines Org");
    finance = await createTestUser("charge-fin");
    const { error } = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: finance.id,
      role: "finance" as Role,
    });
    expect(error).toBeNull();
    accountId = await addActiveAccount(admin, owner);
    await releasedRun(admin, owner, finance, { count: 2 });
    bytes = chargedCsv(rows);
    const made = await recordImport(admin, owner.orgId, accountId, owner.id, bytes, { map: MAP });
    expect(made.error).toBeNull();
    importId = made.importId;
  }, 240_000);

  it("stores a charged row as the transaction and a bank charge at one position", async () => {
    const lines = await linesOf(importId);
    expect(lines.map((l) => [l.position, l.part, l.kind, l.direction, l.amount])).toEqual([
      [4, "main", "transaction", "debit", String(NET * 2)],
      [4, "charge", "bank_charge", "debit", "5000"],
      [5, "whole", "transaction", "debit", "150000"],
      [6, "main", "transaction", "credit", "1000000"],
      [6, "charge", "bank_charge", "debit", "5000"],
    ]);
    expect(lines[1]!.narration).toBe("Bank charge MPT0001");
    // The balances run on inside the row: the transaction's balance is the row's after + R.
    expect(BigInt(lines[0]!.balance)).toBe(BigInt(lines[1]!.balance) + 5_000n);
    // The database's hashes are the TypeScript twin's.
    const twin = hashStatementLines(accountId, parsed(bytes).lines);
    expect(lines.map((l) => l.line_hash)).toEqual(twin.map((t) => t.lineHash));

    const { rows: imp } = await db.query(
      `select lines_read, debit_count, debit_total_kobo::text as debits, credit_total_kobo::text
         as credits, balance_check, balance_failed_rows
       from public.bank_statement_imports where id = $1`,
      [importId],
    );
    expect(imp[0]).toEqual({
      lines_read: 5,
      debit_count: 4,
      debits: String(BigInt(NET * 2) + 5_000n + 150_000n + 5_000n),
      credits: "1000000",
      balance_check: "ok",
      balance_failed_rows: [],
    });
  });

  it("matches the transaction to its bank file with nobody touching it; the charge stays new", async () => {
    const r = await admin.rpc("auto_match_payout_debits", {
      p_organisation_id: owner.orgId,
      p_import_id: importId,
    });
    expect(r.error).toBeNull();
    // The salary transfer and the SMS debit are checked; the two charges are not.
    expect(r.data).toEqual({ checked: 2, matched: 1 });
    const lines = await linesOf(importId);
    expect(lines.map((l) => [l.position, l.part, l.status])).toEqual([
      [4, "main", "matched"],
      [4, "charge", "new"],
      [5, "whole", "new"],
      [6, "main", "new"],
      [6, "charge", "new"],
    ]);
    const { rows: matched } = await db.query(
      `select count(*)::int as n, sum(amount_kobo)::text as total from public.payout_item_matches
       where statement_line_id = $1`,
      [lines[0]!.id],
    );
    expect(matched[0]).toEqual({ n: 2, total: String(NET * 2) });
  });

  it("never offers a bank charge to a person matching money out", async () => {
    const [, charge, sms] = await linesOf(importId);
    expect(await loadDebitLine(finance.client, owner.orgId, charge!.id)).toBeNull();
    const out = await loadMoneyOut(finance.client, owner.orgId);
    const shown = [...out.unmatched, ...out.suggested.map((s) => s.line)].map((l) => l.id);
    // Debits waiting: the SMS debit only (the salary is matched; charges are never offered).
    expect(shown).toEqual([sms!.id]);
  });

  it("keeps part and kind as written, and a bank charge out of matched, for the database owner", async () => {
    const [, charge] = await linesOf(importId);
    for (const change of ["kind = 'transaction'", "part = 'whole'"]) {
      await db.query("begin");
      try {
        await db.query("select set_config('metalira.statement_line_change', $1, true)", [
          charge!.id,
        ]);
        const err = await db
          .query(`update public.bank_statement_lines set ${change} where id = $1`, [charge!.id])
          .then(
            () => null,
            (e: { code?: string }) => e,
          );
        expect(err?.code).toBe("MLBS7");
      } finally {
        await db.query("rollback");
      }
    }
    await db.query("begin");
    try {
      await db.query("select set_config('metalira.statement_line_change', $1, true)", [charge!.id]);
      const err = await db
        .query("update public.bank_statement_lines set status = 'matched' where id = $1", [
          charge!.id,
        ])
        .then(
          () => null,
          (e: { code?: string }) => e,
        );
      expect(err?.code).toBe("MLPM1");
    } finally {
      await db.query("rollback");
    }
  });

  it("refuses the same file again and skips both parts of each row an overlapping file repeats", async () => {
    const again = await recordImport(admin, owner.orgId, accountId, owner.id, bytes, { map: MAP });
    expect(again.error?.code).toBe("MLBS4");

    const overlap = chargedCsv([
      ...rows,
      {
        ref: "MPT0004",
        narration: "TRANSFER TO A SUPPLIER",
        direction: "debit",
        amountKobo: 2_000_000n,
        chargeKobo: 2_500n,
      },
    ]);
    const made = await recordImport(admin, owner.orgId, accountId, owner.id, overlap, {
      map: MAP,
    });
    expect(made.error).toBeNull();
    expect(made.data).toMatchObject({ lines_read: 7, skipped: 5, inserted: 2, suspected: 0 });
    const lines = await linesOf(made.importId);
    expect(lines.map((l) => [l.position, l.part, l.kind, l.amount])).toEqual([
      [7, "main", "transaction", "2000000"],
      [7, "charge", "bank_charge", "2500"],
    ]);
  });

  it("refuses a split row whose parts don't agree", async () => {
    // Sent directly: a charge part that is a credit, a main part with no charge, and a pair
    // whose balances don't run on inside the row.
    const base = {
      position: 4,
      value_date: lagosToday(),
      narration: "X",
      bank_reference: "MPT0100",
      balance_kobo: null,
    };
    for (const lines of [
      [
        { ...base, part: "main", direction: "debit", amount_kobo: "100" },
        { ...base, part: "charge", direction: "credit", amount_kobo: "5" },
      ],
      [{ ...base, part: "main", direction: "debit", amount_kobo: "100" }],
      [
        { ...base, part: "main", direction: "debit", amount_kobo: "100", balance_kobo: "900" },
        { ...base, part: "charge", direction: "debit", amount_kobo: "5", balance_kobo: "800" },
      ],
    ]) {
      const r = await owner.client.rpc("preview_statement_import", {
        p_organisation_id: owner.orgId,
        p_account_id: accountId,
        p_sha256: "c".repeat(64),
        p_lines: lines,
      });
      expect(r.error?.code).toBe("MLBS6");
      expect(r.error?.message).toBe("Row 4 of the statement isn't a valid line.");
    }
  });
});

describe("an overlap across 6.4c", () => {
  it("skips both parts of a row a 6.4b import stored whole, so it is never counted twice", async () => {
    const owner = await createTenantUser("charge-old", "Charge Overlap Org");
    const accountId = await addActiveAccount(admin, owner);
    const rows: Row[] = [
      {
        ref: "OLD1",
        narration: "TRANSFER OUT",
        direction: "debit",
        amountKobo: 900_000n,
        chargeKobo: 5_000n,
      },
      { ref: "OLD2", narration: "PLAIN DEBIT", direction: "debit", amountKobo: 10_000n },
      {
        ref: "OLD3",
        narration: "MONEY IN",
        direction: "credit",
        amountKobo: 700_000n,
        chargeKobo: 5_000n,
      },
    ];
    // As 6.4b read it: no charge columns, each row one line at its settlement amount.
    const before64c: StatementColumnMap = {
      ...MAP,
      transactionAmountColumn: null,
      chargeColumn: null,
    };
    const first = await recordImport(admin, owner.orgId, accountId, owner.id, chargedCsv(rows), {
      map: before64c,
    });
    expect(first.error).toBeNull();
    expect(first.data).toMatchObject({ lines_read: 3, inserted: 3 });

    const overlap = chargedCsv([
      ...rows,
      {
        ref: "NEW1",
        narration: "TRANSFER ON",
        direction: "debit",
        amountKobo: 50_000n,
        chargeKobo: 1_000n,
      },
    ]);
    const { data: preview } = await owner.client.rpc("preview_statement_import", {
      p_organisation_id: owner.orgId,
      p_account_id: accountId,
      p_sha256: "d".repeat(64),
      p_lines: statementLinesPayload(parsed(overlap)) as unknown as Json,
    });
    expect(preview).toMatchObject({ skipped: 5, suspected: 0 });
    const made = await recordImport(admin, owner.orgId, accountId, owner.id, overlap, { map: MAP });
    expect(made.error).toBeNull();
    expect(made.data).toMatchObject({ lines_read: 7, skipped: 5, inserted: 2, suspected: 0 });
    const lines = await linesOf(made.importId);
    expect(lines.map((l) => [l.position, l.part])).toEqual([
      [7, "main"],
      [7, "charge"],
    ]);
  });
});

describe("the stored balance check", () => {
  it("is failed when a row's own balances fail, although the opening and closing agree", async () => {
    const owner = await createTenantUser("charge-bal", "Charge Balance Org");
    const accountId = await addActiveAccount(admin, owner);
    // Row 4's after is ₦0.01 high and row 5's ₦0.01 low: each row fails its own check, while
    // opening + credits − debits is still the closing balance.
    const bytes = chargedCsv([
      { ref: "B1", narration: "ONE", direction: "debit", amountKobo: 1_000n, afterOff: 1n },
      { ref: "B2", narration: "TWO", direction: "credit", amountKobo: 400n, afterOff: -1n },
    ]);
    const s = parsed(bytes);
    expect(s.balanceCheck).toBe("failed");
    expect(s.balanceFailedRows).toEqual([4, 5]);
    expect(s.openingBalanceKobo! + s.credits.totalKobo - s.debits.totalKobo).toBe(
      s.closingBalanceKobo,
    );
    const made = await recordImport(admin, owner.orgId, accountId, owner.id, bytes, { map: MAP });
    expect(made.error).toBeNull();
    expect((made.data as { balance_check: string }).balance_check).toBe("failed");
    const { rows } = await db.query(
      `select balance_check, balance_failed_rows from public.bank_statement_imports where id = $1`,
      [made.importId],
    );
    expect(rows[0]).toEqual({ balance_check: "failed", balance_failed_rows: [4, 5] });
  });
});

describe("an invoice paid in full with a ₦50 charge", () => {
  it("is confirmed by the exact rule on what the client sent", async () => {
    const owner = await createTenantUser("charge-inv", "Charge Invoice Org");
    const finance = await createTestUser("charge-inv-fin");
    const { error } = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: finance.id,
      role: "finance" as Role,
    });
    expect(error).toBeNull();
    const ctx = {
      supabase: finance.client,
      userId: finance.id,
      organisationId: owner.orgId,
      role: "finance" as Role,
    };
    const seed = await seedGoldenUnbilled(owner.orgId, { forPosting: { ownerId: owner.id } });
    const { rows: today } = await db.query<{ d: string }>(
      "select private.org_today($1)::text as d",
      [owner.orgId],
    );
    await runMutation(ctx, createDraftsSpec, {
      upTo: "2026-10-31",
      clientIds: seed.coastline.clientId,
    });
    const { rows: draft } = await db.query<{ id: string; sha: string }>(
      `select id::text, inputs_sha256 as sha from public.invoices
       where organisation_id = $1 and contract_id = $2 and lifecycle = 'draft'`,
      [owner.orgId, seed.coastline.contractId],
    );
    const posted = await runMutation(ctx, postInvoiceSpec, {
      invoiceId: draft[0]!.id,
      expectedSha: draft[0]!.sha,
      issueDate: today[0]!.d,
    });
    const { rows: acct } = await db.query<{ id: string }>(
      `select id::text from public.organisation_bank_accounts
       where organisation_id = $1 and status = 'active' limit 1`,
      [owner.orgId],
    );
    const { data: bal } = await finance.client
      .from("invoice_balances")
      .select("outstanding_kobo::text")
      .eq("organisation_id", owner.orgId)
      .eq("invoice_id", draft[0]!.id)
      .single();
    const total = BigInt((bal as unknown as { outstanding_kobo: string }).outstanding_kobo);

    const bytes = chargedCsv([
      {
        ref: "MPT1001",
        narration: `TRF/COASTLINE LOGISTICS NIG LTD/${posted.number}`,
        direction: "credit",
        amountKobo: total,
        chargeKobo: 5_000n,
      },
    ]);
    const made = await recordImport(admin, owner.orgId, acct[0]!.id, owner.id, bytes, {
      map: MAP,
    });
    expect(made.error).toBeNull();
    const result = await matchStatementCredits(finance.client, owner.orgId, made.importId);
    expect(result.confirmed).toBe(1);

    const lines = await linesOf(made.importId);
    expect(lines.map((l) => [l.part, l.kind, l.status])).toEqual([
      ["main", "transaction", "matched"],
      ["charge", "bank_charge", "new"],
    ]);
    const { rows: pay } = await db.query(
      `select amount_kobo::text as amount, confirmation from public.payments
       where statement_line_id = $1`,
      [lines[0]!.id],
    );
    expect(pay[0]).toEqual({ amount: total.toString(), confirmation: "auto" });
    const { data: after } = await finance.client
      .from("invoice_balances")
      .select("outstanding_kobo::text")
      .eq("organisation_id", owner.orgId)
      .eq("invoice_id", draft[0]!.id)
      .single();
    expect((after as unknown as { outstanding_kobo: string }).outstanding_kobo).toBe("0");
  }, 240_000);
});
