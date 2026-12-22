/**
 * Slice AC.1, the accountant's answers of 4 Dec 2026, against the real database (migration
 * 20261205233000_accountant_billing_fixes), through the server's own specs:
 * - One WHT credit note over an invoice paid in parts (answer 2): INV-0412 (₦642,312.50, ₦11,950
 *   WHT expected) paid ₦300,000 and ₦200,000 settled; the ₦11,950 note gives each payment its
 *   share in proportion (₦5,581.40 and ₦3,720.93, the database's largest remainder equal to
 *   allocateKobo), the unpaid rest's ₦2,647.67 waits and goes to the last payment when spread.
 *   More than max(expected, recorded) is refused (MLCX8), as is a payment another note covers.
 * - Proof of VAT withheld (answer 10): Marina withholds VAT; its ₦31,350 shows as awaited until a
 *   proof is recorded; more than the VAT withheld is refused; a payment under a standing proof
 *   can't be reversed (MLCXE); voided, it is awaited again. Lira's wht.summary counts it.
 * - VAT-off reason (answer 9): a standard contract with VAT off records "exempt supply" and the
 *   posted invoice keeps it; only owner, super admin and Finance set it (security review M1(c)),
 *   never bank details or an account number, only while VAT is off, cleared when it turns on.
 * - Roles: ops managers and another company read none of the proofs.
 * - Review fixes (4 Dec 2026): money M1 (a named note never takes a whole-invoice note's waiting
 *   share), M2 (received is the share, awaited the rest), L5 (allocate_kobo equals allocateKobo);
 *   security L2 (kept as written, direct calls refused, a role hiding Collections, MLCX9).
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { lagosToday } from "@/lib/dates";
import { wholeInvoiceWhtShares } from "@/lib/billing/withholding-evidence";
import { allocateKobo } from "@/lib/money";
import {
  previewRecordWhtCreditNote,
  recordWhtCreditNoteSchema,
  recordWhtCreditNoteSpec,
  spreadWhtCreditNoteSpec,
} from "@/server/business/collections/credit-notes";
import {
  loadInvoiceWhtBasis,
  loadWhtTracker,
} from "@/server/business/collections/credit-notes-data";
import { confirmPaymentSpec, reverseAllocationSpec } from "@/server/business/collections/payments";
import { loadVatProofTracker } from "@/server/business/collections/vat-proofs-data";
import { recordVatProofSpec, voidVatProofSpec } from "@/server/business/collections/vat-proofs";
import { setContractVatOffSpec } from "@/server/business/invoicing/billing-settings";
import { createDraftsSpec, postInvoiceSpec } from "@/server/business/invoicing/invoices";
import { MutationError, runMutation } from "@/server/identity/mutate";
import { whtSummaryRead } from "@/server/lira/reads/money-reads";
import type { Database } from "@/types/db";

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
let companyAdmin: TestUser;
let hidden: TestUser;
let whtNoteId = "";
let vatProofId = "";
let seed: GoldenUnbilled;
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

/** One statement credit, confirmed as a payment of one invoice; returns its allocation id. */
async function pay(
  invoiceId: string,
  narration: string,
  cashKobo: bigint,
  wht: string,
  vat = "0",
): Promise<string> {
  const made = await recordImport(
    admin,
    owner.orgId,
    accountId,
    owner.id,
    statementCsv([{ narration, creditKobo: cashKobo }]),
  );
  if (made.error) throw new Error(`import: ${made.error.message}`);
  const { rows: line } = await db.query<{ id: string }>(
    `select id::text from public.bank_statement_lines where import_id = $1 and direction = 'credit'`,
    [made.importId],
  );
  const naira = `${cashKobo / 100n}.${(cashKobo % 100n).toString().padStart(2, "0")}`;
  const paid = await runMutation(ctxOf(finance, "finance"), confirmPaymentSpec, {
    lineId: line[0]!.id,
    invoice1: invoiceId,
    amount1: naira,
    wht1: wht,
    vat1: vat,
    intent: "save",
  });
  const { rows } = await db.query<{ id: string }>(
    `select id::text from public.payment_allocations where payment_id = $1`,
    [paid.paymentId],
  );
  return rows[0]!.id;
}

async function itemsOf(noteId: string): Promise<Map<string, bigint>> {
  const { rows } = await db.query<{ allocation_id: string; wht: string }>(
    `select allocation_id::text, wht_kobo::text as wht from public.wht_credit_note_items
     where wht_credit_note_id = $1`,
    [noteId],
  );
  return new Map(rows.map((r) => [r.allocation_id, BigInt(r.wht)]));
}

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("ac-owner", "Accountant Answers Org");
  other = await createTenantUser("ac-other", "Other Accountant Answers Org");
  finance = await createTestUser("ac-fin");
  ops = await createTestUser("ac-ops");
  hr = await createTestUser("ac-hr");
  companyAdmin = await createTestUser("ac-admin");
  hidden = await createTestUser("ac-hidden");
  await addMember(finance, "finance");
  await addMember(ops, "ops_manager");
  await addMember(hr, "hr");
  await addMember(companyAdmin, "admin");
  seed = await seedGoldenUnbilled(owner.orgId, { forPosting: { ownerId: owner.id } });
  // Marina withholds VAT at source; Greenfield's standard contract has VAT switched off.
  await db.query("update public.clients set withholds_vat = true where id = $1", [
    seed.marina.clientId,
  ]);
  // Test setup only: the seed's contract is live, so its terms are changed with triggers off.
  await db.query("begin");
  await db.query("set local session_replication_role = replica");
  await db.query("update public.contracts set vat_applies = false where id = $1", [
    seed.greenfield.contractId,
  ]);
  await db.query("commit");
  const { rows: acct } = await db.query<{ id: string }>(
    `select id::text from public.organisation_bank_accounts
     where organisation_id = $1 and status = 'active' limit 1`,
    [owner.orgId],
  );
  accountId = acct[0]!.id;
  // A Finance-pack custom role that hides Collections, Invoices and Clients (security review L1, L2).
  const { data: roleId, error: roleError } = await owner.client.rpc("create_custom_role", {
    p_organisation_id: owner.orgId,
    p_name: "Finance without collections",
    p_packs: ["finance"],
    p_areas: [
      "roster",
      "attendance",
      "timesheets",
      "people",
      "team",
      "leave",
      "payroll",
      "projects",
      "unbilled",
      "revenue",
      "settings",
    ],
  });
  expect(roleError).toBeNull();
  const { data: token, error: inviteError } = await owner.client.rpc("create_membership_invite", {
    p_organisation_id: owner.orgId,
    p_email: hidden.email,
    p_role: "custom",
    p_custom_role_id: roleId!,
  });
  expect(inviteError).toBeNull();
  const accepted = await hidden.client.rpc("accept_membership_invite", { p_token: token! });
  expect(accepted.error).toBeNull();
}, 240_000);

afterAll(async () => {
  await db?.end();
});

describe("why VAT isn't charged (answer 9)", () => {
  it("records exempt supply on the contract, only for owner, super admin and Finance, and the posted invoice keeps it", async () => {
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(ops, "ops_manager"), setContractVatOffSpec, {
          contractId: seed.greenfield.contractId,
          basis: "exempt_supply",
          note: "",
          reason: "Accountant's answer",
        }),
      ),
    ).toBeDefined();
    // Security review M1(c): admins no longer set it, on screen or by a direct call.
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(companyAdmin, "admin"), setContractVatOffSpec, {
          contractId: seed.greenfield.contractId,
          basis: "exempt_supply",
          note: "",
          reason: "Accountant's answer",
        }),
      ),
    ).toBe("forbidden");
    const byAdmin = await companyAdmin.client.rpc("set_contract_vat_off_reason", {
      p_organisation_id: owner.orgId,
      p_contract_id: seed.greenfield.contractId,
      p_basis: "exempt_supply",
      p_note: "",
      p_reason: "Accountant's answer",
    });
    expect(byAdmin.error?.code).toBe("42501");
    // Security review L1: a role hiding Clients is refused with the area's own code.
    const byHidden = await hidden.client.rpc("set_contract_vat_off_reason", {
      p_organisation_id: owner.orgId,
      p_contract_id: seed.greenfield.contractId,
      p_basis: "exempt_supply",
      p_note: "",
      p_reason: "Accountant's answer",
    });
    expect(byHidden.error?.code).toBe("MLAR1");
    // Security review M1(a): the reason prints on invoices, so no account number or bank words.
    for (const note of [
      "Pay to 0123456789",
      "Ref 0123-456 789/0",
      "Outside Nigeria, 012.345.678.9",
      "Bank transfer only",
      "Send to acct ending 1234",
      "See our account page",
    ]) {
      const r = await finance.client.rpc("set_contract_vat_off_reason", {
        p_organisation_id: owner.orgId,
        p_contract_id: seed.greenfield.contractId,
        p_basis: "other",
        p_note: note,
        p_reason: "Accountant's answer",
      });
      expect(r.error?.code, note).toBe("MLIN4");
      expect(
        await refusedCode(() =>
          runMutation(ctxOf(finance, "finance"), setContractVatOffSpec, {
            contractId: seed.greenfield.contractId,
            basis: "other",
            note,
            reason: "Accountant's answer",
          }),
        ),
        note,
      ).toBe("invalid");
    }
    // The check constraints refuse the same, whoever writes.
    for (const [column, text] of [
      ["vat_off_note", "Pay to 0123456789"],
      ["vat_off_note", "Bank: anything"],
      ["vat_reference", "0123 456 7890"],
    ] as const) {
      await db.query("begin");
      await db.query("set local session_replication_role = replica");
      const refused = await db
        .query(
          `update public.contracts set ${column} = $2${
            column === "vat_off_note" ? ", vat_off_basis = 'other'" : ""
          } where id = $1`,
          [seed.greenfield.contractId, text],
        )
        .then(
          () => null,
          (e: { code?: string }) => e.code,
        );
      await db.query("rollback");
      expect(refused, `${column}: ${text}`).toBe("23514");
    }
    // Security review M1(b): only a standard contract with VAT switched off records a reason.
    const vatOn = await finance.client.rpc("set_contract_vat_off_reason", {
      p_organisation_id: owner.orgId,
      p_contract_id: seed.coastline.contractId,
      p_basis: "exempt_supply",
      p_note: "",
      p_reason: "Accountant's answer",
    });
    expect(vatOn.error?.code).toBe("MLIN4");
    const noNote = await finance.client.rpc("set_contract_vat_off_reason", {
      p_organisation_id: owner.orgId,
      p_contract_id: seed.greenfield.contractId,
      p_basis: "other",
      p_note: "",
      p_reason: "Accountant's answer",
    });
    expect(noNote.error?.code).toBe("MLIN4");
    await runMutation(ctxOf(finance, "finance"), setContractVatOffSpec, {
      contractId: seed.greenfield.contractId,
      basis: "exempt_supply",
      note: "",
      reason: "Accountant's answer",
    });
    const { rows: audit } = await db.query<{ n: string }>(
      `select count(*)::text as n from public.audit_log
       where organisation_id = $1 and action = 'billing.contract_vat_off_reason_set'`,
      [owner.orgId],
    );
    expect(Number(audit[0]!.n)).toBeGreaterThanOrEqual(1);

    const { rows: today } = await db.query<{ d: string }>(
      "select private.org_today($1)::text as d",
      [owner.orgId],
    );
    await runMutation(ctxOf(finance, "finance"), createDraftsSpec, {
      upTo: "2026-10-31",
      clientIds: [seed.coastline.clientId, seed.marina.clientId, seed.greenfield.clientId].join(
        ",",
      ),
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
      await runMutation(ctxOf(finance, "finance"), postInvoiceSpec, {
        invoiceId: rows[0]!.id,
        expectedSha: rows[0]!.sha,
        issueDate: today[0]!.d,
      });
      inv[n] = rows[0]!.id;
    }
    const { rows: posted } = await db.query(
      `select vat_treatment, vat_kobo::text as vat, vat_off_basis, vat_off_note,
         client_withholds_vat
       from public.invoices where id = any($1::uuid[]) order by number`,
      [[inv["412"], inv["413"], inv["414"]]],
    );
    expect(posted).toEqual([
      {
        vat_treatment: "standard",
        vat: "4481250",
        vat_off_basis: null,
        vat_off_note: null,
        client_withholds_vat: false,
      },
      {
        vat_treatment: "standard",
        vat: "3135000",
        vat_off_basis: null,
        vat_off_note: null,
        client_withholds_vat: true,
      },
      {
        vat_treatment: "not_charged",
        vat: "0",
        vat_off_basis: "exempt_supply",
        vat_off_note: null,
        client_withholds_vat: false,
      },
    ]);
    // A posted invoice keeps the reason it was posted with, whatever the contract says later.
    await runMutation(ctxOf(finance, "finance"), setContractVatOffSpec, {
      contractId: seed.greenfield.contractId,
      basis: "other",
      note: "Supply made outside Nigeria",
      reason: "Changed after posting",
    });
    const { rows: kept } = await db.query(
      `select vat_off_basis, vat_off_note from public.invoices where id = $1`,
      [inv["414"]],
    );
    expect(kept[0]).toEqual({ vat_off_basis: "exempt_supply", vat_off_note: null });

    // Money review L3/L4: turning VAT back on clears the reason, whoever writes (the trigger is
    // enabled always); the posted invoice keeps its own copy.
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query("update public.contracts set vat_applies = true where id = $1", [
      seed.greenfield.contractId,
    ]);
    await db.query("commit");
    const { rows: cleared } = await db.query(
      `select vat_off_basis, vat_off_note from public.contracts where id = $1`,
      [seed.greenfield.contractId],
    );
    expect(cleared[0]).toEqual({ vat_off_basis: null, vat_off_note: null });
    const { rows: stillKept } = await db.query(
      `select vat_off_basis from public.invoices where id = $1`,
      [inv["414"]],
    );
    expect(stillKept[0]).toEqual({ vat_off_basis: "exempt_supply" });
  });
});

describe("one WHT credit note over an invoice paid in parts (answer 2)", () => {
  let first = "";
  let second = "";
  let noteId = "";

  it("shares the note in proportion to what each payment settled, the rest awaiting payment", async () => {
    first = await pay(inv["412"], "COASTLINE LOGISTICS PART 1", 29_400_000n, "6000.00");
    second = await pay(inv["412"], "COASTLINE LOGISTICS PART 2", 19_600_000n, "4000.00");

    const basis = (await loadInvoiceWhtBasis(
      finance.client,
      owner.orgId,
      inv["412"],
      lagosToday(),
    ))!;
    expect(basis).toMatchObject({
      basisKobo: 64_231_250n,
      expectedWhtKobo: 1_195_000n,
      recordedWhtKobo: 1_000_000n,
      settledAllKobo: 50_000_000n,
      coveredByAnother: false,
      givenKobo: 0n,
    });

    // More than the larger of the expected and the recorded WHT is refused.
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(finance, "finance"), recordWhtCreditNoteSpec(), {
          clientId: seed.coastline.clientId,
          split: "invoice",
          invoiceId: inv["412"],
          reference: "CLL/WHT/OVER",
          issuedOn: lagosToday(),
          amount: "11,950.01",
        }),
      ),
    ).toBe("MLCX8");

    const made = await runMutation(ctxOf(finance, "finance"), recordWhtCreditNoteSpec(), {
      clientId: seed.coastline.clientId,
      split: "invoice",
      invoiceId: inv["412"],
      reference: "CLL/WHT/2026/412",
      issuedOn: lagosToday(),
      amount: "11,950.00",
    });
    noteId = made.whtCreditNoteId;
    whtNoteId = noteId;
    const items = await itemsOf(noteId);
    expect(items.get(first)).toBe(558_140n);
    expect(items.get(second)).toBe(372_093n);
    // The database's shares are exactly the TypeScript preview's (allocateKobo).
    const preview = wholeInvoiceWhtShares({
      noteLeftKobo: 1_195_000n,
      basisKobo: basis.basisKobo,
      settledAllKobo: basis.settledAllKobo,
      newPayments: basis.newPayments,
    });
    expect(new Map(preview.shares.map((s) => [s.allocationId, s.shareKobo]))).toEqual(items);
    expect(preview.awaitingPaymentKobo).toBe(264_767n);

    // Money review M2: received is each payment's share, awaited the WHT recorded less it.
    const tracker = await loadWhtTracker(finance.client, owner.orgId, lagosToday(), {
      clientId: seed.coastline.clientId,
    });
    expect(tracker.rows.find((r) => r.allocationId === first)).toMatchObject({
      state: "short",
      receivedKobo: 558_140n,
      awaitedKobo: 41_860n,
    });
    expect(tracker.rows.find((r) => r.allocationId === second)).toMatchObject({
      state: "short",
      receivedKobo: 372_093n,
      awaitedKobo: 27_907n,
    });
    expect(tracker.totals).toMatchObject({
      deductedKobo: 1_000_000n,
      receivedKobo: 930_233n,
      awaitedKobo: 69_767n,
      awaitedCount: 2,
    });

    // A payment the note covers can't be named by another note.
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(finance, "finance"), recordWhtCreditNoteSpec(), {
          clientId: seed.coastline.clientId,
          allocationIds: first,
          reference: "CLL/WHT/AGAIN",
          issuedOn: lagosToday(),
          amount: "6,000.00",
        }),
      ),
    ).toBe("MLCX8");
  });

  it("spreads the rest over the payment that settles the invoice, once", async () => {
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(finance, "finance"), spreadWhtCreditNoteSpec, {
          whtCreditNoteId: noteId,
        }),
      ),
    ).toBe("MLCX8");
    const last = await pay(inv["412"], "COASTLINE LOGISTICS PART 3", 14_036_250n, "1950.00");

    // Money review M1: the last payment waits on the whole-invoice note; naming it on another
    // note is refused in the preview, through the spec and by a direct call.
    const waiting = await loadWhtTracker(finance.client, owner.orgId, lagosToday(), {
      clientId: seed.coastline.clientId,
    });
    expect(waiting.rows.find((r) => r.allocationId === last)).toMatchObject({
      state: "waiting_on_note",
      waitingNoteId: noteId,
      receivedKobo: 0n,
    });
    const named = {
      clientId: seed.coastline.clientId,
      allocationIds: last,
      reference: "CLL/WHT/NAMED",
      issuedOn: lagosToday(),
      amount: "1,950.00",
    };
    await expect(
      previewRecordWhtCreditNote(ctxOf(finance, "finance"), recordWhtCreditNoteSchema.parse(named)),
    ).rejects.toMatchObject({ code: "invalid" });
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(finance, "finance"), recordWhtCreditNoteSpec(), named),
      ),
    ).toBe("MLCX8");
    const direct = await finance.client.rpc("record_wht_credit_note", {
      p_organisation_id: owner.orgId,
      p_id: randomUUID(),
      p_client_id: seed.coastline.clientId,
      p_reference: "CLL/WHT/NAMED",
      p_issued_on: lagosToday(),
      p_amount_kobo: "195000",
      p_allocation_ids: [last],
    });
    expect(direct.error?.code).toBe("MLCX8");
    // ops managers can't spread.
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(ops, "ops_manager"), spreadWhtCreditNoteSpec, {
          whtCreditNoteId: noteId,
        }),
      ),
    ).toBeDefined();
    const spread = await runMutation(ctxOf(finance, "finance"), spreadWhtCreditNoteSpec, {
      whtCreditNoteId: noteId,
    });
    expect(spread.payments).toBe(1);
    const items = await itemsOf(noteId);
    expect(items.get(last)).toBe(264_767n);
    expect([...items.values()].reduce((a, b) => a + b, 0n)).toBe(1_195_000n);
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(finance, "finance"), spreadWhtCreditNoteSpec, {
          whtCreditNoteId: noteId,
        }),
      ),
    ).toBe("MLCX8");
    const { rows: audit } = await db.query<{ n: string }>(
      `select count(*)::text as n from public.audit_log
       where organisation_id = $1 and action = 'billing.wht_credit_note_spread'`,
      [owner.orgId],
    );
    expect(audit[0]!.n).toBe("1");
  });
});

describe("proof of VAT withheld (answer 10)", () => {
  it("awaits Marina's proof, records it once, keeps its payment from reversal and voids it", async () => {
    const allocation = await pay(
      inv["413"],
      "MARINA VI TOWER INV 0413",
      40_964_000n,
      "8360.00",
      "31350.00",
    );
    // 13.11: VAT and WHT kept settle the invoice, and aren't money received.
    const figures = await moneyIn(finance.client, owner.orgId, { clientId: seed.marina.clientId });
    expect(figures.owedKobo).toBe(0n);
    expect(figures.receivedAllKobo).toBe(40_964_000n);

    let tracker = await loadVatProofTracker(finance.client, owner.orgId, lagosToday());
    expect(tracker.rows.find((r) => r.allocationId === allocation)).toMatchObject({
      state: "awaited",
      vatWithheldKobo: 3_135_000n,
      invoiceNumber: "INV-0413",
    });
    expect(tracker.totals).toMatchObject({ awaitedKobo: 3_135_000n, awaitedCount: 1 });
    const lira = await whtSummaryRead({ supabase: finance.client, organisationId: owner.orgId });
    expect(lira.vatProof).toEqual({
      awaitedPayments: 1,
      awaitedKobo: "3135000",
      withheldKobo: "3135000",
    });

    const input = {
      clientId: seed.marina.clientId,
      kind: "schedule",
      allocationIds: allocation,
      reference: "MVT/VAT/2026/10",
      issuedOn: lagosToday(),
      amount: "31,350.01",
    };
    expect(
      await refusedCode(() => runMutation(ctxOf(finance, "finance"), recordVatProofSpec(), input)),
    ).toBe("MLCX8");
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(ops, "ops_manager"), recordVatProofSpec(), {
          ...input,
          amount: "31,350.00",
        }),
      ),
    ).toBeDefined();
    const recorded = await runMutation(ctxOf(finance, "finance"), recordVatProofSpec(), {
      ...input,
      amount: "31,350.00",
    });
    vatProofId = recorded.proofId;
    tracker = await loadVatProofTracker(finance.client, owner.orgId, lagosToday());
    expect(tracker.rows.find((r) => r.allocationId === allocation)!.state).toBe("received");
    expect(tracker.totals.awaitedKobo).toBe(0n);
    // Covered once only.
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(finance, "finance"), recordVatProofSpec(), {
          ...input,
          reference: "MVT/VAT/2026/10B",
          amount: "31,350.00",
        }),
      ),
    ).toBe("MLCX8");
    // While the proof stands, the payment it covers can't be reversed.
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(finance, "finance"), reverseAllocationSpec, {
          allocationId: allocation,
          reason: "Wrong invoice",
        }),
      ),
    ).toBe("MLCXE");
    // Insert-only for everyone.
    await expect(
      db.query("update public.vat_withholding_proofs set reference = 'X' where id = $1", [
        recorded.proofId,
      ]),
    ).rejects.toBeTruthy();
    // ops managers and another company read none of it.
    expect((await ops.client.from("vat_withholding_proofs").select("id")).data ?? []).toEqual([]);
    expect(
      (await other.client.from("vat_withholding_proof_items").select("id")).data ?? [],
    ).toEqual([]);

    await runMutation(ctxOf(finance, "finance"), voidVatProofSpec, {
      proofId: recorded.proofId,
      reason: "Recorded against the wrong month",
    });
    tracker = await loadVatProofTracker(finance.client, owner.orgId, lagosToday());
    expect(tracker.rows.find((r) => r.allocationId === allocation)!.state).toBe("awaited");
    expect(tracker.proofs.find((p) => p.id === recorded.proofId)).toMatchObject({
      voided: true,
      kind: "schedule",
      recordedKobo: 3_135_000n,
    });
    const { rows: audit } = await db.query<{ action: string }>(
      `select distinct action from public.audit_log
       where organisation_id = $1 and action like 'billing.vat_proof%' order by action`,
      [owner.orgId],
    );
    expect(audit.map((a) => a.action)).toEqual([
      "billing.vat_proof_recorded",
      "billing.vat_proof_voided",
    ]);

    // MLCX9: a scan that isn't in storage, or isn't the size recorded, is refused.
    const proofId = randomUUID();
    const withScan = (size: number) =>
      finance.client.rpc("record_vat_withholding_proof", {
        p_organisation_id: owner.orgId,
        p_id: proofId,
        p_client_id: seed.marina.clientId,
        p_kind: "schedule",
        p_reference: "MVT/VAT/2026/10C",
        p_issued_on: lagosToday(),
        p_amount_kobo: "3135000",
        p_allocation_ids: [allocation],
        p_scan_type: "pdf",
        p_scan_sha256: "a".repeat(64),
        p_scan_size_bytes: size,
      });
    expect((await withScan(64)).error?.code).toBe("MLCX9");
    const bytes = new TextEncoder().encode(`%PDF-1.4\n${"x".repeat(55)}`);
    const uploaded = await admin.storage
      .from("billing-evidence")
      .upload(`${owner.orgId}/vat/${proofId}.pdf`, bytes, { contentType: "application/pdf" });
    expect(uploaded.error).toBeNull();
    expect((await withScan(bytes.length + 1)).error?.code).toBe("MLCX9");
    const { rows: none } = await db.query<{ n: string }>(
      `select count(*)::text as n from public.vat_withholding_proofs where id = $1`,
      [proofId],
    );
    expect(none[0]!.n).toBe("0");
    await admin.storage.from("billing-evidence").remove([`${owner.orgId}/vat/${proofId}.pdf`]);
  });
});

describe("review fixes (4 Dec 2026)", () => {
  it("splits in the database exactly as allocateKobo does, ties included (money review L5)", async () => {
    const cases: [bigint, bigint[]][] = [
      [100n, [1n, 1n, 1n]],
      [1_000n, [3n, 3n, 3n]],
      [7n, [1n, 1n, 1n, 1n]],
      [10n, [2n, 2n, 1n, 0n]],
      [5n, [1n, 2n, 3n, 4n]],
      [1_195_000n, [600_000n, 400_000n, 195_000n]],
      [264_767n, [195_000n, 195_000n, 390_000n]],
      [1n, [5n, 5n, 5n, 5n, 5n]],
      [999_999n, [333_333n, 333_333n, 333_333n]],
    ];
    for (const [total, weights] of cases) {
      const { rows } = await db.query<{ parts: string[] }>(
        "select private.allocate_kobo($1::bigint, $2::bigint[])::text[] as parts",
        [total.toString(), weights.map(String)],
      );
      expect(rows[0]!.parts.map(BigInt), `${total} over ${weights.join(",")}`).toEqual(
        allocateKobo(total, weights),
      );
    }
  });

  it("keeps proofs of VAT withheld as written for everyone (MLCXA)", async () => {
    for (const table of [
      "vat_withholding_proofs",
      "vat_withholding_proof_items",
      "vat_withholding_proof_voids",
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
        expect(refused, `${table}: ${sql}`).toBe("MLCXA");
      }
      const truncated = await db.query(`truncate public.${table} cascade`).then(
        () => null,
        (e: { code?: string }) => e.code,
      );
      expect(truncated, table).not.toBeNull();
    }
  });

  it("refuses direct calls from ops managers, HR, another company and a role hiding Collections", async () => {
    const { rows: alloc } = await db.query<{ id: string }>(
      `select allocation_id::text as id from public.vat_withholding_proof_items where proof_id = $1`,
      [vatProofId],
    );
    const calls = (orgId: string) =>
      [
        [
          "record_vat_withholding_proof",
          {
            p_organisation_id: orgId,
            p_id: randomUUID(),
            p_client_id: seed.marina.clientId,
            p_kind: "schedule",
            p_reference: "MVT/VAT/DIRECT",
            p_issued_on: lagosToday(),
            p_amount_kobo: "100",
            p_allocation_ids: [alloc[0]!.id],
          },
        ],
        [
          "void_vat_withholding_proof",
          { p_organisation_id: orgId, p_id: vatProofId, p_reason: "Direct call" },
        ],
        ["open_vat_withholding_proof_scan", { p_organisation_id: orgId, p_id: vatProofId }],
        ["spread_wht_credit_note", { p_organisation_id: orgId, p_id: whtNoteId }],
      ] as const;
    for (const [who, user, expected] of [
      ["ops manager", ops, "42501"],
      ["HR", hr, "42501"],
      ["another company", other, "42501"],
      ["a role hiding Collections", hidden, "MLAR1"],
    ] as const) {
      for (const [fn, args] of calls(owner.orgId)) {
        const r = await user.client.rpc(fn, args as never);
        expect(r.error?.code, `${who}: ${fn}`).toBe(expected);
      }
    }
    // A role hiding Collections and Invoices reads none of it.
    for (const table of [
      "vat_withholding_proofs",
      "vat_withholding_proof_items",
      "vat_withholding_proof_voids",
      "wht_credit_notes",
      "wht_credit_note_items",
    ] as const) {
      const { data, error } = await hidden.client.from(table).select("id");
      expect(error, table).toBeNull();
      expect(data ?? [], table).toEqual([]);
    }
  });
});
