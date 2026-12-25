/**
 * Slice 3.8 against the real database: the health plan register (off until switched on; owner, super
 * admin and HR only; never Lira; the member number never in the audit log) and a company's own
 * pension file columns (none saved: none; payroll roles only).
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  adminClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
const staff = {} as Record<"hr" | "finance" | "admin" | "ops_manager", TestUser>;
let worker: string;
let plan: string;

const enrol = (who: Client, over: Record<string, unknown> = {}) =>
  who.rpc("save_hmo_enrolment", {
    p_organisation_id: owner.orgId,
    p_enrolment_id: null as unknown as string,
    p_new_id: randomUUID(),
    p_worker_id: worker,
    p_plan_id: plan,
    p_number_enc: "\\x0102" as unknown as string,
    p_number_last4: "9X12",
    p_keep_number: false,
    p_starts_on: "2026-01-01",
    p_ends_on: "2026-06-30",
    ...over,
  });

const addPlan = (who: Client, name: string) =>
  who.rpc("save_hmo_plan", {
    p_organisation_id: owner.orgId,
    p_plan_id: null as unknown as string,
    p_provider_name: "Provider",
    p_plan_name: name,
    p_retired: false,
  });

const layout = (who: Client, columns: string[] | null) =>
  who.rpc("save_pension_file_layout", {
    p_organisation_id: owner.orgId,
    p_pfa_name: "  Stanbic   IBTC ",
    p_columns: columns as unknown as string[],
    p_totals_row: false,
  });

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("hp-owner", "Health Plan Ltd");
  other = await createTenantUser("hp-other", "Other Ltd");
  for (const role of ["hr", "finance", "admin", "ops_manager"] as const) {
    staff[role] = await createTestUser(`hp-${role}`);
    await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: staff[role].id,
      role,
    });
  }
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: owner.orgId,
      staff_id: "HP-1",
      first_name: "Ada",
      last_name: "Obi",
      employment_type: "permanent",
      start_date: "2025-01-06",
    } as never)
    .select("id")
    .single();
  expect(error).toBeNull();
  worker = data!.id;
}, 120_000);

afterAll(async () => {
  await db?.end();
});

describe("the health plan register", () => {
  it("is off until the company switches it on, by owner, super admin or HR only", async () => {
    expect((await addPlan(owner.client, "Silver")).error?.code).toBe("MLHP1");
    for (const who of [staff.finance, staff.admin, staff.ops_manager]) {
      const on = await who.client.rpc("set_health_plans_enabled", {
        p_organisation_id: owner.orgId,
        p_enabled: true,
      });
      expect(on.error?.code).toBe("42501");
    }
    const outsider = await other.client.rpc("set_health_plans_enabled", {
      p_organisation_id: owner.orgId,
      p_enabled: true,
    });
    expect(outsider.error?.code).toBe("42501");
    const on = await staff.hr.client.rpc("set_health_plans_enabled", {
      p_organisation_id: owner.orgId,
      p_enabled: true,
    });
    expect(on.error).toBeNull();
  });

  it("keeps plans once each, and entries without overlapping dates", async () => {
    const added = await addPlan(staff.hr.client, "Silver");
    expect(added.error).toBeNull();
    plan = added.data!;
    expect((await addPlan(owner.client, "silver")).error?.code).toBe("MLHP2");
    expect((await enrol(staff.hr.client)).error).toBeNull();
    expect((await enrol(owner.client, { p_starts_on: "2026-06-30" })).error?.code).toBe("MLHP5");
    expect((await enrol(owner.client, { p_ends_on: "2025-01-01" })).error?.code).toBe("MLHP3");
    expect(
      (await enrol(owner.client, { p_starts_on: "2026-07-01", p_ends_on: null })).error,
    ).toBeNull();
  });

  it("is read and written by owner, super admin and HR only", async () => {
    for (const who of [owner, staff.hr]) {
      const rows = await who.client.from("worker_hmo_enrolments").select("id");
      expect(rows.data).toHaveLength(2);
    }
    for (const who of [staff.finance, staff.admin, staff.ops_manager, other]) {
      const rows = await who.client.from("worker_hmo_enrolments").select("id");
      expect(rows.data).toEqual([]);
      expect((await who.client.from("hmo_plans").select("id")).data).toEqual([]);
      expect((await enrol(who.client, { p_starts_on: "2027-01-01" })).error?.code).toBe("42501");
    }
  });

  it("keeps the member number out of the audit log, and hides entries from admins", async () => {
    const { rows } = await db.query<{ after: Record<string, unknown> }>(
      `select after from public.audit_log where organisation_id = $1 and entity = 'worker_hmo_enrolments'`,
      [owner.orgId],
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(Object.keys(row.after)).not.toContain("member_number_enc");
    const seen = await staff.admin.client
      .from("audit_log")
      .select("id")
      .eq("organisation_id", owner.orgId)
      .in("entity", ["hmo_plans", "worker_hmo_enrolments"]);
    expect(seen.data).toEqual([]);
  });

  it("refuses a change carried by Lira", async () => {
    await db.query("begin");
    try {
      await db.query(`set local role authenticated`);
      await db.query(`select set_config('request.jwt.claims', $1, true)`, [
        JSON.stringify({ sub: owner.id, role: "authenticated" }),
      ]);
      await db.query(`select set_config('metalira.audit_channel', 'lira', true)`);
      await expect(
        db.query(`select public.set_health_plans_enabled($1, false)`, [owner.orgId]),
      ).rejects.toMatchObject({ code: "MLHP0" });
    } finally {
      await db.query("rollback");
    }
  });
});

describe("pension file columns", () => {
  it("has none until saved, keys them by the normalised PFA, and goes back", async () => {
    expect((await owner.client.from("pension_file_layouts").select("id")).data).toEqual([]);
    for (const who of [staff.admin, staff.ops_manager, other]) {
      expect((await layout(who.client, ["total"])).error?.code).toBe("42501");
    }
    expect((await layout(staff.finance.client, ["rsa_pin", "rsa_pin"])).error?.code).toBe("22023");
    expect((await layout(staff.finance.client, ["salary"])).error?.code).toBe("23514");
    expect((await layout(staff.finance.client, ["rsa_pin", "total"])).error).toBeNull();
    const saved = await staff.hr.client
      .from("pension_file_layouts")
      .select("pfa_key, pfa_name, columns");
    expect(saved.data).toEqual([
      { pfa_key: "stanbic ibtc", pfa_name: "Stanbic IBTC", columns: ["rsa_pin", "total"] },
    ]);
    expect((await staff.admin.client.from("pension_file_layouts").select("id")).data).toEqual([]);
    expect((await layout(owner.client, null)).error).toBeNull();
    expect((await owner.client.from("pension_file_layouts").select("id")).data).toEqual([]);
  });
});
