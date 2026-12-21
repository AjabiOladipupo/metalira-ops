/**
 * Slice 11.8, company Simple mode (docs/PHASE_11.md "11.8"; migration 20261222110000_simple_mode.sql),
 * against the real database:
 * - A company created now starts on Simple; the migration gave the companies that already existed
 *   Full (the column was added with the default 'full', then the default became 'simple').
 * - set_app_mode: an owner or a super admin changes it, audited (who, before, after); the same
 *   value again changes nothing and writes no audit row; a value that isn't simple or full is
 *   refused (22023); an admin, an operations manager, Finance, HR and another company's owner are
 *   refused (42501); never through Lira (MLSM0); never written over the Data API.
 * - Through the server's spec: the roles and the Zod choice before the database.
 * - It is only a setting: switching it deletes and locks nothing, and the same member rows and
 *   audit rows are there before and after.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { setAppModeSpec } from "@/server/identity/app-mode";
import { MutationError, runMutation } from "@/server/identity/mutate";
import type { Database } from "@/types/db";

import {
  adminClient,
  type Client,
  createTenantUser,
  createTestUser,
  insertMembership,
  liveClaims,
  pgClient,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

type Role = Database["public"]["Enums"]["membership_role"];

const DENIED = "42501";

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
let ops: TestUser;
let companyAdmin: TestUser;
let finance: TestUser;
let hr: TestUser;
let superAdmin: TestUser;

async function addMember(user: TestUser, role: Role) {
  const { error } = await insertMembership(admin, {
    organisation_id: owner.orgId,
    user_id: user.id,
    role,
  });
  expect(error).toBeNull();
}

const modeOf = async (orgId: string) =>
  (
    await db.query<{ m: string }>("select app_mode as m from public.organisations where id = $1", [
      orgId,
    ])
  ).rows[0]!.m;

const set = (user: TestUser, mode: string, orgId = owner.orgId) =>
  user.client.rpc("set_app_mode", { p_organisation_id: orgId, p_mode: mode });

const auditRows = async (orgId: string) =>
  (
    await db.query<{ before: unknown; after: unknown; actor: string | null }>(
      `select before, after, actor_id::text as actor from public.audit_log
       where organisation_id = $1 and action = 'company.app_mode_changed' order by at, id`,
      [orgId],
    )
  ).rows;

async function refusedCode(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
    return undefined;
  } catch (error) {
    if (error instanceof MutationError) return error.code;
    return (error as { code?: string }).code;
  }
}

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("sm-owner", "Simple Mode Org");
  other = await createTenantUser("sm-other", "Simple Mode Other Org");
  ops = await createTestUser("sm-ops");
  companyAdmin = await createTestUser("sm-admin");
  finance = await createTestUser("sm-fin");
  hr = await createTestUser("sm-hr");
  await addMember(ops, "ops_manager");
  await addMember(companyAdmin, "admin");
  await addMember(finance, "finance");
  await addMember(hr, "hr");
  // A super admin is made by an owner, through the app (CR.2).
  superAdmin = await createTestUser("sm-sa");
  const { data: token, error } = await owner.client.rpc("create_membership_invite", {
    p_organisation_id: owner.orgId,
    p_email: superAdmin.email,
    p_role: "super_admin",
  });
  expect(error).toBeNull();
  expect(
    (await superAdmin.client.rpc("accept_membership_invite", { p_token: token! })).error,
  ).toBeNull();
}, 120_000);

afterAll(async () => {
  await db?.end();
});

describe("the default", () => {
  it("is Simple for a company created now", async () => {
    expect(await modeOf(owner.orgId)).toBe("simple");
    expect(await modeOf(other.orgId)).toBe("simple");
  });

  it("is Full for companies that already existed, Simple for the ones after", async () => {
    // The column default is 'simple' now (what a new company gets)...
    const { rows } = await db.query<{ d: string }>(
      `select column_default as d from information_schema.columns
       where table_schema = 'public' and table_name = 'organisations' and column_name = 'app_mode'`,
    );
    expect(rows[0]!.d).toContain("'simple'");
    // ...and the migration added the column with 'full' first, so every existing row read Full.
    const sql = readFileSync(
      join(process.cwd(), "supabase/migrations/20261222110000_simple_mode.sql"),
      "utf8",
    );
    const add = sql.indexOf("add column app_mode text not null default 'full'");
    const then = sql.indexOf("alter column app_mode set default 'simple'");
    expect(add).toBeGreaterThan(-1);
    expect(then).toBeGreaterThan(add);
  });

  it("only knows simple or full", async () => {
    await expect(
      db.query("update public.organisations set app_mode = 'basic' where id = $1", [owner.orgId]),
    ).rejects.toMatchObject({ code: "23514" });
    expect(await modeOf(owner.orgId)).toBe("simple");
  });
});

describe("set_app_mode", () => {
  it("lets an owner switch to Full and back, and audits who, before and after", async () => {
    const first = await set(owner, "full");
    expect(first.error).toBeNull();
    expect(first.data).toMatchObject({ app_mode: "full", changed: true });
    expect(await modeOf(owner.orgId)).toBe("full");
    expect((await set(owner, "simple")).data).toMatchObject({ app_mode: "simple", changed: true });
    expect(await modeOf(owner.orgId)).toBe("simple");
    expect(await auditRows(owner.orgId)).toEqual([
      { before: { app_mode: "simple" }, after: { app_mode: "full" }, actor: owner.id },
      { before: { app_mode: "full" }, after: { app_mode: "simple" }, actor: owner.id },
    ]);
  });

  it("changes nothing, and writes no audit row, when it is already so", async () => {
    const before = (await auditRows(owner.orgId)).length;
    const same = await set(owner, "simple");
    expect(same.error).toBeNull();
    expect(same.data).toMatchObject({ app_mode: "simple", changed: false });
    expect((await auditRows(owner.orgId)).length).toBe(before);
  });

  it("lets a super admin switch it too", async () => {
    expect((await set(superAdmin, "full")).data).toMatchObject({ changed: true });
    expect(await modeOf(owner.orgId)).toBe("full");
    const rows = await auditRows(owner.orgId);
    expect(rows.at(-1)).toEqual({
      before: { app_mode: "simple" },
      after: { app_mode: "full" },
      actor: superAdmin.id,
    });
    expect((await set(owner, "simple")).data).toMatchObject({ changed: true });
  });

  it("refuses a value that isn't simple or full", async () => {
    for (const bad of ["basic", "", "Simple", "advanced"]) {
      expect((await set(owner, bad)).error?.code, bad).toBe("22023");
    }
    expect(await modeOf(owner.orgId)).toBe("simple");
  });

  it("refuses an admin, an operations manager, Finance, HR and another company's owner", async () => {
    const before = await auditRows(owner.orgId);
    for (const user of [companyAdmin, ops, finance, hr, other]) {
      expect((await set(user, "full")).error?.code, user.email).toBe(DENIED);
    }
    expect(await modeOf(owner.orgId)).toBe("simple");
    expect(await auditRows(owner.orgId)).toEqual(before);
    // An owner can't reach another company's setting either.
    expect((await set(owner, "full", other.orgId)).error?.code).toBe(DENIED);
    expect(await modeOf(other.orgId)).toBe("simple");
  });

  it("is never written over the Data API", async () => {
    await owner.client
      .from("organisations")
      .update({ app_mode: "full" } as never)
      .eq("id", owner.orgId);
    expect(await modeOf(owner.orgId)).toBe("simple");
  });

  it("is never changed through Lira (MLSM0)", async () => {
    await db.query("begin");
    try {
      const claims = await liveClaims(db, { sub: owner.id, role: "authenticated", aal: "aal1" });
      await db.query("select set_config('request.jwt.claims', $1, true)", [claims]);
      await db.query("select set_config('metalira.audit_channel', 'lira', true)");
      await db.query("set local role authenticated");
      await expect(
        db.query("select public.set_app_mode($1, 'full')", [owner.orgId]),
      ).rejects.toMatchObject({ code: "MLSM0" });
    } finally {
      await db.query("rollback");
    }
    expect(await modeOf(owner.orgId)).toBe("simple");
  });

  it("is not callable without signing in", async () => {
    const { error } = await adminClient().rpc("set_app_mode", {
      p_organisation_id: owner.orgId,
      p_mode: "full",
    });
    expect(error).not.toBeNull();
    expect(await modeOf(owner.orgId)).toBe("simple");
  });
});

describe("through the server's spec", () => {
  const ctx = (user: TestUser, role: Role) => ({
    supabase: user.client,
    userId: user.id,
    organisationId: owner.orgId,
    role,
  });

  it("lets an owner switch, and refuses the roles before the database", async () => {
    const saved = await runMutation(ctx(owner, "owner"), setAppModeSpec, { mode: "full" });
    expect(saved).toEqual({ mode: "full", changed: true });
    expect(await modeOf(owner.orgId)).toBe("full");
    expect(await runMutation(ctx(owner, "owner"), setAppModeSpec, { mode: "simple" })).toEqual({
      mode: "simple",
      changed: true,
    });
    for (const [user, role] of [
      [companyAdmin, "admin"],
      [ops, "ops_manager"],
      [finance, "finance"],
      [hr, "hr"],
    ] as const) {
      expect(
        await refusedCode(() => runMutation(ctx(user, role), setAppModeSpec, { mode: "full" })),
        role,
      ).toBe("forbidden");
    }
    expect(
      await refusedCode(() => runMutation(ctx(owner, "owner"), setAppModeSpec, { mode: "basic" })),
    ).toBe("invalid");
    expect(await modeOf(owner.orgId)).toBe("simple");
  });
});

describe("only a setting", () => {
  it("deletes and locks nothing when it changes", async () => {
    const count = async () =>
      (
        await db.query<{ memberships: number; modules: string }>(
          `select (select count(*)::int from public.memberships where organisation_id = $1) as memberships,
                  (select concat_ws(',', shifts_enabled, people_enabled, payroll_enabled, projects_enabled,
                     revenue_enabled, costs_enabled, stores_enabled, array_to_string(modules_locked, '|'))
                   from public.organisations where id = $1) as modules`,
          [owner.orgId],
        )
      ).rows[0]!;
    const before = await count();
    expect((await set(owner, "full")).error).toBeNull();
    expect(await count()).toEqual(before);
    expect((await set(owner, "simple")).error).toBeNull();
    expect(await count()).toEqual(before);
  });
});
