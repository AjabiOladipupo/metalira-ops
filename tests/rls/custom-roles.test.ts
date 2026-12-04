/**
 * Slice CR.3 (docs/ROLES.md): custom roles against the real database.
 *
 * - Owners and super admins create, edit and archive a company's roles; admins and the rest can't.
 *   At most 20 in use per company; names are unique ignoring case among roles in use.
 * - Only an owner adds the admin, HR or Finance pack to a role (owner decision 2); a super admin
 *   creates and edits roles without adding them.
 * - Archiving is refused while anyone holds the role (owner decision 1); it cancels pending
 *   invites to it, and an archived role can't be given or edited.
 * - The admin pack in a custom role makes its holders team managers (owner decision 3).
 * - An edit that would leave a payroll run in review with no approver other than the people who
 *   prepared it is refused.
 * - CR.2 re-review L-A: an owner's invite to a role that gained HR or Finance after it was sent
 *   arrives unconfirmed for payroll and bank approvals.
 * - Lira never manages roles: a Lira card request is refused.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createClient } from "@supabase/supabase-js";

import type { Database } from "@/types/db";

import { approveRun, seedSubmittedRun } from "./helpers/payout";
import {
  adminClient,
  createTenantUser,
  createTestUser,
  loadLocalEnv,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

type Role = Database["public"]["Enums"]["membership_role"];

const DENIED = "42501";

let admin: Client;
let db: pg.Client;

function create(by: TestUser, orgId: string, name: string, packs: Role[]) {
  return by.client.rpc("create_custom_role", {
    p_organisation_id: orgId,
    p_name: name,
    p_packs: packs,
  });
}

function update(by: TestUser, orgId: string, id: string, name: string, packs: Role[]) {
  return by.client.rpc("update_custom_role", {
    p_organisation_id: orgId,
    p_custom_role_id: id,
    p_name: name,
    p_packs: packs,
  });
}

function archive(by: TestUser, orgId: string, id: string) {
  return by.client.rpc("archive_custom_role", {
    p_organisation_id: orgId,
    p_custom_role_id: id,
  });
}

async function made(by: TestUser, orgId: string, name: string, packs: Role[]): Promise<string> {
  const { data, error } = await create(by, orgId, name, packs);
  expect(error).toBeNull();
  return data!;
}

function invite(by: TestUser, orgId: string, email: string, role: Role, customRoleId?: string) {
  return by.client.rpc("create_membership_invite", {
    p_organisation_id: orgId,
    p_email: email,
    p_role: role,
    ...(customRoleId ? { p_custom_role_id: customRoleId } : {}),
  });
}

async function joinAs(
  by: TestUser,
  user: TestUser,
  orgId: string,
  role: Role,
  customRoleId?: string,
): Promise<void> {
  const { data: token, error } = await invite(by, orgId, user.email, role, customRoleId);
  expect(error).toBeNull();
  const accepted = await user.client.rpc("accept_membership_invite", { p_token: token! });
  expect(accepted.error).toBeNull();
}

async function membershipId(orgId: string, userId: string): Promise<string> {
  const { data, error } = await admin
    .from("memberships")
    .select("id")
    .eq("organisation_id", orgId)
    .eq("user_id", userId)
    .single();
  if (error) throw new Error(error.message);
  return data.id;
}

async function member(orgId: string, userId: string) {
  const { rows } = await db.query<{
    role: string;
    packs: string[];
    custom_role_id: string | null;
    confirmed: boolean;
  }>(
    `select role::text, packs::text[] as packs, custom_role_id,
       payroll_approver_confirmed_at is not null as confirmed
     from public.memberships where organisation_id = $1 and user_id = $2`,
    [orgId, userId],
  );
  return rows[0] ?? null;
}

function changeRole(
  by: TestUser,
  orgId: string,
  userId: string,
  role: Role,
  customRoleId?: string,
) {
  return membershipId(orgId, userId).then((id) =>
    by.client.rpc("change_member_role", {
      p_organisation_id: orgId,
      p_membership_id: id,
      p_role: role,
      ...(customRoleId ? { p_custom_role_id: customRoleId } : {}),
    }),
  );
}

async function role(id: string) {
  const { rows } = await db.query<{ name: string; packs: string[]; archived: boolean }>(
    `select name, packs::text[] as packs, archived_at is not null as archived
     from public.custom_roles where id = $1`,
    [id],
  );
  return rows[0]!;
}

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
});

afterAll(async () => {
  await db?.end();
});

describe("who manages custom roles", () => {
  let owner: TenantUser;
  let superAdmin: TestUser;
  let orgAdmin: TestUser;
  let hr: TestUser;

  beforeAll(async () => {
    owner = await createTenantUser("cr3-who", "Custom Roles Who Ltd");
    superAdmin = await createTestUser("cr3-who-sa");
    orgAdmin = await createTestUser("cr3-who-admin");
    hr = await createTestUser("cr3-who-hr");
    await joinAs(owner, superAdmin, owner.orgId, "super_admin");
    await joinAs(owner, orgAdmin, owner.orgId, "admin");
    await joinAs(owner, hr, owner.orgId, "hr");
  });

  it("lets an owner create a role with any packs, written in a fixed order and audited", async () => {
    const id = await made(owner, owner.orgId, "  Payroll   lead ", ["finance", "hr", "finance"]);
    expect(await role(id)).toMatchObject({ name: "Payroll lead", packs: ["hr", "finance"] });
    const { rows } = await db.query(
      `select actor_id from public.audit_log
       where organisation_id = $1 and entity = 'custom_roles' and entity_id = $2`,
      [owner.orgId, id],
    );
    expect(rows).toEqual([{ actor_id: owner.id }]);
  });

  it("lets a super admin create and edit roles, but never add admin, HR or Finance", async () => {
    const id = await made(superAdmin, owner.orgId, "Site lead", ["ops_manager", "line_manager"]);
    for (const packs of [["hr"], ["finance"], ["admin"], ["line_manager", "finance"]] as Role[][]) {
      expect(
        (await create(superAdmin, owner.orgId, `Refused ${packs.join(" ")}`, packs)).error?.code,
      ).toBe("MLCU4");
      expect((await update(superAdmin, owner.orgId, id, "Site lead", packs)).error?.code).toBe(
        "MLCU4",
      );
    }
    expect(
      (await update(superAdmin, owner.orgId, id, "Site supervisor", ["line_manager"])).error,
    ).toBeNull();
    expect(await role(id)).toMatchObject({ name: "Site supervisor", packs: ["line_manager"] });

    // A role an owner gave Finance: the super admin may rename it and take Finance away, not add
    // HR.
    const pay = await made(owner, owner.orgId, "Pay desk", ["finance"]);
    expect(
      (await update(superAdmin, owner.orgId, pay, "Pay desk", ["finance", "hr"])).error?.code,
    ).toBe("MLCU4");
    expect(
      (await update(superAdmin, owner.orgId, pay, "Pay office", ["finance"])).error,
    ).toBeNull();
    expect(
      (await update(superAdmin, owner.orgId, pay, "Pay office", ["line_manager"])).error,
    ).toBeNull();
    expect(await role(pay)).toMatchObject({ packs: ["line_manager"] });
  });

  it("refuses admins, HR and other companies' owners", async () => {
    for (const by of [orgAdmin, hr]) {
      expect((await create(by, owner.orgId, "Not mine", ["line_manager"])).error?.code).toBe(
        DENIED,
      );
    }
    const id = await made(owner, owner.orgId, "Owned here", ["line_manager"]);
    const stranger = await createTenantUser("cr3-who-other", "Someone Else Ltd");
    expect((await create(stranger, owner.orgId, "Planted", ["line_manager"])).error?.code).toBe(
      DENIED,
    );
    expect((await update(stranger, owner.orgId, id, "Renamed", ["line_manager"])).error?.code).toBe(
      DENIED,
    );
    expect((await archive(stranger, owner.orgId, id)).error?.code).toBe(DENIED);
    // An id from another company is not found in this one.
    const theirs = await made(stranger, stranger.orgId, "Theirs", ["line_manager"]);
    expect(
      (await update(owner, owner.orgId, theirs, "Mine now", ["line_manager"])).error?.code,
    ).toBe("P0002");
    expect(await role(theirs)).toMatchObject({ name: "Theirs" });
  });

  it("has no direct write path, not even the secret key", async () => {
    const inserted = await admin
      .from("custom_roles")
      .insert({ organisation_id: owner.orgId, name: "Direct", packs: ["admin"] });
    expect(inserted.error).not.toBeNull();
    const own = await owner.client
      .from("custom_roles")
      .insert({ organisation_id: owner.orgId, name: "Direct", packs: ["admin"] });
    expect(own.error).not.toBeNull();
  });

  it("refuses a request from a Lira card", async () => {
    const { data } = await owner.client.auth.getSession();
    const { apiUrl, publishableKey } = loadLocalEnv();
    const card = createClient<Database>(apiUrl, publishableKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: {
        headers: {
          Authorization: `Bearer ${data.session!.access_token}`,
          "x-metalira-lira-card": randomUUID(),
        },
      },
    });
    const refused = await card.rpc("create_custom_role", {
      p_organisation_id: owner.orgId,
      p_name: "From Lira",
      p_packs: ["line_manager"],
    });
    expect(refused.error?.code).toBe(DENIED);
  });
});

describe("names and the 20-role cap", () => {
  it("keeps names unique ignoring case among roles in use, and caps roles in use at 20", async () => {
    const o = await createTenantUser("cr3-cap", "Custom Roles Cap Ltd");
    const first = await made(o, o.orgId, "Shift lead", ["line_manager"]);
    expect((await create(o, o.orgId, "SHIFT LEAD", ["line_manager"])).error?.code).toBe("MLCU1");
    const other = await made(o, o.orgId, "Other", ["line_manager"]);
    expect((await update(o, o.orgId, other, "shift lead", ["line_manager"])).error?.code).toBe(
      "MLCU1",
    );
    // Review L2: never a built-in role's name, in any case, and no format characters.
    for (const name of ["Finance", " super ADMIN ", "Supervisor", "Operations manager", "Worker"]) {
      expect((await create(o, o.orgId, name, ["line_manager"])).error?.code, name).toBe("MLCU7");
    }
    expect((await update(o, o.orgId, other, "HR", ["line_manager"])).error?.code).toBe("MLCU7");
    for (const name of ["Site\u200Blead", "Lead\u202E", "\uFEFFLead", "Lead\u{E0041}"]) {
      expect((await create(o, o.orgId, name, ["line_manager"])).error?.code, name).toBe("22023");
    }
    expect((await create(o, o.orgId, "   ", ["line_manager"])).error?.code).toBe("22023");
    expect((await create(o, o.orgId, "x".repeat(61), ["line_manager"])).error?.code).toBe("22023");
    expect((await create(o, o.orgId, "No packs", [])).error?.code).toBe("22023");
    expect((await create(o, o.orgId, "Owner pack", ["owner"])).error?.code).toBe("22023");
    expect((await create(o, o.orgId, "Super", ["super_admin"])).error?.code).toBe("22023");

    for (let i = 3; i <= 20; i += 1) await made(o, o.orgId, `Role ${i}`, ["line_manager"]);
    expect((await create(o, o.orgId, "Twenty one", ["line_manager"])).error?.code).toBe("MLCU2");
    // An archived role frees its place and its name.
    expect((await archive(o, o.orgId, first)).error).toBeNull();
    expect((await create(o, o.orgId, "Shift lead", ["line_manager"])).error).toBeNull();
    expect((await create(o, o.orgId, "Twenty two", ["line_manager"])).error?.code).toBe("MLCU2");
  });
});

describe("archiving", () => {
  it("is refused while anyone holds the role, cancels pending invites, and an archived role can't be given or edited", async () => {
    const o = await createTenantUser("cr3-arch", "Custom Roles Archive Ltd");
    const id = await made(o, o.orgId, "Night lead", ["line_manager"]);
    const holder = await createTestUser("cr3-arch-holder");
    await joinAs(o, holder, o.orgId, "custom", id);
    expect(await member(o.orgId, holder.id)).toMatchObject({
      role: "custom",
      packs: ["line_manager"],
      custom_role_id: id,
    });
    const pending = await createTestUser("cr3-arch-pending");
    const { data: token } = await invite(o, o.orgId, pending.email, "custom", id);

    expect((await archive(o, o.orgId, id)).error?.code).toBe("MLCU3");
    expect(await role(id)).toMatchObject({ archived: false });

    // Moved to another role first, then archived.
    expect((await changeRole(o, o.orgId, holder.id, "line_manager")).error).toBeNull();
    expect((await archive(o, o.orgId, id)).error).toBeNull();
    expect(await role(id)).toMatchObject({ archived: true });
    // Archiving again is a no-op.
    expect((await archive(o, o.orgId, id)).error).toBeNull();

    // The pending invite was cancelled.
    const accepted = await pending.client.rpc("accept_membership_invite", { p_token: token! });
    expect(accepted.error?.code).toBe("MLTM5");

    // Can't be given or edited now.
    expect((await changeRole(o, o.orgId, holder.id, "custom", id)).error?.code).toBe("22023");
    const late = await createTestUser("cr3-arch-late");
    expect((await invite(o, o.orgId, late.email, "custom", id)).error?.code).toBe("22023");
    expect((await update(o, o.orgId, id, "Night lead", ["line_manager"])).error?.code).toBe(
      "MLCU6",
    );
  });
});

describe("editing a role", () => {
  it("moves every holder's packs and tells owners about sensitive packs gained", async () => {
    const o = await createTenantUser("cr3-edit", "Custom Roles Edit Ltd");
    const id = await made(o, o.orgId, "Coordinator", ["ops_manager"]);
    const a = await createTestUser("cr3-edit-a");
    const b = await createTestUser("cr3-edit-b");
    await joinAs(o, a, o.orgId, "custom", id);
    await joinAs(o, b, o.orgId, "custom", id);
    expect((await update(o, o.orgId, id, "Coordinator", ["ops_manager", "hr"])).error).toBeNull();
    for (const who of [a, b]) {
      expect(await member(o.orgId, who.id)).toMatchObject({
        packs: ["hr", "ops_manager"],
        // An owner's edit: HR counts as confirmed.
        confirmed: true,
      });
    }
    const { rows } = await db.query(
      `select member_user_id, pack::text, actor_id, needs_payroll_confirmation
       from public.role_grant_notices where organisation_id = $1 order by member_user_id`,
      [o.orgId],
    );
    expect(rows).toEqual(
      [a.id, b.id].sort().map((id) => ({
        member_user_id: id,
        pack: "hr",
        actor_id: o.id,
        needs_payroll_confirmation: false,
      })),
    );
  });

  it("refuses an edit that would leave a payroll run in review with no approver but its preparer", async () => {
    const o = await createTenantUser("cr3-run", "Custom Roles Run Ltd");
    const id = await made(o, o.orgId, "Pay approver", ["finance"]);
    const fin = await createTestUser("cr3-run-fin");
    await joinAs(o, fin, o.orgId, "custom", id);
    expect(await member(o.orgId, fin.id)).toMatchObject({ confirmed: true });
    // The owner prepared and submitted it: the custom Finance member is its only approver.
    const run = await seedSubmittedRun(admin, o);
    const refused = await update(o, o.orgId, id, "Pay approver", ["hr"]);
    expect(refused.error?.code).toBe("MLCU5");
    expect(await member(o.orgId, fin.id)).toMatchObject({ packs: ["finance"] });
    // A rename keeps Finance: fine.
    expect((await update(o, o.orgId, id, "Pay sign-off", ["finance"])).error).toBeNull();

    // With another approver (a built-in Finance member), the edit goes through.
    const other = await createTestUser("cr3-run-other");
    await joinAs(o, other, o.orgId, "finance");
    expect((await update(o, o.orgId, id, "Pay sign-off", ["hr"])).error).toBeNull();
    await approveRun(admin, o.orgId, run.runId, other);
  });
});

describe("an owner's invite to a role that gains HR or Finance (re-review L-A)", () => {
  let o: TenantUser;

  beforeAll(async () => {
    o = await createTenantUser("cr3-la", "Custom Roles Invite Ltd");
  });

  async function inviteThenGain(label: string, gain: (roleId: string) => Promise<void>) {
    const id = await made(o, o.orgId, `Desk ${label}`, ["ops_manager"]);
    const person = await createTestUser(`cr3-la-${label}`);
    const { data: token, error } = await invite(o, o.orgId, person.email, "custom", id);
    expect(error).toBeNull();
    const { rows } = await db.query(
      `select custom_role_packs::text[] as packs from public.membership_invites
       where organisation_id = $1 and email = $2 and accepted_at is null and revoked_at is null`,
      [o.orgId, person.email.toLowerCase()],
    );
    expect(rows).toEqual([{ packs: ["ops_manager"] }]);
    await gain(id);
    return { id, person, token: token! };
  }

  it("leaves the member unconfirmed when the role gained Finance by a path that skipped the owner rule", async () => {
    const { person, token } = await inviteThenGain("planted", async (id) => {
      // As if a super admin had added it (refused since CR.3, MLCU4) or an earlier path had.
      await db.query(
        "update public.custom_roles set packs = '{ops_manager,finance}' where id = $1",
        [id],
      );
    });
    expect(
      (await person.client.rpc("accept_membership_invite", { p_token: token })).error,
    ).toBeNull();
    expect(await member(o.orgId, person.id)).toMatchObject({
      packs: ["ops_manager", "finance"],
      confirmed: false,
    });
    // The owners' notice says it waits for an owner.
    const { rows } = await db.query(
      `select needs_payroll_confirmation from public.role_grant_notices
       where organisation_id = $1 and member_user_id = $2 and pack = 'finance'`,
      [o.orgId, person.id],
    );
    expect(rows).toEqual([{ needs_payroll_confirmation: true }]);
    // Until an owner confirms, they can't approve payroll.
    const run = await seedSubmittedRun(admin, o);
    const clock = await admin.rpc("payroll_clock");
    await admin.rpc("record_payroll_approval_check", {
      p_organisation_id: o.orgId,
      p_run_id: run.runId,
      p_actor: person.id,
      p_inputs_sha256: "0".repeat(64),
      p_read_started_at: clock.data!,
    });
    const refused = await person.client.rpc("approve_payroll_run", {
      p_organisation_id: o.orgId,
      p_run_id: run.runId,
    });
    expect(refused.error?.code).toBe("MLCR6");
    // An owner confirms: then it counts.
    const confirmed = await o.client.rpc("confirm_payroll_approver", {
      p_organisation_id: o.orgId,
      p_membership_id: await membershipId(o.orgId, person.id),
    });
    expect(confirmed.error).toBeNull();
    expect(await member(o.orgId, person.id)).toMatchObject({ confirmed: true });
  });

  it("leaves the member unconfirmed when an owner adds HR after the invite went", async () => {
    const { person, token } = await inviteThenGain("owner-edit", async (id) => {
      expect(
        (await update(o, o.orgId, id, (await role(id)).name, ["ops_manager", "hr"])).error,
      ).toBeNull();
    });
    expect(
      (await person.client.rpc("accept_membership_invite", { p_token: token })).error,
    ).toBeNull();
    expect(await member(o.orgId, person.id)).toMatchObject({ confirmed: false });
  });

  it("counts as confirmed when the role held Finance when the invite was sent, or an owner resent it after", async () => {
    const id = await made(o, o.orgId, "Pay desk", ["finance"]);
    const person = await createTestUser("cr3-la-held");
    await joinAs(o, person, o.orgId, "custom", id);
    expect(await member(o.orgId, person.id)).toMatchObject({ confirmed: true });

    const { id: gained, person: resent } = await inviteThenGain("resent", async (roleId) => {
      expect(
        (await update(o, o.orgId, roleId, (await role(roleId)).name, ["ops_manager", "finance"]))
          .error,
      ).toBeNull();
    });
    const { data: row } = await admin
      .from("membership_invites")
      .select("id")
      .eq("organisation_id", o.orgId)
      .eq("email", resent.email.toLowerCase())
      .is("accepted_at", null)
      .is("revoked_at", null)
      .single();
    const again = await o.client.rpc("resend_membership_invite", {
      p_organisation_id: o.orgId,
      p_invite_id: row!.id,
    });
    expect(again.error).toBeNull();
    const { rows } = await db.query(
      "select custom_role_packs::text[] as packs from public.membership_invites where id = $1",
      [row!.id],
    );
    expect([...(rows[0] as { packs: string[] }).packs].sort()).toEqual(["finance", "ops_manager"]);
    expect(
      (await resent.client.rpc("accept_membership_invite", { p_token: again.data![0]!.token }))
        .error,
    ).toBeNull();
    expect(await member(o.orgId, resent.id)).toMatchObject({
      custom_role_id: gained,
      confirmed: true,
    });
  });
});

describe("the admin pack in a custom role (owner decision 3)", () => {
  it("makes its holders team managers, who give operations and line manager roles but not custom ones", async () => {
    const o = await createTenantUser("cr3-adm", "Custom Roles Admin Ltd");
    const sa = await createTestUser("cr3-adm-sa");
    await joinAs(o, sa, o.orgId, "super_admin");
    expect((await create(sa, o.orgId, "Office admin", ["admin"])).error?.code).toBe("MLCU4");
    const id = await made(o, o.orgId, "Office admin", ["admin", "line_manager"]);
    const holder = await createTestUser("cr3-adm-holder");
    await joinAs(o, holder, o.orgId, "custom", id);

    const lm = await createTestUser("cr3-adm-lm");
    await joinAs(holder, lm, o.orgId, "line_manager");
    expect((await member(o.orgId, lm.id))?.role).toBe("line_manager");
    expect((await changeRole(holder, o.orgId, lm.id, "ops_manager")).error).toBeNull();

    const other = await createTestUser("cr3-adm-other");
    expect((await invite(holder, o.orgId, other.email, "custom", id)).error?.code).toBe(DENIED);
    expect((await invite(holder, o.orgId, other.email, "hr")).error?.code).toBe(DENIED);
    expect((await create(holder, o.orgId, "Made by admin", ["line_manager"])).error?.code).toBe(
      DENIED,
    );
  });
});
