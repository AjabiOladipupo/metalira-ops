/**
 * Slice FP.5, deposits and the final invoice, against the real database (migration
 * 20261206030000_deposits), through the server's own specs:
 * - A deposit invoice is for services companies only (MLDP1); owner, Finance and the operations
 *   manager draft one, HR and another company can't; it has one line, "Advance Deposit for
 *   <service>", and posts with its own number like any invoice.
 * - The final invoice deducts the whole deposit: deposit + final charge exactly the gross sum's
 *   VAT, WHT and total (answers 4 and 5). A second deduction of a used deposit, a deduction on
 *   another contract or of another company's deposit and a forged deduction payload are refused.
 * - Only what the client has paid of a deposit is deducted (money review M2, MLDP7): nothing
 *   before a payment, the paid part after a part payment, all of it once paid.
 * - Credit notes: the deposit is credited only up to what no final invoice deducts (MLDP5); a
 *   whole credit of the final invoice gives the deduction back and frees the deposit (answer 6).
 * - Slice 7.5 review L2: `revenue_lines` counts a deposit once, inside the final invoice's gross,
 *   never as the deposit invoice or the deduction, also after a credit note gives the deduction back.
 * - A deposit for an unmatched statement credit (answer 7): owner or Finance only, dated the
 *   bank's value date, its amount worked out from the money received, once per credit (MLDP6);
 *   the payment is then confirmed against it on Money in. Another company's credit is refused,
 *   and the operations manager can't refresh or discard such a draft (security review L1).
 * - The unbilled queue's draft function drafts regular invoices only (security review L2).
 * - invoice_contract_deposits is read by invoice readers of the company only.
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  postCreditNoteSchema,
  postCreditNoteSpec,
  previewPostCreditNote,
} from "@/server/business/collections/credit-notes";
import { confirmPaymentSpec } from "@/server/business/collections/payments";
import {
  addDeductionSpec,
  createDepositSpec,
  depositFromCreditSpec,
  removeDeductionSpec,
} from "@/server/business/invoicing/deposits";
import {
  createDraftsSpec,
  postInvoiceSpec,
  refreshPlan,
} from "@/server/business/invoicing/invoices";
import { draftPayload } from "@/lib/billing/drafts";
import { MutationError, runMutation } from "@/server/identity/mutate";
import { lagosToday } from "@/lib/dates";
import type { Database, Json } from "@/types/db";

import { moneyIn } from "./helpers/money-in";
import { statementCsv } from "./helpers/payout-matches";
import { recordImport } from "./helpers/statements";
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
let ops: TestUser;
let hr: TestUser;
let seed: GoldenUnbilled;
let otherSeed: GoldenUnbilled;
let accountId = "";
let otherAccountId = "";
let otherDepositId = "";
let today = "";
let depositId = "";
let finalId = "";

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
    if (error instanceof MutationError) return `${error.code}:${error.message}`;
    return (error as { code?: string }).code;
  }
}

async function setServices(orgId: string) {
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    await db.query("update public.organisations set business_type = 'services' where id = $1", [
      orgId,
    ]);
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

async function invoice(id: string) {
  const { rows } = await db.query<{
    kind: string;
    lifecycle: string;
    sha: string;
    subtotal: string;
    vat: string;
    total: string;
    wht: string;
    number: string | null;
    paid_on: string | null;
    period_from: string;
  }>(
    `select kind, lifecycle, inputs_sha256 as sha, subtotal_kobo::text as subtotal,
       vat_kobo::text as vat, total_kobo::text as total, expected_wht_kobo::text as wht, number,
       deposit_paid_on::text as paid_on, period_from::text
     from public.invoices where id = $1`,
    [id],
  );
  return rows[0]!;
}

async function post(id: string) {
  const inv = await invoice(id);
  await runMutation(ctxOf(finance, "finance"), postInvoiceSpec, {
    invoiceId: id,
    expectedSha: inv.sha,
    issueDate: today,
  });
  return invoice(id);
}

const newDeposit = (over: Record<string, string> = {}) => ({
  contractId: seed.coastline.contractId,
  service: "Facility management, October 2026",
  serviceType: "services",
  basis: "percent",
  base: "597,500",
  percent: "50",
  ...over,
});

async function latestDraft(kind: "deposit" | "regular") {
  const { rows } = await db.query<{ id: string }>(
    `select id::text from public.invoices
     where organisation_id = $1 and contract_id = $2 and kind = $3 and lifecycle = 'draft'
     order by created_at desc limit 1`,
    [owner.orgId, seed.coastline.contractId, kind],
  );
  return rows[0]?.id;
}

const otherCtx = () => ({
  supabase: other.client,
  userId: other.id,
  organisationId: other.orgId,
  role: "owner" as Role,
});

/** A statement credit on the company's account, recorded as an import; its line's id and date. */
async function statementCredit(
  orgId: string,
  account: string,
  actor: string,
  narration: string,
  kobo: bigint,
) {
  const made = await recordImport(
    admin,
    orgId,
    account,
    actor,
    statementCsv([{ narration, creditKobo: kobo }]),
  );
  expect(made.error).toBeNull();
  const { rows } = await db.query<{ id: string; value_date: string }>(
    `select id::text, value_date::text from public.bank_statement_lines
     where import_id = $1 and direction = 'credit'`,
    [made.importId],
  );
  return rows[0]!;
}

/**
 * Slice 7.5 review L2: the contract's rows of `revenue_lines` for 2026 (the margins' revenue), as
 * Finance reads them.
 */
async function marginRevenue() {
  const { data, error } = await finance.client.rpc("revenue_lines", {
    p_organisation_id: owner.orgId,
    p_from: "2026-01-01",
    p_to: "2026-12-31",
  });
  expect(error).toBeNull();
  const rows = (data ?? []).filter((r) => r.contract_id === seed.coastline.contractId);
  return {
    rows,
    totalKobo: rows.reduce((sum, r) => sum + BigInt(r.amount_kobo), 0n),
  };
}

/** The database's own deduction check, as a final invoice's draft and posting run it. */
async function figuresCode(amountKobo: bigint): Promise<string | undefined> {
  try {
    await db.query("select * from private.deposit_deduction_figures($1, $2, null, $3)", [
      owner.orgId,
      depositId,
      amountKobo.toString(),
    ]);
    return undefined;
  } catch (error) {
    return (error as { code?: string }).code;
  }
}

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("dp-owner", "Deposits Org");
  other = await createTenantUser("dp-other", "Other Deposits Org");
  finance = await createTestUser("dp-fin");
  ops = await createTestUser("dp-ops");
  hr = await createTestUser("dp-hr");
  await addMember(finance, "finance");
  await addMember(ops, "ops_manager");
  await addMember(hr, "hr");
  seed = await seedGoldenUnbilled(owner.orgId, { forPosting: { ownerId: owner.id } });
  otherSeed = await seedGoldenUnbilled(other.orgId, { forPosting: { ownerId: other.id } });
  const account = async (orgId: string) => {
    const { rows } = await db.query<{ id: string }>(
      `select id::text from public.organisation_bank_accounts
       where organisation_id = $1 and status = 'active' limit 1`,
      [orgId],
    );
    return rows[0]!.id;
  };
  accountId = await account(owner.orgId);
  otherAccountId = await account(other.orgId);
  const { rows } = await db.query<{ d: string }>("select private.org_today($1)::text as d", [
    owner.orgId,
  ]);
  today = rows[0]!.d;
}, 240_000);

afterAll(async () => {
  await db?.end();
});

describe("the deposit invoice", () => {
  it("is refused for a workforce company (MLDP1)", async () => {
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(finance, "finance"), createDepositSpec, {
          ...newDeposit(),
          intent: "save",
        }),
      ),
    ).toBe("invalid:Deposit invoices are for services companies.");
    await setServices(owner.orgId);
  });

  it("is drafted by owner, Finance and the operations manager, never HR", async () => {
    expect(
      await refusedCode(() => runMutation(ctxOf(hr, "hr"), createDepositSpec, newDeposit())),
    ).toMatch(/^forbidden/);
    const made = await runMutation(ctxOf(ops, "ops_manager"), createDepositSpec, newDeposit());
    depositId = made.invoiceId;
    const inv = await invoice(depositId);
    expect(inv).toMatchObject({
      kind: "deposit",
      lifecycle: "draft",
      subtotal: "29875000",
      vat: "2240625",
      total: "32115625",
      wht: "597500",
      period_from: today,
    });
    const { rows } = await db.query(
      `select kind, description, amount_kobo::text as amount from public.invoice_lines
       where invoice_id = $1`,
      [depositId],
    );
    expect(rows).toEqual([
      {
        kind: "deposit",
        description: "Advance Deposit for Facility management, October 2026",
        amount: "29875000",
      },
    ]);
    const { rows: audit } = await db.query(
      `select count(*)::int as n from public.audit_log
       where organisation_id = $1 and action = 'invoice.deposit_drafted' and entity_id = $2`,
      [owner.orgId, depositId],
    );
    expect(audit[0]).toEqual({ n: 1 });
  });

  it("can't be written by a signed-in user, and the draft function names a real actor", async () => {
    const forged = { kind: "deposit", lines: [], totals: {} } as unknown as Json;
    const { error } = await owner.client.rpc("create_deposit_invoice_draft", {
      p_organisation_id: owner.orgId,
      p_actor: owner.id,
      p_draft: forged,
    });
    expect(error?.code).toBe("42501");
    const asOther = await admin.rpc("create_deposit_invoice_draft", {
      p_organisation_id: owner.orgId,
      p_actor: other.id,
      p_draft: forged,
    });
    expect(asOther.error?.code).toBe("42501");
  });

  it("posts with its own number", async () => {
    const posted = await post(depositId);
    expect(posted).toMatchObject({ lifecycle: "posted", kind: "deposit", number: "INV-0412" });
  });

  it("is never drafted through the unbilled queue's function (security review L2)", async () => {
    const { error } = await admin.rpc("create_invoice_drafts", {
      p_organisation_id: owner.orgId,
      p_actor: finance.id,
      p_drafts: [{ kind: "deposit", contract_id: seed.coastline.contractId }] as unknown as Json,
    });
    expect(error?.code).toBe("MLIN7");
  });
});

describe("only what the client has paid is deducted (money review M2)", () => {
  it("deducts nothing before a payment, the paid part after a part payment, all once paid", async () => {
    await runMutation(ctxOf(finance, "finance"), createDraftsSpec, {
      upTo: "2026-10-31",
      clientIds: seed.coastline.clientId,
    });
    finalId = (await latestDraft("regular"))!;
    const deduct = async (amount?: string) =>
      refusedCode(async () =>
        runMutation(ctxOf(finance, "finance"), addDeductionSpec, {
          invoiceId: finalId,
          expectedSha: (await invoice(finalId)).sha,
          depositInvoiceId: depositId,
          ...(amount ? { amount } : {}),
        }),
      );
    expect(await deduct()).toMatch(/Only what the client has paid of deposit INV-0412/);
    expect(await figuresCode(1n)).toBe("MLDP7");

    // ₦100,000 paid of ₦321,156.25: ₦93,023.25 of the deposit before VAT, rounded down.
    const part = await statementCredit(
      owner.orgId,
      accountId,
      owner.id,
      "COASTLINE PART PAYMENT INV0412",
      10_000_000n,
    );
    await runMutation(ctxOf(finance, "finance"), confirmPaymentSpec, {
      lineId: part.id,
      invoice1: depositId,
      amount1: "100,000",
      wht1: "0",
      vat1: "0",
      intent: "save",
    });
    const { data } = await finance.client.rpc("invoice_contract_deposits", {
      p_organisation_id: owner.orgId,
      p_contract_id: seed.coastline.contractId,
    });
    expect(data).toEqual([
      expect.objectContaining({
        invoice_id: depositId,
        available_kobo: "29875000",
        paid_kobo: "9302325",
        deductible_kobo: "9302325",
      }),
    ]);
    // Slice 12.0: the paid part still to deduct is said before Clients and billing is switched off.
    const waiting = await owner.client.rpc("billing_waiting", { p_organisation_id: owner.orgId });
    expect((waiting.data as { items: unknown[] }).items).toContainEqual({
      item: "deposits",
      count: 1,
      kobo: "9302325",
    });
    expect(await deduct("100,000")).toMatch(/Only ₦93,023\.25 of INV-0412 is paid/);
    expect(await figuresCode(9_302_326n)).toBe("MLDP7");
    expect(await figuresCode(9_302_325n)).toBeUndefined();

    // The rest, less the 2% WHT the client deducts: all of it is then deducted.
    const rest = await statementCredit(
      owner.orgId,
      accountId,
      owner.id,
      "COASTLINE BALANCE INV0412",
      21_518_125n,
    );
    await runMutation(ctxOf(finance, "finance"), confirmPaymentSpec, {
      lineId: rest.id,
      invoice1: depositId,
      amount1: "215,181.25",
      wht1: "5,975",
      vat1: "0",
      intent: "save",
    });
    expect(await figuresCode(29_875_000n)).toBeUndefined();
  });
});

describe("the final invoice", () => {
  it("deducts the whole deposit: the pair charge the gross sum's VAT, WHT and total exactly", async () => {
    const gross = await invoice(finalId);
    expect(gross).toMatchObject({ subtotal: "59750000", vat: "4481250", wht: "1195000" });
    await runMutation(ctxOf(ops, "ops_manager"), addDeductionSpec, {
      invoiceId: finalId,
      expectedSha: gross.sha,
      depositInvoiceId: depositId,
    });
    const fin = await invoice(finalId);
    expect(fin).toMatchObject({ subtotal: "29875000", vat: "2240625", wht: "597500" });
    const dep = await invoice(depositId);
    expect(BigInt(dep.vat) + BigInt(fin.vat)).toBe(4_481_250n);
    expect(BigInt(dep.wht) + BigInt(fin.wht)).toBe(1_195_000n);
    expect(BigInt(dep.total) + BigInt(fin.total)).toBe(BigInt(gross.total));
    const { rows } = await db.query(
      `select description, amount_kobo::text as amount, deduction_vat_kobo::text as vat,
         deposit_invoice_id::text as deposit
       from public.invoice_lines where invoice_id = $1 and kind = 'deposit_deduction'`,
      [finalId],
    );
    expect(rows).toEqual([
      {
        description: "Less: deposit, INV-0412",
        amount: "-29875000",
        vat: "-2240625",
        deposit: depositId,
      },
    ]);
  });

  it("shows what is left of the deposit to invoice readers of the company only", async () => {
    const mine = await finance.client.rpc("invoice_contract_deposits", {
      p_organisation_id: owner.orgId,
      p_contract_id: seed.coastline.contractId,
    });
    expect(mine.error).toBeNull();
    expect(mine.data).toEqual([
      expect.objectContaining({ invoice_id: depositId, available_kobo: "0", vat_left_kobo: "0" }),
    ]);
    // For the final draft itself, its own deduction isn't counted.
    const forFinal = await finance.client.rpc("invoice_contract_deposits", {
      p_organisation_id: owner.orgId,
      p_contract_id: seed.coastline.contractId,
      p_invoice_id: finalId,
    });
    expect(forFinal.data).toEqual([
      expect.objectContaining({ available_kobo: "29875000", vat_left_kobo: "2240625" }),
    ]);
    for (const [user, org] of [
      [hr, owner.orgId],
      [other, owner.orgId],
    ] as const) {
      const { error } = await user.client.rpc("invoice_contract_deposits", {
        p_organisation_id: org,
        p_contract_id: seed.coastline.contractId,
      });
      expect(error?.code).toBe("42501");
    }
  });

  it("refuses a deposit already deducted, on another contract, or a forged deduction", async () => {
    const fin = await invoice(finalId);
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(finance, "finance"), addDeductionSpec, {
          invoiceId: finalId,
          expectedSha: fin.sha,
          depositInvoiceId: depositId,
        }),
      ),
    ).toMatch(/already deducted/);
    // The real payload with the deduction's VAT share (and the totals) forged: the database works
    // the share out itself under the deposit's lock and refuses (MLIN7).
    const { priced } = await refreshPlan(ctxOf(finance, "finance"), finalId, fin.sha);
    const payload = draftPayload(
      priced.draft,
      priced.inputs,
      priced.inputsSha256,
      null,
    ) as unknown as {
      lines: Record<string, unknown>[];
      totals: Record<string, string>;
    };
    const ded = payload.lines.find((l) => l.kind === "deposit_deduction")!;
    ded.deduction_vat_kobo = "-2240626";
    payload.totals.vat_kobo = (BigInt(payload.totals.vat_kobo!) - 1n).toString();
    payload.totals.total_kobo = (BigInt(payload.totals.total_kobo!) - 1n).toString();
    const { error } = await admin.rpc("refresh_invoice_draft", {
      p_organisation_id: owner.orgId,
      p_actor: finance.id,
      p_invoice_id: finalId,
      p_expected_sha256: fin.sha,
      p_draft: payload as unknown as Json,
      p_event: "refreshed",
    });
    expect(error).toMatchObject({
      code: "MLIN7",
      message: "A deduction's figures aren't its deposit's.",
    });
    expect((await invoice(finalId)).sha).toBe(fin.sha);
    // Another company's posted deposit, named in the real payload: refused (security review L3).
    await setServices(other.orgId);
    const theirs = await runMutation(otherCtx(), createDepositSpec, {
      ...newDeposit(),
      contractId: otherSeed.coastline.contractId,
    });
    otherDepositId = theirs.invoiceId;
    await runMutation(otherCtx(), postInvoiceSpec, {
      invoiceId: otherDepositId,
      expectedSha: (await invoice(otherDepositId)).sha,
      issueDate: today,
    });
    ded.deduction_vat_kobo = "-2240625";
    ded.deposit_invoice_id = otherDepositId;
    payload.totals.vat_kobo = (BigInt(payload.totals.vat_kobo!) + 1n).toString();
    payload.totals.total_kobo = (BigInt(payload.totals.total_kobo!) + 1n).toString();
    const cross = await admin.rpc("refresh_invoice_draft", {
      p_organisation_id: owner.orgId,
      p_actor: finance.id,
      p_invoice_id: finalId,
      p_expected_sha256: fin.sha,
      p_draft: payload as unknown as Json,
      p_event: "refreshed",
    });
    expect(cross.error).toMatchObject({
      code: "MLDP3",
      message: "Only a posted deposit of this contract is deducted.",
    });
    expect((await invoice(finalId)).sha).toBe(fin.sha);
    // A deduction on another contract's draft is refused too.
    await runMutation(ctxOf(finance, "finance"), createDraftsSpec, {
      upTo: "2026-10-31",
      clientIds: seed.marina.clientId,
    });
    const { rows: marina } = await db.query<{ id: string; sha: string }>(
      `select id::text, inputs_sha256 as sha from public.invoices
       where contract_id = $1 and lifecycle = 'draft'`,
      [seed.marina.contractId],
    );
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(finance, "finance"), addDeductionSpec, {
          invoiceId: marina[0]!.id,
          expectedSha: marina[0]!.sha,
          depositInvoiceId: depositId,
        }),
      ),
    ).toMatch(/isn't a posted deposit of this contract/);
  });

  it("removes and puts the deduction back", async () => {
    let fin = await invoice(finalId);
    await runMutation(ctxOf(finance, "finance"), removeDeductionSpec, {
      invoiceId: finalId,
      expectedSha: fin.sha,
      depositInvoiceId: depositId,
    });
    fin = await invoice(finalId);
    expect(fin.subtotal).toBe("59750000");
    await runMutation(ctxOf(finance, "finance"), addDeductionSpec, {
      invoiceId: finalId,
      expectedSha: fin.sha,
      depositInvoiceId: depositId,
      amount: "100,000",
    });
    fin = await invoice(finalId);
    // Part of the deposit: ₦100,000 at 7.5% VAT and 2% WHT.
    expect(fin).toMatchObject({ subtotal: "49750000", wht: "995000" });
    expect(BigInt(fin.vat)).toBe(4_481_250n - 750_000n);
    await runMutation(ctxOf(finance, "finance"), removeDeductionSpec, {
      invoiceId: finalId,
      expectedSha: fin.sha,
      depositInvoiceId: depositId,
    });
    fin = await invoice(finalId);
    await runMutation(ctxOf(finance, "finance"), addDeductionSpec, {
      invoiceId: finalId,
      expectedSha: fin.sha,
      depositInvoiceId: depositId,
    });
    expect((await invoice(finalId)).subtotal).toBe("29875000");
  });

  it("posts, and the deducted deposit can't be credited (MLDP5)", async () => {
    const posted = await post(finalId);
    expect(posted).toMatchObject({ lifecycle: "posted", number: "INV-0413" });
    const { rows } = await db.query<{ id: string }>(
      "select id::text from public.invoice_lines where invoice_id = $1",
      [depositId],
    );
    const { error } = await finance.client.rpc("post_credit_note", {
      p_organisation_id: owner.orgId,
      p_invoice_id: depositId,
      p_lines: [{ line_id: rows[0]!.id, amount_kobo: "100", bill_again: false }] as unknown as Json,
      p_reason: "Client cancelled part of the job",
      p_expected_total_kobo: "108",
      p_expected_outstanding_kobo: "0",
    });
    expect(error?.code).toBe("MLDP5");
  });

  it("is received once, when it is paid, and only the final invoice is still owed (13.11)", async () => {
    const f = await moneyIn(finance.client, owner.orgId, { clientId: seed.coastline.clientId });
    // The deposit less the 2% WHT kept; posting the final invoice added nothing.
    expect(f.receivedAllKobo).toBe(31_518_125n);
    expect(f.owedKobo).toBe(BigInt((await invoice(finalId)).total));
    expect(f.owedKobo).toBe(32_115_625n);
  });

  it("counts the deposit once in the margins' revenue, inside the final invoice's gross (7.5 review L2)", async () => {
    const { rows, totalKobo } = await marginRevenue();
    // The final invoice's gross lines (₦597,500) only: never the deposit invoice beside them, and
    // never the deduction line taking it off again.
    expect(totalKobo).toBe(59_750_000n);
    expect(rows.some((r) => r.invoice_id === depositId)).toBe(false);
    expect(rows.some((r) => r.line_kind === "deposit_deduction")).toBe(false);
    expect(rows.every((r) => r.invoice_id === finalId && r.source === "invoice")).toBe(true);
  });

  it("a whole credit of the final invoice gives the deduction back and frees the deposit", async () => {
    const note = { invoiceId: finalId, reason: "Billed on the wrong contract", whole: "on" };
    const preview = await previewPostCreditNote(
      ctxOf(finance, "finance"),
      postCreditNoteSchema.parse(note),
    );
    expect(preview.expectedTotal).toBe("32115625");
    await runMutation(ctxOf(finance, "finance"), postCreditNoteSpec, {
      ...note,
      expectedTotal: preview.expectedTotal,
      expectedOutstanding: preview.expectedOutstanding,
    });
    const { data } = await finance.client.rpc("invoice_contract_deposits", {
      p_organisation_id: owner.orgId,
      p_contract_id: seed.coastline.contractId,
    });
    expect(data).toEqual([
      expect.objectContaining({
        invoice_id: depositId,
        available_kobo: "29875000",
        vat_left_kobo: "2240625",
        wht_left_kobo: "597500",
      }),
    ]);
    // Slice 7.5 review L2: the credit note's line giving the deduction back (positive) isn't
    // revenue, so the deposit isn't counted a second time: the gross lines' credit takes the
    // final invoice's revenue to ₦0, and the freed deposit waits for its next final invoice.
    const { rows: back } = await db.query<{ amount: string }>(
      `select cl.amount_kobo::text as amount from public.credit_note_lines cl
       join public.invoice_lines il on il.id = cl.invoice_line_id
       where cl.invoice_id = $1 and il.kind = 'deposit_deduction'`,
      [finalId],
    );
    expect(back).toEqual([{ amount: "29875000" }]);
    const { rows, totalKobo } = await marginRevenue();
    expect(totalKobo).toBe(0n);
    expect(rows.some((r) => r.invoice_id === depositId)).toBe(false);
    expect(rows.some((r) => r.line_kind === "deposit_deduction")).toBe(false);
    expect(rows.filter((r) => r.source === "credit_note")).not.toHaveLength(0);
  });
});

describe("a deposit paid by transfer (answer 7)", () => {
  let lineId = "";

  it("is made by owner or Finance only, dated the bank's value date, once per credit", async () => {
    // ₦315,181.25: the deposit's total less the 2% WHT the client deducts.
    const made = await recordImport(
      admin,
      owner.orgId,
      accountId,
      owner.id,
      statementCsv([{ narration: "COASTLINE ADVANCE DEPOSIT", creditKobo: 31_518_125n }]),
    );
    expect(made.error).toBeNull();
    const { rows } = await db.query<{ id: string; value_date: string }>(
      `select id::text, value_date::text from public.bank_statement_lines
       where import_id = $1 and direction = 'credit'`,
      [made.importId],
    );
    lineId = rows[0]!.id;
    const form = {
      statementLineId: lineId,
      contractId: seed.coastline.contractId,
      service: "Facility management, November 2026",
      serviceType: "services",
    };
    expect(
      await refusedCode(() => runMutation(ctxOf(ops, "ops_manager"), depositFromCreditSpec, form)),
    ).toMatch(/^forbidden/);
    const done = await runMutation(ctxOf(finance, "finance"), depositFromCreditSpec, form);
    // The operations manager drafts invoices but can't refresh or discard this one (security
    // review L1); the bank's value date still prints on it, for every invoice reader.
    const asOps = await admin.rpc("refresh_invoice_draft", {
      p_organisation_id: owner.orgId,
      p_actor: ops.id,
      p_invoice_id: done.invoiceId,
      p_expected_sha256: (await invoice(done.invoiceId)).sha,
      p_draft: {} as unknown as Json,
      p_event: "refreshed",
    });
    expect(asOps.error?.code).toBe("42501");
    const discard = await ops.client.rpc("discard_invoice_draft", {
      p_organisation_id: owner.orgId,
      p_invoice_id: done.invoiceId,
      p_reason: "Not needed",
      p_expected_sha: (await invoice(done.invoiceId)).sha,
    });
    expect(discard.error?.code).toBe("42501");
    const inv = await invoice(done.invoiceId);
    expect(inv).toMatchObject({
      kind: "deposit",
      subtotal: "29875000",
      total: "32115625",
      paid_on: rows[0]!.value_date,
      period_from: rows[0]!.value_date,
    });
    expect(
      await refusedCode(() => runMutation(ctxOf(finance, "finance"), depositFromCreditSpec, form)),
    ).toMatch(/already has a deposit invoice/);
    const posted = await post(done.invoiceId);
    expect(posted.lifecycle).toBe("posted");
    // The payment is then confirmed against it on Money in, as any payment.
    const paid = await runMutation(ctxOf(finance, "finance"), confirmPaymentSpec, {
      lineId,
      invoice1: done.invoiceId,
      amount1: "315,181.25",
      wht1: "5,975",
      vat1: "0",
      intent: "save",
    });
    expect(paid.paymentId).toBeTruthy();
  });

  it("makes no deposit invoice from a credit that may be money entered by hand (slice 13.8)", async () => {
    const invoiceId = await runMutation(ctxOf(finance, "finance"), createDepositSpec, newDeposit());
    const posted = await post(invoiceId.invoiceId);
    const enter = await finance.client.rpc("record_hand_payment", {
      p_organisation_id: owner.orgId,
      p_client_id: seed.coastline.clientId,
      p_method: "transfer",
      p_paid_on: lagosToday(),
      p_allocations: [
        {
          invoice_id: invoiceId.invoiceId,
          amount_kobo: "1234500",
          wht_kobo: "0",
          vat_withheld_kobo: "0",
          owes_kobo: posted.total,
        },
      ],
    });
    expect(enter.error).toBeNull();
    const { rows: acct } = await db.query<{ id: string }>(
      "select id::text from public.organisation_bank_accounts where organisation_id = $1 and status = 'active' limit 1",
      [owner.orgId],
    );
    const line = await statementCredit(
      owner.orgId,
      acct[0]!.id,
      owner.id,
      "ADVANCE 77",
      1_234_500n,
    );
    const form = {
      statementLineId: line.id,
      contractId: seed.coastline.contractId,
      service: "Facility management, December 2026",
      serviceType: "services",
    };
    const make = () => runMutation(ctxOf(finance, "finance"), depositFromCreditSpec, form);
    expect(await refusedCode(make)).toMatch(/entered by hand/);
    // Said to be a different payment, it is an ordinary credit again.
    const apart = await finance.client.rpc("tell_hand_payments_apart", {
      p_organisation_id: owner.orgId,
      p_line_id: line.id,
      p_payment_ids: [enter.data!],
    });
    expect(apart.error).toBeNull();
    expect((await make()).invoiceId).toBeTruthy();
  });

  it("deducts a deposit paid in full by hand, and not once that is reversed (slice 13.8)", async () => {
    const me = await createTenantUser("dp-hand", "Deposit By Hand Org");
    const its = await seedGoldenUnbilled(me.orgId, { forPosting: { ownerId: me.id } });
    await setServices(me.orgId);
    const ctx = {
      supabase: me.client,
      userId: me.id,
      organisationId: me.orgId,
      role: "owner" as Role,
    };
    const postIt = async (id: string) =>
      runMutation(ctx, postInvoiceSpec, {
        invoiceId: id,
        expectedSha: (await invoice(id)).sha,
        issueDate: today,
      });
    const { invoiceId: deposit } = await runMutation(ctx, createDepositSpec, {
      ...newDeposit(),
      contractId: its.coastline.contractId,
    });
    await postIt(deposit);
    await runMutation(ctx, createDraftsSpec, {
      upTo: "2026-10-31",
      clientIds: its.coastline.clientId,
    });
    const { rows } = await db.query<{ id: string }>(
      "select id::text from public.invoices where organisation_id = $1 and lifecycle = 'draft'",
      [me.orgId],
    );
    const final = rows[0]!.id;
    const deduct = async () =>
      runMutation(ctx, addDeductionSpec, {
        invoiceId: final,
        expectedSha: (await invoice(final)).sha,
        depositInvoiceId: deposit,
      });
    // ₦321,156.25 = ₦315,181.25 received and ₦5,975 WHT.
    const enter = async () => {
      const { data, error } = await me.client.rpc("record_hand_payment", {
        p_organisation_id: me.orgId,
        p_client_id: its.coastline.clientId,
        p_method: "transfer",
        p_paid_on: today,
        p_allocations: [
          {
            invoice_id: deposit,
            amount_kobo: "31518125",
            wht_kobo: "597500",
            vat_withheld_kobo: "0",
            owes_kobo: "32115625",
          },
        ],
      });
      expect(error).toBeNull();
      return data!;
    };
    expect(await refusedCode(deduct)).toMatch(/Only what the client has paid of deposit/);
    const first = await enter();
    await deduct();
    expect(await invoice(final)).toMatchObject({
      subtotal: "29875000",
      vat: "2240625",
      wht: "597500",
      total: "32115625",
    });
    // Reversed before the final invoice is posted: the deposit isn't paid, so it isn't deducted.
    const back = await me.client.rpc("reverse_hand_payment", {
      p_organisation_id: me.orgId,
      p_payment_id: first,
      p_reason: "The transfer never came",
    });
    expect(back.error).toBeNull();
    expect(await refusedCode(() => postIt(final))).toBeTruthy();
    expect((await invoice(final)).lifecycle).toBe("draft");

    const second = await enter();
    await postIt(final);
    // The bank shows it: linked, both invoices stay as they were and Received has it once.
    const { rows: acct } = await db.query<{ id: string }>(
      "select id::text from public.organisation_bank_accounts where organisation_id = $1",
      [me.orgId],
    );
    const line = await statementCredit(me.orgId, acct[0]!.id, me.id, "DEPOSIT", 31_518_125n);
    const link = await me.client.rpc("link_hand_payments", {
      p_organisation_id: me.orgId,
      p_line_id: line.id,
      p_payment_ids: [second],
    });
    expect(link.error).toBeNull();
    expect(await moneyIn(me.client, me.orgId)).toMatchObject({
      owedKobo: 32_115_625n,
      receivedKobo: 31_518_125n,
    });
  }, 120_000);

  it("refuses another company's statement credit (security review L3)", async () => {
    const theirs = await statementCredit(
      other.orgId,
      otherAccountId,
      other.id,
      "OTHER CLIENT ADVANCE",
      31_518_125n,
    );
    const { error } = await admin.rpc("create_deposit_invoice_draft", {
      p_organisation_id: owner.orgId,
      p_actor: finance.id,
      p_draft: {
        kind: "deposit",
        inputs_sha256: "0".repeat(64),
        client_id: seed.coastline.clientId,
        contract_id: seed.coastline.contractId,
        period_from: theirs.value_date,
        period_to: theirs.value_date,
        priced_on: theirs.value_date,
        deposit_service: "Facility management, December 2026",
        deposit_statement_line_id: theirs.id,
        deposit_paid_on: theirs.value_date,
        lines: [],
        totals: {},
      } as unknown as Json,
    });
    expect(error?.code).toBe("MLDP6");
    const { rows } = await db.query(
      "select count(*)::int as n from public.invoices where deposit_statement_line_id = $1",
      [theirs.id],
    );
    expect(rows[0]).toEqual({ n: 0 });
  });
});
