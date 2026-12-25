/**
 * Slice 3.10 against the real database: contractor payments are off until switched on; withholding
 * tax to the kobo from the accountant's rates (25 Dec 2026); a second person approves every account
 * and payment; a bank file takes only approved payments and accounts past their hold; never Lira.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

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
const staff = {} as Record<"hr" | "finance" | "admin", TestUser>;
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

    const batch = randomUUID();
    const path = `${owner.orgId}/contractors/${batch}.csv`;
    const stored = await admin.storage
      .from("payroll-files")
      .upload(path, new TextEncoder().encode("x,y\n"), { contentType: "text/csv" });
    expect(stored.error).toBeNull();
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

    const download = await owner.client.rpc("contractor_batch_download", {
      p_organisation_id: owner.orgId,
      p_batch_id: batch,
    });
    expect(download.data).toBe(path);
    const voidIt = (notUploaded: boolean) =>
      staff.finance.client.rpc("void_contractor_batch", {
        p_organisation_id: owner.orgId,
        p_batch_id: batch,
        p_reason: "Wrong date",
        p_not_uploaded: notUploaded,
      });
    expect((await voidIt(false)).error?.code).toBe("MLPYA");

    const paid = await staff.finance.client.rpc("mark_contractor_batch_paid", {
      p_organisation_id: owner.orgId,
      p_batch_id: batch,
      p_paid_on: new Date().toISOString().slice(0, 10),
    });
    expect(paid.error).toBeNull();
    expect((await taxOf(mine.id)).status).toBe("paid");
    expect((await voidIt(true)).error?.code).toBe("MLPY4");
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
