/**
 * Slice 13.11: the dashboard on Invoices and Money in, against the real database. Each figure is
 * the one its own screen shows (invoice_balances, Lira's "what came in", Ready to bill); a role
 * sees only what it sees there, and "not shown" is never zero; every row is read past the 1,000
 * one answer holds.
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { accessFromRole, type Access, type AppArea } from "@/lib/access";
import { moneyInCards, receivedNow, type MoneyInFigures } from "@/lib/billing/money-in-dashboard";
import type { Role } from "@/lib/roles";
import {
  loadInvoiceBalances,
  loadPayments,
  loadPaymentsSummary,
} from "@/server/business/collections/payments-data";
import {
  confirmPaymentSpec,
  matchStatementCredits,
  reverseAllocationSpec,
} from "@/server/business/collections/payments";
import { postCreditNoteSpec } from "@/server/business/collections/credit-notes";
import { createDraftsSpec, postInvoiceSpec } from "@/server/business/invoicing/invoices";
import { listInvoices } from "@/server/business/invoicing/invoices-data";
import { loadUnbilledQueue } from "@/server/business/invoicing/unbilled";
import { loadMoneyIn, loadReceived } from "@/server/business/money-in-dashboard";
import { runMutation } from "@/server/identity/mutate";

import { fixtureBytes, recordImport } from "./helpers/statements";
import { seedGoldenUnbilled, type GoldenUnbilled } from "./helpers/unbilled";
import {
  adminClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  loadLocalEnv,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

// The statement fixture's own months.
const OCT = "2026-10-01";
const NOV = "2026-11-01";

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
let finance: TestUser;
let ops: TestUser;
let seed: GoldenUnbilled;
let today: string;
let before: MoneyInFigures;

const without = (role: Role, ...hide: AppArea[]): Access => {
  const areas: AppArea[] = ["clients", "unbilled", "invoices", "collections", "revenue"];
  return { ...accessFromRole(role), areas: new Set(areas.filter((a) => !hide.includes(a))) };
};

async function figures(
  client: Client,
  access: Access,
  over: { month?: string; clientId?: string; seesToBill?: boolean; orgId?: string } = {},
) {
  const org = over.orgId ?? owner.orgId;
  return loadMoneyIn(client, org, {
    access,
    seesToBill: over.seesToBill ?? true,
    balances: await loadInvoiceBalances(client, org, { today }),
    client: over.clientId ? { id: over.clientId, name: "A client" } : null,
    month: over.month ?? null,
    thisMonth: `${today.slice(0, 7)}-01`,
    today,
  });
}

const value = (f: MoneyInFigures, id: string) => moneyInCards(f).find((c) => c.id === id)?.value;

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("mid-owner", "Money In Org");
  other = await createTenantUser("mid-other", "Other Money In Org");
  finance = await createTestUser("mid-fin");
  ops = await createTestUser("mid-ops");
  for (const [user, role] of [
    [finance, "finance"],
    [ops, "ops_manager"],
  ] as const) {
    const { error } = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: user.id,
      role,
    });
    expect(error).toBeNull();
  }
  seed = await seedGoldenUnbilled(owner.orgId, { forPosting: { ownerId: owner.id } });
  const { rows } = await db.query<{ d: string }>("select private.org_today($1)::text as d", [
    owner.orgId,
  ]);
  today = rows[0]!.d;
  before = await figures(owner.client, accessFromRole("owner"));

  const ctx = {
    supabase: finance.client,
    userId: finance.id,
    organisationId: owner.orgId,
    role: "finance" as const,
  };
  await runMutation(ctx, createDraftsSpec, {
    upTo: "2026-10-31",
    clientIds: [seed.coastline.clientId, seed.marina.clientId, seed.greenfield.clientId].join(","),
  });
  const inv: Record<string, string> = {};
  for (const contractId of [
    seed.coastline.contractId,
    seed.marina.contractId,
    seed.greenfield.contractId,
  ]) {
    const { rows: drafts } = await db.query<{ id: string; sha: string }>(
      `select id::text, inputs_sha256 as sha from public.invoices
       where organisation_id = $1 and contract_id = $2 and lifecycle = 'draft'`,
      [owner.orgId, contractId],
    );
    const posted = await runMutation(ctx, postInvoiceSpec, {
      invoiceId: drafts[0]!.id,
      expectedSha: drafts[0]!.sha,
      issueDate: today,
    });
    inv[posted.number] = drafts[0]!.id;
  }
  const { rows: acct } = await db.query<{ id: string }>(
    `select id::text from public.organisation_bank_accounts
     where organisation_id = $1 and status = 'active' limit 1`,
    [owner.orgId],
  );
  // INV-0412 pays itself; INV-0414 less ₦7,920 WHT and part of INV-0413 are confirmed; the
  // ₦450,000 and two ₦50,000 credits match nobody.
  const made = await recordImport(
    admin,
    owner.orgId,
    acct[0]!.id,
    owner.id,
    fixtureBytes("generic-october-2026.csv"),
  );
  expect(made.error).toBeFalsy();
  await matchStatementCredits(finance.client, owner.orgId, made.importId);
  const line = async (narration: string) =>
    (
      await db.query<{ id: string }>(
        `select id::text from public.bank_statement_lines
         where organisation_id = $1 and narration = $2`,
        [owner.orgId, narration],
      )
    ).rows[0]!.id;
  await runMutation(ctx, confirmPaymentSpec, {
    lineId: await line("GREENFIELD ESTATES LTD INV 0414 OCT"),
    invoice1: inv["INV-0414"],
    amount1: "417780.00",
    wht1: "7920.00",
    intent: "save",
  });
  await runMutation(ctx, confirmPaymentSpec, {
    lineId: await line("MARINA HOLDINGS PART PYMT INV0413"),
    invoice1: inv["INV-0413"],
    amount1: "200,000",
  });
}, 240_000);

afterAll(async () => {
  await db?.end();
});

describe("each figure is its own screen's", () => {
  it("not yet billed is Ready to bill's figure, before VAT, and falls once invoiced", async () => {
    const queue = await loadUnbilledQueue(owner.client, owner.orgId, {
      upTo: before.toBill.hidden ? "" : before.toBill.upTo,
      billToToday: false,
    });
    expect(before.toBill.hidden).toBeNull();
    if (before.toBill.hidden) return;
    expect(before.toBill.kobo).toBeGreaterThanOrEqual(141_150_000n);
    const now = await figures(owner.client, accessFromRole("owner"));
    if (now.toBill.hidden) throw new Error("hidden");
    expect(now.toBill.kobo).toBe(queue.subtotalKobo);
    expect(before.toBill.kobo - now.toBill.kobo).toBe(141_150_000n);
  });

  it("owed and overdue are Lira's, and the list's own outstanding", async () => {
    const f = await figures(finance.client, accessFromRole("finance"));
    const lira = await loadPaymentsSummary(finance.client, owner.orgId, today);
    expect(f.ageing.outstanding.kobo.toString()).toBe(lira.outstandingKobo);
    expect(f.ageing.overdue.kobo.toString()).toBe(lira.overdueKobo);
    // WHT settled INV-0414, so only what Marina still owes is left.
    expect(f.ageing.outstanding.kobo).toBe(24_935_000n);
    const rows = await listInvoices(finance.client, owner.orgId, { filter: "posted", today });
    expect(rows.reduce((s, r) => s + r.outstandingKobo, 0n)).toBe(24_935_000n);
    expect(
      (await listInvoices(finance.client, owner.orgId, { filter: "part_paid", today })).map(
        (r) => r.number,
      ),
    ).toEqual(["INV-0413"]);
    expect(await listInvoices(finance.client, owner.orgId, { filter: "paid", today })).toHaveLength(
      2,
    );
  });

  it("received is confirmed money by value date, as Lira counts it: no WHT, no unmatched credit", async () => {
    for (const [month, kobo] of [
      [OCT, 64_231_250n + 41_778_000n],
      [NOV, 20_000_000n],
    ] as const) {
      const f = await figures(finance.client, accessFromRole("finance"), { month });
      const lira = await loadPaymentsSummary(finance.client, owner.orgId, today, month.slice(0, 7));
      expect(receivedNow(f)?.kobo).toBe(kobo);
      expect(receivedNow(f)?.kobo.toString()).toBe(lira.cameIn.paymentsKobo);
    }
    const marina = await figures(finance.client, accessFromRole("finance"), {
      month: NOV,
      clientId: seed.marina.clientId,
    });
    expect(receivedNow(marina)?.kobo).toBe(20_000_000n);
    const listed = await loadPayments(finance.client, owner.orgId, {
      valued: { from: "2026-10-01", to: "2026-10-31" },
    });
    expect(listed.reduce((s, p) => s + p.amountKobo, 0n)).toBe(106_009_250n);
  });

  it("keeps money received when its match is reversed, and puts the invoice back to owed", async () => {
    const { rows } = await db.query<{ id: string }>(
      `select a.id::text from public.payment_allocations a
       join public.payments p on p.id = a.payment_id
       where a.organisation_id = $1 and p.client_id = $2`,
      [owner.orgId, seed.marina.clientId],
    );
    await runMutation(
      {
        supabase: finance.client,
        userId: finance.id,
        organisationId: owner.orgId,
        role: "finance",
      },
      reverseAllocationSpec,
      { allocationId: rows[0]!.id, reason: "Wrong invoice" },
    );
    const f = await figures(finance.client, accessFromRole("finance"), { month: NOV });
    expect(receivedNow(f)?.kobo).toBe(20_000_000n);
    const all = await figures(finance.client, accessFromRole("finance"));
    expect(all.ageing.outstanding.kobo).toBe(44_935_000n);
  });
});

describe("who sees what", () => {
  it("an ops manager sees what is owed, and Not shown for received", async () => {
    // The database gives them no payment rows, which would add up to ₦0.
    const raw = await loadReceived(ops.client, owner.orgId, { months: [OCT], clientId: null });
    expect(raw).toMatchObject({ months: [{ kobo: 0n }] });
    const f = await figures(ops.client, accessFromRole("ops_manager"), { month: OCT });
    expect(f.received).toEqual({ hidden: "role" });
    expect(value(f, "received")).toBe("Not shown");
    const all = await figures(ops.client, accessFromRole("ops_manager"));
    expect(all.ageing.outstanding.kobo).toBe(44_935_000n);
  });

  it("a role hiding Money in or Ready to bill sees Not shown there", async () => {
    const f = await figures(finance.client, without("finance", "collections"), {
      month: OCT,
      seesToBill: false,
    });
    expect(f.received).toEqual({ hidden: "role" });
    expect(f.toBill).toEqual({ hidden: "role" });
    expect(value(f, "to-bill")).toBe("Not shown");
  });

  it("another company sees nothing of it", async () => {
    const f = await figures(other.client, accessFromRole("owner"), { orgId: other.orgId });
    expect(f.ageing.outstanding.kobo).toBe(0n);
    // Asked about this company, the unbilled read is refused: hidden, not ₦0.
    const nosy = await figures(other.client, accessFromRole("owner"), { month: OCT });
    expect(nosy.ageing.outstanding.kobo).toBe(0n);
    expect(receivedNow(nosy)?.kobo).toBe(0n);
    expect(nosy.toBill).toEqual({ hidden: "incomplete" });
  });
});

describe("every row", () => {
  it("lists more than 1,000 invoices, highest number first", async () => {
    await db.query("begin");
    try {
      await db.query("set local session_replication_role = replica");
      await db.query("select set_config('metalira.invoice_write', 'on', true)");
      await db.query(
        `insert into public.invoices (organisation_id, client_id, contract_id, period_from,
           period_to, priced_on, vat_treatment, vat_rate_bps, client_deducts_wht,
           client_withholds_vat, subtotal_kobo, vatable_kobo, vat_kobo, total_kobo,
           expected_wht_kobo, expected_vat_withheld_kobo, inputs_sha256, created_by)
         select $1, gen_random_uuid(), gen_random_uuid(), date '2026-10-01', date '2026-10-31',
           date '2026-11-01', 'standard', 750, 'expected', false, 0, 0, 0, 0, 0, 0,
           repeat('c', 64), $2
         from generate_series(1, 1005)`,
        [other.orgId, other.id],
      );
      await db.query("commit");
    } catch (error) {
      await db.query("rollback");
      throw error;
    }
    const rows = await listInvoices(other.client, other.orgId, { filter: "draft", today });
    expect(new Set(rows.map((r) => r.id)).size).toBe(1005);
    const posted = await listInvoices(owner.client, owner.orgId, { filter: "all", today });
    expect(posted.map((r) => r.number)).toEqual(["INV-0414", "INV-0413", "INV-0412"]);
  });

  it("adds up more than 1,000 payments in a month", async () => {
    await db.query("begin");
    try {
      await db.query("set local session_replication_role = replica");
      await db.query("select set_config('metalira.payment_write', 'on', true)");
      await db.query(
        `insert into public.payments (organisation_id, client_id, statement_line_id,
           organisation_bank_account_id, amount_kobo, value_date, confirmation, confirmed_by)
         select $1, gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 101,
           date '2026-10-31', 'person', $2
         from generate_series(1, 1005)`,
        [other.orgId, other.id],
      );
      await db.query("commit");
    } catch (error) {
      await db.query("rollback");
      throw error;
    }
    const read = await loadReceived(other.client, other.orgId, { months: [OCT], clientId: null });
    expect(read).toMatchObject({ months: [{ kobo: 101_505n, payments: 1005 }] });
  });
});

describe("a whole credit note", () => {
  it("leaves nothing owed on the invoice, and what was received as it was", async () => {
    const ctx = {
      supabase: finance.client,
      userId: finance.id,
      organisationId: owner.orgId,
      role: "finance" as const,
    };
    const { rows: lines } = await db.query<{ id: string; invoice_id: string }>(
      `select l.id::text, l.invoice_id::text from public.invoice_lines l
       join public.invoices i on i.id = l.invoice_id
       where i.organisation_id = $1 and i.number = 'INV-0413'`,
      [owner.orgId],
    );
    await runMutation(ctx, postCreditNoteSpec, {
      invoiceId: lines[0]!.invoice_id,
      reason: "Billed to the wrong month",
      ...Object.fromEntries(lines.map((l) => [`line_${l.id}`, "on"])),
      expectedTotal: "44935000",
      expectedOutstanding: "44935000",
    });
    const f = await figures(finance.client, accessFromRole("finance"), { month: NOV });
    expect(receivedNow(f)?.kobo).toBe(20_000_000n);
    const all = await figures(finance.client, accessFromRole("finance"));
    expect(all.ageing.outstanding.kobo).toBe(0n);
    expect(
      (await listInvoices(finance.client, owner.orgId, { filter: "credited", today })).map(
        (r) => r.number,
      ),
    ).toEqual(["INV-0413"]);
  });
});
