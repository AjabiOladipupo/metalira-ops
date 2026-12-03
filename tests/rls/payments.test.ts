/**
 * Slice 6.5: matching, payments and the Suggested queue, against the real database (migration
 * 20261127160000_payments_matching), through the server's own step and specs:
 * - The accept line: the golden October invoices are posted (INV-0412, INV-0413, INV-0414), the
 *   October statement fixture is imported, and with nobody touching it INV-0412 is paid by the
 *   exact match (confirmation auto, rule exact_v1, no actor); the net-of-WHT (INV-0414) and part
 *   (INV-0413) lines wait in Suggested with their reasons; the other credits match nothing.
 *   Accepting INV-0414 records ₦7,920 WHT and leaves it Paid.
 * - Invariants: a line is confirmed once; allocations above the invoice or not adding up to the
 *   payment are refused; another client's invoice is refused; VAT withheld only from a client
 *   that withholds it; credit never goes below zero.
 * - Insert-only: payments, allocations, credit entries and proposals refuse updates and deletes
 *   for every role, the secret key and the database owner (triggers in replica mode too);
 *   reversals are new rows; a credit line moves to matched only with its payment.
 * - Roles: owner and Finance confirm; admin reads payments but no statement lines; ops managers
 *   read balances; hr, line managers and another company read nothing. Signed-in users can't run
 *   the server's steps.
 * - The SQL twin of the invoice number finder agrees with src/lib/billing/numbers.ts.
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { findInvoiceNumbers } from "@/lib/billing/numbers";
import {
  applyCreditSpec,
  confirmPaymentSpec,
  keepAsCreditSpec,
  matchStatementCredits,
  reverseAllocationSpec,
} from "@/server/business/collections/payments";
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
let other: TenantUser;
let finance: TestUser;
let adminUser: TestUser;
let ops: TestUser;
let hr: TestUser;
let lineManager: TestUser;
let seed: GoldenUnbilled;
let accountId: string;
let importId: string;
const inv: Record<"412" | "413" | "414", string> = { "412": "", "413": "", "414": "" };

async function addMember(user: TestUser, role: Role, orgId = owner.orgId) {
  const { error } = await insertMembership(admin, {
    organisation_id: orgId,
    user_id: user.id,
    role,
  });
  expect(error).toBeNull();
}

const ctxOf = (user: TestUser, role: Role, orgId = owner.orgId) => ({
  supabase: user.client,
  userId: user.id,
  organisationId: orgId,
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

/** An invoice's balance as Finance reads it (invoice_balances is per signed-in reader). */
async function balance(invoiceId: string) {
  const { data, error } = await finance.client
    .from("invoice_balances")
    .select("paid_kobo::text, wht_recorded_kobo::text, outstanding_kobo::text")
    .eq("organisation_id", owner.orgId)
    .eq("invoice_id", invoiceId)
    .single();
  if (error) throw new Error(`balance: ${error.message}`);
  return { paid: data.paid_kobo, wht: data.wht_recorded_kobo, outstanding: data.outstanding_kobo };
}

async function lineByNarration(narration: string, importOf = importId) {
  const { rows } = await db.query<{ id: string; status: string }>(
    `select id::text, status from public.bank_statement_lines
     where organisation_id = $1 and import_id = $2 and narration = $3 order by position limit 1`,
    [owner.orgId, importOf, narration],
  );
  return rows[0]!;
}

async function latestProposal(lineId: string) {
  const { rows } = await db.query<{ level: string; reason: string }>(
    `select level, reason from public.match_proposals where statement_line_id = $1
     order by made_at desc, id desc limit 1`,
    [lineId],
  );
  return rows[0];
}

/** Imports CSV bytes for the owner's company and runs the server's matching step. */
async function importAndMatch(bytes: Buffer) {
  const made = await recordImport(admin, owner.orgId, accountId, owner.id, bytes);
  if (made.error) throw new Error(`import: ${made.error.message}`);
  const result = await matchStatementCredits(finance.client, owner.orgId, made.importId);
  return { importId: made.importId, result };
}

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("pay-owner", "Payments Org");
  other = await createTenantUser("pay-other", "Other Payments Org");
  finance = await createTestUser("pay-fin");
  adminUser = await createTestUser("pay-admin");
  ops = await createTestUser("pay-ops");
  hr = await createTestUser("pay-hr");
  lineManager = await createTestUser("pay-lm");
  await addMember(finance, "finance");
  await addMember(adminUser, "admin");
  await addMember(ops, "ops_manager");
  await addMember(hr, "hr");
  await addMember(lineManager, "line_manager");
  seed = await seedGoldenUnbilled(owner.orgId, { forPosting: { ownerId: owner.id } });
  const { rows: today } = await db.query<{ d: string }>("select private.org_today($1)::text as d", [
    owner.orgId,
  ]);

  // Draft the three golden invoices and post them in order: INV-0412, INV-0413, INV-0414.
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
  const first = await importAndMatch(fixtureBytes("generic-october-2026.csv"));
  importId = first.importId;
  expect(first.result).toEqual({ confirmed: 1, suggested: 2, unmatched: 3 });
}, 240_000);

afterAll(async () => {
  await db?.end();
});

describe("the accept line", () => {
  it("pays INV-0412 by the exact match with nobody touching it", async () => {
    expect(await balance(inv["412"])).toEqual({ paid: "64231250", wht: "0", outstanding: "0" });
    const line = await lineByNarration("TRF/COASTLINE LOGISTICS NIG LTD/INV-0412");
    expect(line.status).toBe("matched");
    const { rows } = await db.query(
      `select confirmation, rule_version, confirmed_by, amount_kobo::text as amount,
         client_id = $2 as right_client
       from public.payments where statement_line_id = $1`,
      [line.id, seed.coastline.clientId],
    );
    expect(rows[0]).toEqual({
      confirmation: "auto",
      rule_version: "exact_v1",
      confirmed_by: null,
      amount: "64231250",
      right_client: true,
    });
    const audit = await db.query(
      `select actor_id, after ->> 'confirmation' as confirmation from public.audit_log
       where organisation_id = $1 and action = 'billing.payment_confirmed'`,
      [owner.orgId],
    );
    expect(audit.rows).toEqual([{ actor_id: null, confirmation: "auto" }]);
  });

  it("leaves the net-of-WHT, part and unknown credits for a person, with their reasons", async () => {
    const greenfield = await lineByNarration("GREENFIELD ESTATES LTD INV 0414 OCT");
    expect(greenfield.status).toBe("new");
    expect(await latestProposal(greenfield.id)).toEqual({
      level: "high",
      reason: "Matches INV-0414 after ₦7,920.00 withholding tax.",
    });
    const marina = await lineByNarration("MARINA HOLDINGS PART PYMT INV0413");
    expect(await latestProposal(marina.id)).toEqual({
      level: "medium",
      reason: "Part payment of INV-0413. ₦249,350.00 stays outstanding.",
    });
    for (const n of ["ADEBOLA T. PAYMENT", "POS SETTLEMENT 0031"]) {
      const l = await lineByNarration(n);
      expect(l.status).toBe("new");
      expect((await latestProposal(l.id))?.level).toBe("none");
    }
    expect(await balance(inv["414"])).toEqual({ paid: "0", wht: "0", outstanding: "42570000" });
  });

  it("accepting INV-0414 records ₦7,920 WHT and leaves it Paid", async () => {
    const greenfield = await lineByNarration("GREENFIELD ESTATES LTD INV 0414 OCT");
    const made = await runMutation(ctxOf(finance, "finance"), confirmPaymentSpec, {
      lineId: greenfield.id,
      invoice1: inv["414"],
      amount1: "417780.00",
      wht1: "7920.00",
      intent: "save",
    });
    expect(made.paymentId).toMatch(/^[0-9a-f-]{36}$/);
    expect(await balance(inv["414"])).toEqual({
      paid: "41778000",
      wht: "792000",
      outstanding: "0",
    });
    const { rows } = await db.query(
      `select confirmation, confirmed_by = $2 as by_finance from public.payments where id = $1`,
      [made.paymentId, finance.id],
    );
    expect(rows[0]).toEqual({ confirmation: "person", by_finance: true });
    expect((await lineByNarration("GREENFIELD ESTATES LTD INV 0414 OCT")).status).toBe("matched");
    // A second confirmation of the same line is refused.
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(finance, "finance"), confirmPaymentSpec, {
          lineId: greenfield.id,
          invoice1: inv["413"],
          amount1: "417780.00",
        }),
      ),
    ).toBe("MLMA1");
  });

  it("accepting the part payment leaves INV-0413 with ₦249,350 outstanding", async () => {
    const marina = await lineByNarration("MARINA HOLDINGS PART PYMT INV0413");
    await runMutation(ctxOf(owner, "owner"), confirmPaymentSpec, {
      lineId: marina.id,
      invoice1: inv["413"],
      amount1: "200,000",
    });
    expect(await balance(inv["413"])).toEqual({
      paid: "20000000",
      wht: "0",
      outstanding: "24935000",
    });
  });
});

describe("invariants", () => {
  it("refuses allocations above what the invoice owes, or not adding up to the payment", async () => {
    const { importId: imp } = await importAndMatch(
      statementCsv([{ narration: "MARINA TOWERS BAL INV0413", creditKobo: 30_000_000n }]),
    );
    const line = await lineByNarration("MARINA TOWERS BAL INV0413", imp);
    expect((await latestProposal(line.id))?.level).toBe("medium");
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(finance, "finance"), confirmPaymentSpec, {
          lineId: line.id,
          invoice1: inv["413"],
          amount1: "300,000",
        }),
      ),
    ).toBe("MLMA7");
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(finance, "finance"), confirmPaymentSpec, {
          lineId: line.id,
          invoice1: inv["413"],
          amount1: "100,000",
        }),
      ),
    ).toBe("MLMA3");
    // The proposal: pay the balance, keep the rest as credit.
    const paid = await runMutation(ctxOf(finance, "finance"), confirmPaymentSpec, {
      lineId: line.id,
      invoice1: inv["413"],
      amount1: "249,350",
      creditKept: "50,650",
    });
    expect(await balance(inv["413"])).toMatchObject({ outstanding: "0" });
    const { rows } = await db.query(
      `select kind, amount_kobo::text as amount from public.client_credit_entries where payment_id = $1`,
      [paid.paymentId],
    );
    expect(rows).toEqual([{ kind: "overpayment", amount: "5065000" }]);
  });

  it("refuses another client's invoice, VAT withheld from a non-withholding client, and too much credit", async () => {
    const { importId: imp } = await importAndMatch(
      statementCsv([{ narration: "TRANSFER 7781", creditKobo: 1_000_000n }]),
    );
    const line = await lineByNarration("TRANSFER 7781", imp);
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(finance, "finance"), confirmPaymentSpec, {
          lineId: line.id,
          clientId: seed.marina.clientId,
          invoice1: inv["412"],
          amount1: "10,000",
        }),
      ),
    ).toBe("MLMA5");
    // Reverse INV-0412's automatic allocation so it owes again, then try VAT withheld on it.
    const { rows: alloc } = await db.query<{ id: string }>(
      `select id::text from public.payment_allocations where invoice_id = $1 and entry = 'allocation'`,
      [inv["412"]],
    );
    await runMutation(ctxOf(finance, "finance"), reverseAllocationSpec, {
      allocationId: alloc[0]!.id,
      reason: "Matched to the wrong transfer",
    });
    expect(await balance(inv["412"])).toMatchObject({ paid: "0", outstanding: "64231250" });
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(finance, "finance"), confirmPaymentSpec, {
          lineId: line.id,
          invoice1: inv["412"],
          amount1: "5,000",
          vat1: "5,000",
        }),
      ),
    ).toBe("MLMA6");
    // Kept as Marina's credit, then applying more than the credit is refused.
    await runMutation(ctxOf(finance, "finance"), keepAsCreditSpec, {
      lineId: line.id,
      clientId: seed.coastline.clientId,
      reason: "Advance from Coastline",
    });
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(finance, "finance"), applyCreditSpec, {
          clientId: seed.coastline.clientId,
          invoiceId: inv["412"],
          amount: "10,000.01",
        }),
      ),
    ).toBe("MLMA8");
    await runMutation(ctxOf(finance, "finance"), applyCreditSpec, {
      clientId: seed.coastline.clientId,
      invoiceId: inv["412"],
      amount: "10,000",
    });
    expect(await balance(inv["412"])).toMatchObject({ paid: "1000000", outstanding: "63231250" });
    const credit = await db.query<{ s: string }>(
      `select sum(amount_kobo)::text as s from public.client_credit_entries
       where organisation_id = $1 and client_id = $2`,
      [owner.orgId, seed.coastline.clientId],
    );
    expect(credit.rows[0]!.s).toBe("0");
  });

  it("puts reversed cash back on the payment, to allocate again", async () => {
    const { rows } = await db.query<{ unallocated: string }>(
      `select private.payment_unallocated(p.organisation_id, p.id)::text as unallocated
       from public.payments p
       join public.bank_statement_lines l on l.id = p.statement_line_id
       where p.organisation_id = $1 and l.narration = 'TRF/COASTLINE LOGISTICS NIG LTD/INV-0412'`,
      [owner.orgId],
    );
    expect(rows[0]!.unallocated).toBe("64231250");
  });
});

describe("kept as written", () => {
  it("refuses changes to payments, allocations, credit and proposals for everyone", async () => {
    for (const table of [
      "payments",
      "payment_allocations",
      "client_credit_entries",
      "match_proposals",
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
        expect(refused, `${table}: ${sql}`).toBe("MLMAB");
      }
      const truncated = await db.query(`truncate public.${table} cascade`).then(
        () => null,
        (e: { code?: string }) => e.code,
      );
      expect(truncated).not.toBeNull();
    }
    // A signed-in owner has no write grant at all.
    const forged = await owner.client
      .from("payments")
      .update({ reason: "Changed" })
      .eq("organisation_id", owner.orgId);
    expect(forged.error?.code).toBe("42501");
  });

  it("moves a credit line to matched only with its payment", async () => {
    const line = await lineByNarration("ADEBOLA T. PAYMENT");
    await db.query("begin");
    await db.query("select set_config('metalira.statement_line_change', $1, true)", [line.id]);
    await db.query("select set_config('metalira.payment_write', 'on', true)");
    const refused = await db
      .query("update public.bank_statement_lines set status = 'matched' where id = $1", [line.id])
      .then(
        () => null,
        (e: { code?: string }) => e.code,
      );
    await db.query("rollback");
    expect(refused).toBe("MLBS8");
  });
});

describe("roles and the server's steps", () => {
  it("lets admin read payments but no lines, ops managers read balances, and nobody else anything", async () => {
    const adminPayments = await adminUser.client
      .from("payments")
      .select("id")
      .eq("organisation_id", owner.orgId);
    expect((adminPayments.data ?? []).length).toBeGreaterThan(0);
    const adminLines = await adminUser.client
      .from("bank_statement_lines")
      .select("id")
      .eq("organisation_id", owner.orgId);
    expect(adminLines.data).toEqual([]);
    const opsBalances = await ops.client
      .from("invoice_balances")
      .select("invoice_id, outstanding_kobo")
      .eq("organisation_id", owner.orgId);
    expect((opsBalances.data ?? []).length).toBe(3);
    const opsPayments = await ops.client
      .from("payments")
      .select("id")
      .eq("organisation_id", owner.orgId);
    expect(opsPayments.data).toEqual([]);
    // Ops managers read balances, never the allocation rows (security review M1); proposals
    // describe statement lines, so admin doesn't read them (security review M2).
    const opsAllocations = await ops.client
      .from("payment_allocations")
      .select("id")
      .eq("organisation_id", owner.orgId);
    expect(opsAllocations.data).toEqual([]);
    const adminProposals = await adminUser.client
      .from("match_proposals")
      .select("id")
      .eq("organisation_id", owner.orgId);
    expect(adminProposals.data).toEqual([]);
    const financeProposals = await finance.client
      .from("match_proposals")
      .select("id")
      .eq("organisation_id", owner.orgId);
    expect((financeProposals.data ?? []).length).toBeGreaterThan(0);
    for (const user of [hr, lineManager, other]) {
      for (const table of [
        "payments",
        "payment_allocations",
        "client_credit_entries",
        "match_proposals",
        "invoice_balances",
      ] as const) {
        const { data } = await user.client
          .from(table as "payments")
          .select("organisation_id")
          .eq("organisation_id", owner.orgId);
        expect(data ?? [], `${table}`).toEqual([]);
      }
    }
  });

  it("refuses an ops manager's confirmation, and the server's steps to anyone signed in", async () => {
    const line = await lineByNarration("POS SETTLEMENT 0031");
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(ops, "ops_manager"), keepAsCreditSpec, {
          lineId: line.id,
          clientId: seed.marina.clientId,
          reason: "Not mine to say",
        }),
      ),
    ).toBe("forbidden");
    const direct = await ops.client.rpc("keep_as_credit", {
      p_organisation_id: owner.orgId,
      p_line_id: line.id,
      p_client_id: seed.marina.clientId,
      p_reason: "Not mine to say",
    });
    expect(direct.error?.code).toBe("42501");
    const auto = await owner.client.rpc("auto_confirm_payments", {
      p_organisation_id: owner.orgId,
      p_import_id: importId,
    });
    expect(auto.error).not.toBeNull();
    const proposals = await finance.client.rpc("record_match_proposals", {
      p_organisation_id: owner.orgId,
      p_proposals: [],
    });
    expect(proposals.error).not.toBeNull();
    const forgedAuto = await admin.rpc("auto_confirm_payments", {
      p_organisation_id: owner.orgId,
      p_import_id: importId,
    });
    // The secret key may run it, but nothing exact is left to confirm.
    expect(forgedAuto.error).toBeNull();
    expect((forgedAuto.data as { confirmed: number }).confirmed).toBe(0);
  });

  it("never auto-confirms a narration naming two invoices, or one another credit names", async () => {
    const { importId: imp, result } = await importAndMatch(
      statementCsv([
        { narration: "COASTLINE INV 0412/0413", creditKobo: 63_231_250n },
        { narration: "COASTLINE INV-0412 FULL", creditKobo: 63_231_250n },
      ]),
    );
    expect(result.confirmed).toBe(0);
    for (const n of ["COASTLINE INV 0412/0413", "COASTLINE INV-0412 FULL"]) {
      expect((await lineByNarration(n, imp)).status).toBe("new");
    }
  });
});

describe("review follow-ups", () => {
  it("never auto-confirms an amount two open invoices share, or a list after a plain space", async () => {
    // INV-0412 owes ₦632,312.50 again (its automatic allocation was reversed, ₦10,000 of credit
    // applied); a second open invoice with the same balance would make the amount ambiguous, and
    // "INV 0412 0413" names two invoices.
    const { importId: imp, result } = await importAndMatch(
      statementCsv([{ narration: "TRF INV 0412 0413 FROM CL", creditKobo: 63_231_250n }]),
    );
    expect(result.confirmed).toBe(0);
    const line = await lineByNarration("TRF INV 0412 0413 FROM CL", imp);
    expect(line.status).toBe("new");
    expect((await latestProposal(line.id))?.level).not.toBe("exact");
  });

  it("refuses WHT above 20% of the amount before VAT, whatever was expected", async () => {
    const { importId: imp } = await importAndMatch(
      statementCsv([{ narration: "COASTLINE PART PAYMENT", creditKobo: 1_000_000n }]),
    );
    const line = await lineByNarration("COASTLINE PART PAYMENT", imp);
    // INV-0412's subtotal is ₦597,500: at most ₦119,500 of WHT.
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(finance, "finance"), confirmPaymentSpec, {
          lineId: line.id,
          invoice1: inv["412"],
          amount1: "10,000",
          wht1: "119,500.01",
        }),
      ),
    ).toBe("MLMAD");
  });

  it("reverses applied credit back to the client once, and refuses a second reversal", async () => {
    const { rows } = await db.query<{ id: string }>(
      `select id::text from public.payment_allocations
       where invoice_id = $1 and source = 'credit' and entry = 'allocation'`,
      [inv["412"]],
    );
    const allocationId = rows[0]!.id;
    const before = await balance(inv["412"]);
    await runMutation(ctxOf(finance, "finance"), reverseAllocationSpec, {
      allocationId,
      reason: "Applied to the wrong invoice",
    });
    const after = await balance(inv["412"]);
    expect(BigInt(after.outstanding) - BigInt(before.outstanding)).toBe(1_000_000n);
    const credit = await db.query<{ s: string }>(
      `select sum(amount_kobo)::text as s from public.client_credit_entries
       where organisation_id = $1 and client_id = $2`,
      [owner.orgId, seed.coastline.clientId],
    );
    expect(credit.rows[0]!.s).toBe("1000000");
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(finance, "finance"), reverseAllocationSpec, {
          allocationId,
          reason: "Again",
        }),
      ),
    ).toBe("MLMAC");
  });

  it("keeps another company out of this company's payments, lines and invoices", async () => {
    const line = await lineByNarration("POS SETTLEMENT 0031");
    const { rows } = await db.query<{ id: string }>(
      `select id::text from public.payment_allocations
       where organisation_id = $1 and entry = 'allocation' limit 1`,
      [owner.orgId],
    );
    const allocationId = rows[0]!.id;
    // With this company's id: the other owner holds no role here.
    for (const call of [
      other.client.rpc("keep_as_credit", {
        p_organisation_id: owner.orgId,
        p_line_id: line.id,
        p_client_id: seed.marina.clientId,
        p_reason: "Not mine",
      }),
      other.client.rpc("reverse_allocation", {
        p_organisation_id: owner.orgId,
        p_allocation_id: allocationId,
        p_reason: "Not mine",
      }),
      other.client.rpc("apply_client_credit", {
        p_organisation_id: owner.orgId,
        p_client_id: seed.coastline.clientId,
        p_invoice_id: inv["412"],
        p_amount_kobo: "1",
      }),
    ]) {
      expect((await call).error?.code).toBe("42501");
    }
    // With their own company's id but this company's rows: nothing is found.
    const keep = await other.client.rpc("keep_as_credit", {
      p_organisation_id: other.orgId,
      p_line_id: line.id,
      p_client_id: seed.marina.clientId,
      p_reason: "Not mine",
    });
    expect(keep.error?.code).toBe("P0002");
    const confirm = await other.client.rpc("confirm_payment", {
      p_organisation_id: other.orgId,
      p_line_id: line.id,
      p_client_id: null as unknown as string,
      p_allocations: [
        { invoice_id: inv["412"], amount_kobo: "1", wht_kobo: "0", vat_withheld_kobo: "0" },
      ],
      p_credit_kept_kobo: "0",
    });
    expect(confirm.error?.code).toBe("P0002");
    const reverse = await other.client.rpc("reverse_allocation", {
      p_organisation_id: other.orgId,
      p_allocation_id: allocationId,
      p_reason: "Not mine",
    });
    expect(reverse.error?.code).toBe("P0002");
    expect((await lineByNarration("POS SETTLEMENT 0031")).status).toBe("new");
  });
});

describe("the SQL twin of the invoice number finder", () => {
  it.each([
    "TRF/COASTLINE LOGISTICS NIG LTD/INV-0412",
    "GREENFIELD ESTATES LTD INV 0414 OCT",
    "MARINA HOLDINGS PART PYMT INV0413",
    "INV 0412/0413",
    "inv-0412 / 0413",
    "INV-0412, 0413",
    "INV0412 & INV0413",
    "INV 0412 AND 0413",
    "INV 0412 30 OCT",
    "INV-04125",
    "XINV0412",
    "INVOICE 0412",
    "Payment for INV--0412",
    "inv/0412",
    "INV.0412_OCT",
    "INV-1234567890",
    "INV 0412 0413",
    "INV 0412 2026",
    `INV-0412,${String.fromCharCode(0xa0)}0413`,
    `INV${String.fromCharCode(0xa0)}0413 INV-0412`,
    `INV-0412${String.fromCharCode(0xff0c)}0413`,
    `INV${String.fromCharCode(0x202f)}0412`,
    `INV${String.fromCharCode(0xff10, 0xff14, 0xff11, 0xff12)}`,
    "",
  ])("%s", async (narration) => {
    const { rows } = await db.query<{ n: string[] }>(
      "select private.invoice_numbers_in($1)::text[] as n",
      [narration],
    );
    expect(rows[0]!.n.map(Number)).toEqual(findInvoiceNumbers(narration));
  });
});
