/**
 * Slice 3.10 against the real database: contractor payments are off until switched on; withholding
 * tax to the kobo from the accountant's rates (25 Dec 2026); a second person approves every account
 * and payment; a bank file takes only approved payments and accounts past their hold; never Lira.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { lagosToday } from "@/lib/dates";
import { loadWhtMonth } from "@/server/payroll/contractors";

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
const staff = {} as Record<"hr" | "finance" | "admin" | "unconfirmed", TestUser>;
const ids = {} as Record<"person" | "business" | "account", string>;
const enc = `\\x01${"ab".repeat(38)}` as unknown as string;

const contractor = (who: Client, over: Record<string, unknown> = {}) =>
  who.rpc("save_contractor", {
    p_organisation_id: owner.orgId,
    p_contractor_id: null as unknown as string,
    p_name: "Ada Obi",
    p_kind: "individual",
    p_resident: true,
    p_residence_state: "Lagos",
    p_tin: "",
    p_archived: false,
    ...over,
  });

async function pay(who: Client, contractorId: string, gross: number, service = "professional") {
  const id = randomUUID();
  const result = await who.rpc("add_contractor_payment", {
    p_organisation_id: owner.orgId,
    p_new_id: id,
    p_contractor_id: contractorId,
    p_description: "Audit work",
    p_service: service,
    p_pay_on: "2026-12-01",
    p_gross_kobo: gross,
    p_vat_kobo: 0,
  });
  return { ...result, id };
}

const decide = (who: Client, id: string, decision = "approve") =>
  who.rpc("decide_contractor_payment", {
    p_organisation_id: owner.orgId,
    p_payment_id: id,
    p_decision: decision,
    p_note: "",
  });

const account = (who: Client, contractorId: string) => {
  const id = randomUUID();
  return who
    .rpc("request_contractor_bank_change", {
      p_organisation_id: owner.orgId,
      p_new_id: id,
      p_contractor_id: contractorId,
      p_bank_code: "044",
      p_bank_name: "Access Bank",
      p_account_name: "Ada Obi",
      p_number_enc: enc,
      p_number_last4: "6789",
      p_reason: "",
    })
    .then((r) => ({ ...r, id }));
};

const decideAccount = (who: Client, id: string, decision = "approve") =>
  who.rpc("decide_contractor_bank_change", {
    p_organisation_id: owner.orgId,
    p_change_id: id,
    p_decision: decision,
    p_note: "",
  });

const taxOf = async (id: string) => {
  const { data, error } = await owner.client
    .from("contractor_payments")
    .select("wht_rate_bps, wht_kobo, net_kobo, authority, status")
    .eq("id", id)
    .single();
  expect(error).toBeNull();
  return data!;
};

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("cp-owner", "Contractor Ltd");
  other = await createTenantUser("cp-other", "Other Contractor Ltd");
  for (const role of ["hr", "admin"] as const) {
    staff[role] = await createTestUser(`cp-${role}`);
    await insertMembership(admin, { organisation_id: owner.orgId, user_id: staff[role].id, role });
  }
  staff.finance = await createTestUser("cp-finance");
  await insertMembershipAsOwner(owner.orgId, staff.finance.id, "finance");
  // Finance no owner has confirmed (as a super admin's grant is), so it can't release payroll.
  staff.unconfirmed = await createTestUser("cp-unconfirmed");
  await insertMembershipAsOwner(owner.orgId, staff.unconfirmed.id, "finance");
  await db.query(
    `update public.memberships set payroll_approver_confirmed_at = null,
       payroll_approver_confirmed_by = null where organisation_id = $1 and user_id = $2`,
    [owner.orgId, staff.unconfirmed.id],
  );
}, 120_000);

afterAll(async () => {
  await db?.end();
});

describe("contractor payments", () => {
  it("are off until an owner or Finance switches them on", async () => {
    expect((await contractor(staff.hr.client)).error?.code).toBe("MLPY1");
    for (const who of [staff.hr, staff.admin, other]) {
      const on = await who.client.rpc("set_contractors_enabled", {
        p_organisation_id: owner.orgId,
        p_enabled: true,
      });
      expect(on.error?.code).toBe("42501");
    }
    const on = await owner.client.rpc("set_contractors_enabled", {
      p_organisation_id: owner.orgId,
      p_enabled: true,
    });
    expect(on.error).toBeNull();
  });

  it("takes withholding tax at the accountant's rates, doubled without a TIN", async () => {
    expect((await contractor(staff.admin.client)).error?.code).toBe("42501");
    const noState = await contractor(staff.hr.client, { p_residence_state: "" });
    expect(noState.error?.code).toBe("MLPY2");
    const person = await contractor(staff.hr.client);
    expect(person.error).toBeNull();
    ids.person = person.data!;
    const business = await contractor(owner.client, {
      p_name: "Build Co",
      p_kind: "company",
      p_resident: false,
      p_residence_state: "",
      p_tin: "1234567-0001",
    });
    ids.business = business.data!;

    const a = await pay(staff.hr.client, ids.person, 100_000_000);
    expect(await taxOf(a.id)).toMatchObject({
      wht_rate_bps: 1000,
      wht_kobo: 10_000_000,
      net_kobo: 90_000_000,
      authority: "Lagos State Internal Revenue Service",
    });
    // Half up to the kobo: 4% of 12,345 kobo is 493.8.
    const b = await pay(staff.hr.client, ids.person, 12_345, "other");
    expect(await taxOf(b.id)).toMatchObject({ wht_rate_bps: 400, wht_kobo: 494, net_kobo: 11_851 });
    const c = await pay(staff.hr.client, ids.business, 100_000_000);
    expect(await taxOf(c.id)).toMatchObject({
      wht_rate_bps: 1000,
      authority: "Nigeria Revenue Service",
    });
    const d = await pay(staff.hr.client, ids.business, 100_000_000, "other");
    expect(await taxOf(d.id)).toMatchObject({ wht_rate_bps: 500, wht_kobo: 5_000_000 });
  });

  it("gives goods their own rate: 2% for a resident, none for a non-resident", async () => {
    const goods = async (id: string) =>
      taxOf((await pay(staff.hr.client, id, 100_000, "goods")).id);
    // ids.person has no TIN (doubled); ids.business is a non-resident (0 stays 0).
    expect(await goods(ids.person)).toMatchObject({ wht_rate_bps: 400, wht_kobo: 4_000 });
    expect(await goods(ids.business)).toMatchObject({
      wht_rate_bps: 0,
      wht_kobo: 0,
      net_kobo: 100_000,
    });
    const rows = await db.query(
      `select k, r, t.rate_bps from (values ('individual'), ('company')) a (k),
        (values (true), (false)) b (r),
        lateral private.contractor_tax(k, r, null, 'goods', '2024-07-01', 100) t`,
    );
    expect(rows.rows.map((x) => x.rate_bps).sort()).toEqual([0, 0, 400, 400]);
    const tin = await db.query(
      "select rate_bps from private.contractor_tax('company', true, '12345678', 'goods', '2026-12-01', 100)",
    );
    expect(tin.rows[0]).toMatchObject({ rate_bps: 200 });
  });

  it("needs a second person for the account, then waits 72 hours", async () => {
    const change = await account(owner.client, ids.person);
    expect(change.error).toBeNull();
    ids.account = change.id;
    expect((await account(staff.hr.client, ids.person)).error?.code).toBe("MLPY3");
    expect((await decideAccount(owner.client, change.id)).error?.code).toBe("MLPY5");
    expect((await decideAccount(staff.hr.client, change.id)).error?.code).toBe("42501");
    expect((await decideAccount(staff.finance.client, change.id)).error).toBeNull();
  });

  it("needs a second person for a payment, and pays only approved ones by file", async () => {
    const mine = await pay(owner.client, ids.person, 200_000);
    expect((await decide(owner.client, mine.id)).error?.code).toBe("MLPY5");
    expect((await decide(staff.hr.client, mine.id)).error?.code).toBe("42501");
    expect((await decide(staff.finance.client, mine.id)).error).toBeNull();

    const plan = (who: Client, sealed = false) =>
      who.rpc("contractor_file_plan", {
        p_organisation_id: owner.orgId,
        p_payment_ids: [mine.id],
        p_with_ciphertext: sealed,
      });
    expect((await plan(staff.finance.client)).data?.[0]?.bank_change_id).toBeNull();
    await db.query(
      "update public.contractor_bank_changes set applies_after = now() - interval '1 minute' where id = $1",
      [ids.account],
    );
    expect((await plan(staff.hr.client)).error?.code).toBe("42501");
    expect((await plan(staff.finance.client, true)).error?.code).toBe("42501");
    expect((await plan(admin, true)).data?.[0]?.account_number_enc).toBeTruthy();

    let batch: string = randomUUID();
    let path = `${owner.orgId}/contractors/${batch}.csv`;
    const upload = async (at: string) => {
      const stored = await admin.storage
        .from("payroll-files")
        .upload(at, new TextEncoder().encode("x,y\n"), { contentType: "text/csv" });
      expect(stored.error).toBeNull();
    };
    await upload(path);
    const make = (net: string) =>
      staff.finance.client.rpc("make_contractor_batch", {
        p_organisation_id: owner.orgId,
        p_batch_id: batch,
        p_bank_format: "generic-csv",
        p_file_sha256: "a".repeat(64),
        p_file_bytes: 4,
        p_items: [{ payment_id: mine.id, net_kobo: net, bank_change_id: ids.account }],
      });
    expect((await make("1")).error?.code).toBe("MLPY8");
    expect((await make("180000")).error).toBeNull();
    expect((await decide(owner.client, mine.id, "cancel")).error?.code).toBe("MLPY4");

    const download = (who: Client, id: string, reason?: string) =>
      who.rpc("contractor_batch_download", {
        p_organisation_id: owner.orgId,
        p_batch_id: id,
        ...(reason ? { p_reason: reason } : {}),
      });
    const markPaid = (who: Client, id: string) =>
      who.rpc("mark_contractor_batch_paid", {
        p_organisation_id: owner.orgId,
        p_batch_id: id,
        p_paid_on: lagosToday(),
      });
    const voidIt = (notUploaded: boolean, id = batch) =>
      staff.finance.client.rpc("void_contractor_batch", {
        p_organisation_id: owner.orgId,
        p_batch_id: id,
        p_reason: "Wrong date",
        p_not_uploaded: notUploaded,
      });
    // A second file can't take the same payment.
    expect((await make("180000")).error?.code).toBe("MLPY8");
    expect(
      (
        await owner.client.rpc("set_contractors_enabled", {
          p_organisation_id: owner.orgId,
          p_enabled: false,
        })
      ).error?.code,
    ).toBe("MLPYD");
    expect((await markPaid(staff.finance.client, batch)).error?.code).toBe("MLPYB");
    expect((await download(staff.unconfirmed.client, batch)).error?.code).toBe("MLCR6");
    expect((await markPaid(staff.unconfirmed.client, batch)).error?.code).toBe("MLCR6");
    expect((await download(owner.client, batch)).data).toBe(path);

    // Voided, then filed again.
    expect((await voidIt(false)).error?.code).toBe("MLPYA");
    expect((await voidIt(true)).error).toBeNull();
    expect((await download(owner.client, batch)).error?.code).toBe("MLPY4");
    batch = randomUUID();
    path = `${owner.orgId}/contractors/${batch}.csv`;
    await upload(path);
    expect((await make("180000")).error).toBeNull();
    expect((await download(staff.finance.client, batch)).error).toBeNull();
    expect((await markPaid(staff.finance.client, batch)).error).toBeNull();
    expect((await download(owner.client, batch)).error?.code).toBe("MLPYC");
    expect((await download(owner.client, batch, "For the auditor")).data).toBe(path);
    expect((await taxOf(mine.id)).status).toBe("paid");
    expect((await voidIt(true)).error?.code).toBe("MLPY4");

    const bounce = (who: Client) =>
      who.rpc("record_contractor_bounce", {
        p_organisation_id: owner.orgId,
        p_payment_id: mine.id,
        p_reason: "Account closed",
      });
    expect((await bounce(staff.hr.client)).error?.code).toBe("42501");
    expect((await bounce(staff.unconfirmed.client)).error?.code).toBe("MLCR6");
    const listed = async () =>
      (await loadWhtMonth(owner.client, owner.orgId, lagosToday().slice(0, 7))).map((r) => r.id);
    expect(await listed()).toContain(mine.id);
    expect((await bounce(staff.finance.client)).error).toBeNull();
    expect(await listed()).not.toContain(mine.id);
    expect((await bounce(owner.client)).error?.code).toBe("MLPY4");
    // It can be entered again.
    expect((await pay(staff.hr.client, ids.person, 200_000)).error).toBeNull();
  });

  it("pays a payment with no tax: approval, bank file, paid, and nothing on the tax list", async () => {
    const changeId = randomUUID();
    const asked = await staff.hr.client.rpc("request_contractor_bank_change", {
      p_organisation_id: owner.orgId,
      p_new_id: changeId,
      p_contractor_id: ids.business,
      p_bank_code: "044",
      p_bank_name: "Access Bank",
      p_account_name: "Build Co",
      p_number_enc: enc,
      p_number_last4: "6789",
      p_reason: "",
    });
    expect(asked.error).toBeNull();
    const ok = await staff.finance.client.rpc("decide_contractor_bank_change", {
      p_organisation_id: owner.orgId,
      p_change_id: changeId,
      p_decision: "approve",
      p_note: "",
    });
    expect(ok.error).toBeNull();
    await db.query(
      "update public.contractor_bank_changes set applies_after = now() - interval '1 minute' where id = $1",
      [changeId],
    );
    const zero = await pay(staff.hr.client, ids.business, 300_000, "goods");
    expect((await decide(staff.finance.client, zero.id)).error).toBeNull();
    const batch = randomUUID();
    await admin.storage
      .from("payroll-files")
      .upload(`${owner.orgId}/contractors/${batch}.csv`, new TextEncoder().encode("x,y\n"), {
        contentType: "text/csv",
      });
    const made = await staff.finance.client.rpc("make_contractor_batch", {
      p_organisation_id: owner.orgId,
      p_batch_id: batch,
      p_bank_format: "generic-csv",
      p_file_sha256: "b".repeat(64),
      p_file_bytes: 4,
      p_items: [{ payment_id: zero.id, net_kobo: "300000", bank_change_id: changeId }],
    });
    expect(made.error).toBeNull();
    const args = { p_organisation_id: owner.orgId, p_batch_id: batch };
    expect((await staff.finance.client.rpc("contractor_batch_download", args)).error).toBeNull();
    const paid = await staff.finance.client.rpc("mark_contractor_batch_paid", {
      ...args,
      p_paid_on: lagosToday(),
    });
    expect(paid.error).toBeNull();
    expect((await taxOf(zero.id)).status).toBe("paid");
    const listed = await loadWhtMonth(owner.client, owner.orgId, lagosToday().slice(0, 7));
    expect(listed.map((r) => r.id)).not.toContain(zero.id);
  });

  it("refuses numbers in text, unknown States, a wrong bank code and a date with no rate", async () => {
    expect((await contractor(staff.hr.client, { p_residence_state: "Narnia" })).error?.code).toBe(
      "MLPY2",
    );
    // A TIN needs at least 8 digits.
    expect((await contractor(staff.hr.client, { p_tin: "ABCD1234" })).error?.code).toBe("23514");
    const id = randomUUID();
    const numbered = await staff.hr.client.rpc("add_contractor_payment", {
      p_organisation_id: owner.orgId,
      p_new_id: id,
      p_contractor_id: ids.person,
      p_description: "Pay into 0123456789",
      p_service: "other",
      p_pay_on: "2026-12-01",
      p_gross_kobo: 1000,
      p_vat_kobo: 0,
    });
    expect(numbered.error?.code).toBe("22023");
    const other = await contractor(staff.hr.client, { p_name: "Bola Ade" });
    const wrong = await staff.hr.client.rpc("request_contractor_bank_change", {
      p_organisation_id: owner.orgId,
      p_new_id: randomUUID(),
      p_contractor_id: other.data!,
      p_bank_code: "058",
      p_bank_name: "Access Bank",
      p_account_name: "Bola Ade",
      p_number_enc: enc,
      p_number_last4: "6789",
      p_reason: "",
    });
    expect(wrong.error?.code).toBe("MLBKC");
    await expect(
      db.query(
        "select * from private.contractor_tax('company', true, null, 'other', '2024-06-30', 100)",
      ),
    ).rejects.toMatchObject({ code: "MLPY6" });
    // The accountant's follow-up: the rates apply from 1 July 2024, 2% doubled without a TIN.
    const first = await db.query(
      "select rate_bps from private.contractor_tax('company', true, null, 'other', '2024-07-01', 100)",
    );
    expect(first.rows[0]).toMatchObject({ rate_bps: 400 });
    // The same boundary on the path a person uses.
    const add = (on: string) =>
      staff.hr.client.rpc("add_contractor_payment", {
        p_organisation_id: owner.orgId,
        p_new_id: randomUUID(),
        p_contractor_id: ids.person,
        p_description: "Old invoice",
        p_service: "other",
        p_pay_on: on,
        p_gross_kobo: 100_000,
        p_vat_kobo: 0,
      });
    expect((await add("2024-06-30")).error).not.toBeNull();
    expect((await add("2024-07-01")).error).toBeNull();
  });

  it("asks for the account again when the name changes, and leaves archived ones out", async () => {
    const approved = await pay(owner.client, ids.person, 300_000);
    expect((await decide(staff.finance.client, approved.id)).error).toBeNull();
    const rename = (over: Record<string, unknown>) =>
      contractor(owner.client, { p_contractor_id: ids.person, ...over });
    expect((await rename({ p_name: "Someone Else" })).error?.code).toBe("MLPYE");
    expect((await rename({ p_archived: true })).error).toBeNull();
    const plan = await staff.finance.client.rpc("contractor_file_plan", {
      p_organisation_id: owner.orgId,
      p_payment_ids: [approved.id],
      p_with_ciphertext: false,
    });
    expect(plan.data).toHaveLength(0);
    expect((await decide(owner.client, approved.id, "cancel")).error).toBeNull();
    await db.query(
      "update public.contractor_payments set status = 'cancelled' where contractor_id = $1 and status = 'waiting'",
      [ids.person],
    );
    expect((await rename({ p_name: "Someone Else" })).error).toBeNull();
    const account = await owner.client
      .from("contractor_bank_changes")
      .select("status")
      .eq("id", ids.account)
      .single();
    expect(account.data?.status).toBe("cancelled");
  });

  it("sweeps a contractor file no batch uses", async () => {
    const path = `${owner.orgId}/contractors/${randomUUID()}.csv`;
    await admin.storage
      .from("payroll-files")
      .upload(path, new TextEncoder().encode("x\n"), { contentType: "text/csv" });
    await db.query(
      "update storage.objects set created_at = now() - interval '1 hour' where name = $1",
      [path],
    );
    const due = await admin.rpc("payroll_files_due", { p_organisation_id: owner.orgId });
    expect(due.data?.map((r) => r.path)).toContain(path);
  });

  it("is read by payroll roles only, never logs the account number, and Lira can't", async () => {
    for (const who of [owner, staff.hr, staff.finance]) {
      expect(
        (await who.client.from("contractor_payments").select("id")).data?.length,
      ).toBeGreaterThan(0);
    }
    for (const who of [staff.admin, other]) {
      expect((await who.client.from("contractor_payments").select("id")).data).toHaveLength(0);
    }
    const log = await db.query(
      `select count(*)::int as n from public.audit_log
       where organisation_id = $1 and entity = 'contractor_bank_changes'
         and (before::text || after::text) like '%account_number%'`,
      [owner.orgId],
    );
    expect(log.rows[0].n).toBe(0);
    await db.query("begin");
    await db.query("select set_config('metalira.audit_channel', 'lira', true)");
    await expect(db.query("select private.contractors_refuse_lira()")).rejects.toMatchObject({
      code: "MLPY0",
    });
    await db.query("rollback");
  });
});
