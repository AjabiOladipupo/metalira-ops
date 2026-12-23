/**
 * Slice 13.8, an invoice marked paid by hand, against the real database (migration
 * 20270111110000_paid_by_hand). Amounts are kobo.
 * - An entry settles the invoice (part payment, WHT, a deposit is any posted invoice), over-payment is
 *   refused, a date has limits, a stale look is refused, cash has its receipt at once.
 * - The bank line that is the same money is never counted again: not by the exact rule, a person, the
 *   daily step or a deposit invoice; it is linked, replaced by the bank's figures or told apart.
 * - Reversals, unlinks, receipts, credit notes, roles, Lira, another company, two people at once.
 * - A company with no entries matches exactly as before (payments.test.ts is unchanged).
 * - Random orders of everything agree with a simple model after every step.
 */
import { createClient } from "@supabase/supabase-js";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addDays, lagosToday } from "@/lib/dates";
import { postCreditNoteSpec } from "@/server/business/collections/credit-notes";
import { createDraftsSpec, postInvoiceSpec } from "@/server/business/invoicing/invoices";
import { runMutation } from "@/server/identity/mutate";
import type { Database, Json } from "@/types/db";

import { statementCsv } from "./helpers/payout-matches";
import { recordImport } from "./helpers/statements";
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
import { seedGoldenUnbilled } from "./helpers/unbilled";

type Role = Database["public"]["Enums"]["membership_role"];
type Method = "transfer" | "cheque" | "cash";
interface Alloc {
  invoice: string;
  kobo: bigint;
  wht?: bigint;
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
  coastlineClient: string;
}

/** A company with three posted invoices: ₦642,312.50, ₦449,350 and ₦425,700. */
async function company(label: string): Promise<Company> {
  const owner = await createTenantUser(label, `${label} Org`);
  const seed = await seedGoldenUnbilled(owner.orgId, { forPosting: { ownerId: owner.id } });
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
    coastlineClient: seed.coastline.clientId,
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
  over: { paidOn?: string; different?: string[]; owesKobo?: bigint } = {},
) {
  const rows: Json[] = [];
  for (const a of allocs) {
    rows.push({
      invoice_id: a.invoice,
      amount_kobo: a.kobo.toString(),
      wht_kobo: (a.wht ?? 0n).toString(),
      vat_withheld_kobo: "0",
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
    vat_withheld_kobo: "0",
  }));

async function confirm(c: Company, line: string, allocs: readonly Alloc[], credit = 0n) {
  const { error } = await c.owner.client.rpc("confirm_payment", {
    p_organisation_id: c.owner.orgId,
    p_line_id: line,
    p_client_id: null as unknown as string,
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

  it("lists cash to check, and a transfer after 7 days or once the statement for its day is in", async () => {
    const finance = await createTestUser("hand-look");
    await insertMembership(admin, {
      organisation_id: c.owner.orgId,
      user_id: finance.id,
      role: "finance",
    });
    const part = [{ invoice: c.coastline, kobo: 1_000_000n }];
    const cash = await mustEnter(c, finance, "cash", part);
    const fresh = await mustEnter(c, finance, "transfer", part, { paidOn: today });
    const old = await mustEnter(c, finance, "cheque", part, { paidOn: addDays(today, -7) });
    const recent = await mustEnter(c, finance, "transfer", part, { paidOn: addDays(today, -6) });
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

describe("any order of everything", () => {
  it.each([1, 2, 3])(
    "counts no money twice (seed %i)",
    async (seedNumber) => {
      const c = await company(`hand-rand-${seedNumber}`);
      const rand = randomFrom(seedNumber);
      const pick = <T>(list: readonly T[]): T | undefined => list[Math.floor(rand() * list.length)];
      const invoices = [c.coastline, c.marina, c.greenfield];
      const totals = new Map<string, bigint>();
      for (const i of invoices) totals.set(i, await owes(c.owner.orgId, i));
      const STEP = 1_000_000n;

      type Entry = {
        id: string;
        allocs: Alloc[];
        kobo: bigint;
        line: string | null;
        reversed: boolean;
      };
      type Line = {
        id: string;
        kobo: bigint;
        importId: string;
        names: string | null;
        state: "new" | "payment" | "link";
        allocs: Alloc[];
      };
      const entries: Entry[] = [];
      const lines: Line[] = [];
      const clientOf = (allocs: readonly Alloc[]) => allocs[0]!.invoice;
      const apartPairs = new Set<string>();
      const left = (i: string) => {
        const paid = [
          ...entries.filter((e) => !e.reversed).flatMap((e) => e.allocs),
          ...lines.filter((l) => l.state === "payment").flatMap((l) => l.allocs),
        ].filter((a) => a.invoice === i);
        return totals.get(i)! - paid.reduce((s, a) => s + a.kobo, 0n);
      };
      const open = () => entries.filter((e) => !e.reversed && !e.line);
      // Each invoice here is its client's only one, so an invoice stands for its client.
      const inTheWay = (l: Line, invoice: string) =>
        open().filter(
          (e) =>
            (clientOf(e.allocs) === invoice || e.kobo === l.kobo) &&
            !apartPairs.has(`${e.id}:${l.id}`),
        );

      let counts = 0;
      for (let step = 0; step < 120; step += 1) {
        const what = rand();
        const waiting = lines.filter((l) => l.state === "new");
        if (what < 0.25) {
          const i = pick(invoices)!;
          const kobo = STEP * BigInt(1 + Math.floor(rand() * 5));
          const sameWaiting = waiting.filter((l) => l.kobo === kobo).map((l) => l.id);
          const say = rand() < 0.5;
          const r = await enter(
            c,
            c.owner,
            pick(["transfer", "cheque", "cash"] as const)!,
            [{ invoice: i, kobo }],
            {
              different: say ? sameWaiting : [],
            },
          );
          const expected =
            !say && sameWaiting.length > 0 ? "MLHE2" : kobo > left(i) ? "MLMA7" : undefined;
          expect(r.code).toBe(expected);
          if (!r.code) {
            const e: Entry = {
              id: r.id,
              allocs: [{ invoice: i, kobo }],
              kobo,
              line: null,
              reversed: false,
            };
            entries.push(e);
            for (const l of sameWaiting) apartPairs.add(`${e.id}:${l}`);
            counts += 1;
          }
        } else if (what < 0.45) {
          // A line for an entry's money, for exactly what an invoice still owes, or for neither.
          const e = pick(open());
          const i = pick(invoices)!;
          const r = rand();
          const kobo =
            r < 0.5 && e
              ? e.kobo
              : r < 0.62 && left(i) > 0n
                ? left(i)
                : STEP * BigInt(1 + Math.floor(rand() * 5));
          const named = r < 0.5 && e ? clientOf(e.allocs) : i;
          const number = `INV-0${412 + invoices.indexOf(named)}`;
          const made = await bank(c, [{ narration: `STEP ${step} ${number}`, kobo }]);
          const { rows } = await db.query<{ status: string }>(
            "select status from public.bank_statement_lines where id = $1",
            [made.lines[0]],
          );
          const l: Line = {
            id: made.lines[0]!,
            kobo,
            importId: made.importId,
            names: named,
            state: "new",
            allocs: [],
          };
          expect(rows[0]!.status).toBe("new");
          lines.push(l);
          const stopped = inTheWay(l, named).length > 0;
          const n = await auto(c, made.importId);
          if (stopped) expect(n).toBe(0);
          if (n === 1) {
            expect(kobo).toBe(left(named));
            l.state = "payment";
            l.allocs = [{ invoice: named, kobo }];
          }
        } else if (what < 0.6) {
          const l = pick(waiting);
          const i = pick(invoices)!;
          if (!l) continue;
          const code = await confirm(c, l.id, [{ invoice: i, kobo: l.kobo }]);
          expect(code).toBe(
            inTheWay(l, i).length > 0 ? "MLHE1" : l.kobo > left(i) ? "MLMA7" : undefined,
          );
          if (!code) {
            l.state = "payment";
            l.allocs = [{ invoice: i, kobo: l.kobo }];
          }
        } else if (what < 0.75) {
          const l = pick(waiting);
          const e = l && (open().find((x) => x.kobo === l.kobo) ?? pick(open()));
          if (!l || !e) continue;
          const code = await link(c, l.id, [e.id]);
          expect(code).toBe(e.kobo === l.kobo ? undefined : "MLHE6");
          if (!code) {
            l.state = "link";
            e.line = l.id;
            apartPairs.delete(`${e.id}:${l.id}`);
          }
        } else if (what < 0.82) {
          const l = pick(lines.filter((x) => x.state === "link"));
          if (!l) continue;
          expect(await unlink(c, l.id)).toBeUndefined();
          l.state = "new";
          for (const e of entries) if (e.line === l.id) e.line = null;
        } else if (what < 0.88) {
          const e = pick(entries);
          if (!e) continue;
          const code = await reverse(c, e.id);
          expect(code).toBe(e.reversed || e.line ? "MLHE5" : undefined);
          if (!code) e.reversed = true;
        } else if (what < 0.94) {
          const l = pick(waiting);
          const e = pick(open());
          if (!l || !e) continue;
          expect(await apart(c, l.id, [e.id])).toBeUndefined();
          apartPairs.add(`${e.id}:${l.id}`);
        } else {
          const l = pick(waiting);
          const e = pick(open());
          if (!l || !e) continue;
          const i = clientOf(e.allocs);
          const others = inTheWay(l, i).filter((x) => x.id !== e.id).length > 0;
          const code = await replace(c, l.id, [e.id], [{ invoice: i, kobo: l.kobo }]);
          // The write is checked before the balance: another open entry stops it first.
          expect(code).toBe(others ? "MLHE1" : l.kobo > left(i) + e.kobo ? "MLMA7" : undefined);
          if (!code) {
            e.reversed = true;
            l.state = "payment";
            l.allocs = [{ invoice: i, kobo: l.kobo }];
          }
        }

        for (const i of invoices)
          expect(await owes(c.owner.orgId, i), `step ${step}`).toBe(left(i));
        const { rows } = await db.query<{
          seen: string;
          matched: string;
          twice: string;
          unseen: string;
        }>(
          `select
           (select coalesce(sum(p.amount_kobo), 0) from public.payment_facts p
            where p.organisation_id = $1 and p.seen)::text as seen,
           (select coalesce(sum(p.amount_kobo), 0) from public.payment_facts p
            where p.organisation_id = $1 and not p.seen and not p.reversed)::text as unseen,
           (select coalesce(sum(l.amount_kobo), 0) from public.bank_statement_lines l
            where l.organisation_id = $1 and l.status = 'matched')::text as matched,
           (select count(*) from (
              select p.statement_line_id from public.payments p
              where p.organisation_id = $1 and p.statement_line_id is not null
              intersect
              select e.statement_line_id from public.hand_payment_events e
              where e.organisation_id = $1 and e.kind = 'linked'
                and not exists (select 1 from public.hand_payment_events u where u.undoes = e.id)
            ) x)::text as twice`,
          [c.owner.orgId],
        );
        expect(rows[0]!.seen, `step ${step}`).toBe(rows[0]!.matched);
        expect(rows[0]!.twice).toBe("0");
        expect(BigInt(rows[0]!.unseen)).toBe(open().reduce((s, e) => s + e.kobo, 0n));
        expect(BigInt(rows[0]!.matched)).toBe(
          lines.filter((l) => l.state !== "new").reduce((s, l) => s + l.kobo, 0n),
        );
      }
      expect(counts).toBeGreaterThan(2);
    },
    300_000,
  );
});
