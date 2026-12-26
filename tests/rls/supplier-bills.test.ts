/**
 * Slice 6.3a against the real database: who keeps supplier bills; the tax the database takes, held
 * to the figures the screen shows; the VAT claim mark; bills are history; the one payee list and
 * its second approver work while only buying is on, and contractor payments stay off.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { BILL_CATEGORIES, BILL_WHT_BPS, billRateBps } from "@/lib/suppliers/bills";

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
const staff = {} as Record<"ops" | "finance" | "hr" | "admin", TestUser>;
const ids = {} as Record<"company" | "foreign" | "noTin" | "file", string>;
const enc = `\\x01${"ab".repeat(38)}` as unknown as string;

const supplier = async (who: Client, name: string, over: Record<string, unknown> = {}) => {
  const id = randomUUID();
  const { error } = await who.rpc("add_supplier", {
    p_organisation_id: owner.orgId,
    p_new_id: id,
    p_name: name,
    p_kind: "company",
    p_resident: true,
    p_tin: "12345678-0001",
    ...over,
  });
  return { id, error };
};

const bill = async (who: Client, supplierId: string, over: Record<string, unknown> = {}) => {
  const id = randomUUID();
  const { error } = await who.rpc("add_supplier_bill", {
    p_organisation_id: owner.orgId,
    p_new_id: id,
    p_supplier_id: supplierId,
    p_invoice_number: `INV-${id.slice(0, 8)}`,
    p_invoice_date: "2026-12-01",
    p_due_date: "2026-12-31",
    p_amount_kobo: 100_000_05,
    p_vat_kobo: 7_500_00,
    p_category: "professional",
    ...over,
  });
  return { id, error };
};

const read = async (who: Client, id: string) => {
  const { data, error } = await who.from("supplier_bills").select("*").eq("id", id);
  expect(error).toBeNull();
  return data![0];
};

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("sb-owner", "Buying Ltd");
  other = await createTenantUser("sb-other", "Other Buying Ltd");
  for (const [key, role] of [
    ["ops", "ops_manager"],
    ["hr", "hr"],
    ["admin", "admin"],
  ] as const) {
    staff[key] = await createTestUser(`sb-${key}`);
    await insertMembership(admin, { organisation_id: owner.orgId, user_id: staff[key].id, role });
  }
  staff.finance = await createTestUser("sb-finance");
  await insertMembershipAsOwner(owner.orgId, staff.finance.id, "finance");
}, 120_000);

afterAll(async () => {
  await db?.end();
});

describe("supplier bills", () => {
  it("are refused until buying is on", async () => {
    const { error } = await supplier(owner.client, "Too Early Ltd");
    expect(error?.code).toBe("MLBY2");
    const on = await owner.client.rpc("set_buying", {
      p_organisation_id: owner.orgId,
      p_enabled: true,
    });
    expect(on.error).toBeNull();
  });

  it("let an operations manager add suppliers and bills, and nobody outside the four roles", async () => {
    const added = await supplier(staff.ops.client, "Acme Supplies Ltd");
    expect(added.error).toBeNull();
    ids.company = added.id;
    for (const who of [staff.hr, staff.admin]) {
      expect((await supplier(who.client, "No Ltd")).error?.code).toBe("42501");
      expect((await bill(who.client, ids.company)).error?.code).toBe("42501");
    }
    expect((await bill(other.client, ids.company)).error?.code).toBe("42501");
    const mine = await bill(staff.ops.client, ids.company);
    expect(mine.error).toBeNull();
    for (const who of [owner, staff.finance, staff.ops]) {
      expect(await read(who.client, mine.id)).toBeTruthy();
    }
    for (const who of [staff.hr, staff.admin, other]) {
      expect(await read(who.client, mine.id)).toBeUndefined();
    }
    const lira = await db.query(
      "select has_function_privilege('anon', 'public.supplier_list(uuid)', 'execute') as anon",
    );
    expect(lira.rows[0].anon).toBe(false);
  });

  it("never show an operations manager an account number", async () => {
    const changeId = randomUUID();
    const requested = await staff.finance.client.rpc("request_contractor_bank_change", {
      p_organisation_id: owner.orgId,
      p_new_id: changeId,
      p_contractor_id: ids.company,
      p_bank_code: "044",
      p_bank_name: "Access Bank",
      p_account_name: "Acme Supplies Ltd",
      p_number_enc: enc,
      p_number_last4: "6789",
      p_reason: "",
    });
    // Contractor payments are off: the payee's account still works while buying is on.
    expect(requested.error).toBeNull();
    const self = await staff.finance.client.rpc("decide_contractor_bank_change", {
      p_organisation_id: owner.orgId,
      p_change_id: changeId,
      p_decision: "approve",
      p_note: "",
    });
    expect(self.error).not.toBeNull();
    const approved = await owner.client.rpc("decide_contractor_bank_change", {
      p_organisation_id: owner.orgId,
      p_change_id: changeId,
      p_decision: "approve",
      p_note: "",
    });
    expect(approved.error).toBeNull();
    const seen = await staff.ops.client.from("contractor_bank_changes").select("*");
    expect(seen.data).toEqual([]);
    const list = await staff.ops.client.rpc("supplier_list", { p_organisation_id: owner.orgId });
    expect(list.data).toEqual([expect.objectContaining({ account_state: "on_hold" })]);
    expect(JSON.stringify(list.data)).not.toContain("6789");
    const payment = await owner.client.rpc("add_contractor_payment", {
      p_organisation_id: owner.orgId,
      p_new_id: randomUUID(),
      p_contractor_id: ids.company,
      p_description: "Audit work",
      p_service: "professional",
      p_pay_on: "2026-12-01",
      p_gross_kobo: 1000,
      p_vat_kobo: 0,
    });
    expect(payment.error?.code).toBe("MLPY1");
  });

  it("let HR keep payees only while contractor payments are on", async () => {
    const save = () =>
      staff.hr.client.rpc("save_contractor", {
        p_organisation_id: owner.orgId,
        p_contractor_id: null as unknown as string,
        p_name: "HR Payee Ltd",
        p_kind: "company",
        p_resident: true,
        p_residence_state: null as unknown as string,
        p_tin: null as unknown as string,
        p_archived: false,
      });
    const change = () =>
      staff.hr.client.rpc("request_contractor_bank_change", {
        p_organisation_id: owner.orgId,
        p_new_id: randomUUID(),
        p_contractor_id: ids.company,
        p_bank_code: "044",
        p_bank_name: "Access Bank",
        p_account_name: "Acme Supplies Ltd",
        p_number_enc: enc,
        p_number_last4: "1111",
        p_reason: "New account",
      });
    expect((await save()).error?.code).toBe("42501");
    expect((await change()).error?.code).toBe("42501");
    await db.query("update public.organisations set contractors_enabled = true where id = $1", [
      owner.orgId,
    ]);
    expect((await save()).error).toBeNull();
    await db.query("update public.organisations set contractors_enabled = false where id = $1", [
      owner.orgId,
    ]);
  });

  it("show HR only contractors while contractor payments are off", async () => {
    const readPayee = async (who: Client, id: string) => {
      const { data, error } = await who.from("contractors").select("id").eq("id", id);
      expect(error).toBeNull();
      const changes = await who
        .from("contractor_bank_changes")
        .select("id")
        .eq("contractor_id", id);
      expect(changes.error).toBeNull();
      return [data!.length, changes.data!.length];
    };
    const made = await supplier(owner.client, "Scope Test Ltd");
    expect(made.error).toBeNull();
    const asked = await owner.client.rpc("request_contractor_bank_change", {
      p_organisation_id: owner.orgId,
      p_new_id: randomUUID(),
      p_contractor_id: made.id,
      p_bank_code: "044",
      p_bank_name: "Access Bank",
      p_account_name: "Scope Test Ltd",
      p_number_enc: enc,
      p_number_last4: "2222",
      p_reason: "First account",
    });
    expect(asked.error).toBeNull();
    expect(await readPayee(staff.hr.client, made.id)).toEqual([0, 0]);
    expect(await readPayee(staff.finance.client, made.id)).toEqual([1, 1]);
    await db.query("update public.organisations set contractors_enabled = true where id = $1", [
      owner.orgId,
    ]);
    expect(await readPayee(staff.hr.client, made.id)).toEqual([1, 1]);
    const payment = await owner.client.rpc("add_contractor_payment", {
      p_organisation_id: owner.orgId,
      p_new_id: randomUUID(),
      p_contractor_id: made.id,
      p_description: "One visit",
      p_service: "other",
      p_pay_on: "2026-12-01",
      p_gross_kobo: 1000,
      p_vat_kobo: 0,
    });
    expect(payment.error).toBeNull();
    await db.query("update public.organisations set contractors_enabled = false where id = $1", [
      owner.orgId,
    ]);
    // Paid as a contractor once: HR still reads them.
    expect(await readPayee(staff.hr.client, made.id)).toEqual([1, 1]);
  });

  it("keep a non-resident's VAT apart, for the company to pay to the tax authority", async () => {
    const abroad = (await supplier(owner.client, "Faraway Ltd", { p_resident: false })).id;
    const made = await bill(owner.client, abroad, { p_amount_kobo: 100_000, p_vat_kobo: 7_500 });
    const row = await read(owner.client, made.id);
    expect([row!.wht_kobo, row!.net_kobo, row!.vat_to_remit_kobo]).toEqual([10_000, 90_000, 7_500]);
    const home = await bill(owner.client, ids.company, {
      p_amount_kobo: 100_000,
      p_vat_kobo: 7_500,
    });
    const local = await read(owner.client, home.id);
    expect([local!.net_kobo, local!.vat_to_remit_kobo]).toEqual([102_500, 0]);
  });

  it("take the accountant's tax, the same figures the screen shows", async () => {
    ids.foreign = (await supplier(owner.client, "Overseas Ltd", { p_resident: false })).id;
    ids.noTin = (await supplier(owner.client, "No Number Ltd", { p_tin: undefined })).id;
    const cases = [
      [ids.company, true, true],
      [ids.foreign, false, true],
      [ids.noTin, true, false],
    ] as const;
    for (const [id, resident, hasTin] of cases) {
      for (const category of BILL_CATEGORIES.filter((c) => BILL_WHT_BPS[c])) {
        const made = await bill(owner.client, id, {
          p_category: category,
          p_amount_kobo: 100_000,
          p_vat_kobo: 0,
        });
        expect(made.error).toBeNull();
        const row = await read(owner.client, made.id);
        const rate = billRateBps(category, resident, hasTin)!;
        expect([category, row!.wht_rate_bps, row!.wht_kobo]).toEqual([
          category,
          rate,
          (100_000 * rate) / 10_000,
        ]);
        expect(row!.net_kobo).toBe(row!.total_kobo! - row!.wht_kobo);
      }
    }
    // Half up to the kobo: 5% of 10,000,005 kobo is 500,000.25.
    const odd = await bill(owner.client, ids.company, { p_amount_kobo: 1_000_010, p_vat_kobo: 0 });
    expect((await read(owner.client, odd.id))!.wht_kobo).toBe(50_001);
    const set = await bill(owner.client, ids.company, { p_wht_kobo: 1 });
    expect(set.error?.code).toBe("MLBI3");
  });

  it("let the preparer type the tax only where there is no rate, with a reason for none", async () => {
    const listed = { p_category: "not_listed" };
    expect((await bill(owner.client, ids.company, listed)).error?.code).toBe("MLBI3");
    const typed = await bill(owner.client, ids.company, { ...listed, p_wht_kobo: 500 });
    expect((await read(owner.client, typed.id))!.tax_basis).toBe("typed");
    const none = await bill(owner.client, ids.company, {
      ...listed,
      p_tax_reason: "A refundable deposit",
    });
    expect((await read(owner.client, none.id))!.wht_kobo).toBe(0);
  });

  it("mark VAT claimable only for a registered company, from 2026, with the invoice", async () => {
    const before = await bill(owner.client, ids.company);
    expect((await read(owner.client, before.id))!.vat_claimable).toBe(false);
    expect((await bill(owner.client, ids.company, { p_vat_claimable: true })).error?.code).toBe(
      "MLBI7",
    );
    await db.query("update public.organisations set vat_registered = true where id = $1", [
      owner.orgId,
    ]);
    const started = await staff.ops.client.rpc("start_supplier_bill_file", {
      p_organisation_id: owner.orgId,
      p_file_ext: "pdf",
    });
    const fileId = (started.data as { id: string }).id;
    // Not yet read by the server, so it can't be attached.
    expect((await bill(staff.ops.client, ids.company, { p_file_id: fileId })).error?.code).toBe(
      "MLBI5",
    );
    const sealed = await admin.rpc("seal_supplier_bill_file", {
      p_actor: staff.ops.id,
      p_file_id: fileId,
      p_file_name: "invoice.pdf",
      p_size_bytes: 10,
      p_sha256: "a".repeat(64),
    });
    expect(sealed.error).toBeNull();
    const attached = await bill(staff.ops.client, ids.company, { p_file_id: fileId });
    expect((await read(owner.client, attached.id))!.vat_claimable).toBe(true);
    const old = await bill(owner.client, ids.company, {
      p_invoice_date: "2025-12-31",
      p_vat_claimable: true,
    });
    expect(old.error?.code).toBe("MLBI7");
    const changed = await staff.finance.client.rpc("set_supplier_bill_vat", {
      p_organisation_id: owner.orgId,
      p_bill_id: attached.id,
      p_claimable: false,
    });
    expect(changed.error).toBeNull();
    const row = await read(owner.client, attached.id);
    expect(row!.vat_claimable).toBe(false);
    expect(row!.touched_by).toEqual([staff.ops.id, staff.finance.id]);
  });

  it("are cancelled with a reason, never edited or deleted", async () => {
    const made = await bill(owner.client, ids.company);
    const cancel = () =>
      owner.client.rpc("cancel_supplier_bill", {
        p_organisation_id: owner.orgId,
        p_bill_id: made.id,
        p_reason: "Entered twice",
      });
    await expect(
      db.query("update public.supplier_bills set amount_kobo = 1 where id = $1", [made.id]),
    ).rejects.toMatchObject({ code: "MLBI4" });
    await expect(
      db.query("delete from public.supplier_bills where id = $1", [made.id]),
    ).rejects.toMatchObject({ code: "MLBI4" });
    expect((await cancel()).error).toBeNull();
    expect((await cancel()).error?.code).toBe("MLBI4");
  });

  it("may point to an approved purchase request, and must when the company says so", async () => {
    const chosen = await owner.client.rpc("set_purchase_first_approver", {
      p_organisation_id: owner.orgId,
      p_user_id: owner.id,
    });
    expect(chosen.error).toBeNull();
    const sent = await staff.ops.client.rpc("save_purchase_request", {
      p_organisation_id: owner.orgId,
      p_title: "New generator",
      p_reason: "The old one failed",
      p_amount_kobo: 500_000_00,
      p_needed_by: new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10),
    });
    expect(sent.error).toBeNull();
    const list = await owner.client.rpc("purchase_list", {
      p_organisation_id: owner.orgId,
      p_filter: "all",
      p_limit: 1,
      p_offset: 0,
      p_request_id: null as unknown as string,
    });
    const requestId = (list.data as { id: string }[])[0]!.id;
    const link = { p_purchase_request_id: requestId };
    expect((await bill(owner.client, ids.company, link)).error?.code).toBe("MLBI1");
    const decided = await owner.client.rpc("decide_purchase_request", {
      p_organisation_id: owner.orgId,
      p_request_id: requestId,
      p_version: 1,
      p_approve: true,
    });
    expect(decided.error).toBeNull();
    // With one owner who is also the first approver, one approval is enough.
    const approved = await staff.ops.client.rpc("bill_purchase_requests", {
      p_organisation_id: owner.orgId,
    });
    expect(approved.data).toEqual([expect.objectContaining({ id: requestId })]);
    const linked = await bill(owner.client, ids.company, link);
    expect((await read(owner.client, linked.id))!.purchase_request_id).toBe(requestId);
    const need = (who: Client, on: boolean) =>
      who.rpc("set_bills_need_request", { p_organisation_id: owner.orgId, p_on: on });
    expect((await need(staff.finance.client, true)).error?.code).toBe("42501");
    expect((await need(staff.admin.client, true)).error).toBeNull();
    expect((await bill(owner.client, ids.company)).error?.code).toBe("MLBI1");
    expect((await bill(owner.client, ids.company, link)).error).toBeNull();
    expect((await need(owner.client, false)).error).toBeNull();
  });

  it("keep amounts and suppliers out of an admin's change log", async () => {
    const { data, error } = await staff.admin.client
      .from("audit_log")
      .select("entity")
      .eq("organisation_id", owner.orgId)
      .in("entity", ["supplier_bills", "supplier_bill_files"]);
    expect(error).toBeNull();
    expect(data).toEqual([]);
    const owners = await owner.client
      .from("audit_log")
      .select("entity")
      .eq("organisation_id", owner.orgId)
      .eq("entity", "supplier_bills")
      .limit(1);
    expect(owners.data).toHaveLength(1);
  });
});
