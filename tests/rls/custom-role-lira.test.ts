/**
 * Slice CR.5 (docs/ROLES.md "CR.5 (Lira per role)"): a custom role's Lira switch against the real
 * database.
 *
 * - `lira_enabled` is on for a new role; create_custom_role and update_custom_role take
 *   `p_lira_enabled` (null: on for a new role, unchanged on an edit), owners and super admins
 *   only, audited; nothing writes it directly, not even the secret key.
 * - A member whose custom role has Lira off can't begin a question, be issued a card or have a
 *   card taken (42501), while the company's Lira is on. Built-in roles are unchanged.
 */
import { createHash } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Database } from "@/types/db";

import {
  adminClient,
  createTenantUser,
  createTestUser,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

type Role = Database["public"]["Enums"]["membership_role"];

const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

let admin: Client;
let db: pg.Client;
let o: TenantUser;
let superAdmin: TestUser;
let adminMember: TestUser;
let lead: TestUser;
let hr: TestUser;
let roleId: string;

function create(by: TestUser, name: string, packs: Role[], lira?: boolean | null) {
  return by.client.rpc("create_custom_role", {
    p_organisation_id: o.orgId,
    p_name: name,
    p_packs: packs,
    ...(lira === undefined ? {} : { p_lira_enabled: lira as boolean }),
  });
}

function update(by: TestUser, id: string, name: string, packs: Role[], lira?: boolean) {
  return by.client.rpc("update_custom_role", {
    p_organisation_id: o.orgId,
    p_custom_role_id: id,
    p_name: name,
    p_packs: packs,
    ...(lira === undefined ? {} : { p_lira_enabled: lira }),
  });
}

async function liraOf(id: string): Promise<boolean> {
  const { rows } = await db.query<{ lira_enabled: boolean }>(
    "select lira_enabled from public.custom_roles where id = $1",
    [id],
  );
  return rows[0]!.lira_enabled;
}

async function joinAs(user: TestUser, role: Role, customRoleId?: string): Promise<void> {
  const { data: token, error } = await o.client.rpc("create_membership_invite", {
    p_organisation_id: o.orgId,
    p_email: user.email,
    p_role: role,
    ...(customRoleId ? { p_custom_role_id: customRoleId } : {}),
  });
  expect(error).toBeNull();
  const accepted = await user.client.rpc("accept_membership_invite", { p_token: token! });
  expect(accepted.error).toBeNull();
}

function begin(user: TestUser) {
  return user.client.rpc("lira_begin_question", {
    p_organisation_id: o.orgId,
    p_model: "test/model",
    p_finish_hash: sha(`finish-${Math.random()}`),
  });
}

const INPUT = { name: "Coastline Logistics" };

function issue(userId: string, tokenSecret: string) {
  return admin.rpc("lira_card_issue", {
    p_organisation_id: o.orgId,
    p_user_id: userId,
    p_capability: "clients.quick_add",
    p_input: INPUT,
    p_input_sha256: sha(JSON.stringify(INPUT)),
    p_token_sha256: sha(tokenSecret),
  });
}

function take(cardId: string, userId: string, tokenSecret: string) {
  return admin.rpc("lira_card_take", {
    p_card_id: cardId,
    p_organisation_id: o.orgId,
    p_user_id: userId,
    p_token_sha256: sha(tokenSecret),
    p_arm_sha256: sha(`arm-${tokenSecret}`),
  });
}

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  o = await createTenantUser("cr5-lira", "Custom Lira Ltd");
  superAdmin = await createTestUser("cr5-lira-sa");
  adminMember = await createTestUser("cr5-lira-admin");
  lead = await createTestUser("cr5-lira-lead");
  hr = await createTestUser("cr5-lira-hr");
  await joinAs(superAdmin, "super_admin");
  await joinAs(adminMember, "admin");
  await joinAs(hr, "hr");
  const made = await create(o, "Site lead", ["ops_manager", "line_manager"]);
  expect(made.error).toBeNull();
  roleId = made.data!;
  await joinAs(lead, "custom", roleId);
  const on = await o.client.rpc("set_company_lira", {
    p_organisation_id: o.orgId,
    p_enabled: true,
  });
  expect(on.error).toBeNull();
});

afterAll(async () => {
  await db?.query("delete from public.lira_usage where organisation_id = $1", [o.orgId]);
  await db?.query("delete from private.lira_cards where organisation_id = $1", [o.orgId]);
  await db?.end();
});

describe("a role's Lira switch", () => {
  it("is on for a new role, off when created off, and kept by an edit that names none", async () => {
    expect(await liraOf(roleId)).toBe(true);
    const off = await create(o, "Night desk", ["ops_manager"], false);
    expect(off.error).toBeNull();
    expect(await liraOf(off.data!)).toBe(false);
    expect((await update(o, off.data!, "Night desk 2", ["ops_manager"])).error).toBeNull();
    expect(await liraOf(off.data!)).toBe(false);
  });

  it("is switched by an owner or a super admin, audited with who did it", async () => {
    const made = await create(o, "Day desk", ["ops_manager"]);
    const id = made.data!;
    expect((await update(o, id, "Day desk", ["ops_manager"], false)).error).toBeNull();
    expect(await liraOf(id)).toBe(false);
    expect((await update(superAdmin, id, "Day desk", ["ops_manager"], true)).error).toBeNull();
    expect(await liraOf(id)).toBe(true);
    const { rows } = await db.query(
      `select before->'lira_enabled' as before, after->'lira_enabled' as after, actor_id
       from public.audit_log
       where entity_id = $1 and action = 'custom_roles.update'
       order by at desc limit 2`,
      [id],
    );
    expect(rows).toEqual([
      { before: false, after: true, actor_id: superAdmin.id },
      { before: true, after: false, actor_id: o.id },
    ]);
  });

  it("refuses an admin, and any direct write, even with the secret key", async () => {
    const made = await create(o, "Gate desk", ["ops_manager"]);
    const id = made.data!;
    const refused = await update(adminMember, id, "Gate desk", ["ops_manager"], false);
    expect(refused.error?.code).toBe("42501");
    expect(await liraOf(id)).toBe(true);
    const direct = await admin.from("custom_roles").update({ lira_enabled: false }).eq("id", id);
    expect(direct.error).not.toBeNull();
    const own = await lead.client.from("custom_roles").update({ lira_enabled: false }).eq("id", id);
    expect(own.error).not.toBeNull();
    expect(await liraOf(id)).toBe(true);
  });

  it("refuses an archived role", async () => {
    const made = await create(o, "Old desk", ["ops_manager"]);
    const id = made.data!;
    expect(
      (
        await o.client.rpc("archive_custom_role", {
          p_organisation_id: o.orgId,
          p_custom_role_id: id,
        })
      ).error,
    ).toBeNull();
    expect((await update(o, id, "Old desk", ["ops_manager"], false)).error?.code).toBe("MLCU6");
  });
});

describe("Lira for a custom-role member", () => {
  it("asks and gets cards while the role's Lira is on, and is refused once it is off", async () => {
    expect(
      (await update(o, roleId, "Site lead", ["ops_manager", "line_manager"], true)).error,
    ).toBeNull();
    const asked = await begin(lead);
    expect(asked.error).toBeNull();
    const card = await issue(lead.id, "secret-before");
    expect(card.error).toBeNull();

    expect(
      (await update(o, roleId, "Site lead", ["ops_manager", "line_manager"], false)).error,
    ).toBeNull();
    expect((await begin(lead)).error?.code).toBe("42501");
    expect((await issue(lead.id, "secret-after")).error?.code).toBe("42501");
    // A card shown before the switch went off can't be confirmed after.
    expect((await take(card.data!, lead.id, "secret-before")).error?.code).toBe("42501");

    // Built-in roles are unchanged.
    expect((await begin(hr)).error).toBeNull();
    expect((await issue(hr.id, "secret-hr")).error).toBeNull();

    // On again: the member asks again.
    expect(
      (await update(o, roleId, "Site lead", ["ops_manager", "line_manager"], true)).error,
    ).toBeNull();
    expect((await begin(lead)).error).toBeNull();
  });

  it("still needs the company's Lira on", async () => {
    await o.client.rpc("set_company_lira", { p_organisation_id: o.orgId, p_enabled: false });
    try {
      expect((await begin(lead)).error?.code).toBe("MLLI1");
    } finally {
      await o.client.rpc("set_company_lira", { p_organisation_id: o.orgId, p_enabled: true });
    }
  });
});
