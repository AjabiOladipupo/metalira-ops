/**
 * Slice 6.3b against the real database: a second person approves a bill; someone who prepared none
 * of them makes the bank file; parts split the tax and VAT to the kobo; a paid part is one cost,
 * undone when the bank didn't pay. The company has Pay staff and billing off throughout.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { lagosToday } from "@/lib/dates";
import { loadPaidMonth, taxToSend } from "@/server/revenue/bill-payments";

import {
  adminClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  insertMembershipAsOwner,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
const staff = {} as Record<"ops" | "finance" | "unconfirmed" | "hr" | "admin", TestUser>;
const home = { id: "", account: "" };
const abroad = { id: "", account: "" };
const enc = `\\x01${"ab".repeat(38)}` as unknown as string;

async function supplier(name: string, resident: boolean) {
  const id = randomUUID();
  const added = await owner.client.rpc("add_supplier", {
    p_organisation_id: owner.orgId,
    p_new_id: id,
    p_name: name,
    p_kind: "company",
    p_resident: resident,
    p_tin: "12345678-0001",
  });
  expect(added.error).toBeNull();
  const account = randomUUID();
  const asked = await staff.finance.client.rpc("request_contractor_bank_change", {
    p_organisation_id: owner.orgId,
    p_new_id: account,
    p_contractor_id: id,
    p_bank_code: "044",
    p_bank_name: "Access Bank",
    p_account_name: name,
    p_number_enc: enc,
    p_number_last4: "6789",
    p_reason: "",
  });
  expect(asked.error).toBeNull();
  const approved = await owner.client.rpc("decide_contractor_bank_change", {
    p_organisation_id: owner.orgId,
    p_change_id: account,
    p_decision: "approve",
    p_note: "",
  });
  expect(approved.error).toBeNull();
  return { id, account };
}

const waitOver = (account: string) =>
  db.query(
    "update public.contractor_bank_changes set applies_after = now() - interval '1 minute' where id = $1",
    [account],
  );

async function bill(who: Client, supplierId: string) {
  const id = randomUUID();
  const { error } = await who.rpc("add_supplier_bill", {
    p_organisation_id: owner.orgId,
    p_new_id: id,
    p_supplier_id: supplierId,
    p_invoice_number: `INV-${id.slice(0, 8)}`,
    p_invoice_date: "2026-12-01",
    p_due_date: "2026-12-31",
    p_amount_kobo: 10_000_005,
    p_vat_kobo: 750_000,
    p_category: "professional",
  });
  expect(error).toBeNull();
  return id;
}

const read = async (id: string) =>
  (await owner.client.from("supplier_bills").select("*").eq("id", id).single()).data!;

const decide = (who: Client, id: string, decision = "approve", note = "") =>
  who.rpc("decide_supplier_bill", {
    p_organisation_id: owner.orgId,
    p_bill_id: id,
    p_decision: decision,
    p_note: note,
  });

/** Stores a file and asks the database for a batch of these parts. */
async function make(who: Client, parts: [string, number, string][]) {
  const batch = randomUUID();
  const stored = await admin.storage
    .from("payroll-files")
    .upload(`${owner.orgId}/suppliers/${batch}.csv`, new TextEncoder().encode("x,y\n"), {
      contentType: "text/csv",
    });
  expect(stored.error).toBeNull();
  const { error } = await who.rpc("make_supplier_batch", {
    p_organisation_id: owner.orgId,
    p_batch_id: batch,
    p_bank_format: "generic-csv",
    p_file_sha256: "a".repeat(64),
    p_file_bytes: 4,
    p_items: parts.map(([bill_id, net, bank_change_id]) => ({
      bill_id,
      net_kobo: String(net),
      bank_change_id,
    })),
  });
  return { batch, error };
}

const download = (who: Client, batch: string) =>
  who.rpc("supplier_batch_download", { p_organisation_id: owner.orgId, p_batch_id: batch });
const markPaid = (who: Client, batch: string) =>
  who.rpc("mark_supplier_batch_paid", {
    p_organisation_id: owner.orgId,
    p_batch_id: batch,
    p_paid_on: lagosToday(),
  });

const payments = async (billId: string) =>
  (
    await owner.client
      .from("supplier_bill_payments")
      .select("*")
      .eq("bill_id", billId)
      .order("net_kobo")
  ).data!;

const costs = async () =>
  (
    await db.query(
      "select amount_kobo::int as kobo, description from public.cost_entries where organisation_id = $1",
      [owner.orgId],
    )
  ).rows as { kobo: number; description: string }[];

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("sp-owner", "Paying Ltd");
  other = await createTenantUser("sp-other", "Other Paying Ltd");
  for (const [key, role] of [
    ["ops", "ops_manager"],
    ["hr", "hr"],
    ["admin", "admin"],
  ] as const) {
    staff[key] = await createTestUser(`sp-${key}`);
    await insertMembership(admin, { organisation_id: owner.orgId, user_id: staff[key].id, role });
  }
  staff.finance = await createTestUser("sp-finance");
  await insertMembershipAsOwner(owner.orgId, staff.finance.id, "finance");
  // Finance no owner has confirmed (as a super admin's grant is).
  staff.unconfirmed = await createTestUser("sp-unconfirmed");
  await insertMembershipAsOwner(owner.orgId, staff.unconfirmed.id, "finance");
  await db.query(
    `update public.memberships set payroll_approver_confirmed_at = null,
       payroll_approver_confirmed_by = null where organisation_id = $1 and user_id = $2`,
    [owner.orgId, staff.unconfirmed.id],
  );
  const on = await owner.client.rpc("set_buying", {
    p_organisation_id: owner.orgId,
    p_enabled: true,
  });
  expect(on.error).toBeNull();
  await db.query(
    "update public.organisations set payroll_enabled = false, billing_enabled = false where id = $1",
    [owner.orgId],
  );
  Object.assign(home, await supplier("Home Supplies Ltd", true));
  Object.assign(abroad, await supplier("Overseas Ltd", false));
}, 120_000);

afterAll(async () => {
  await db?.end();
});

describe("paying supplier bills", () => {
  let first = "";

  it("needs a second person who is an owner or confirmed Finance", async () => {
    first = await bill(staff.ops.client, home.id);
    // The account is still in its 72 hours.
    expect((await decide(owner.client, first)).error?.code).toBe("MLBIA");
    await waitOver(home.account);
    await waitOver(abroad.account);
    for (const who of [staff.ops, staff.hr, staff.admin, other]) {
      expect((await decide(who.client, first)).error?.code).toBe("42501");
    }
    expect((await decide(staff.unconfirmed.client, first)).error?.code).toBe("MLCR6");
    const mine = await bill(staff.finance.client, home.id);
    expect((await decide(staff.finance.client, mine)).error?.code).toBe("MLBI9");
    expect((await decide(owner.client, mine, "reject")).error?.code).toBe("MLBI2");
    expect((await decide(owner.client, mine, "reject", "Not ours")).error).toBeNull();
    expect((await decide(owner.client, mine)).error?.code).toBe("MLBI4");
    expect((await decide(staff.finance.client, first)).error).toBeNull();
    expect((await read(first)).status).toBe("approved");
  });

  it("stops a bill when the supplier or the rate no longer matches it", async () => {
    const id = await bill(owner.client, home.id);
    await db.query("update public.contractors set tin = '99999999-0001' where id = $1", [home.id]);
    expect((await decide(staff.finance.client, id)).error?.code).toBe("MLBIA");
    await db.query("update public.contractors set tin = '12345678-0001' where id = $1", [home.id]);
    await db.query("begin");
    await db.query(
      `insert into private.supplier_wht_rates (category, resident, effective_from, rate_bps)
       values ('professional', true, current_date - 1, 700)`,
    );
    const problem = await db.query(
      "select private.bill_payment_problem(b) as problem from public.supplier_bills b where id = $1",
      [id],
    );
    await db.query("rollback");
    expect(problem.rows[0].problem).toBe("rate");
    expect((await decide(staff.finance.client, id, "reject", "Test only")).error).toBeNull();
  });

  it("splits tax and VAT over parts to the kobo, and each paid part is one cost", async () => {
    // Amount 10,000,005, VAT 750,000, tax 500,000: 10,250,005 to the supplier.
    expect((await read(first)).net_kobo).toBe(10_250_005);
    const early = await make(staff.ops.client, [[first, 100, home.account]]);
    expect(early.error?.code).toBe("42501");
    for (const part of [0, 99, 10_250_006, 10_249_950]) {
      expect((await make(owner.client, [[first, part, home.account]])).error?.code).toBe("MLBIB");
    }
    const one = await make(staff.finance.client, [[first, 3_333_333, home.account]]);
    expect(one.error).toBeNull();
    // In one open file at a time, and buying can't be switched off under it.
    expect((await make(owner.client, [[first, 100, home.account]])).error?.code).toBe("MLBIB");
    const off = await owner.client.rpc("set_buying", {
      p_organisation_id: owner.orgId,
      p_enabled: false,
    });
    expect(off.error?.code).toBe("MLBIB");
    expect((await markPaid(owner.client, one.batch)).error?.code).toBe("MLPYB");
    expect((await download(staff.unconfirmed.client, one.batch)).error?.code).toBe("MLCR6");
    expect((await download(owner.client, one.batch)).data).toBe(
      `${owner.orgId}/suppliers/${one.batch}.csv`,
    );
    expect((await markPaid(owner.client, one.batch)).error).toBeNull();
    expect((await read(first)).status).toBe("approved");

    const two = await make(owner.client, [[first, 10_250_005 - 3_333_333, home.account]]);
    expect(two.error).toBeNull();
    await download(owner.client, two.batch);
    expect((await markPaid(owner.client, two.batch)).error).toBeNull();
    expect((await read(first)).status).toBe("paid");
    const rows = await payments(first);
    const sum = (key: "net_kobo" | "wht_kobo" | "vat_kobo" | "cost_kobo") =>
      rows.reduce((total, r) => total + r[key], 0);
    expect([sum("net_kobo"), sum("wht_kobo"), sum("vat_kobo")]).toEqual([
      10_250_005, 500_000, 750_000,
    ]);
    // VAT can't be claimed (not registered), so it is part of the cost.
    expect(sum("cost_kobo")).toBe(10_750_005);
    expect((await costs()).reduce((t, c) => t + c.kobo, 0)).toBe(10_750_005);
    expect((await costs()).every((c) => c.description === "Supplier bill paid")).toBe(true);
  });

  it("undoes a payment's cost only from the bill, when the bank didn't pay", async () => {
    const [part] = await payments(first);
    const reverse = await owner.client.rpc("reverse_cost_entry", {
      p_organisation_id: owner.orgId,
      p_entry_id: part!.cost_entry_id!,
      p_reason: "Wrong",
    });
    expect(reverse.error?.code).toBe("MLBI8");
    const bounce = (who: Client) =>
      who.rpc("record_supplier_bounce", {
        p_organisation_id: owner.orgId,
        p_payment_id: part!.id,
        p_reason: "Account closed",
      });
    expect((await bounce(staff.ops.client)).error?.code).toBe("42501");
    expect((await bounce(owner.client)).error).toBeNull();
    expect((await bounce(owner.client)).error?.code).toBe("MLBIB");
    // Back to waiting. The owner said it wasn't paid, so can neither approve it nor make its file.
    const back = await read(first);
    expect([back.status, back.decided_by]).toEqual(["waiting", null]);
    expect(back.touched_by).toContain(owner.id);
    expect((await costs()).reduce((t, c) => t + c.kobo, 0)).toBe(10_750_005 - part!.cost_kobo);
    expect((await decide(owner.client, first)).error?.code).toBe("MLBI9");
    expect((await decide(staff.finance.client, first)).error).toBeNull();
    expect((await make(owner.client, [[first, part!.net_kobo, home.account]])).error?.code).toBe(
      "MLBI9",
    );
    // Part paid and no longer matching the supplier: never enter the whole invoice again.
    await db.query("update public.contractors set tin = '99999999-0001' where id = $1", [home.id]);
    const stuck = await make(staff.finance.client, [[first, part!.net_kobo, home.account]]);
    await db.query("update public.contractors set tin = '12345678-0001' where id = $1", [home.id]);
    expect(stuck.error?.code).toBe("MLBIA");
    expect(stuck.error?.message).toContain("Stop this bill and record only the unpaid part");
    expect(stuck.error?.message).not.toContain("enter it again");
    // Paid again: the shares still come to the bill's.
    const again = await make(staff.finance.client, [[first, part!.net_kobo, home.account]]);
    expect(again.error).toBeNull();
    await download(owner.client, again.batch);
    expect((await markPaid(owner.client, again.batch)).error).toBeNull();
    expect((await read(first)).status).toBe("paid");
    const live = (await payments(first)).filter((p) => p.id !== part!.id);
    expect(live.reduce((t, p) => t + p.wht_kobo, 0)).toBe(500_000);
    expect(live.reduce((t, p) => t + p.vat_kobo, 0)).toBe(750_000);
  });

  it("stops each person who says a part wasn't paid, on a bill already waiting", async () => {
    const id = await bill(staff.ops.client, home.id);
    expect((await decide(owner.client, id)).error).toBeNull();
    const net = (await read(id)).net_kobo!;
    for (const amount of [1_000_000, net - 1_000_000]) {
      const made = await make(owner.client, [[id, amount, home.account]]);
      expect(made.error).toBeNull();
      await download(owner.client, made.batch);
      expect((await markPaid(owner.client, made.batch)).error).toBeNull();
    }
    const parts = await payments(id);
    for (const [who, part] of [
      [owner, parts[0]!],
      [staff.finance, parts[1]!],
    ] as const) {
      const back = await who.client.rpc("record_supplier_bounce", {
        p_organisation_id: owner.orgId,
        p_payment_id: part.id,
        p_reason: "Account closed",
      });
      expect(back.error).toBeNull();
    }
    const after = await read(id);
    expect(after.status).toBe("waiting");
    expect(after.touched_by).toEqual(expect.arrayContaining([owner.id, staff.finance.id]));
    expect((await decide(owner.client, id)).error?.code).toBe("MLBI9");
    expect((await decide(staff.finance.client, id)).error?.code).toBe("MLBI9");
  });

  it("keeps a non-resident's VAT out of the file and lists it to send", async () => {
    const id = await bill(staff.ops.client, abroad.id);
    expect((await decide(owner.client, id)).error).toBeNull();
    // Net: 10,000,005 less 10% tax. No VAT in it.
    const net = (await read(id)).net_kobo!;
    expect(net).toBe(9_000_004);
    const made = await make(owner.client, [[id, net, abroad.account]]);
    expect(made.error).toBeNull();
    const voided = await owner.client.rpc("void_supplier_batch", {
      p_organisation_id: owner.orgId,
      p_batch_id: made.batch,
      p_reason: "Wrong day",
      p_not_uploaded: false,
    });
    expect(voided.error).toBeNull();
    const second = await make(owner.client, [[id, net, abroad.account]]);
    await download(owner.client, second.batch);
    expect((await markPaid(owner.client, second.batch)).error).toBeNull();
    const month = lagosToday().slice(0, 7);
    const lines = taxToSend(await loadPaidMonth(owner.client, owner.orgId, month)).filter(
      (l) => l.row.bill_id === id,
    );
    expect(lines.map((l) => [l.tax, l.authority, l.kobo])).toEqual([
      ["Withholding tax", "Nigeria Revenue Service", 1_000_001n],
      ["VAT (self-account)", "Nigeria Revenue Service", 750_000n],
    ]);
  });

  it("stops an approved bill, and shows payments to nobody outside", async () => {
    const id = await bill(staff.ops.client, home.id);
    expect((await decide(owner.client, id)).error).toBeNull();
    const cancel = (who: Client) =>
      who.rpc("cancel_supplier_bill", {
        p_organisation_id: owner.orgId,
        p_bill_id: id,
        p_reason: "Goods returned",
      });
    expect((await cancel(staff.ops.client)).error?.code).toBe("42501");
    expect((await cancel(staff.finance.client)).error).toBeNull();
    for (const table of ["supplier_bill_payments", "supplier_bill_batches"] as const) {
      for (const who of [staff.admin, staff.hr, other]) {
        const { data } = await who.client
          .from(table)
          .select("id")
          .eq("organisation_id", owner.orgId);
        expect(data).toEqual([]);
      }
      const log = await staff.admin.client
        .from("audit_log")
        .select("id")
        .eq("organisation_id", owner.orgId)
        .eq("entity", table);
      expect(log.data).toEqual([]);
    }
  });
});
