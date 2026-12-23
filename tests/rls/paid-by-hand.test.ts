/**
 * Slice 13.8, an invoice marked paid by hand, against the real database (migration
 * 20270111110000_paid_by_hand). Amounts are kobo.
 * - An entry settles the invoice (part payment, WHT, a deposit is any posted invoice), over-payment is
 *   refused, a date has limits, a stale look is refused, cash has its receipt at once.
 * - The bank line that is the same money is never counted again: not by the exact rule, a person, the
 *   daily step or a deposit invoice; it is linked, replaced by the bank's figures or told apart.
 * - Reversals, unlinks, receipts, credit notes, roles, Lira, another company, two people at once.
 * - A company with no entries matches exactly as before (payments.test.ts is unchanged).
 * - Random orders of everything agree with a model that knows the true money after every step.
 */
import { createClient } from "@supabase/supabase-js";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addDays, lagosToday } from "@/lib/dates";
import { koboToMajorString } from "@/lib/money";
import { postCreditNoteSpec, recordRefundSpec } from "@/server/business/collections/credit-notes";
import { createDraftsSpec, postInvoiceSpec } from "@/server/business/invoicing/invoices";
import { runMutation } from "@/server/identity/mutate";
import type { Database, Json } from "@/types/db";

import { seedPostedGoldenInvoices } from "./helpers/payments";
import { statementCsv } from "./helpers/payout-matches";
import { recordImport } from "./helpers/statements";
import {
  adminClient,
  type Client,
  createTenantUser,
  createTestUser,
  insertMembership,
  liveClaims,
  loadLocalEnv,
  pgClient,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";
import { seedGoldenUnbilled } from "./helpers/unbilled";

type Role = Database["public"]["Enums"]["membership_role"];
type Method = "transfer" | "cheque" | "cash";
interface Alloc {
  invoice: string;
  kobo: bigint;
  wht?: bigint;
  vat?: bigint;
}

const env = loadLocalEnv();
process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
process.env.SUPABASE_SECRET_KEY = env.secretKey;

const today = lagosToday();
let admin: Client;
let db: pg.Client;

interface Company {
  owner: TenantUser;
  account: string;
  coastline: string;
  marina: string;
  greenfield: string;
  clientOf: Record<string, string>;
}

/** A company with three posted invoices: ₦642,312.50, ₦449,350 and ₦425,700. */
async function company(label: string, withholdsVat = false): Promise<Company> {
  const owner = await createTenantUser(label, `${label} Org`);
  const seed = await seedGoldenUnbilled(owner.orgId, { forPosting: { ownerId: owner.id } });
  if (withholdsVat) {
    await db.query("update public.clients set withholds_vat = true where id = $1", [
      seed.coastline.clientId,
    ]);
  }
  const ctx = {
    supabase: owner.client,
    userId: owner.id,
    organisationId: owner.orgId,
    role: "owner" as Role,
  };
  await runMutation(ctx, createDraftsSpec, {
    upTo: "2026-10-31",
    clientIds: [seed.coastline.clientId, seed.marina.clientId, seed.greenfield.clientId].join(","),
  });
  const ids: string[] = [];
  for (const contract of [seed.coastline, seed.marina, seed.greenfield]) {
    const { rows } = await db.query<{ id: string; sha: string }>(
      `select id::text, inputs_sha256 as sha from public.invoices
       where organisation_id = $1 and contract_id = $2 and lifecycle = 'draft'`,
      [owner.orgId, contract.contractId],
    );
    await runMutation(ctx, postInvoiceSpec, {
      invoiceId: rows[0]!.id,
      expectedSha: rows[0]!.sha,
      issueDate: today,
    });
    ids.push(rows[0]!.id);
  }
  const { rows: acct } = await db.query<{ id: string }>(
    `select id::text from public.organisation_bank_accounts where organisation_id = $1 and status = 'active'`,
    [owner.orgId],
  );
  return {
    owner,
    account: acct[0]!.id,
    coastline: ids[0]!,
    marina: ids[1]!,
    greenfield: ids[2]!,
    clientOf: {
      [ids[0]!]: seed.coastline.clientId,
      [ids[1]!]: seed.marina.clientId,
      [ids[2]!]: seed.greenfield.clientId,
    },
  };
}

async function owes(orgId: string, invoice: string): Promise<bigint> {
  const { rows } = await db.query<{ k: string }>(
    "select private.invoice_outstanding($1, $2)::text as k",
    [orgId, invoice],
  );
  return BigInt(rows[0]!.k);
}

async function enter(
  c: Company,
  user: Pick<TestUser, "client">,
  method: Method,
  allocs: readonly Alloc[],
  over: {
    paidOn?: string;
    /** Waiting credits, and payments on record, said to be other payments. */
    different?: string[];
    others?: string[];
    owesKobo?: bigint;
  } = {},
) {
  const rows: Json[] = [];
  for (const a of allocs) {
    rows.push({
      invoice_id: a.invoice,
      amount_kobo: a.kobo.toString(),
      wht_kobo: (a.wht ?? 0n).toString(),
      vat_withheld_kobo: (a.vat ?? 0n).toString(),
      owes_kobo: (over.owesKobo ?? (await owes(c.owner.orgId, a.invoice))).toString(),
    });
  }
  const { data, error } = await user.client.rpc("record_hand_payment", {
    p_organisation_id: c.owner.orgId,
    p_client_id: null as unknown as string,
    p_method: method,
    p_paid_on: over.paidOn ?? today,
    p_allocations: rows,
    p_different_lines: over.different ?? [],
    p_different_payments: over.others ?? [],
  });
  return { id: data as string, code: error?.code };
}

async function mustEnter(...args: Parameters<typeof enter>): Promise<string> {
  const r = await enter(...args);
  expect(r.code).toBeUndefined();
  return r.id;
}

/** Imports credits and returns their line ids in order. No matching step runs. */
async function bank(
  c: Company,
  credits: readonly { narration: string; kobo: bigint; date?: string }[],
): Promise<{ importId: string; lines: string[] }> {
  const made = await recordImport(
    admin,
    c.owner.orgId,
    c.account,
    c.owner.id,
    statementCsv(
      credits.map((x) => ({ narration: x.narration, creditKobo: x.kobo, date: x.date })),
    ),
  );
  if (made.error) throw new Error(`import: ${made.error.message}`);
  const { rows } = await db.query<{ id: string }>(
    `select id::text from public.bank_statement_lines where import_id = $1 order by position`,
    [made.importId],
  );
  return { importId: made.importId, lines: rows.map((r) => r.id) };
}

async function auto(c: Company, importId: string): Promise<number> {
  const { data, error } = await admin.rpc("auto_confirm_payments", {
    p_organisation_id: c.owner.orgId,
    p_import_id: importId,
  });
  expect(error).toBeNull();
  return (data as { confirmed: number }).confirmed;
}

const allocJson = (allocs: readonly Alloc[]): Json =>
  allocs.map((a) => ({
    invoice_id: a.invoice,
    amount_kobo: a.kobo.toString(),
    wht_kobo: (a.wht ?? 0n).toString(),
    vat_withheld_kobo: (a.vat ?? 0n).toString(),
  }));

async function confirm(
  c: Company,
  line: string,
  allocs: readonly Alloc[],
  credit = 0n,
  clientId: string | null = null,
) {
  const { error } = await c.owner.client.rpc("confirm_payment", {
    p_organisation_id: c.owner.orgId,
    p_line_id: line,
    p_client_id: clientId as string,
    p_allocations: allocJson(allocs),
    p_credit_kept_kobo: credit.toString(),
  });
  return error?.code;
}

const link = async (c: Company, line: string, ids: string[]) =>
  (
    await c.owner.client.rpc("link_hand_payments", {
      p_organisation_id: c.owner.orgId,
      p_line_id: line,
      p_payment_ids: ids,
    })
  ).error?.code;
const unlink = async (c: Company, line: string) =>
  (
    await c.owner.client.rpc("unlink_hand_payments", {
      p_organisation_id: c.owner.orgId,
      p_line_id: line,
      p_reason: "Linked to the wrong line",
    })
  ).error?.code;
const apart = async (c: Company, line: string, ids: string[]) =>
  (
    await c.owner.client.rpc("tell_hand_payments_apart", {
      p_organisation_id: c.owner.orgId,
      p_line_id: line,
      p_payment_ids: ids,
    })
  ).error?.code;
const reverse = async (c: Company, id: string, user: Pick<TestUser, "client"> = c.owner) =>
  (
    await user.client.rpc("reverse_hand_payment", {
      p_organisation_id: c.owner.orgId,
      p_payment_id: id,
      p_reason: "The cheque came back",
    })
  ).error?.code;
const check = async (c: Company, id: string, user: Pick<TestUser, "client">) =>
  (
    await user.client.rpc("check_hand_cash", {
      p_organisation_id: c.owner.orgId,
      p_payment_id: id,
    })
  ).error?.code;
const replace = async (
  c: Company,
  line: string,
  ids: string[],
  allocs: readonly Alloc[],
  credit = 0n,
) =>
  (
    await c.owner.client.rpc("replace_hand_payments", {
      p_organisation_id: c.owner.orgId,
      p_line_id: line,
      p_payment_ids: ids,
      p_client_id: null as unknown as string,
      p_allocations: allocJson(allocs),
      p_credit_kept_kobo: credit.toString(),
      p_reason: "The bank shows a different amount",
    })
  ).error?.code;

async function receipts(paymentId: string) {
  const { rows } = await db.query(
    `select r.method, r.bank_name, r.value_date::text, exists (
       select 1 from public.receipt_cancellations c where c.receipt_id = r.id) as cancelled
     from public.receipts r where r.payment_id = $1 order by r.number_value`,
    [paymentId],
  );
  return rows;
}
const lineStatus = async (line: string) =>
  (await db.query("select status from public.bank_statement_lines where id = $1", [line])).rows[0]!
    .status as string;

const ownerCtx = (c: Company) => ({
  supabase: c.owner.client,
  userId: c.owner.id,
  organisationId: c.owner.orgId,
  role: "owner" as Role,
});

async function refusalOf(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
    return undefined;
  } catch (error) {
    return (
      ((error as Error).cause as { code?: string } | undefined)?.code ?? (error as Error).message
    );
  }
}

/** Credits `kobo` (before 7.5% VAT) of one line with that much left; "MLCX3" when there is none. */
async function creditNote(c: Company, invoice: string, kobo: bigint, owed: bigint) {
  const { rows } = await db.query<{ id: string }>(
    `select l.id::text from public.invoice_lines l
     where l.invoice_id = $1 and l.amount_kobo + coalesce((
       select sum(cl.amount_kobo) from public.credit_note_lines cl where cl.invoice_line_id = l.id
     ), 0) > $2 order by l.position limit 1`,
    [invoice, kobo.toString()],
  );
  if (!rows[0]) return "MLCX3";
  const { error } = await c.owner.client.rpc("post_credit_note", {
    p_organisation_id: c.owner.orgId,
    p_invoice_id: invoice,
    p_lines: [{ line_id: rows[0].id, amount_kobo: kobo.toString(), bill_again: false }],
    p_reason: "Days not worked",
    p_expected_total_kobo: ((kobo * 1075n) / 1000n).toString(),
    p_expected_outstanding_kobo: owed.toString(),
  });
  return error?.code;
}

async function refundCredit(c: Company, invoice: string, kobo: bigint) {
  const { error } = await c.owner.client.rpc("record_credit_refund", {
    p_organisation_id: c.owner.orgId,
    p_client_id: c.clientOf[invoice]!,
    p_amount_kobo: kobo.toString(),
    p_paid_on: today,
    p_reference: "FTREFUND",
    p_reason: "Paid back",
  });
  return error?.code;
}

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
});
afterAll(async () => {
  await db?.end();
});

describe("an entry", () => {
  let c: Company;
  let finance: TestUser;
  beforeAll(async () => {
    c = await company("hand-entry");
    finance = await createTestUser("hand-fin");
    const { error } = await insertMembership(admin, {
      organisation_id: c.owner.orgId,
      user_id: finance.id,
      role: "finance",
    });
    expect(error).toBeNull();
  }, 120_000);

  it("settles its part of the invoice, with WHT, and says so to the people who read balances", async () => {
    // Greenfield ₦425,700 less ₦7,920 WHT.
    const id = await mustEnter(c, finance, "transfer", [
      { invoice: c.greenfield, kobo: 41_778_000n, wht: 792_000n },
    ]);
    expect(await owes(c.owner.orgId, c.greenfield)).toBe(0n);
    const by = await finance.client.rpc("invoice_hand_paid", { p_organisation_id: c.owner.orgId });
    expect(by.data).toEqual([
      { invoice_id: c.greenfield, transfer_kobo: 41_778_000, cash_kobo: 0 },
    ]);
    const { data } = await finance.client.from("payment_facts").select("*").eq("id", id).single();
    expect(data).toMatchObject({
      source: "hand",
      method: "transfer",
      seen: false,
      reversed: false,
    });
    expect(await receipts(id)).toEqual([]);
    // Reminders leave a paid invoice alone; reversing brings the balance, and them, back.
    const reminded = async () =>
      (
        await db.query("select private.invoice_outstanding($1, $2) > 0 as due", [
          c.owner.orgId,
          c.greenfield,
        ])
      ).rows[0]!.due as boolean;
    expect(await reminded()).toBe(false);
    expect(await reverse(c, id, finance)).toBeUndefined();
    expect(await reminded()).toBe(true);
    expect(await owes(c.owner.orgId, c.greenfield)).toBe(42_570_000n);
    expect(await reverse(c, id, finance)).toBe("MLHE5");
  });

  it("refuses too much, a stale look, a date out of range and a repeated press", async () => {
    const part = [{ invoice: c.marina, kobo: 10_000_000n }];
    expect(
      (await enter(c, c.owner, "transfer", [{ invoice: c.marina, kobo: 44_935_001n }])).code,
    ).toBe("MLMA7");
    expect((await enter(c, c.owner, "transfer", part, { paidOn: addDays(today, 1) })).code).toBe(
      "MLHE3",
    );
    expect((await enter(c, c.owner, "transfer", part, { paidOn: addDays(today, -61) })).code).toBe(
      "MLHE3",
    );
    const looked = await owes(c.owner.orgId, c.marina);
    const [one, two] = await Promise.all([
      enter(c, c.owner, "transfer", part, { owesKobo: looked, paidOn: addDays(today, -60) }),
      enter(c, finance, "transfer", part, { owesKobo: looked, paidOn: addDays(today, -60) }),
    ]);
    expect([one.code, two.code].filter((x) => x === undefined)).toHaveLength(1);
    expect([one.code, two.code]).toContain("MLHE4");
    expect(await owes(c.owner.orgId, c.marina)).toBe(looked - 10_000_000n);
    expect(await reverse(c, one.id ?? two.id)).toBeUndefined();
  });

  it("gives cash its receipt at once and cancels it with the entry; someone else checks the cash", async () => {
    const id = await mustEnter(c, finance, "cash", [{ invoice: c.marina, kobo: 5_000_000n }], {
      paidOn: addDays(today, -2),
    });
    expect(await receipts(id)).toEqual([
      { method: "cash", bank_name: null, value_date: addDays(today, -2), cancelled: false },
    ]);
    expect(await check(c, id, finance)).toBe("MLHEA");
    expect(await check(c, id, c.owner)).toBeUndefined();
    expect(await check(c, id, c.owner)).toBe("MLHE5");
    expect(await reverse(c, id)).toBeUndefined();
    expect(await receipts(id)).toMatchObject([{ cancelled: true }]);
  });

  it("moves an unseen entry's money only as a whole", async () => {
    const id = await mustEnter(c, c.owner, "transfer", [{ invoice: c.marina, kobo: 1_000_000n }]);
    const { rows } = await db.query<{ id: string }>(
      "select id::text from public.payment_allocations where payment_id = $1",
      [id],
    );
    const one = await c.owner.client.rpc("reverse_allocation", {
      p_organisation_id: c.owner.orgId,
      p_allocation_id: rows[0]!.id,
      p_reason: "Wrong invoice",
    });
    expect(one.error?.code).toBe("MLHE8");
    expect(await reverse(c, id)).toBeUndefined();
    const again = await c.owner.client.rpc("allocate_payment", {
      p_organisation_id: c.owner.orgId,
      p_payment_id: id,
      p_allocations: [],
      p_credit_kept_kobo: "1000000",
    });
    expect(again.error?.code).toBe("MLHE8");
  });

  it("is refused to other roles, another company, the secret key and a Lira card", async () => {
    const adminUser = await createTestUser("hand-admin");
    const ops = await createTestUser("hand-ops");
    for (const [u, role] of [
      [adminUser, "admin"],
      [ops, "ops_manager"],
    ] as const) {
      await insertMembership(admin, { organisation_id: c.owner.orgId, user_id: u.id, role });
    }
    const stranger = await createTenantUser("hand-other", "Hand Other Org");
    const part = [{ invoice: c.marina, kobo: 1_000_000n }];
    for (const u of [adminUser, ops, stranger, { client: admin }]) {
      expect((await enter(c, u, "transfer", part)).code).toBe("42501");
    }
    const id = await mustEnter(c, c.owner, "transfer", part);
    // An admin reads it, an operations manager only the balance, another company nothing.
    const reads = async (u: Pick<TestUser, "client">) =>
      (await u.client.from("payment_facts").select("id").eq("id", id)).data?.length;
    expect([await reads(adminUser), await reads(ops), await reads(stranger)]).toEqual([1, 0, 0]);
    const seen = async (u: Pick<TestUser, "client">) =>
      (await u.client.rpc("invoice_hand_paid", { p_organisation_id: c.owner.orgId })).data?.length;
    expect([await seen(adminUser), await seen(ops), await seen(stranger)]).toEqual([1, 1, 0]);

    const { data: session } = await c.owner.client.auth.getSession();
    const lira = createClient<Database>(env.apiUrl, env.publishableKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        headers: {
          Authorization: `Bearer ${session.session!.access_token}`,
          "x-metalira-lira-card": "1",
        },
      },
    }) as Client;
    expect((await enter(c, { client: lira }, "transfer", part)).code).toBe("MLHE0");
    expect(await reverse(c, id, { client: lira })).toBe("MLHE0");
    expect(await reverse(c, id)).toBeUndefined();
  });

  it("is kept as written, for every role", async () => {
    const id = await mustEnter(c, c.owner, "transfer", [{ invoice: c.marina, kobo: 1_000_000n }]);
    expect(await reverse(c, id)).toBeUndefined();
    for (const sql of [
      "update public.hand_payment_events set reason = 'x' where payment_id = $1",
      "delete from public.hand_payment_events where payment_id = $1",
      `insert into public.hand_payment_events (organisation_id, payment_id, kind, actor_id)
       select organisation_id, id, 'checked', confirmed_by from public.payments where id = $1`,
    ]) {
      await expect(db.query(sql, [id])).rejects.toMatchObject({ code: "MLHEB" });
    }
    const { rows } = await db.query<{ action: string }>(
      `select action from public.audit_log where entity_id = $1 and action like 'billing.hand%' order by id`,
      [id],
    );
    expect(rows.map((r) => r.action).sort()).toEqual([
      "billing.hand_payment_recorded",
      "billing.hand_payment_reversed",
    ]);
  });
});

describe("the bank line for the same money", () => {
  let c: Company;
  beforeAll(async () => {
    c = await company("hand-bank");
  }, 120_000);

  it("is never matched on its own to what is left (the ₦200,000 case)", async () => {
    // Marina owes ₦449,350: half of it by hand, and the bank line for that half names the invoice.
    const half = 22_467_500n;
    const id = await mustEnter(c, c.owner, "transfer", [{ invoice: c.marina, kobo: half }]);
    const { importId, lines } = await bank(c, [{ narration: "TRF MARINA INV-0413", kobo: half }]);
    expect(await auto(c, importId)).toBe(0);
    expect(await lineStatus(lines[0]!)).toBe("new");
    expect(await owes(c.owner.orgId, c.marina)).toBe(half);
    expect(await confirm(c, lines[0]!, [{ invoice: c.marina, kobo: half }])).toBe("MLHE1");

    expect(await link(c, lines[0]!, [id])).toBeUndefined();
    expect(await lineStatus(lines[0]!)).toBe("matched");
    expect(await owes(c.owner.orgId, c.marina)).toBe(half);
    expect(await receipts(id)).toMatchObject([
      { method: "transfer", bank_name: "GTBank", cancelled: false },
    ]);
    expect(await confirm(c, lines[0]!, [{ invoice: c.marina, kobo: half }])).toBe("MLMA1");
    expect(await reverse(c, id)).toBe("MLHE5");
    const { data } = await c.owner.client
      .from("payment_facts")
      .select("seen, statement_line_id")
      .eq("id", id)
      .single();
    expect(data).toEqual({ seen: true, statement_line_id: lines[0] });

    // Unlinked: the line waits again, still stopped, and the receipt is cancelled.
    expect(await unlink(c, lines[0]!)).toBeUndefined();
    expect(await lineStatus(lines[0]!)).toBe("new");
    expect(await receipts(id)).toMatchObject([{ cancelled: true }]);
    expect(await auto(c, importId)).toBe(0);
    expect(await confirm(c, lines[0]!, [{ invoice: c.marina, kobo: half }])).toBe("MLHE1");

    // Told apart, it is ordinary money: the exact rule may take it now.
    expect(await apart(c, lines[0]!, [id])).toBeUndefined();
    expect(await auto(c, importId)).toBe(1);
    expect(await owes(c.owner.orgId, c.marina)).toBe(0n);
  });

  it("needs a word when the credit was there first", async () => {
    const { lines } = await bank(c, [{ narration: "UNKNOWN PAYER 88", kobo: 7_000_000n }]);
    const part = [{ invoice: c.coastline, kobo: 7_000_000n }];
    expect((await enter(c, c.owner, "transfer", part)).code).toBe("MLHE2");
    const id = await mustEnter(c, c.owner, "transfer", part, { different: [lines[0]!] });
    // Said to be different: the credit confirms like any other.
    expect(
      await confirm(c, lines[0]!, [{ invoice: c.greenfield, kobo: 7_000_000n }]),
    ).toBeUndefined();
    expect(await reverse(c, id)).toBeUndefined();
  });

  it("covers several entries, only of one client and only to the kobo", async () => {
    const a = await mustEnter(c, c.owner, "cash", [{ invoice: c.coastline, kobo: 1_000_000n }]);
    const b = await mustEnter(c, c.owner, "transfer", [{ invoice: c.coastline, kobo: 2_500_000n }]);
    const g = await mustEnter(c, c.owner, "transfer", [{ invoice: c.greenfield, kobo: 500_000n }]);
    const { lines } = await bank(c, [
      { narration: "LODGEMENT", kobo: 3_500_000n },
      { narration: "LODGEMENT 2", kobo: 3_000_000n },
    ]);
    expect(await link(c, lines[0]!, [a])).toBe("MLHE6");
    expect(await link(c, lines[1]!, [b, g])).toBe("MLMA5");
    expect(await link(c, lines[0]!, [a, b])).toBeUndefined();
    expect(await link(c, lines[1]!, [b])).toBe("MLHE5");
    // Cash keeps the receipt it had.
    expect(await receipts(a)).toMatchObject([{ method: "cash", cancelled: false }]);
    expect(await receipts(b)).toMatchObject([{ method: "transfer", cancelled: false }]);
    expect(await reverse(c, g)).toBeUndefined();
  });

  it("wins when it shows another amount: ₦512,500 entered, ₦500,000 received", async () => {
    const before = await owes(c.owner.orgId, c.coastline);
    const id = await mustEnter(c, c.owner, "cheque", [{ invoice: c.coastline, kobo: 51_250_000n }]);
    const { lines } = await bank(c, [{ narration: "CHQ COASTLINE", kobo: 50_000_000n }]);
    expect(await link(c, lines[0]!, [id])).toBe("MLHE6");
    // All or nothing: a replacement that doesn't add up leaves the entry as it was.
    expect(await replace(c, lines[0]!, [id], [{ invoice: c.coastline, kobo: 49_000_000n }])).toBe(
      "MLMA3",
    );
    expect(await owes(c.owner.orgId, c.coastline)).toBe(before - 51_250_000n);
    expect(
      await replace(c, lines[0]!, [id], [{ invoice: c.coastline, kobo: 50_000_000n }]),
    ).toBeUndefined();
    expect(await owes(c.owner.orgId, c.coastline)).toBe(before - 50_000_000n);
    expect(await reverse(c, id)).toBe("MLHE5");
  });

  it("isn't linked twice by two people at once", async () => {
    const a = await mustEnter(c, c.owner, "transfer", [{ invoice: c.greenfield, kobo: 900_000n }]);
    const { lines } = await bank(c, [
      { narration: "TWICE 1", kobo: 900_000n },
      { narration: "TWICE 2", kobo: 900_000n },
    ]);
    const codes = await Promise.all([link(c, lines[0]!, [a]), link(c, lines[1]!, [a])]);
    expect(codes.filter((x) => x === undefined)).toHaveLength(1);
    expect(codes).toContain("MLHE5");
  });

  it("can't be unlinked once its money moved", async () => {
    const a = await mustEnter(c, c.owner, "transfer", [
      { invoice: c.greenfield, kobo: 1_100_000n },
    ]);
    const { lines } = await bank(c, [{ narration: "MOVED", kobo: 1_100_000n }]);
    expect(await link(c, lines[0]!, [a])).toBeUndefined();
    const { rows } = await db.query<{ id: string }>(
      "select id::text from public.payment_allocations where payment_id = $1",
      [a],
    );
    const r = await c.owner.client.rpc("reverse_allocation", {
      p_organisation_id: c.owner.orgId,
      p_allocation_id: rows[0]!.id,
      p_reason: "Wrong invoice",
    });
    expect(r.error).toBeNull();
    expect(await unlink(c, lines[0]!)).toBe("MLHE7");
  });
});

describe("credit notes, the list to look at and what is patched", () => {
  let c: Company;
  beforeAll(async () => {
    c = await company("hand-notes");
  }, 120_000);

  it("gives no client credit for a transfer no statement shows, and none back once it did", async () => {
    // Greenfield paid in full by hand (₦417,780 with ₦7,920 WHT); then ₦100,000 of work is credited.
    const id = await mustEnter(c, c.owner, "transfer", [
      { invoice: c.greenfield, kobo: 41_778_000n, wht: 792_000n },
    ]);
    const { rows } = await db.query<{ id: string }>(
      `select id::text from public.invoice_lines
       where invoice_id = $1 and amount_kobo >= 10000000 order by position limit 1`,
      [c.greenfield],
    );
    const credit = () =>
      runMutation(
        {
          supabase: c.owner.client,
          userId: c.owner.id,
          organisationId: c.owner.orgId,
          role: "owner" as Role,
        },
        postCreditNoteSpec,
        {
          invoiceId: c.greenfield,
          reason: "Two days not worked",
          [`line_${rows[0]!.id}`]: "on",
          [`amount_${rows[0]!.id}`]: "100,000",
          expectedTotal: "10750000",
          expectedOutstanding: "0",
        },
      );
    await expect(credit()).rejects.toThrow(/entered by hand that no bank statement shows yet/);
    const notes = await db.query("select 1 from public.credit_notes where invoice_id = $1", [
      c.greenfield,
    ]);
    expect(notes.rowCount).toBe(0);

    const { lines } = await bank(c, [{ narration: "GREENFIELD", kobo: 41_778_000n }]);
    expect(await link(c, lines[0]!, [id])).toBeUndefined();
    expect((await credit()).creditNoteId).toBeTruthy();
    expect(await unlink(c, lines[0]!)).toBe("MLHE7");
  });

  it("gives none for cash nobody has checked (security review M1)", async () => {
    const id = await mustEnter(c, c.owner, "cash", [{ invoice: c.marina, kobo: 44_935_000n }]);
    const beyond = async () =>
      (
        await db.query<{ b: boolean }>(
          "select private.hand_credit_beyond($1, $2, 1, 0, 0, '{}') as b",
          [c.owner.orgId, c.marina],
        )
      ).rows[0]!.b;
    expect(await beyond()).toBe(true);
    const { rows } = await db.query<{ id: string }>(
      `select id::text from public.invoice_lines
       where invoice_id = $1 and amount_kobo >= 10000000 order by position limit 1`,
      [c.marina],
    );
    const credit = async () =>
      (
        await c.owner.client.rpc("post_credit_note", {
          p_organisation_id: c.owner.orgId,
          p_invoice_id: c.marina,
          p_lines: [{ line_id: rows[0]!.id, amount_kobo: "10000000", bill_again: false }],
          p_reason: "Two days not worked",
          p_expected_total_kobo: "10750000",
          p_expected_outstanding_kobo: "0",
        })
      ).error?.code;
    expect(await credit()).toBe("MLHE9");
    expect(await check(c, id, c.owner)).toBeUndefined();
    expect(await credit()).toBeUndefined();
  });

  it("puts an entry made again after a reversal on the list at once (security review M2)", async () => {
    const mine = await company("hand-again");
    const why = async () => {
      const { data } = await mine.owner.client.rpc("hand_payments_to_look_at", {
        p_organisation_id: mine.owner.orgId,
      });
      return new Map(data!.map((r) => [r.payment_id, r.why]));
    };
    const part = [{ invoice: mine.marina, kobo: 2_000_000n }];
    // The bank's own figures replacing an entry is not a reversal by hand.
    const replaced = await mustEnter(mine, mine.owner, "transfer", part);
    const { lines } = await bank(mine, [{ narration: "SHORT", kobo: 1_900_000n }]);
    expect(
      await replace(mine, lines[0]!, [replaced], [{ invoice: mine.marina, kobo: 1_900_000n }]),
    ).toBeUndefined();
    const first = await mustEnter(mine, mine.owner, "transfer", part);
    expect((await why()).has(first)).toBe(false);
    expect(await reverse(mine, first)).toBeUndefined();
    const again = await mustEnter(mine, mine.owner, "transfer", part);
    const elsewhere = await mustEnter(mine, mine.owner, "transfer", [
      { invoice: mine.greenfield, kobo: 2_000_000n },
    ]);
    expect((await why()).get(again)).toBe("again");
    expect((await why()).has(elsewhere)).toBe(false);
  }, 120_000);

  it("takes the bank's figures only from the entry's own client, for its own invoice (security re-check)", async () => {
    // Marina's client has two invoices here: INV-0413 and INV-0414.
    const owner = await createTenantUser("hand-round", "Hand Round Org");
    const seed = await seedGoldenUnbilled(owner.orgId, { forPosting: { ownerId: owner.id } });
    const inv = await seedPostedGoldenInvoices(
      owner.orgId,
      { ...seed, greenfield: seed.marina },
      owner.id,
    );
    const { rows: acct } = await db.query<{ id: string }>(
      "select id::text from public.organisation_bank_accounts where organisation_id = $1",
      [owner.orgId],
    );
    const mine: Company = {
      owner,
      account: acct[0]!.id,
      coastline: inv[412],
      marina: inv[413],
      greenfield: inv[414],
      clientOf: {},
    };
    const look = async () => {
      const { data } = await mine.owner.client.rpc("hand_payments_to_look_at", {
        p_organisation_id: mine.owner.orgId,
      });
      return new Map(data!.map((r) => [r.payment_id, r.why]));
    };
    const entry = await mustEnter(mine, mine.owner, "transfer", [
      { invoice: mine.marina, kobo: 2_000_000n },
    ]);
    const { lines } = await bank(mine, [
      { narration: "CLIENT B", kobo: 1_500_000n },
      { narration: "SAME CLIENT OTHER INVOICE", kobo: 1_600_000n },
    ]);
    // Another client's credit: refused, nothing written.
    expect(
      await replace(mine, lines[0]!, [entry], [{ invoice: mine.coastline, kobo: 1_500_000n }]),
    ).toBe("MLMA5");
    expect(await lineStatus(lines[0]!)).toBe("new");
    // The client's other invoice: allowed, but entering the first again is listed at once.
    expect(
      await replace(mine, lines[1]!, [entry], [{ invoice: mine.greenfield, kobo: 1_600_000n }]),
    ).toBeUndefined();
    const again = await mustEnter(mine, mine.owner, "transfer", [
      { invoice: mine.marina, kobo: 2_000_000n },
    ]);
    expect((await look()).get(again)).toBe("again");
  }, 120_000);

  it("lists it again once the bank's payment no longer pays that invoice (review Low 1)", async () => {
    const mine = await company("hand-undone");
    const look = async () => {
      const { data } = await mine.owner.client.rpc("hand_payments_to_look_at", {
        p_organisation_id: mine.owner.orgId,
      });
      return new Map(data!.map((r) => [r.payment_id, r.why]));
    };
    // ₦170,000 by hand, replaced by the bank's ₦150,000 on the same invoice.
    const entered = [{ invoice: mine.marina, kobo: 17_000_000n }];
    const first = await mustEnter(mine, mine.owner, "transfer", entered);
    const { lines } = await bank(mine, [{ narration: "MARINA SHORT", kobo: 15_000_000n }]);
    expect(
      await replace(mine, lines[0]!, [first], [{ invoice: mine.marina, kobo: 15_000_000n }]),
    ).toBeUndefined();
    // That allocation is reversed, and the ₦170,000 entered again.
    const { rows } = await db.query<{ id: string }>(
      `select a.id::text from public.payment_allocations a
       join public.payments p on p.id = a.payment_id where p.statement_line_id = $1`,
      [lines[0]],
    );
    const undo = await mine.owner.client.rpc("reverse_allocation", {
      p_organisation_id: mine.owner.orgId,
      p_allocation_id: rows[0]!.id,
      p_reason: "Wrong invoice",
    });
    expect(undo.error).toBeNull();
    const again = await mustEnter(mine, mine.owner, "transfer", entered);
    expect((await look()).get(again)).toBe("again");
  }, 120_000);

  it("asks before a credit that looks like another client's is linked, and keeps the answer", async () => {
    const mine = await company("hand-other-client");
    const entry = await mustEnter(mine, mine.owner, "transfer", [
      { invoice: mine.marina, kobo: 2_000_000n },
    ]);
    // It names Coastline's invoice.
    const { lines } = await bank(mine, [{ narration: "TRF INV-0412", kobo: 2_000_000n }]);
    expect(await link(mine, lines[0]!, [entry])).toBe("MLHED");
    const said = await mine.owner.client.rpc("link_hand_payments", {
      p_organisation_id: mine.owner.orgId,
      p_line_id: lines[0]!,
      p_payment_ids: [entry],
      p_other_client: true,
    });
    expect(said.error).toBeNull();
    const { data } = await mine.owner.client
      .from("payment_facts")
      .select("link_note")
      .eq("id", entry)
      .single();
    expect(data!.link_note).toMatch(/looked like another client's/);
    const { rows } = await db.query(
      "select reason from public.audit_log where entity_id = $1 and action = 'billing.hand_payment_linked'",
      [entry],
    );
    expect(rows).toEqual([{ reason: data!.link_note }]);
  }, 120_000);

  it("shows hand figures only to a role that shows one of the money parts (security review L3)", async () => {
    const mine = await company("hand-hidden");
    const { data: role, error } = await mine.owner.client.rpc("create_custom_role", {
      p_organisation_id: mine.owner.orgId,
      p_name: "Finance, no money in",
      p_packs: ["finance"],
      p_areas: ["payroll"],
    });
    expect(error).toBeNull();
    const helper = await createTestUser("hand-helper");
    const { data: token } = await mine.owner.client.rpc("create_membership_invite", {
      p_organisation_id: mine.owner.orgId,
      p_email: helper.email,
      p_role: "custom",
      p_custom_role_id: role!,
    });
    const joined = await helper.client.rpc("accept_membership_invite", { p_token: token! });
    expect(joined.error).toBeNull();
    // The only other person with the pack can't open Money in, so the owner checks their own cash (L2).
    const id = await mustEnter(mine, mine.owner, "cash", [
      { invoice: mine.marina, kobo: 1_000_000n },
    ]);
    const look = await mine.owner.client.rpc("hand_payments_to_look_at", {
      p_organisation_id: mine.owner.orgId,
    });
    expect(look.data).toEqual([{ payment_id: id, why: "cash" }]);
    const seen = async (u: Pick<TestUser, "client">) =>
      (await u.client.rpc("invoice_hand_paid", { p_organisation_id: mine.owner.orgId })).data;
    expect(await seen(helper)).toEqual([]);
    expect(await seen(mine.owner)).toHaveLength(1);
    expect(await check(mine, id, mine.owner)).toBeUndefined();
  }, 120_000);

  it("lists cash to check, and a transfer after 7 days or once the statement for its day is in", async () => {
    const finance = await createTestUser("hand-look");
    await insertMembership(admin, {
      organisation_id: c.owner.orgId,
      user_id: finance.id,
      role: "finance",
    });
    const part = (n: bigint) => [{ invoice: c.coastline, kobo: n * 1_000_000n }];
    const cash = await mustEnter(c, finance, "cash", part(1n));
    const fresh = await mustEnter(c, finance, "transfer", part(2n), { paidOn: today });
    const old = await mustEnter(c, finance, "cheque", part(3n), { paidOn: addDays(today, -7) });
    const recent = await mustEnter(c, finance, "transfer", part(4n), {
      paidOn: addDays(today, -6),
    });
    const list = async (u: Pick<TestUser, "client">) => {
      const { data, error } = await u.client.rpc("hand_payments_to_look_at", {
        p_organisation_id: c.owner.orgId,
      });
      expect(error).toBeNull();
      return new Map(data!.map((r) => [r.payment_id, r.why]));
    };
    expect(await list(c.owner)).toEqual(
      new Map([
        [cash, "cash"],
        [old, "days"],
      ]),
    );
    // Finance entered the cash, so it isn't theirs to check.
    expect([...(await list(finance)).keys()]).toEqual([old]);
    const digest = async (userId: string) => {
      const { data, error } = await admin.rpc("daily_digest_facts", {
        p_organisation_id: c.owner.orgId,
        p_user_id: userId,
        p_keys: ["hand_payments"],
        p_decides_all: true,
        p_prev_from: today,
        p_prev_to: today,
        p_cur_from: today,
        p_cur_to: today,
      });
      expect(error).toBeNull();
      return data;
    };
    expect(await digest(c.owner.id)).toEqual({ hand_payments: 2 });
    expect(await digest(finance.id)).toEqual({ hand_payments: 1 });

    // A statement over six days ago arrives without the transfer.
    await bank(c, [
      { narration: "OTHER 1", kobo: 3_100_000n, date: addDays(today, -7) },
      { narration: "OTHER 2", kobo: 3_200_000n, date: addDays(today, -5) },
    ]);
    const after = await list(c.owner);
    expect(after.get(recent)).toBe("statement");
    expect(after.has(fresh)).toBe(false);
    expect(await check(c, cash, c.owner)).toBeUndefined();
    expect((await list(c.owner)).has(cash)).toBe(false);
    // Only the people who confirm payments may ask.
    const adminUser = await createTestUser("hand-look-admin");
    await insertMembership(admin, {
      organisation_id: c.owner.orgId,
      user_id: adminUser.id,
      role: "admin",
    });
    const refused = await adminUser.client.rpc("hand_payments_to_look_at", {
      p_organisation_id: c.owner.orgId,
    });
    expect(refused.error?.code).toBe("42501");
  });

  it("lets an owner alone check their own cash", async () => {
    const alone = await company("hand-alone");
    const id = await mustEnter(alone, alone.owner, "cash", [
      { invoice: alone.marina, kobo: 1_000_000n },
    ]);
    expect(await check(alone, id, alone.owner)).toBeUndefined();
  }, 120_000);

  it("keeps every patched line and always-on stop (a later slice must restate them)", async () => {
    const has = async (fn: string, ...texts: string[]) => {
      const { rows } = await db.query<{ src: string }>(
        `select p.prosrc as src from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'private' and p.proname = $1`,
        [fn],
      );
      expect(rows, fn).toHaveLength(1);
      for (const t of texts) expect(rows[0]!.src, fn).toContain(t);
    };
    await has("payment_exact_invoice", "if exists ( -- 13.8", "private.hand_in_the_way(");
    await has(
      "bank_statement_lines_guard",
      "if old.direction = 'credit' -- 13.8",
      "metalira.payout_match",
      "metalira.credit_note_write",
      "Slice 6.5: a credit is matched once",
    );
    await has(
      "issue_receipt",
      "-- 13.8: cash names no account",
      "MLRT7",
      "coalesce(v_payment.method",
    );
    await has("billing_waiting_items", "'hand_payments'", "'bank_verification'", "'wht_proofs'");
    await has("daily_digest_facts", "'hand_payments' = any (v_keys)", "member_area_hidden");
    const { rows } = await db.query<{ name: string }>(
      `select tgname as name from pg_trigger
       where tgenabled = 'A' and tgname like any (array['%hand_check%', 'hand_payment_events%'])
       order by 1`,
    );
    expect(rows.map((r) => r.name)).toEqual([
      "client_credit_entries_hand_check",
      "credit_notes_hand_check",
      "hand_payment_events_area_del",
      "hand_payment_events_area_ins",
      "hand_payment_events_area_upd",
      "hand_payment_events_guard",
      "hand_payment_events_keep",
      "hand_payment_events_no_truncate",
      "hand_payment_events_section_new",
      "invoices_hand_check",
      "invoices_hand_check_post",
      "payment_allocations_hand_check",
      "payments_hand_check",
    ]);
  });
});

describe("a company with nothing entered by hand", () => {
  it("has no stop: a line is confirmed as before", async () => {
    const c = await company("hand-none");
    const { importId, lines } = await bank(c, [
      { narration: "COASTLINE INV-0412", kobo: 64_231_250n },
      { narration: "MARINA PART", kobo: 10_000_000n },
    ]);
    expect(await auto(c, importId)).toBe(1);
    expect(await confirm(c, lines[1]!, [{ invoice: c.marina, kobo: 10_000_000n }])).toBeUndefined();
    const { rows } = await db.query(
      "select count(*)::int as n from public.payments p cross join lateral private.hand_in_the_way(p.organisation_id, p.statement_line_id, p.client_id) where p.organisation_id = $1",
      [c.owner.orgId],
    );
    expect(rows[0]!.n).toBe(0);
  }, 120_000);
});

describe("money already on record (money review M1)", () => {
  it("asks about a payment of the same amount, whatever became of it, and keeps the answer", async () => {
    const c = await company("hand-known");
    const half = 20_000_000n;
    const part = [{ invoice: c.marina, kobo: half }];
    // The bank paid half already, confirmed; the same half entered by hand would leave little owing.
    const { lines } = await bank(c, [
      { narration: "MARINA PART", kobo: half },
      { narration: "MARINA CREDIT", kobo: 3_000_000n },
    ]);
    expect(await confirm(c, lines[0]!, part)).toBeUndefined();
    expect((await enter(c, c.owner, "transfer", part)).code).toBe("MLHE2");
    expect(await owes(c.owner.orgId, c.marina)).toBe(24_935_000n);
    // Another client's payment of that amount isn't asked about.
    const other = await mustEnter(c, c.owner, "transfer", [{ invoice: c.greenfield, kobo: half }]);
    expect(await reverse(c, other)).toBeUndefined();
    // Kept as credit.
    expect(await confirm(c, lines[1]!, [], 3_000_000n, c.clientOf[c.marina])).toBeUndefined();
    const small = [{ invoice: c.marina, kobo: 3_000_000n }];
    expect((await enter(c, c.owner, "transfer", small)).code).toBe("MLHE2");
    // Too long before: last month's payment of a client who pays the same every month.
    const early = await mustEnter(c, c.owner, "transfer", small, { paidOn: addDays(today, -28) });
    expect(await reverse(c, early)).toBeUndefined();
    // The same entry twice.
    const twice = [{ invoice: c.coastline, kobo: 5_000_000n }];
    const first = await mustEnter(c, c.owner, "transfer", twice);
    // Whatever the date, when that payment already pays this invoice (a cheque that clears late).
    expect((await enter(c, c.owner, "cheque", twice, { paidOn: addDays(today, -40) })).code).toBe(
      "MLHE2",
    );
    expect((await enter(c, c.owner, "cash", twice)).code).toBe("MLHE2");
    const second = await mustEnter(c, c.owner, "transfer", twice, { others: [first] });
    const { rows } = await db.query(
      "select other_payment_id::text as other from public.hand_payment_events where payment_id = $1 and kind = 'different'",
      [second],
    );
    expect(rows).toEqual([{ other: first }]);
    // On the list at once, and never as "the statement shows no payment".
    const { data } = await c.owner.client.rpc("hand_payments_to_look_at", {
      p_organisation_id: c.owner.orgId,
    });
    expect(data).toEqual([{ payment_id: second, why: "apart" }]);
  }, 120_000);
});

describe("tax held back, a deposit and a refund, in kobo", () => {
  it("records WHT and VAT withheld under matching's limits, and links the net", async () => {
    const c = await company("hand-tax", true);
    // Coastline: ₦642,312.50, WHT ₦11,950 and all the VAT ₦44,812.50 withheld.
    const full = { invoice: c.coastline, kobo: 58_555_000n, wht: 1_195_000n, vat: 4_481_250n };
    expect(
      (await enter(c, c.owner, "transfer", [{ ...full, kobo: 58_554_999n, vat: 4_481_251n }])).code,
    ).toBe("MLMA6");
    expect(
      (await enter(c, c.owner, "transfer", [{ invoice: c.marina, kobo: 1_000_000n, vat: 1n }]))
        .code,
    ).toBe("MLMA6");
    const id = await mustEnter(c, c.owner, "transfer", [full]);
    expect(await owes(c.owner.orgId, c.coastline)).toBe(0n);
    const { lines } = await bank(c, [{ narration: "COASTLINE NET", kobo: 58_555_000n }]);
    expect(await link(c, lines[0]!, [id])).toBeUndefined();
    const { rows } = await db.query(
      `select amount_kobo::text as amount, wht_kobo::text as wht, vat_withheld_kobo::text as vat,
         outstanding_after_kobo::text as left
       from public.receipt_lines where receipt_id =
         (select id from public.receipts where payment_id = $1)`,
      [id],
    );
    expect(rows).toEqual([{ amount: "58555000", wht: "1195000", vat: "4481250", left: "0" }]);
  }, 120_000);

  it("refunds only credit the bank's money covers, and never undoes the link after", async () => {
    const c = await company("hand-refund");
    const client = c.clientOf[c.greenfield]!;
    const id = await mustEnter(c, c.owner, "transfer", [
      { invoice: c.greenfield, kobo: 41_778_000n, wht: 792_000n },
    ]);
    const { lines } = await bank(c, [{ narration: "GREENFIELD NET", kobo: 41_778_000n }]);
    expect(await link(c, lines[0]!, [id])).toBeUndefined();
    expect(await creditNote(c, c.greenfield, 10_000_000n, 0n)).toBeUndefined();
    const { rows } = await db.query<{ credit: string; kept: string }>(
      `select to_credit_kobo::text as credit, wht_kept_kobo::text as kept
       from public.credit_notes where invoice_id = $1`,
      [c.greenfield],
    );
    // ₦107,500 off: ₦2,000 is WHT the client held back on it, ₦105,500 is cash.
    expect(rows).toEqual([{ credit: "10550000", kept: "200000" }]);
    const refund = async (kobo: bigint) =>
      refusalOf(() =>
        runMutation(ownerCtx(c), recordRefundSpec, {
          clientId: client,
          amount: koboToMajorString(kobo),
          paidOn: today,
          reference: "FT26336REF13",
          reason: "Refund of the days not worked",
        }),
      );
    expect(await refund(10_550_100n)).toBe("MLCX6");
    expect(await refund(10_550_000n)).toBeUndefined();
    expect(await unlink(c, lines[0]!)).toBe("MLHE7");
  }, 120_000);

  it("doesn't take back checked cash that credit rests on (money re-check)", async () => {
    const c = await company("hand-checked");
    // Marina ₦449,350: ₦280,000 by bank, ₦169,350 checked cash, ₦215,000 credited: all of it to credit.
    const { lines } = await bank(c, [
      { narration: "MARINA BANK", kobo: 28_000_000n },
      { narration: "CASH LODGED", kobo: 16_900_000n },
    ]);
    expect(await confirm(c, lines[0]!, [{ invoice: c.marina, kobo: 28_000_000n }])).toBeUndefined();
    const id = await mustEnter(c, c.owner, "cash", [{ invoice: c.marina, kobo: 16_935_000n }]);
    expect(await check(c, id, c.owner)).toBeUndefined();
    expect(await creditNote(c, c.marina, 20_000_000n, 0n)).toBeUndefined();
    expect(await reverse(c, id)).toBe("MLHEC");
    const said = await c.owner.client.rpc("reverse_hand_payment", {
      p_organisation_id: c.owner.orgId,
      p_payment_id: id,
      p_reason: "It never came",
    });
    expect(said.error?.message).toMatch(
      /If less was banked, settle the difference with the client first/,
    );
    // The bank's figure ₦350 short leaves that much credit uncovered: refused, and nothing is written.
    expect(await replace(c, lines[1]!, [id], [{ invoice: c.marina, kobo: 16_900_000n }])).toBe(
      "MLHEC",
    );
    expect(await owes(c.owner.orgId, c.marina)).toBe(0n);
    expect(await lineStatus(lines[1]!)).toBe("new");
    const full = await bank(c, [{ narration: "CASH LODGED IN FULL", kobo: 16_935_000n }]);
    expect(
      await replace(c, full.lines[0]!, [id], [{ invoice: c.marina, kobo: 16_935_000n }]),
    ).toBeUndefined();
    expect(await owes(c.owner.orgId, c.marina)).toBe(0n);
  }, 120_000);

  it("gives credit only for the bank's part (money review M2's own case)", async () => {
    const c = await company("hand-m2");
    // Marina ₦449,350: ₦280,000 by bank, ₦169,350 by hand and unseen; ₦215,000 is then credited, so
    // the bank's money covers at most 280,000 - (449,350 - 215,000) = ₦45,650 of credit.
    const { lines } = await bank(c, [{ narration: "MARINA BANK", kobo: 28_000_000n }]);
    expect(await confirm(c, lines[0]!, [{ invoice: c.marina, kobo: 28_000_000n }])).toBeUndefined();
    const id = await mustEnter(c, c.owner, "transfer", [{ invoice: c.marina, kobo: 16_935_000n }]);
    const allowed = async (credit: bigint) =>
      (
        await db.query<{ b: boolean }>(
          "select private.hand_credit_beyond($1, $2, $3, 21500000, 0, '{}') as b",
          [c.owner.orgId, c.marina, credit.toString()],
        )
      ).rows[0]!.b;
    expect(await allowed(4_565_000n)).toBe(false);
    expect(await allowed(4_565_001n)).toBe(true);
    expect(await creditNote(c, c.marina, 20_000_000n, 0n)).toBe("MLHE9");
    expect(await reverse(c, id)).toBeUndefined();
    // Reversed, the note takes ₦169,350 off what is owed and ₦45,650 is credit.
    expect(await creditNote(c, c.marina, 20_000_000n, 16_935_000n)).toBeUndefined();
    const { rows } = await db.query(
      "select to_credit_kobo::text as credit from public.credit_notes where invoice_id = $1",
      [c.marina],
    );
    expect(rows).toEqual([{ credit: "4565000" }]);
  }, 120_000);
});

describe("two people at the same moment, on two connections", () => {
  /** Runs `sql` as the owner in an open transaction on its own connection. */
  async function open(c: Company) {
    const conn = await pgClient();
    await conn.query("begin");
    await conn.query("select set_config('request.jwt.claims', $1, true)", [
      await liveClaims(conn, {
        sub: c.owner.id,
        role: "authenticated",
        amr: [{ method: "password" }],
      }),
    ]);
    return conn;
  }
  const RECORD =
    "select public.record_hand_payment($1, null, 'transfer', $2::date, $3::jsonb) as id /* two-hands */";
  const CONFIRM =
    "select public.confirm_payment($1, $2, null, $3::jsonb, '0') as id /* two-hands */";
  const waits = async () => {
    for (let i = 0; i < 100; i += 1) {
      const { rows } = await db.query<{ n: number }>(
        `select count(*)::int as n from pg_stat_activity
         where wait_event_type = 'Lock' and query like '%/* two-hands */%' and pid <> pg_backend_pid()`,
      );
      if (rows[0]!.n > 0) return true;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return false;
  };

  it.each(["entry", "confirm"] as const)(
    "the %s first: the other waits and is refused",
    async (first) => {
      const c = await company(`hand-two-${first}`);
      const kobo = 9_000_000n;
      const { lines } = await bank(c, [{ narration: "BOTH", kobo }]);
      const owed = await owes(c.owner.orgId, c.marina);
      const entry = [{ invoice_id: c.marina, amount_kobo: `${kobo}`, owes_kobo: `${owed}` }];
      const alloc = [{ invoice_id: c.marina, amount_kobo: `${kobo}` }];
      const a = await open(c);
      const b = await open(c);
      try {
        // The person who enters says the waiting credit is another payment, so only the lock and the
        // stops on what the first one wrote are left.
        const record = (conn: pg.Client) =>
          conn.query(RECORD.replace("$3::jsonb)", "$3::jsonb, array[$4]::uuid[])"), [
            c.owner.orgId,
            today,
            JSON.stringify(entry),
            lines[0],
          ]);
        const confirmIt = (conn: pg.Client) =>
          conn.query(CONFIRM, [c.owner.orgId, lines[0], JSON.stringify(alloc)]);
        await (first === "entry" ? record(a) : confirmIt(a));
        const two = (first === "entry" ? confirmIt(b) : record(b)).then(
          () => "saved",
          (e: { code?: string }) => e.code,
        );
        expect(await waits()).toBe(true);
        await a.query("commit");
        // The entry was told apart from that credit, so the confirm goes on: both people said they are
        // two payments. The other way round the invoice changed since the person looked.
        expect(await two).toBe(first === "entry" ? "saved" : "MLHE4");
        await b.query("commit").catch(() => undefined);
      } finally {
        await a.end();
        await b.end();
      }
      const twice = first === "entry" ? 2n : 1n;
      expect(await owes(c.owner.orgId, c.marina)).toBe(owed - twice * kobo);
    },
    120_000,
  );

  it("an entry of another amount for the client stops the confirm that waited for it", async () => {
    const c = await company("hand-two-stop");
    const { lines } = await bank(c, [{ narration: "SHORT BY FEES", kobo: 8_990_000n }]);
    const owed = await owes(c.owner.orgId, c.marina);
    const a = await open(c);
    const b = await open(c);
    try {
      await a.query(RECORD, [
        c.owner.orgId,
        today,
        JSON.stringify([{ invoice_id: c.marina, amount_kobo: "9000000", owes_kobo: `${owed}` }]),
      ]);
      const two = b
        .query(CONFIRM, [
          c.owner.orgId,
          lines[0],
          JSON.stringify([{ invoice_id: c.marina, amount_kobo: "8990000" }]),
        ])
        .then(
          () => "saved",
          (e: { code?: string }) => e.code,
        );
      expect(await waits()).toBe(true);
      await a.query("commit");
      expect(await two).toBe("MLHE1");
    } finally {
      await a.end();
      await b.end();
    }
    expect(await owes(c.owner.orgId, c.marina)).toBe(owed - 9_000_000n);
  }, 120_000);
});

/** Small, repeatable random numbers (mulberry32). */
function randomFrom(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The model knows what the database can't: which money each entry and each bank line really is (`money`),
 * and that some entries are of no money at all (null). The people in it answer what they are asked
 * honestly, except that nobody knows an entry is false. After every step: what each invoice owes, that
 * no money is counted twice, that Received is the bank's matched lines, and that credit never exceeds
 * the money really in (money review M1 and M2).
 */
describe("any order of everything", () => {
  it.each([1, 2, 3, 4])(
    "counts no money twice and gives no credit for none (seed %i)",
    async (seedNumber) => {
      const c = await company(`hand-rand-${seedNumber}`);
      const rand = randomFrom(seedNumber);
      const pick = <T>(list: readonly T[]): T | undefined => list[Math.floor(rand() * list.length)];
      const invoices = [c.coastline, c.marina, c.greenfield];
      const STEP = 4_000_000n;

      // Each client has one invoice, so an invoice stands for its client.
      interface Entry {
        id: string;
        invoice: string;
        kobo: bigint;
        method: Method;
        money: number | null;
        line: string | null;
        reversed: boolean;
        checked: boolean;
      }
      interface Line {
        id: string;
        importId: string;
        invoice: string;
        kobo: bigint;
        money: number;
        state: "new" | "payment" | "link";
        paid: bigint;
        kept: bigint;
      }
      const total = new Map<string, bigint>();
      /** Credited, and what of it went to the client's credit. */
      const credited = new Map<string, bigint>();
      const toCredit = new Map<string, bigint>();
      for (const i of invoices) {
        total.set(i, await owes(c.owner.orgId, i));
        credited.set(i, 0n);
        toCredit.set(i, 0n);
      }
      const entries: Entry[] = [];
      const lines: Line[] = [];
      const told = new Set<string>();
      const out = new Map(invoices.map((i) => [i, 0n]));
      let moneys = 0;
      const sum = (list: readonly bigint[]) => list.reduce((s, k) => s + k, 0n);
      const standing = (i: string) => entries.filter((e) => e.invoice === i && !e.reversed);
      const banked = (i: string) => lines.filter((l) => l.invoice === i && l.state === "payment");
      const settled = (i: string) =>
        sum([...standing(i).map((e) => e.kobo), ...banked(i).map((l) => l.paid)]);
      /** Settled by money that is there: bank money, a linked entry, checked cash. */
      const real = (i: string, without: string | null = null) =>
        sum([
          ...standing(i)
            .filter((e) => e.checked || (e.line !== null && e.line !== without))
            .map((e) => e.kobo),
          ...banked(i).map((l) => l.paid),
        ]);
      const left = (i: string) => total.get(i)! - settled(i) - credited.get(i)! + toCredit.get(i)!;
      const beyond = (
        i: string,
        credit: bigint,
        note: bigint,
        without: string | null = null,
        less = 0n,
      ) => {
        const all = toCredit.get(i)! + credit;
        const room = real(i, without) - less - (total.get(i)! - credited.get(i)! - note);
        return all > 0n && all > (room > 0n ? room : 0n);
      };
      /** The client's credit now: from credit notes and overpaid bank money, less what was paid back. */
      const creditOf = (i: string) =>
        toCredit.get(i)! + sum(banked(i).map((l) => l.kept)) - out.get(i)!;
      const open = () => entries.filter((e) => !e.reversed && !e.line);
      const inTheWay = (l: Line, invoice: string) =>
        open().filter(
          (e) => (e.invoice === invoice || e.kobo === l.kobo) && !told.has(`${e.id}:${l.id}`),
        );
      const seen = {
        stopped: 0,
        asked: 0,
        creditRefused: 0,
        credit: 0,
        linked: 0,
        replaced: 0,
        rests: 0,
        refunds: 0,
      };

      for (let step = 0; step < 150; step += 1) {
        const what = rand();
        const waiting = lines.filter((l) => l.state === "new");
        if (what < 0.24) {
          // Enter by hand: money already on a bank line, money the bank will show, or none at all.
          const kind = rand();
          const known = kind < 0.4 ? pick(lines) : undefined;
          const i = known?.invoice ?? pick(invoices)!;
          const kobo = known?.kobo ?? STEP * BigInt(1 + Math.floor(rand() * 4));
          const money = known ? known.money : kind < 0.75 ? (moneys += 1) : null;
          const lookalikes = [
            ...waiting.filter((l) => l.kobo === kobo),
            ...lines.filter((l) => l.state === "payment" && l.invoice === i && l.kobo === kobo),
            ...standing(i).filter((e) => e.kobo === kobo),
          ];
          // Asked, an honest person stops when one of them is the same money.
          const stops = lookalikes.some((x) => x.money !== null && x.money === money);
          const method = pick(["transfer", "cheque", "cash"] as const)!;
          const others = await db.query<{ id: string }>(
            `select id::text from public.payment_facts
           where organisation_id = $1 and not reversed and amount_kobo = $2`,
            [c.owner.orgId, kobo.toString()],
          );
          const r = await enter(
            c,
            c.owner,
            method,
            [{ invoice: i, kobo }],
            stops
              ? {}
              : {
                  different: waiting.filter((l) => l.kobo === kobo).map((l) => l.id),
                  others: others.rows.map((x) => x.id),
                },
          );
          expect(r.code, `step ${step}`).toBe(
            stops ? "MLHE2" : kobo > left(i) ? "MLMA7" : undefined,
          );
          if (stops) seen.asked += 1;
          if (!r.code) {
            entries.push({
              id: r.id,
              invoice: i,
              kobo,
              method,
              money,
              line: null,
              reversed: false,
              checked: false,
            });
            for (const l of waiting.filter((x) => x.kobo === kobo)) told.add(`${r.id}:${l.id}`);
          }
        } else if (what < 0.42) {
          // The bank shows money: an entry's (sometimes less a fee), or money nobody entered.
          const e = pick(
            entries.filter(
              (x) => !x.reversed && x.money !== null && !lines.some((l) => l.money === x.money),
            ),
          );
          const use = e && rand() < 0.7 ? e : undefined;
          const i = use?.invoice ?? pick(invoices)!;
          const free =
            rand() < 0.3 && left(i) > 0n ? left(i) : STEP * BigInt(1 + Math.floor(rand() * 4));
          const kobo = use ? (rand() < 0.25 ? use.kobo - 5_000n : use.kobo) : free;
          const made = await bank(c, [
            { narration: `STEP ${step} INV-0${412 + invoices.indexOf(i)}`, kobo },
          ]);
          const l: Line = {
            id: made.lines[0]!,
            importId: made.importId,
            invoice: i,
            kobo,
            money: use?.money ?? (moneys += 1),
            state: "new",
            paid: 0n,
            kept: 0n,
          };
          lines.push(l);
          const stopped = inTheWay(l, i).length > 0;
          const n = await auto(c, l.importId);
          if (stopped) expect(n, `step ${step}`).toBe(0);
          if (n === 1) {
            expect(kobo).toBe(left(i));
            l.paid = kobo;
            l.state = "payment";
          }
        } else if (what < 0.56) {
          const l = pick(waiting);
          if (!l) continue;
          const owed = left(l.invoice);
          const paid = l.kobo < owed ? l.kobo : owed;
          const stopped = inTheWay(l, l.invoice).length > 0;
          const code = await confirm(
            c,
            l.id,
            paid > 0n ? [{ invoice: l.invoice, kobo: paid }] : [],
            l.kobo - paid,
            c.clientOf[l.invoice],
          );
          expect(code, `step ${step}`).toBe(stopped ? "MLHE1" : undefined);
          if (stopped) seen.stopped += 1;
          else {
            l.paid = paid;
            l.kept = l.kobo - paid;
            l.state = "payment";
          }
        } else if (what < 0.74) {
          // Asked about a credit: the same money is linked, or replaced by the bank's figure; another is
          // told apart.
          const l = pick(waiting);
          const e = l && (open().find((x) => x.money === l.money) ?? pick(inTheWay(l, l.invoice)));
          if (!l || !e) continue;
          if (e.money !== l.money) {
            expect(await apart(c, l.id, [e.id])).toBeUndefined();
            told.add(`${e.id}:${l.id}`);
          } else if (e.kobo === l.kobo) {
            expect(await link(c, l.id, [e.id]), `step ${step}`).toBeUndefined();
            l.state = "link";
            e.line = l.id;
            told.delete(`${e.id}:${l.id}`);
            seen.linked += 1;
          } else {
            expect(await link(c, l.id, [e.id])).toBe("MLHE6");
            const others = inTheWay(l, e.invoice).some((x) => x.id !== e.id);
            const stuck = settled(e.invoice) - e.kobo < toCredit.get(e.invoice)!;
            const code = await replace(c, l.id, [e.id], [{ invoice: e.invoice, kobo: l.kobo }]);
            expect(code, `step ${step}`).toBe(
              stuck
                ? "MLCXB"
                : others
                  ? "MLHE1"
                  : l.kobo > left(e.invoice) + e.kobo
                    ? "MLMA7"
                    : e.checked && beyond(e.invoice, 0n, 0n, null, e.kobo - l.kobo)
                      ? "MLHEC"
                      : undefined,
            );
            if (!code) {
              e.reversed = true;
              l.paid = l.kobo;
              l.state = "payment";
              seen.replaced += 1;
            }
          }
        } else if (what < 0.8) {
          const l = pick(lines.filter((x) => x.state === "link"));
          if (!l) continue;
          const code = await unlink(c, l.id);
          expect(code, `step ${step}`).toBe(beyond(l.invoice, 0n, 0n, l.id) ? "MLHE7" : undefined);
          if (!code) {
            l.state = "new";
            for (const e of entries) if (e.line === l.id) e.line = null;
          }
        } else if (what < 0.86) {
          const e = pick(entries);
          if (!e) continue;
          const code = await reverse(c, e.id);
          expect(code, `step ${step}`).toBe(
            e.reversed || e.line
              ? "MLHE5"
              : settled(e.invoice) - e.kobo < toCredit.get(e.invoice)!
                ? "MLCXB"
                : e.checked && beyond(e.invoice, 0n, 0n, null, e.kobo)
                  ? "MLHEC"
                  : undefined,
          );
          if (code === "MLHEC") seen.rests += 1;
          if (!code) e.reversed = true;
        } else if (what < 0.91) {
          // Whoever checks cash finds only cash that is there.
          const e = pick(
            open().filter((x) => x.method === "cash" && !x.checked && x.money !== null),
          );
          if (!e) continue;
          expect(await check(c, e.id, c.owner)).toBeUndefined();
          e.checked = true;
        } else if (what > 0.975) {
          // Money out: some of a client's credit is paid back.
          const i = pick(invoices.filter((x) => creditOf(x) > 0n));
          if (!i) continue;
          const held = creditOf(i);
          const kobo = rand() < 0.5 ? held : (held + 1n) / 2n;
          expect(await refundCredit(c, i, held + 1n)).toBe("MLCX6");
          expect(await refundCredit(c, i, kobo), `step ${step}`).toBeUndefined();
          out.set(i, out.get(i)! + kobo);
          seen.refunds += 1;
        } else {
          const i = pick(invoices)!;
          const amount = STEP * BigInt(1 + Math.floor(rand() * 2));
          const note = (amount * 1075n) / 1000n;
          const owed = left(i);
          const credit = note > owed ? note - owed : 0n;
          const refused = credit > 0n && beyond(i, credit, note);
          const code = await creditNote(c, i, amount, owed);
          if (code === "MLCX3") continue; // Nothing that large is left on one line.
          expect(code, `step ${step}`).toBe(refused ? "MLHE9" : undefined);
          if (refused) seen.creditRefused += 1;
          else {
            credited.set(i, credited.get(i)! + note);
            toCredit.set(i, toCredit.get(i)! + credit);
            if (credit > 0n) seen.credit += 1;
          }
        }

        // 1. What each invoice owes.
        for (const i of invoices) {
          expect(await owes(c.owner.orgId, i), `step ${step}`).toBe(left(i));
        }
        // 2. No money counts twice: a line and its linked entry are one.
        const counted = [
          ...lines.filter((l) => l.state !== "new").map((l) => l.money),
          ...open().flatMap((e) => (e.money === null ? [] : [e.money])),
        ];
        expect(new Set(counted).size, `step ${step}`).toBe(counted.length);
        // 3. Received is the bank's matched lines; what is only entered is apart.
        const { rows } = await db.query<{
          seen: string;
          unseen: string;
          matched: string;
          credit: string;
        }>(
          `select
           (select coalesce(sum(p.amount_kobo), 0) from public.payment_facts p
            where p.organisation_id = $1 and p.seen)::text as seen,
           (select coalesce(sum(p.amount_kobo), 0) from public.payment_facts p
            where p.organisation_id = $1 and not p.seen and not p.reversed)::text as unseen,
           (select coalesce(sum(l.amount_kobo), 0) from public.bank_statement_lines l
            where l.organisation_id = $1 and l.status = 'matched')::text as matched,
           (select coalesce(sum(ce.amount_kobo), 0) from public.client_credit_entries ce
            where ce.organisation_id = $1)::text as credit`,
          [c.owner.orgId],
        );
        const matched = sum(lines.filter((l) => l.state !== "new").map((l) => l.kobo));
        expect(BigInt(rows[0]!.matched), `step ${step}`).toBe(matched);
        expect(BigInt(rows[0]!.seen)).toBe(matched);
        expect(BigInt(rows[0]!.unseen)).toBe(sum(open().map((e) => e.kobo)));
        // 4. Credit (money that may go out) never exceeds the money really in, for the company and for
        //    each client; and what credit notes gave is covered by what really settled the invoice.
        expect(BigInt(rows[0]!.credit)).toBe(sum(invoices.map(creditOf)));
        for (const i of invoices) {
          const came = sum([
            ...lines.filter((l) => l.invoice === i && l.state !== "new").map((l) => l.kobo),
            ...open()
              .filter((e) => e.invoice === i && e.checked)
              .map((e) => e.kobo),
          ]);
          // Credit held and money already paid back.
          const credit = creditOf(i) + out.get(i)!;
          expect(credit <= came, `step ${step}: credit ${credit}, came in ${came}`).toBe(true);
          const room = real(i) - (total.get(i)! - credited.get(i)!);
          expect(
            toCredit.get(i)! <= (room > 0n ? room : 0n),
            `step ${step}: ${toCredit.get(i)} to credit, room ${room}`,
          ).toBe(true);
        }
      }
      // The walk met what it is for.
      ran.push(seen);
    },
    300_000,
  );

  it("met every case among the walks", () => {
    const met = (k: keyof (typeof ran)[number]) => ran.reduce((s, r) => s + r[k], 0);
    expect(met("stopped")).toBeGreaterThan(0);
    expect(met("asked")).toBeGreaterThan(0);
    expect(met("linked")).toBeGreaterThan(0);
    expect(met("replaced")).toBeGreaterThan(0);
    expect(met("credit")).toBeGreaterThan(0);
    expect(met("creditRefused")).toBeGreaterThan(0);
    expect(met("refunds")).toBeGreaterThan(0);
  });
});

const ran: Record<
  "stopped" | "asked" | "creditRefused" | "credit" | "linked" | "replaced" | "rests" | "refunds",
  number
>[] = [];
