/**
 * Slice 12.5, your own words (docs/PHASE_12.md "12.5"; migration 20261231100000_place_words.sql),
 * against the real database:
 * - Every company starts with no words, so its screens stay as they are.
 * - set_company_words: an owner, a super admin or an admin changes them, audited (who, before,
 *   after); the same words again change nothing; a word off the lists is refused (22023), by the
 *   table too (23514); an operations manager, Finance, HR and another company's owner are refused
 *   (42501); an admin whose custom role hides Settings is refused (MLAR1); never through Lira
 *   (MLWO0); never written over the Data API; each company reads only its own.
 * - Through the server's spec: the roles and the Zod choice before the database.
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { setCompanyWordsSpec } from "@/server/identity/company-words-spec";
import { MutationError, runMutation } from "@/server/identity/mutate";
import { readCompanyWords } from "@/server/identity/read-company-words";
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

const wordsOf = async (orgId: string) =>
  (
    await db.query<{ place: string | null; people: string | null }>(
      "select place_word as place, people_word as people from public.organisations where id = $1",
      [orgId],
    )
  ).rows[0]!;

const NONE = { place: null, people: null };

const set = (user: TestUser, place?: string, people?: string, orgId = owner.orgId) =>
  user.client.rpc("set_company_words", {
    p_organisation_id: orgId,
    p_place_word: place,
    p_people_word: people,
  });

const auditRows = async (orgId: string) =>
  (
    await db.query<{ before: unknown; after: unknown; actor: string | null }>(
      `select before, after, actor_id::text as actor from public.audit_log
       where organisation_id = $1 and action = 'company.words_changed' order by at, id`,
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
  owner = await createTenantUser("pw-owner", "Place Words Org");
  other = await createTenantUser("pw-other", "Place Words Other Org");
  ops = await createTestUser("pw-ops");
  companyAdmin = await createTestUser("pw-admin");
  finance = await createTestUser("pw-fin");
  hr = await createTestUser("pw-hr");
  await addMember(ops, "ops_manager");
  await addMember(companyAdmin, "admin");
  await addMember(finance, "finance");
  await addMember(hr, "hr");
  // A super admin is made by an owner, through the app (CR.2).
  superAdmin = await createTestUser("pw-sa");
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
  it("is no words, for every company", async () => {
    expect(await wordsOf(owner.orgId)).toEqual(NONE);
    expect(await readCompanyWords(owner.client, owner.orgId)).toMatchObject({
      place: null,
      people: null,
    });
  });

  it("only knows the lists", async () => {
    for (const [column, bad] of [
      ["place_word", "shop"],
      ["people_word", "team"],
    ] as const)
      await expect(
        db.query(`update public.organisations set ${column} = $2 where id = $1`, [
          owner.orgId,
          bad,
        ]),
      ).rejects.toMatchObject({ code: "23514" });
  });
});

describe("set_company_words", () => {
  it("lets an owner, a super admin and an admin choose, and audits each change", async () => {
    expect((await set(owner, "outlet", "staff")).data).toMatchObject({ changed: true });
    expect(await wordsOf(owner.orgId)).toEqual({ place: "outlet", people: "staff" });
    expect((await set(owner, "outlet", "staff")).data).toMatchObject({ changed: false });
    expect((await set(superAdmin, "plant", "staff")).data).toMatchObject({ changed: true });
    expect((await set(companyAdmin)).data).toMatchObject({ changed: true });
    expect(await wordsOf(owner.orgId)).toEqual(NONE);
    const w = (place_word: string | null, people_word: string | null) => ({
      place_word,
      people_word,
    });
    expect(await auditRows(owner.orgId)).toEqual([
      { before: w(null, null), after: w("outlet", "staff"), actor: owner.id },
      { before: w("outlet", "staff"), after: w("plant", "staff"), actor: superAdmin.id },
      { before: w("plant", "staff"), after: w(null, null), actor: companyAdmin.id },
    ]);
  });

  it("refuses a word that isn't on its list", async () => {
    for (const [place, people] of [
      ["shop", undefined],
      ["Outlet", undefined],
      ["", undefined],
      [undefined, "team"],
      ["staff", "outlet"],
    ] as const)
      expect((await set(owner, place, people)).error?.code, `${place} ${people}`).toBe("22023");
    expect(await wordsOf(owner.orgId)).toEqual(NONE);
  });

  it("refuses an operations manager, Finance, HR and another company's owner", async () => {
    const before = await auditRows(owner.orgId);
    for (const user of [ops, finance, hr, other])
      expect((await set(user, "outlet")).error?.code, user.email).toBe(DENIED);
    expect((await set(owner, "outlet", "staff", other.orgId)).error?.code).toBe(DENIED);
    expect(await wordsOf(owner.orgId)).toEqual(NONE);
    expect(await wordsOf(other.orgId)).toEqual(NONE);
    expect(await auditRows(owner.orgId)).toEqual(before);
  });

  it("refuses an admin whose custom role hides Settings (MLAR1)", async () => {
    const { data: roleId, error } = await owner.client.rpc("create_custom_role", {
      p_organisation_id: owner.orgId,
      p_name: "Deputy without Settings",
      p_packs: ["admin"],
      p_areas: ["people", "roster"],
    });
    expect(error).toBeNull();
    await db.query("begin");
    try {
      await db.query("set local session_replication_role = replica");
      await db.query(
        "update public.memberships set custom_role_id = $3 where organisation_id = $1 and user_id = $2",
        [owner.orgId, companyAdmin.id, roleId],
      );
      await db.query("set local session_replication_role = origin");
      const claims = await liveClaims(db, {
        sub: companyAdmin.id,
        role: "authenticated",
        aal: "aal1",
      });
      await db.query("select set_config('request.jwt.claims', $1, true)", [claims]);
      await db.query("set local role authenticated");
      await expect(
        db.query("select public.set_company_words($1, 'outlet', null)", [owner.orgId]),
      ).rejects.toMatchObject({ code: "MLAR1" });
    } finally {
      await db.query("rollback");
    }
  });

  it("is never written over the Data API, and each company reads only its own", async () => {
    await owner.client.from("organisations").update({ place_word: "outlet" }).eq("id", owner.orgId);
    expect(await wordsOf(owner.orgId)).toEqual(NONE);
    expect((await set(other, "facility", "workers", other.orgId)).error).toBeNull();
    // Another company's words fall back to the app's own, never to theirs.
    expect(await readCompanyWords(owner.client, other.orgId)).toMatchObject(NONE);
    expect(await readCompanyWords(other.client, other.orgId)).toMatchObject({
      place: "facility",
      people: "workers",
    });
  });

  it("is never changed through Lira (MLWO0)", async () => {
    await db.query("begin");
    try {
      const claims = await liveClaims(db, { sub: owner.id, role: "authenticated", aal: "aal1" });
      await db.query("select set_config('request.jwt.claims', $1, true)", [claims]);
      await db.query("select set_config('metalira.audit_channel', 'lira', true)");
      await db.query("set local role authenticated");
      await expect(
        db.query("select public.set_company_words($1, 'outlet', null)", [owner.orgId]),
      ).rejects.toMatchObject({ code: "MLWO0" });
    } finally {
      await db.query("rollback");
    }
    expect(await wordsOf(owner.orgId)).toEqual(NONE);
  });

  it("is not callable without signing in", async () => {
    const { error } = await adminClient().rpc("set_company_words", {
      p_organisation_id: owner.orgId,
      p_place_word: "outlet",
    });
    expect(error).not.toBeNull();
    expect(await wordsOf(owner.orgId)).toEqual(NONE);
  });
});

describe("through the server's spec", () => {
  const ctx = (user: TestUser, role: Role) => ({
    supabase: user.client,
    userId: user.id,
    organisationId: owner.orgId,
    role,
  });

  it("lets an owner and an admin choose, and refuses the rest before the database", async () => {
    const chosen = { place: "branch", people: "employees" } as const;
    expect(await runMutation(ctx(owner, "owner"), setCompanyWordsSpec, chosen)).toEqual({
      ...chosen,
      changed: true,
    });
    expect(await runMutation(ctx(companyAdmin, "admin"), setCompanyWordsSpec, NONE)).toEqual({
      ...NONE,
      changed: true,
    });
    for (const [user, role] of [
      [ops, "ops_manager"],
      [finance, "finance"],
      [hr, "hr"],
    ] as const)
      expect(
        await refusedCode(() => runMutation(ctx(user, role), setCompanyWordsSpec, chosen)),
        role,
      ).toBe("forbidden");
    expect(
      await refusedCode(() =>
        runMutation(ctx(owner, "owner"), setCompanyWordsSpec, { place: "shop", people: null }),
      ),
    ).toBe("invalid");
    expect(await wordsOf(owner.orgId)).toEqual(NONE);
  });
});
