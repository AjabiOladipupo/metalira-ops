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
 *   posted invoice keeps it; only owner, admin and Finance set it.
 * - Roles: ops managers and another company read none of the proofs.
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { lagosToday } from "@/lib/dates";
import { wholeInvoiceWhtShares } from "@/lib/billing/withholding-evidence";
import {
  recordWhtCreditNoteSpec,
  spreadWhtCreditNoteSpec,
} from "@/server/business/collections/credit-notes";
import { loadInvoiceWhtBasis } from "@/server/business/collections/credit-notes-data";
import { confirmPaymentSpec, reverseAllocationSpec } from "@/server/business/collections/payments";
import { loadVatProofTracker } from "@/server/business/collections/vat-proofs-data";
import { recordVatProofSpec, voidVatProofSpec } from "@/server/business/collections/vat-proofs";
import { setContractVatOffSpec } from "@/server/business/invoicing/billing-settings";
import { createDraftsSpec, postInvoiceSpec } from "@/server/business/invoicing/invoices";
import { MutationError, runMutation } from "@/server/identity/mutate";
import { whtSummaryRead } from "@/server/lira/reads/money-reads";
import type { Database } from "@/types/db";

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
  await addMember(finance, "finance");
  await addMember(ops, "ops_manager");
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
}, 240_000);

afterAll(async () => {
  await db?.end();
});

describe("why VAT isn't charged (answer 9)", () => {
  it("records exempt supply on the contract, only for owner, admin and Finance, and the posted invoice keeps it", async () => {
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
  });
});
