/**
 * Slice 6.0: VAT rates, numbering, billing settings and a contract's VAT treatment.
 * - The database's VAT template equals src/lib/billing/vat.ts VAT_RATE_V1 (7.5% from 1 Jan 2026).
 * - Owner and finance add dated VAT versions through the function (from tomorrow, with a reason);
 *   admin reads but can't; ops managers, hr and line managers see nothing of the settings tables.
 * - Versions never overlap and a version in force never changes, for the secret key and the
 *   database owner too.
 * - billing_sequences has no write grant for anyone; numbers come only from
 *   private.next_billing_number, consecutive from invoice_number_start, given back by a rollback;
 *   the start can't change once a number is given.
 * - The accountant's confirmation is the owner's, once; reminders are owner or finance.
 * - A contract's VAT treatment is set by owner, admin or finance, with a reference for exempt and
 *   zero-rated, and audited.
 * - Turning VAT registration off clears its date.
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addDays, lagosToday } from "@/lib/dates";
import { VAT_RATE_V1 } from "@/lib/billing/vat";
import type { Json } from "@/types/db";

import {
  adminClient,
  createTenantUser,
  createTestUser,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

const PERMISSION_DENIED = "42501";
const today = lagosToday();
const tomorrow = addDays(today, 1);

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
let finance: TestUser;
let adminUser: TestUser;
let ops: TestUser;
let hr: TestUser;
let lineManager: TestUser;
let contractId: string;

async function join(
  user: TestUser,
  role: "finance" | "admin" | "ops_manager" | "hr" | "line_manager",
) {
  const { error } = await admin
    .from("memberships")
    .insert({ organisation_id: owner.orgId, user_id: user.id, role });
  expect(error).toBeNull();
}

async function vatRows(orgId = owner.orgId) {
  const { data, error } = await admin
    .from("vat_rates")
    .select("id, rate_bps, effective_from, effective_to, source_label")
    .eq("organisation_id", orgId)
    .order("effective_from");
  if (error) throw new Error(error.message);
  return data;
}

async function lastAudit(entityId: string, action: string) {
  const { data } = await admin
    .from("audit_log")
    .select("action, actor_id, before, after, reason")
    .eq("entity_id", entityId)
    .eq("action", action)
    .order("at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return data;
}

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("bill-owner", "Billing Engine Org");
  other = await createTenantUser("bill-other", "Other Billing Org");
  finance = await createTestUser("bill-finance");
  adminUser = await createTestUser("bill-admin");
  ops = await createTestUser("bill-ops");
  hr = await createTestUser("bill-hr");
  lineManager = await createTestUser("bill-lm");
  await join(finance, "finance");
  await join(adminUser, "admin");
  await join(ops, "ops_manager");
  await join(hr, "hr");
  await join(lineManager, "line_manager");

  const { data: client, error } = await owner.client.rpc("create_client", {
    p_organisation_id: owner.orgId,
    p_name: "Embassy of Freedonia",
    p_site_name: "Chancery",
  });
  expect(error).toBeNull();
  const { data: site } = await admin.from("sites").select("id").eq("client_id", client!).single();
  const created = await owner.client.rpc("create_contract", {
    p_organisation_id: owner.orgId,
    p_contract: {
      client_id: client!,
      name: "Chancery guarding",
      type: "manned_post",
      start_date: today,
    } as Json,
    p_site_ids: [site!.id],
  });
  expect(created.error).toBeNull();
  contractId = created.data!;
});

afterAll(async () => {
  await db?.end();
});

describe("the VAT template", () => {
  it("equals src/lib/billing/vat.ts VAT_RATE_V1", async () => {
    const { rows } = await db.query(
      "select rate_bps, effective_from::text as effective_from, source_label from private.vat_rate_template()",
    );
    expect(rows).toEqual([
      {
        rate_bps: VAT_RATE_V1.rateBps,
        effective_from: VAT_RATE_V1.effectiveFrom,
        source_label: VAT_RATE_V1.sourceLabel,
      },
    ]);
  });

  it("is what vat_rate_on gives before anything is saved, and ensure_vat_rate saves it once", async () => {
    const before = await finance.client.rpc("vat_rate_on", {
      p_organisation_id: owner.orgId,
      p_on: today,
    });
    expect(before.error).toBeNull();
    expect(before.data).toEqual([
      { id: null, rate_bps: 750, effective_from: "2026-01-01", effective_to: null },
    ]);
    const a = await owner.client.rpc("ensure_vat_rate", { p_organisation_id: owner.orgId });
    const b = await finance.client.rpc("ensure_vat_rate", { p_organisation_id: owner.orgId });
    expect(a.error).toBeNull();
    expect(b.data).toBe(a.data);
    expect(await vatRows()).toEqual([
      {
        id: a.data,
        rate_bps: 750,
        effective_from: "2026-01-01",
        effective_to: null,
        source_label: "RULES_NIGERIA.md",
      },
    ]);
  });
});

describe("who reads and writes", () => {
  it("lets admin read the VAT rate, and hides the settings tables from ops, hr and line managers", async () => {
    for (const table of ["vat_rates"] as const) {
      const { data } = await adminUser.client
        .from(table)
        .select("id")
        .eq("organisation_id", owner.orgId);
      expect(data?.length).toBeGreaterThan(0);
    }
    for (const user of [ops, hr, lineManager]) {
      for (const table of ["vat_rates", "billing_sequences", "billing_settings"] as const) {
        const { data, error } = await user.client
          .from(table)
          .select("id")
          .eq("organisation_id", owner.orgId);
        expect(error).toBeNull();
        expect(data).toEqual([]);
      }
    }
    const lm = await lineManager.client.rpc("vat_rate_on", {
      p_organisation_id: owner.orgId,
      p_on: today,
    });
    expect(lm.error?.code).toBe(PERMISSION_DENIED);
    const outsider = await other.client.rpc("vat_rate_on", {
      p_organisation_id: owner.orgId,
      p_on: today,
    });
    expect(outsider.error?.code).toBe(PERMISSION_DENIED);
  });

  it("refuses a VAT version from admin, ops, hr and another company", async () => {
    for (const user of [adminUser, ops, hr, other]) {
      const { error } = await user.client.rpc("add_vat_rate_version", {
        p_organisation_id: owner.orgId,
        p_rate_bps: 1000,
        p_effective_from: tomorrow,
        p_reason: "Test",
      });
      expect(error?.code).toBe(PERMISSION_DENIED);
    }
  });

  it("previews then adds a version from tomorrow as finance, closing the one in force today", async () => {
    const dry = await finance.client.rpc("add_vat_rate_version", {
      p_organisation_id: owner.orgId,
      p_rate_bps: 1000,
      p_effective_from: tomorrow,
      p_reason: "Accountant's advice",
      p_dry_run: true,
    });
    expect(dry.error).toBeNull();
    expect(dry.data).toMatchObject({
      rate_bps: 1000,
      dry_run: true,
      unchanged: false,
      before: { rate_bps: 750 },
    });
    expect((await vatRows()).length).toBe(1);

    const today0 = await finance.client.rpc("add_vat_rate_version", {
      p_organisation_id: owner.orgId,
      p_rate_bps: 1000,
      p_effective_from: today,
      p_reason: "Too soon",
    });
    expect(today0.error?.code).toBe("MLIN1");

    const saved = await finance.client.rpc("add_vat_rate_version", {
      p_organisation_id: owner.orgId,
      p_rate_bps: 1000,
      p_effective_from: tomorrow,
      p_reason: "Accountant's advice",
    });
    expect(saved.error).toBeNull();
    const rows = await vatRows();
    expect(rows.map((r) => [r.rate_bps, r.effective_from, r.effective_to])).toEqual([
      [750, "2026-01-01", today],
      [1000, tomorrow, null],
    ]);
    expect(
      await lastAudit((saved.data as { id: string }).id, "billing.vat_rate_version_added"),
    ).toMatchObject({
      actor_id: finance.id,
      reason: "Accountant's advice",
    });
    const on = await ops.client.rpc("vat_rate_on", {
      p_organisation_id: owner.orgId,
      p_on: tomorrow,
    });
    expect(on.data?.[0]?.rate_bps).toBe(1000);
  });
});

describe("versions are kept", () => {
  it("refuses changing a version in force, an overlap and a past start, for the secret key and the database owner", async () => {
    const [inForce] = await vatRows();
    const upd = await admin.from("vat_rates").update({ rate_bps: 800 }).eq("id", inForce!.id);
    expect(upd.error?.code).toBe("MLIN2");
    const del = await admin.from("vat_rates").delete().eq("id", inForce!.id);
    expect(del.error?.code).toBe("MLIN2");
    await expect(
      db.query("update public.vat_rates set effective_to = null where id = $1", [inForce!.id]),
    ).rejects.toMatchObject({ code: "MLIN2" });
    await expect(db.query("truncate public.vat_rates")).rejects.toMatchObject({ code: "MLIN2" });
    const overlap = await admin.from("vat_rates").insert({
      organisation_id: owner.orgId,
      rate_bps: 900,
      effective_from: addDays(today, 30),
      reason: "Overlap",
    });
    // A later start is fine for the guard, but it overlaps the open version.
    expect(overlap.error?.code).toBe("23P01");
    const past = await admin.from("vat_rates").insert({
      organisation_id: owner.orgId,
      rate_bps: 900,
      effective_from: today,
      reason: "Past",
    });
    expect(past.error?.code).toBe("MLIN1");
    const signedIn = await owner.client.from("vat_rates").insert({
      organisation_id: owner.orgId,
      rate_bps: 900,
      effective_from: addDays(today, 60),
      reason: "Direct",
    });
    expect(signedIn.error?.code).toBe(PERMISSION_DENIED);
  });
});

describe("numbering", () => {
  it("has no write grant for signed-in users or the secret key", async () => {
    const ins = await owner.client
      .from("billing_sequences")
      .insert({ organisation_id: owner.orgId, kind: "invoice", next_value: 1 });
    expect(ins.error?.code).toBe(PERMISSION_DENIED);
    const key = await admin
      .from("billing_sequences")
      .insert({ organisation_id: owner.orgId, kind: "invoice", next_value: 1 });
    expect(key.error?.code).toBe(PERMISSION_DENIED);
    await expect(
      db.query(
        "insert into public.billing_sequences (organisation_id, kind, next_value) values ($1, 'invoice', 1)",
        [owner.orgId],
      ),
    ).rejects.toMatchObject({ code: "MLIN3" });
    for (const user of [owner, finance]) {
      const { error } = await user.client.rpc(
        "next_billing_number" as never,
        {
          p_organisation_id: owner.orgId,
          p_kind: "invoice",
        } as never,
      );
      expect(error).not.toBeNull();
    }
  });

  it("gives consecutive numbers from the start, gives a rolled-back number back, then freezes the start", async () => {
    const start = await owner.client
      .from("organisations")
      .update({ invoice_number_start: 412 })
      .eq("id", owner.orgId)
      .select("id");
    expect(start.error).toBeNull();

    await db.query("begin");
    const lost = await db.query("select private.next_billing_number($1, 'invoice') as n", [
      owner.orgId,
    ]);
    expect(lost.rows[0].n).toBe("INV-0412");
    await db.query("rollback");

    const n1 = await db.query("select private.next_billing_number($1, 'invoice') as n", [
      owner.orgId,
    ]);
    const n2 = await db.query("select private.next_billing_number($1, 'invoice') as n", [
      owner.orgId,
    ]);
    const c1 = await db.query("select private.next_billing_number($1, 'credit_note') as n", [
      owner.orgId,
    ]);
    const r1 = await db.query("select private.next_billing_number($1, 'receipt') as n", [
      owner.orgId,
    ]);
    expect([n1.rows[0].n, n2.rows[0].n, c1.rows[0].n, r1.rows[0].n]).toEqual([
      "INV-0412",
      "INV-0413",
      "CN-0001",
      "RCT-0001",
    ]);

    const { data } = await finance.client
      .from("billing_sequences")
      .select("kind, next_value")
      .eq("organisation_id", owner.orgId)
      .order("kind");
    expect(data).toEqual([
      { kind: "credit_note", next_value: 2 },
      { kind: "invoice", next_value: 414 },
      { kind: "receipt", next_value: 2 },
    ]);

    const change = await owner.client
      .from("organisations")
      .update({ invoice_number_start: 1 })
      .eq("id", owner.orgId)
      .select("id");
    expect(change.error?.code).toBe("MLIN3");
    await expect(
      db.query("update public.billing_sequences set next_value = 999 where organisation_id = $1", [
        owner.orgId,
      ]),
    ).rejects.toMatchObject({ code: "MLIN3" });
    await expect(
      db.query("delete from public.billing_sequences where organisation_id = $1", [owner.orgId]),
    ).rejects.toMatchObject({ code: "MLIN3" });
    const same = await owner.client
      .from("organisations")
      .update({ invoice_number_start: 412, payment_terms_days: 14 })
      .eq("id", owner.orgId)
      .select("id");
    expect(same.error).toBeNull();
    const fmt = await db.query("select private.format_billing_number('invoice', 10000) as n");
    expect(fmt.rows[0].n).toBe("INV-10000");
  });
});

describe("billing settings", () => {
  it("lets only an owner record the accountant's confirmation, once", async () => {
    for (const user of [finance, adminUser, ops]) {
      const { error } = await user.client.rpc("confirm_billing_accountant", {
        p_organisation_id: owner.orgId,
        p_note: "Confirmed",
      });
      expect(error?.code).toBe(PERMISSION_DENIED);
    }
    const ok = await owner.client.rpc("confirm_billing_accountant", {
      p_organisation_id: owner.orgId,
      p_note: "Confirmed by our accountant on 1 Dec 2026",
    });
    expect(ok.error).toBeNull();
    const again = await owner.client.rpc("confirm_billing_accountant", {
      p_organisation_id: owner.orgId,
      p_note: "Again",
    });
    expect(again.error?.code).toBe("MLIN5");
    const { data } = await adminUser.client
      .from("billing_settings")
      .select("id, accountant_note, accountant_confirmed_by, reminders_enabled")
      .eq("organisation_id", owner.orgId)
      .single();
    expect(data).toMatchObject({
      accountant_note: "Confirmed by our accountant on 1 Dec 2026",
      accountant_confirmed_by: owner.id,
      reminders_enabled: true,
    });
    const tamper = await admin
      .from("billing_settings")
      .update({ accountant_note: "Changed" })
      .eq("id", data!.id);
    expect(tamper.error?.code).toBe("MLIN5");
  });

  it("lets owner and finance turn reminders off with a reason, not admin", async () => {
    const refused = await adminUser.client.rpc("set_billing_reminders", {
      p_organisation_id: owner.orgId,
      p_enabled: false,
      p_reason: "Phone first",
    });
    expect(refused.error?.code).toBe(PERMISSION_DENIED);
    const ok = await finance.client.rpc("set_billing_reminders", {
      p_organisation_id: owner.orgId,
      p_enabled: false,
      p_reason: "Phone first",
    });
    expect(ok.error).toBeNull();
    const { data } = await admin
      .from("billing_settings")
      .select("id, reminders_enabled")
      .eq("organisation_id", owner.orgId)
      .single();
    expect(data?.reminders_enabled).toBe(false);
    expect(await lastAudit(data!.id, "billing.reminders_set")).toMatchObject({
      actor_id: finance.id,
      after: { reminders_enabled: false },
    });
  });
});

describe("a contract's VAT treatment", () => {
  it("is set by finance with a reference for exempt, audited; ops and other companies are refused", async () => {
    const ref = await ops.client.rpc("set_contract_vat_treatment", {
      p_organisation_id: owner.orgId,
      p_contract_id: contractId,
      p_treatment: "exempt",
      p_reference: "MFA/DIP/0042",
      p_reason: "Diplomatic mission",
    });
    expect(ref.error?.code).toBe(PERMISSION_DENIED);
    const outsider = await other.client.rpc("set_contract_vat_treatment", {
      p_organisation_id: owner.orgId,
      p_contract_id: contractId,
      p_treatment: "exempt",
      p_reference: "MFA/DIP/0042",
      p_reason: "Diplomatic mission",
    });
    expect(outsider.error?.code).toBe(PERMISSION_DENIED);
    const noRef = await finance.client.rpc("set_contract_vat_treatment", {
      p_organisation_id: owner.orgId,
      p_contract_id: contractId,
      p_treatment: "zero_rated",
      p_reference: " ",
      p_reason: "Humanitarian project",
    });
    expect(noRef.error?.code).toBe("MLIN4");
    const ok = await finance.client.rpc("set_contract_vat_treatment", {
      p_organisation_id: owner.orgId,
      p_contract_id: contractId,
      p_treatment: "exempt",
      p_reference: "MFA/DIP/0042",
      p_reason: "Diplomatic mission",
    });
    expect(ok.error).toBeNull();
    const { data } = await admin
      .from("contracts")
      .select("vat_treatment, vat_reference")
      .eq("id", contractId)
      .single();
    expect(data).toEqual({ vat_treatment: "exempt", vat_reference: "MFA/DIP/0042" });
    expect(await lastAudit(contractId, "billing.contract_vat_treatment_set")).toMatchObject({
      actor_id: finance.id,
      before: { vat_treatment: "standard", vat_reference: null },
      after: { vat_treatment: "exempt", vat_reference: "MFA/DIP/0042" },
    });
    // Signed-in users can't write the columns directly.
    const direct = await owner.client
      .from("contracts")
      .update({ vat_treatment: "standard" } as never)
      .eq("id", contractId);
    expect(direct.error?.code).toBe(PERMISSION_DENIED);
    // Back to standard clears the reference.
    const back = await owner.client.rpc("set_contract_vat_treatment", {
      p_organisation_id: owner.orgId,
      p_contract_id: contractId,
      p_treatment: "standard",
      p_reference: "",
      p_reason: "Mission moved",
    });
    expect(back.error).toBeNull();
    const after = await admin
      .from("contracts")
      .select("vat_treatment, vat_reference")
      .eq("id", contractId)
      .single();
    expect(after.data).toEqual({ vat_treatment: "standard", vat_reference: null });
  });
});

describe("VAT registration and WHT defaults", () => {
  it("clears the registration date when VAT registration is turned off", async () => {
    const on = await owner.client
      .from("organisations")
      .update({ vat_registered: true, vat_registered_from: "2026-03-01" })
      .eq("id", owner.orgId)
      .select("vat_registered_from")
      .single();
    expect(on.data?.vat_registered_from).toBe("2026-03-01");
    const off = await owner.client
      .from("organisations")
      .update({ vat_registered: false })
      .eq("id", owner.orgId)
      .select("vat_registered_from")
      .single();
    expect(off.error).toBeNull();
    expect(off.data?.vat_registered_from).toBeNull();
  });

  it("starts recruitment fees at 5% WHT and reimbursed costs at 0%", async () => {
    const { rows } = await db.query(
      "select private.default_wht_rate_bps('recruitment_fee') as fee, private.default_wht_rate_bps('reimbursed_cost') as cost, private.default_wht_rate_bps('services') as svc",
    );
    expect(rows[0]).toEqual({ fee: 500, cost: 0, svc: 200 });
  });
});
