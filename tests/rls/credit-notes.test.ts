/**
 * Slice 6.7: credit notes, client credit refunds and the WHT credit-note tracker, against the real
 * database (migration 20261127190000_credit_notes), through the server's own specs:
 * - The accept line: crediting a Coastline line (INV-0412's day shifts) with "bill again" frees
 *   its Work Units (no longer on an invoice, no longer locked) and the invoice's balance falls by
 *   the line plus its VAT (₦275,000 + ₦20,625); Greenfield's ₦7,920 WHT shows as awaiting a credit
 *   note until it is recorded.
 * - After payment (the accountant): crediting ₦100,000 of the paid INV-0414 keeps the ₦2,000 WHT
 *   the client deducted on it and puts ₦105,500 (net cash plus the VAT) on the client's credit;
 *   the allocation that paid it can't be reversed any more; refunds never exceed the credit.
 * - Refusals: more than a line has left (MLCX2), bill again on part of a line (MLCX3), a total
 *   other than the one the person saw (MLCX4, and no number used), a WHT credit note for an
 *   allocation already covered (MLCX8).
 * - Numbers CN-0001, CN-0002, … are gap-free; credit notes, lines, refunds and WHT credit notes are
 *   insert-only for everyone (triggers in replica mode too); a freed source never stands again.
 * - Roles: the owner and Finance credit and record; admin reads; ops managers, hr and another
 *   company neither read nor write.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { lagosToday } from "@/lib/dates";
import {
  matchRefundSpec,
  postCreditNoteSpec,
  recordRefundSpec,
  recordWhtCreditNoteSpec,
  voidWhtCreditNoteSpec,
} from "@/server/business/collections/credit-notes";
import { listCreditNotes, loadWhtTracker } from "@/server/business/collections/credit-notes-data";
import {
  confirmPaymentSpec,
  matchStatementCredits,
  reverseAllocationSpec,
} from "@/server/business/collections/payments";
import { loadInvoiceBalances } from "@/server/business/collections/payments-data";
import { createDraftsSpec, postInvoiceSpec } from "@/server/business/invoicing/invoices";
import { clientHealth } from "@/server/lira/reads/client-health";
import {
  contractsEndingRead,
  paymentsShortExplain,
  whtSummaryRead,
} from "@/server/lira/reads/money-reads";
import { billingOvertimeLeak } from "@/server/lira/reads/overtime-leak";
import { workUnloggedRead } from "@/server/lira/reads/unlogged";
import { MutationError, runMutation } from "@/server/identity/mutate";
import type { Database } from "@/types/db";

import { moneyIn } from "./helpers/money-in";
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
let seed: GoldenUnbilled;
let accountId: string;
const inv: Record<"412" | "413" | "414", string> = { "412": "", "413": "", "414": "" };
let dayLineId = "";
let greenfieldLineId = "";
let greenfieldAllocationId = "";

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

async function balance(invoiceId: string) {
  const { data, error } = await finance.client
    .from("invoice_balances")
    .select(
      "outstanding_kobo::text, credited_kobo::text, released_kobo::text, expected_wht_kobo::text",
    )
    .eq("organisation_id", owner.orgId)
    .eq("invoice_id", invoiceId)
    .single();
  if (error) throw new Error(`balance: ${error.message}`);
  return {
    outstanding: data.outstanding_kobo,
    credited: data.credited_kobo,
    released: data.released_kobo,
    expectedWht: data.expected_wht_kobo,
  };
}

async function sourcesOf(lineId: string) {
  const { rows } = await db.query<{ work_unit_id: string; stands: boolean }>(
    `select work_unit_id::text, stands from public.invoice_line_sources where line_id = $1`,
    [lineId],
  );
  return rows;
}

async function creditOf(clientId: string): Promise<bigint> {
  const { rows } = await db.query<{ s: string | null }>(
    `select sum(amount_kobo)::text as s from public.client_credit_entries
     where organisation_id = $1 and client_id = $2`,
    [owner.orgId, clientId],
  );
  return BigInt(rows[0]!.s ?? "0");
}

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("cn-owner", "Credit Notes Org");
  other = await createTenantUser("cn-other", "Other Credit Notes Org");
  finance = await createTestUser("cn-fin");
  adminUser = await createTestUser("cn-admin");
  ops = await createTestUser("cn-ops");
  hr = await createTestUser("cn-hr");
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
  const { rows: lines } = await db.query<{ id: string; invoice_id: string; amount: string }>(
    `select l.id::text, l.invoice_id::text, l.amount_kobo::text as amount
     from public.invoice_lines l
     where l.organisation_id = $1 and l.invoice_id in ($2, $3) order by l.position`,
    [owner.orgId, inv["412"], inv["414"]],
  );
  dayLineId = lines.find((l) => l.invoice_id === inv["412"] && l.amount === "27500000")!.id;
  greenfieldLineId = lines.find((l) => l.invoice_id === inv["414"])!.id;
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

describe("the accept line", () => {
  it("credits INV-0412's day shifts with bill again: the units are free and the balance falls by the line and its VAT", async () => {
    const before = await sourcesOf(dayLineId);
    expect(before.length).toBe(22);
    for (const s of before) {
      const { rows } = await db.query<{ billed: boolean }>(
        "select private.work_unit_billed($1, $2) as billed",
        [owner.orgId, s.work_unit_id],
      );
      expect(rows[0]!.billed).toBe(true);
    }
    const made = await runMutation(ctxOf(finance, "finance"), postCreditNoteSpec, {
      invoiceId: inv["412"],
      reason: "Day shifts billed at the wrong post",
      [`line_${dayLineId}`]: "on",
      [`again_${dayLineId}`]: "on",
      expectedTotal: "29562500",
      expectedOutstanding: "64231250",
    });
    const { rows: note } = await db.query(
      `select number, subtotal_kobo::text as sub, vat_kobo::text as vat, total_kobo::text as total,
         expected_wht_kobo::text as wht, to_credit_kobo::text as to_credit, created_by = $2 as by_fin
       from public.credit_notes where id = $1`,
      [made.creditNoteId, finance.id],
    );
    expect(note[0]).toEqual({
      number: "CN-0001",
      sub: "-27500000",
      vat: "-2062500",
      total: "-29562500",
      wht: "-550000",
      to_credit: "0",
      by_fin: true,
    });
    expect(await balance(inv["412"])).toEqual({
      outstanding: (64_231_250n - 29_562_500n).toString(),
      credited: "29562500",
      released: "0",
      expectedWht: (1_195_000n - 550_000n).toString(),
    });
    const after = await sourcesOf(dayLineId);
    expect(after.every((s) => !s.stands)).toBe(true);
    for (const s of after) {
      const { rows } = await db.query<{ billed: boolean; on_invoice: boolean }>(
        `select private.work_unit_billed($1, $2) as billed,
           private.work_unit_on_invoice($1, $2) as on_invoice`,
        [owner.orgId, s.work_unit_id],
      );
      expect(rows[0]).toEqual({ billed: false, on_invoice: false });
    }
    // The other lines' Work Units still stand.
    const { rows: standing } = await db.query<{ n: string }>(
      `select count(*)::text as n from public.invoice_line_sources
       where invoice_id = $1 and stands`,
      [inv["412"]],
    );
    expect(Number(standing[0]!.n)).toBeGreaterThan(0);
  });

  it("puts the freed Work Units back in the unbilled queue", async () => {
    const { data, error } = await finance.client.rpc("unbilled_inputs", {
      p_organisation_id: owner.orgId,
      p_up_to: "2026-10-31",
      p_client_ids: [seed.coastline.clientId],
    });
    expect(error).toBeNull();
    const ids = new Set((await sourcesOf(dayLineId)).map((s) => s.work_unit_id));
    const units = JSON.stringify(data);
    expect([...ids].every((id) => units.includes(id))).toBe(true);
  });

  it("shows Greenfield's ₦7,920 WHT as awaiting a credit note until it is recorded", async () => {
    const made = await recordImport(
      admin,
      owner.orgId,
      accountId,
      owner.id,
      fixtureBytes("generic-october-2026.csv"),
    );
    if (made.error) throw new Error(`import: ${made.error.message}`);
    await matchStatementCredits(finance.client, owner.orgId, made.importId);
    const { rows: line } = await db.query<{ id: string }>(
      `select id::text from public.bank_statement_lines
       where organisation_id = $1 and narration = 'GREENFIELD ESTATES LTD INV 0414 OCT'`,
      [owner.orgId],
    );
    const paid = await runMutation(ctxOf(finance, "finance"), confirmPaymentSpec, {
      lineId: line[0]!.id,
      invoice1: inv["414"],
      amount1: "417780.00",
      wht1: "7920.00",
      intent: "save",
    });
    const { rows: alloc } = await db.query<{ id: string }>(
      `select id::text from public.payment_allocations where payment_id = $1`,
      [paid.paymentId],
    );
    greenfieldAllocationId = alloc[0]!.id;

    let tracker = await loadWhtTracker(finance.client, owner.orgId, lagosToday());
    const row = tracker.rows.find((r) => r.allocationId === greenfieldAllocationId)!;
    expect(row).toMatchObject({ state: "awaited", whtKobo: 792_000n, invoiceNumber: "INV-0414" });
    expect(tracker.totals.awaitedKobo).toBe(792_000n);

    // Lira L2.10 (decision 26): the short payment explained with the invoice page's own figures,
    // to the kobo, and the WHT awaited by client; another company sees neither.
    const ctx = { supabase: finance.client, organisationId: owner.orgId };
    const explained = await paymentsShortExplain(ctx, { invoice: "INV-0414" });
    const page = await loadInvoiceBalances(finance.client, owner.orgId, {
      today: lagosToday(),
      invoiceIds: [inv["414"]],
    });
    expect(explained.invoices).toHaveLength(1);
    expect(explained.invoices[0]).toMatchObject({
      invoice: "INV-0414",
      totalKobo: page[0]!.totalKobo.toString(),
      paidKobo: page[0]!.paidKobo.toString(),
      whtKeptKobo: "792000",
      vatWithheldKobo: page[0]!.vatWithheldKobo.toString(),
      creditedKobo: page[0]!.creditedKobo.toString(),
      releasedKobo: page[0]!.releasedKobo.toString(),
      outstandingKobo: page[0]!.outstandingKobo.toString(),
    });
    const wht = await whtSummaryRead(ctx);
    expect(wht.awaitedKobo).toBe("792000");
    expect(wht.clients.map((c) => [c.oldestInvoice, c.awaitedKobo])).toEqual([
      ["INV-0414", "792000"],
    ]);
    await expect(
      paymentsShortExplain(
        { supabase: other.client, organisationId: owner.orgId },
        {
          invoice: "INV-0414",
        },
      ),
    ).rejects.toThrow(/No posted invoice/);
    const otherWht = await whtSummaryRead({ supabase: other.client, organisationId: owner.orgId });
    expect(otherWht.allocations).toBe(0);
    // The overtime leak (decision 24) runs under the billing readers' RLS: another company's
    // owner is refused by unbilled_inputs, and Finance gets a consistent split.
    await expect(
      billingOvertimeLeak({ supabase: other.client, organisationId: owner.orgId }, {}),
    ).rejects.toThrow(/can't see billing/);
    const leak = await billingOvertimeLeak(ctx, { months: 6 });
    expect(leak.paidMinutes).toBe(leak.billedMinutes + leak.unbilledMinutes);
    // Work not logged (decision 32): another company's owner reads nothing of this company.
    const unlogged = await workUnloggedRead(
      {
        supabase: other.client,
        organisationId: owner.orgId,
        viewer: {
          userId: other.id,
          role: "owner",
          modules: { shifts: true, people: true, payroll: true },
          businessType: "workforce",
        },
      },
      {},
    );
    expect([unlogged.jobDaysNotLogged, unlogged.visitDaysPending]).toEqual([0, 0]);
    // The client health card (13) and contracts ending (12): another company's owner can't find
    // this company's client by name, and sees none of its contracts.
    const otherViewer = {
      supabase: other.client,
      organisationId: owner.orgId,
      viewer: {
        userId: other.id,
        role: "owner" as const,
        modules: { shifts: true, people: true, payroll: true },
        businessType: "workforce" as const,
      },
    };
    await expect(clientHealth(otherViewer, { client: "Greenfield Estates" })).rejects.toThrow(
      /No client called/,
    );
    const otherEnding = await contractsEndingRead(
      { supabase: other.client, organisationId: owner.orgId },
      { days: 180 },
    );
    expect([otherEnding.count, otherEnding.contracts]).toEqual([0, []]);
    // With the billing inputs stubbed past unbilled_inputs' refusal, RLS still returns none of
    // this company's Work Units, so nothing is classified for another company's owner.
    const otherLeak = await billingOvertimeLeak(
      otherViewer,
      { months: 6 },
      {
        inputs: async () => ({
          today: lagosToday(),
          vat: { registered: true, registeredFrom: null, rateBps: 750 },
          contracts: [],
          rateCards: [],
          units: [],
          pending: [],
        }),
      },
    );
    expect([otherLeak.paidMinutes, otherLeak.rows]).toEqual([0, []]);

    const recorded = await runMutation(ctxOf(finance, "finance"), recordWhtCreditNoteSpec(), {
      clientId: seed.greenfield.clientId,
      allocationIds: greenfieldAllocationId,
      reference: "GEL/WHT/2026/118",
      issuedOn: lagosToday(),
      amount: "7,920.00",
    });
    tracker = await loadWhtTracker(finance.client, owner.orgId, lagosToday());
    expect(tracker.rows.find((r) => r.allocationId === greenfieldAllocationId)!.state).toBe(
      "received",
    );
    expect(tracker.totals.awaitedKobo).toBe(0n);
    // A certificate for more than the WHT recorded on the payments it names is refused (AC.1:
    // less is accepted and its shortfall shown).
    const short = await finance.client.rpc("record_wht_credit_note", {
      p_organisation_id: owner.orgId,
      p_id: randomUUID(),
      p_client_id: seed.greenfield.clientId,
      p_reference: "GEL/WHT/OVER",
      p_issued_on: lagosToday(),
      p_amount_kobo: "792001",
      p_allocation_ids: [greenfieldAllocationId],
    });
    expect(short.error?.code).toBe("MLCX8");
    // Covered once only.
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(finance, "finance"), recordWhtCreditNoteSpec(), {
          clientId: seed.greenfield.clientId,
          allocationIds: greenfieldAllocationId,
          reference: "GEL/WHT/2026/119",
          issuedOn: lagosToday(),
          amount: "7,920.00",
        }),
      ),
    ).toBe("MLCX8");
    // Slice 6.10: while the WHT credit note stands, the allocation it covers can't be reversed
    // (MLCXD, for every writer: the database owner in replica mode too).
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(finance, "finance"), reverseAllocationSpec, {
          allocationId: greenfieldAllocationId,
          reason: "Wrong invoice",
        }),
      ),
    ).toBe("MLCXD");
    await db.query("begin");
    try {
      await db.query("set local session_replication_role = replica");
      // The payment functions' own flag, so only the WHT note check stands in the way.
      await db.query("select set_config('metalira.payment_write', 'on', true)");
      await expect(
        db.query(
          `insert into public.payment_allocations (organisation_id, source, payment_id, client_id,
             invoice_id, entry, reverses_id, amount_kobo, wht_kobo, confirmation, actor_id, reason)
           select organisation_id, source, payment_id, client_id, invoice_id, 'reversal', id,
             -amount_kobo, -wht_kobo, 'person', $2, 'Replica reversal'
           from public.payment_allocations where id = $1`,
          [greenfieldAllocationId, finance.id],
        ),
      ).rejects.toMatchObject({ code: "MLCXD" });
    } finally {
      await db.query("rollback");
    }
    const { rows: fires } = await db.query<{ tgenabled: string }>(
      `select tgenabled from pg_trigger where tgname = 'payment_allocations_wht_note_check'`,
    );
    expect(fires).toEqual([{ tgenabled: "A" }]);
    // Voided by mistake: awaited again, then recorded again.
    await runMutation(ctxOf(finance, "finance"), voidWhtCreditNoteSpec, {
      whtCreditNoteId: recorded.whtCreditNoteId,
      reason: "Recorded against the wrong month",
    });
    tracker = await loadWhtTracker(finance.client, owner.orgId, lagosToday());
    expect(tracker.rows.find((r) => r.allocationId === greenfieldAllocationId)!.state).toBe(
      "awaited",
    );
    await runMutation(ctxOf(finance, "finance"), recordWhtCreditNoteSpec(), {
      clientId: seed.greenfield.clientId,
      allocationIds: greenfieldAllocationId,
      reference: "GEL/WHT/2026/118A",
      issuedOn: lagosToday(),
      amount: "7,920.00",
    });
    // Admin reads the tracker; ops managers and hr read none of it.
    expect((await loadWhtTracker(adminUser.client, owner.orgId, lagosToday())).notes.length).toBe(
      2,
    );
    const opsRead = await ops.client.from("wht_credit_notes").select("id");
    expect(opsRead.data ?? []).toEqual([]);
  });
});

describe("after payment (the accountant)", () => {
  it("keeps the WHT the client deducted and credits the net cash plus the VAT", async () => {
    const creditBefore = await creditOf(seed.greenfield.clientId);
    const made = await runMutation(ctxOf(finance, "finance"), postCreditNoteSpec, {
      invoiceId: inv["414"],
      reason: "Two days not worked at the estate",
      [`line_${greenfieldLineId}`]: "on",
      [`amount_${greenfieldLineId}`]: "100,000",
      expectedTotal: "10750000",
      expectedOutstanding: "0",
    });
    const { rows } = await db.query(
      `select number, total_kobo::text as total, wht_kept_kobo::text as wht_kept,
         vat_kept_kobo::text as vat_kept, to_credit_kobo::text as to_credit
       from public.credit_notes where id = $1`,
      [made.creditNoteId],
    );
    expect(rows[0]).toEqual({
      number: "CN-0002",
      total: "-10750000",
      wht_kept: "200000",
      vat_kept: "0",
      to_credit: "10550000",
    });
    expect(await creditOf(seed.greenfield.clientId)).toBe(creditBefore + 10_550_000n);
    expect(await balance(inv["414"])).toEqual({
      outstanding: "0",
      credited: "10750000",
      released: "10750000",
      expectedWht: "792000",
    });
    // The allocation that paid it can't be reversed now.
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(finance, "finance"), reverseAllocationSpec, {
          allocationId: greenfieldAllocationId,
          reason: "Wrong client",
        }),
      ),
    ).toBe("MLCXB");
  });

  it("refunds the credit, never more than it, and matches the refund to the statement debit", async () => {
    const credit = await creditOf(seed.greenfield.clientId);
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(finance, "finance"), recordRefundSpec, {
          clientId: seed.greenfield.clientId,
          amount: ((credit + 1n) / 100n + 1n).toString(),
          paidOn: lagosToday(),
          reference: "FT26336REF01",
        }),
      ),
    ).toBe("MLCX6");
    const refund = await runMutation(ctxOf(finance, "finance"), recordRefundSpec, {
      clientId: seed.greenfield.clientId,
      amount: "105,500.00",
      paidOn: lagosToday(),
      reference: "FT26336REF01",
      reason: "Refund of CN-0002",
    });
    expect(await creditOf(seed.greenfield.clientId)).toBe(credit - 10_550_000n);

    const debit = await recordImport(
      admin,
      owner.orgId,
      accountId,
      owner.id,
      statementCsv([{ narration: "TRF GREENFIELD ESTATES REFUND", debitKobo: 10_550_000n }]),
    );
    if (debit.error) throw new Error(`import: ${debit.error.message}`);
    const { rows: line } = await db.query<{ id: string }>(
      `select id::text from public.bank_statement_lines
       where import_id = $1 and direction = 'debit'`,
      [debit.importId],
    );
    await runMutation(ctxOf(finance, "finance"), matchRefundSpec, {
      refundId: refund.refundId,
      lineId: line[0]!.id,
    });
    const { rows: status } = await db.query<{ status: string }>(
      "select status from public.bank_statement_lines where id = $1",
      [line[0]!.id],
    );
    expect(status[0]!.status).toBe("matched");
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(finance, "finance"), matchRefundSpec, {
          refundId: refund.refundId,
          lineId: line[0]!.id,
        }),
      ),
    ).toBe("MLCX7");
  });
});

describe("the figures on Invoices and Money in (13.11)", () => {
  it("take a part credit off what is owed, never below nothing, and put the work back to bill", async () => {
    const coastline = await moneyIn(finance.client, owner.orgId, {
      clientId: seed.coastline.clientId,
    });
    expect(coastline.owedKobo).toBe(BigInt((await balance(inv["412"])).outstanding));
    // The day line credited with bill again: ₦275,000 before VAT.
    expect(coastline.toBill.kobo).toBe(27_500_000n);
    // Credited after it was paid: the release is the client's credit, not a debt either way.
    const greenfield = await moneyIn(finance.client, owner.orgId, {
      clientId: seed.greenfield.clientId,
      month: "2026-10-01",
    });
    expect(greenfield.owedKobo).toBe(0n);
    // The refund paid back isn't taken off what came in.
    expect(greenfield.receivedKobo).toBe(41_778_000n);
  });
});

describe("refusals and numbers", () => {
  it("refuses more than is left, bill again on a part, and a changed total, using no number", async () => {
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(finance, "finance"), postCreditNoteSpec, {
          invoiceId: inv["412"],
          reason: "Again",
          [`line_${dayLineId}`]: "on",
          [`amount_${dayLineId}`]: "1.00",
        }),
      ),
    ).toBe("invalid");
    const direct = await finance.client.rpc("post_credit_note", {
      p_organisation_id: owner.orgId,
      p_invoice_id: inv["412"],
      p_lines: [{ line_id: dayLineId, amount_kobo: "1", bill_again: false }],
      p_reason: "Again",
      p_expected_total_kobo: "1",
      p_expected_outstanding_kobo: "0",
    });
    expect(direct.error?.code).toBe("MLCX2");
    const { rows: night } = await db.query<{ id: string }>(
      `select id::text from public.invoice_lines where invoice_id = $1 and amount_kobo = 30000000`,
      [inv["412"]],
    );
    const part = await finance.client.rpc("post_credit_note", {
      p_organisation_id: owner.orgId,
      p_invoice_id: inv["412"],
      p_lines: [{ line_id: night[0]!.id, amount_kobo: "100000", bill_again: true }],
      p_reason: "Part of the night line",
      p_expected_total_kobo: "107500",
      p_expected_outstanding_kobo: "0",
    });
    expect(part.error?.code).toBe("MLCX3");
    const changed = await finance.client.rpc("post_credit_note", {
      p_organisation_id: owner.orgId,
      p_invoice_id: inv["412"],
      p_lines: [{ line_id: night[0]!.id, amount_kobo: "100000", bill_again: false }],
      p_reason: "Part of the night line",
      p_expected_total_kobo: "100000",
      p_expected_outstanding_kobo: "0",
    });
    expect(changed.error?.code).toBe("MLCX4");
    const stale = await finance.client.rpc("post_credit_note", {
      p_organisation_id: owner.orgId,
      p_invoice_id: inv["412"],
      p_lines: [{ line_id: night[0]!.id, amount_kobo: "100000", bill_again: false }],
      p_reason: "Part of the night line",
      p_expected_total_kobo: "107500",
      p_expected_outstanding_kobo: "1",
    });
    expect(stale.error?.code).toBe("MLCX4");
    // Without a preview the spec refuses before anything is written.
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(finance, "finance"), postCreditNoteSpec, {
          invoiceId: inv["412"],
          reason: "No preview",
          [`line_${night[0]!.id}`]: "on",
          [`amount_${night[0]!.id}`]: "1.00",
        }),
      ),
    ).toBe("invalid");
    // The refusals used no number: the next credit note is CN-0003.
    const next = await runMutation(ctxOf(finance, "finance"), postCreditNoteSpec, {
      invoiceId: inv["412"],
      reason: "Part of the night line",
      [`line_${night[0]!.id}`]: "on",
      [`amount_${night[0]!.id}`]: "1,000.00",
      expectedTotal: "107500",
      expectedOutstanding: (64_231_250n - 29_562_500n).toString(),
    });
    const { rows } = await db.query<{ number: string }>(
      "select number from public.credit_notes where id = $1",
      [next.creditNoteId],
    );
    expect(rows[0]!.number).toBe("CN-0003");
    const { rows: all } = await db.query<{ n: string }>(
      `select string_agg(number, ',' order by number_value) as n from public.credit_notes
       where organisation_id = $1`,
      [owner.orgId],
    );
    expect(all[0]!.n).toBe("CN-0001,CN-0002,CN-0003");
  });

  it("lets only the owner and Finance credit, and keeps another company out", async () => {
    const call = (c: Client, org = owner.orgId) =>
      c.rpc("post_credit_note", {
        p_organisation_id: org,
        p_invoice_id: inv["413"],
        p_lines: [{ line_id: greenfieldLineId, amount_kobo: "1", bill_again: false }],
        p_reason: "Not allowed",
        p_expected_total_kobo: "1",
        p_expected_outstanding_kobo: "0",
      });
    for (const c of [adminUser.client, ops.client, hr.client, other.client]) {
      expect((await call(c)).error?.code).toBe("42501");
    }
    expect((await call(other.client, other.orgId)).error?.code).toBe("P0002");
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(adminUser, "admin"), postCreditNoteSpec, {
          invoiceId: inv["413"],
          reason: "Not allowed",
          whole: "on",
        }),
      ),
    ).toBe("forbidden");
    // Admin reads credit notes; ops managers, hr and the other company read none.
    expect(((await adminUser.client.from("credit_notes").select("id")).data ?? []).length).toBe(3);
    // The screens' read: numbers, invoices and clients through the invoice.
    const listed = await listCreditNotes(adminUser.client, owner.orgId);
    expect(listed.map((n) => `${n.number} ${n.invoiceNumber}`)).toEqual([
      "CN-0003 INV-0412",
      "CN-0002 INV-0414",
      "CN-0001 INV-0412",
    ]);
    expect(listed.every((n) => n.clientName !== "Client")).toBe(true);
    for (const c of [ops.client, hr.client, other.client]) {
      expect((await c.from("credit_notes").select("id")).data ?? []).toEqual([]);
      expect((await c.from("client_credit_refunds").select("id")).data ?? []).toEqual([]);
    }
  });
});

describe("references (rule 9)", () => {
  it("refuses 10 or 11 digits, alone or joined to others, and keeps long session ids", async () => {
    for (const reference of ["22212345678", "0123456789/2026", "REF 0123456789 1"]) {
      const r = await finance.client.rpc("record_credit_refund", {
        p_organisation_id: owner.orgId,
        p_client_id: seed.greenfield.clientId,
        p_amount_kobo: "1",
        p_paid_on: lagosToday(),
        p_reference: reference,
      });
      expect(r.error?.code, reference).toBe("MLCX5");
    }
  });
});

describe("kept as written", () => {
  it("refuses changes to credit notes, refunds and WHT credit notes for everyone", async () => {
    for (const table of [
      "credit_notes",
      "credit_note_lines",
      "client_credit_refunds",
      "credit_refund_matches",
      "wht_credit_notes",
      "wht_credit_note_items",
      "wht_credit_note_voids",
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
      expect(truncated).not.toBeNull();
    }
  });

  it("never stands a freed source again, and frees nothing outside post_credit_note", async () => {
    await db.query("begin");
    const back = await db
      .query(`update public.invoice_line_sources set stands = true where line_id = $1`, [dayLineId])
      .then(
        () => null,
        (e: { code?: string }) => e.code,
      );
    await db.query("rollback");
    expect(back).toBe("MLINF");
    const { rows: night } = await db.query<{ id: string }>(
      `select id::text from public.invoice_lines where invoice_id = $1 and amount_kobo = 30000000`,
      [inv["412"]],
    );
    await db.query("begin");
    // A credit note's flag alone opens nothing: the line must be on that credit note with bill
    // again.
    await db.query(
      `select set_config('metalira.credit_note_write', (select id::text from public.credit_notes
         where organisation_id = $1 order by number_value limit 1), true)`,
      [owner.orgId],
    );
    const freed = await db
      .query(`update public.invoice_line_sources set stands = false where line_id = $1`, [
        night[0]!.id,
      ])
      .then(
        () => null,
        (e: { code?: string }) => e.code,
      );
    await db.query("rollback");
    expect(freed).toBe("MLINF");
  });
});
