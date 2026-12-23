/**
 * Slice 2.1: the staff file's four company switches (Documents, Letters, Checklists, Equipment), which
 * the rest of wave 2 builds on. Off for every company; an owner or an admin turns each on; Metalira
 * support can take one away; off again while People is off.
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { STAFF_PART_IDS } from "@/lib/staff-parts";

import {
  adminClient,
  anonClient,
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
let adminUser: TestUser;
let hr: TestUser;
let ops: TestUser;

const setPart = (as: Client, org: string, part: string, on: boolean) =>
  as.rpc("set_staff_part", { p_organisation_id: org, p_part: part, p_enabled: on });

const row = async (org: string) =>
  (
    await db.query(
      `select documents_enabled, letters_enabled, checklists_enabled, equipment_enabled, staff_parts_used
       from public.organisations where id = $1`,
      [org],
    )
  ).rows[0];

const off = async (org: string, part: string) =>
  (await db.query<{ off: boolean }>("select private.section_off($1, $2) as off", [org, part]))
    .rows[0]!.off;

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("sp-owner", "Staff Parts Org");
  other = await createTenantUser("sp-other", "Other Staff Parts Org");
  adminUser = await createTestUser("sp-admin");
  hr = await createTestUser("sp-hr");
  ops = await createTestUser("sp-ops");
  for (const [user, role] of [
    [adminUser, "admin"],
    [hr, "hr"],
    [ops, "ops_manager"],
  ] as const) {
    const { error } = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: user.id,
      role,
    });
    expect(error).toBeNull();
  }
});

afterAll(async () => {
  await db?.end();
});

describe("the four switches", () => {
  it("are off for a new company", async () => {
    expect(await row(owner.orgId)).toEqual({
      documents_enabled: false,
      letters_enabled: false,
      checklists_enabled: false,
      equipment_enabled: false,
      staff_parts_used: [],
    });
    for (const part of STAFF_PART_IDS) expect(await off(owner.orgId, part)).toBe(true);
  });

  it("turn on one at a time, by an owner or an admin of the company only", async () => {
    for (const client of [hr.client, ops.client, other.client, anonClient()]) {
      expect((await setPart(client, owner.orgId, "documents", true)).error?.code).toBe("42501");
    }
    const direct = await owner.client
      .from("organisations")
      .update({ documents_enabled: true } as never)
      .eq("id", owner.orgId);
    expect(direct.error?.code).toBe("42501");
    expect((await setPart(owner.client, owner.orgId, "payroll", true)).error?.code).toBe("22023");

    const on = await setPart(adminUser.client, owner.orgId, "documents", true);
    expect(on.error).toBeNull();
    expect(on.data).toEqual({ part: "documents", enabled: true, changed: true });
    expect((await setPart(owner.client, owner.orgId, "documents", true)).data).toMatchObject({
      changed: false,
    });
    expect((await setPart(owner.client, owner.orgId, "equipment", true)).error).toBeNull();
    expect(await row(owner.orgId)).toMatchObject({
      documents_enabled: true,
      letters_enabled: false,
      equipment_enabled: true,
      staff_parts_used: ["documents", "equipment"],
    });
    expect(await off(owner.orgId, "documents")).toBe(false);
    expect(await off(other.orgId, "documents")).toBe(true);
    const { rows } = await db.query(
      `select actor_id::text, before, after from public.audit_log
       where organisation_id = $1 and action = 'company.staff_part_changed' order by at limit 1`,
      [owner.orgId],
    );
    expect(rows).toEqual([
      {
        actor_id: adminUser.id,
        before: { part: "documents", enabled: false },
        after: { part: "documents", enabled: true },
      },
    ]);
  });

  it("count as off while People is off, and can't be turned on then", async () => {
    const people = (on: boolean) =>
      other.client.rpc("set_company_modules", {
        p_organisation_id: other.orgId,
        p_shifts_enabled: on,
        p_people_enabled: on,
        p_payroll_enabled: on,
      });
    expect((await setPart(other.client, other.orgId, "letters", true)).error).toBeNull();
    expect((await people(false)).error).toBeNull();
    expect(await off(other.orgId, "letters")).toBe(true);
    const refused = await setPart(other.client, other.orgId, "checklists", true);
    expect(refused.error?.code).toBe("MLAR1");
    expect(refused.error?.message).toMatch(/^People is switched off for your company\./);
    expect((await people(true)).error).toBeNull();
    // Its own switch was kept.
    expect(await off(other.orgId, "letters")).toBe(false);
  });

  it("never through a Lira card", async () => {
    await db.query("begin");
    try {
      await db.query(
        "select set_config('request.headers', '{\"x-metalira-lira-card\":\"1\"}', true)",
      );
      const err = await db
        .query("select private.set_staff_part($1, 'letters', true)", [owner.orgId])
        .catch((e: { code?: string }) => e.code);
      expect(err).toBe("MLDX0");
    } finally {
      await db.query("rollback");
    }
  });

  it("taken away by Metalira support stays off until given back, and then is the company's to turn on", async () => {
    const lock = (locked: string[], on: boolean) =>
      db.query(
        "update public.organisations set modules_locked = $2, documents_enabled = $3 where id = $1",
        [owner.orgId, locked, on],
      );
    await lock(["documents"], false);
    const refused = await setPart(owner.client, owner.orgId, "documents", true);
    expect(refused.error?.code).toBe("MLMO5");
    const said = await db.query<{ m: string }>(
      "select private.areas_off_message($1, array['documents']) as m",
      [owner.orgId],
    );
    expect(said.rows[0]!.m).toMatch(/Contact Metalira support\.$/);
    await lock([], false);
    expect((await setPart(owner.client, owner.orgId, "documents", true)).error).toBeNull();
  });
});
