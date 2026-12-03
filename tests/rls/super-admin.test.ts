/**
 * Slice CR.2 (docs/ROLES.md): the super admin against the real database.
 *
 * - Only a strict owner makes, changes or removes a super admin (any single owner, alone). A
 *   super admin can't make another, can't change or remove another, and can't change themselves.
 * - A super admin gives, changes and takes away admin, HR and finance, as an owner does.
 * - Strictly owner-only, refused to a super admin: owner changes, the company Lira switch, the
 *   owner's single-approver import, the first company bank account during setup and the solo
 *   company-bank path.
 * - A super admin counts as a second approver (payroll and the company bank account), which
 *   closes the solo path, but never approves what they prepared.
 * - A super admin records the tax adviser's and the accountant's confirmations, and reads the
 *   whole audit log, payroll included.
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Database } from "@/types/db";

import { seedPayrollRun, SHA } from "./helpers/payroll";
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

const DENIED = "42501";
const SUPER_ADMIN_PACKS = ["super_admin", "admin", "hr", "finance", "ops_manager", "line_manager"];

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let superAdmin: TestUser;
let superAdmin2: TestUser;
let orgAdmin: TestUser;

async function membershipId(userId: string, orgId = owner.orgId): Promise<string> {
  const { data, error } = await admin
    .from("memberships")
    .select("id")
    .eq("user_id", userId)
    .eq("organisation_id", orgId)
    .single();
  if (error) throw new Error(error.message);
  return data.id;
}

async function memberOf(userId: string, orgId = owner.orgId) {
  const { data } = await admin
    .from("memberships")
    .select("role, packs")
    .eq("user_id", userId)
    .eq("organisation_id", orgId)
    .maybeSingle();
  return data ?? null;
}

function invite(by: TestUser, email: string, role: Role, orgId = owner.orgId) {
  return by.client.rpc("create_membership_invite", {
    p_organisation_id: orgId,
    p_email: email,
    p_role: role,
  });
}

async function joinAs(by: TestUser, user: TestUser, role: Role, orgId = owner.orgId) {
  const { data: token, error } = await invite(by, user.email, role, orgId);
  expect(error).toBeNull();
  expect((await user.client.rpc("accept_membership_invite", { p_token: token! })).error).toBeNull();
}

function changeRole(by: TestUser, target: string, role: Role) {
  return membershipId(target).then((id) =>
    by.client.rpc("change_member_role", {
      p_organisation_id: owner.orgId,
      p_membership_id: id,
      p_role: role,
    }),
  );
}

/** Runs `sql` as `userId` with a trusted session, inside a rolled-back transaction. */
async function asUser<T>(userId: string, sql: string, params: unknown[]): Promise<T> {
  await db.query("begin");
  try {
    await db.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify({ sub: userId, role: "authenticated", amr: [{ method: "otp" }] }),
    ]);
    const { rows } = await db.query(sql, params);
    return rows[0]!.v as T;
  } finally {
    await db.query("rollback");
  }
}

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("sa-owner", "Super Admin Ltd");
  superAdmin = await createTestUser("sa-one", "Sade Super");
  superAdmin2 = await createTestUser("sa-two", "Tunde Super");
  orgAdmin = await createTestUser("sa-admin", "Ada Admin");
  await joinAs(owner, superAdmin, "super_admin");
  await joinAs(owner, superAdmin2, "super_admin");
  await joinAs(owner, orgAdmin, "admin");
});

afterAll(async () => {
  await db?.end();
});

describe("making a super admin", () => {
  it("is done by a single owner alone, and gives the super admin packs", async () => {
    const member = await memberOf(superAdmin.id);
    expect(member?.role).toBe("super_admin");
    expect([...(member?.packs ?? [])].sort()).toEqual([...SUPER_ADMIN_PACKS].sort());
  });

  it("is refused to a super admin and to an admin, for invites and role changes", async () => {
    for (const by of [superAdmin, orgAdmin]) {
      const invitee = await createTestUser("sa-refused");
      expect((await invite(by, invitee.email, "super_admin")).error?.code).toBe(DENIED);
    }
    const ops = await createTestUser("sa-ops");
    await joinAs(owner, ops, "ops_manager");
    expect((await changeRole(superAdmin, ops.id, "super_admin")).error?.code).toBe(DENIED);
    expect((await changeRole(orgAdmin, ops.id, "super_admin")).error?.code).toBe(DENIED);
    expect((await memberOf(ops.id))?.role).toBe("ops_manager");
    // Owners are never invited here: an owner invite is an owner change (refused below).
    const ownerInvitee = await createTestUser("sa-owner-inv");
    expect((await invite(superAdmin, ownerInvitee.email, "owner")).error?.code).toBe("22023");
  });

  it("can't be accepted when a super admin made the invite", async () => {
    // Planted as a super admin's invite for another super admin (the token's hash, as the
    // function does), as if made before the rule or by a path that skipped it.
    const invitee = await createTestUser("sa-planted");
    const token = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
    await db.query(
      `insert into public.membership_invites (organisation_id, email, role, token_hash, created_by)
       values ($1, $2, 'super_admin', encode(extensions.digest($3, 'sha256'), 'hex'), $4)`,
      [owner.orgId, invitee.email.toLowerCase(), token, superAdmin.id],
    );
    const accepted = await invitee.client.rpc("accept_membership_invite", { p_token: token });
    expect(accepted.error?.code).toBe(DENIED);
    expect(await memberOf(invitee.id)).toBeNull();
  });
});

describe("a super admin and the team", () => {
  it("gives, changes and takes away admin, HR and finance", async () => {
    const invitee = await createTestUser("sa-fin");
    await joinAs(superAdmin, invitee, "finance");
    expect((await memberOf(invitee.id))?.role).toBe("finance");
    expect((await changeRole(superAdmin, invitee.id, "hr")).error).toBeNull();
    expect((await changeRole(superAdmin, invitee.id, "admin")).error).toBeNull();
    expect((await memberOf(invitee.id))?.role).toBe("admin");
    const removed = await superAdmin.client.rpc("remove_member", {
      p_organisation_id: owner.orgId,
      p_membership_id: await membershipId(invitee.id),
    });
    expect(removed.error).toBeNull();
    expect(await memberOf(invitee.id)).toBeNull();
  });

  it("can't change or remove another super admin, or themselves; an owner can", async () => {
    expect((await changeRole(superAdmin, superAdmin2.id, "finance")).error?.code).toBe(DENIED);
    const removed = await superAdmin.client.rpc("remove_member", {
      p_organisation_id: owner.orgId,
      p_membership_id: await membershipId(superAdmin2.id),
    });
    expect(removed.error?.code).toBe(DENIED);
    expect((await changeRole(superAdmin, superAdmin.id, "finance")).error?.code).toBe("MLTM6");
    expect((await memberOf(superAdmin2.id))?.role).toBe("super_admin");

    // An admin can't touch a super admin either.
    expect((await changeRole(orgAdmin, superAdmin2.id, "ops_manager")).error?.code).toBe(DENIED);

    // An owner alone changes a super admin back, then makes them one again.
    expect((await changeRole(owner, superAdmin2.id, "finance")).error).toBeNull();
    expect((await memberOf(superAdmin2.id))?.packs).toEqual(["finance"]);
    expect((await changeRole(owner, superAdmin2.id, "super_admin")).error).toBeNull();
    expect((await memberOf(superAdmin2.id))?.role).toBe("super_admin");
  });

  it("can't cancel an owner's super admin invite; an owner can", async () => {
    const invitee = await createTestUser("sa-cancel");
    expect((await invite(owner, invitee.email, "super_admin")).error).toBeNull();
    const { data } = await admin
      .from("membership_invites")
      .select("id")
      .eq("organisation_id", owner.orgId)
      .eq("email", invitee.email.toLowerCase())
      .is("revoked_at", null)
      .single();
    for (const fn of ["resend_membership_invite", "revoke_membership_invite"] as const) {
      const { error } = await superAdmin.client.rpc(fn, {
        p_organisation_id: owner.orgId,
        p_invite_id: data!.id,
      });
      expect(error?.code).toBe(DENIED);
    }
    const revoked = await owner.client.rpc("revoke_membership_invite", {
      p_organisation_id: owner.orgId,
      p_invite_id: data!.id,
    });
    expect(revoked.error).toBeNull();
  });
});

describe("what stays strictly the owner's", () => {
  it("refuses owner changes and the company Lira switch", async () => {
    const owners = await superAdmin.client.rpc("request_owner_change", {
      p_organisation_id: owner.orgId,
      p_kind: "add",
      p_membership_id: await membershipId(orgAdmin.id),
    });
    expect(owners.error?.code).toBe(DENIED);
    const lira = await superAdmin.client.rpc("set_company_lira", {
      p_organisation_id: owner.orgId,
      p_enabled: true,
    });
    expect(lira.error?.code).toBe(DENIED);
  });

  it("keeps the single-approver import to the owner", async () => {
    const sql = "select private.import_single_approver($1, gen_random_uuid()) as v";
    expect(await asUser<boolean>(owner.id, sql, [owner.orgId])).toBe(true);
    expect(await asUser<boolean>(superAdmin.id, sql, [owner.orgId])).toBe(false);
  });

  it("closes the solo company-bank path, and can't use it", async () => {
    const blocker = "select private.solo_bank_change_blocker($1, $2) as v";
    expect((await db.query(blocker, [owner.orgId, owner.id])).rows[0].v).toBe("other_approver");
    expect((await db.query(blocker, [owner.orgId, superAdmin.id])).rows[0].v).toBe("not_owner");

    // An owner whose only other manager is a super admin: closed too.
    const solo = await createTenantUser("sa-solo", "Solo Path Ltd");
    const sa = await createTestUser("sa-solo-sa");
    expect((await db.query(blocker, [solo.orgId, solo.id])).rows[0].v).not.toBe("other_approver");
    await joinAs(solo, sa, "super_admin", solo.orgId);
    expect((await db.query(blocker, [solo.orgId, solo.id])).rows[0].v).toBe("other_approver");
    const count = await db.query("select private.company_bank_approver_count($1) as v", [
      solo.orgId,
    ]);
    expect(count.rows[0].v).toBe(2);
  });
});

describe("a super admin as a second approver", () => {
  it("approves a run the owner prepared, never one they prepared", async () => {
    const o = await createTenantUser("sa-pay", "Super Admin Payroll Ltd");
    const sa = await createTestUser("sa-pay-sa");
    await joinAs(o, sa, "super_admin", o.orgId);
    const run = await seedPayrollRun(admin, o, { submit: true });
    const { data: clock } = await admin.rpc("payroll_clock");
    const check = (actor: string, runId: string, orgId: string) =>
      admin.rpc("record_payroll_approval_check", {
        p_organisation_id: orgId,
        p_run_id: runId,
        p_actor: actor,
        p_inputs_sha256: SHA,
        p_read_started_at: clock!,
      });
    expect((await check(sa.id, run.runId, o.orgId)).error).toBeNull();
    const approved = await sa.client.rpc("approve_payroll_run", {
      p_organisation_id: o.orgId,
      p_run_id: run.runId,
    });
    expect(approved.error).toBeNull();
    const { data: done } = await admin
      .from("payroll_runs")
      .select("status, approved_by")
      .eq("id", run.runId)
      .single();
    expect(done).toEqual({ status: "approved", approved_by: sa.id });

    // Prepared by a super admin: they can't approve it; the owner can.
    const o2 = await createTenantUser("sa-prep", "Super Admin Prepares Ltd");
    const sa2 = await createTestUser("sa-prep-sa");
    await joinAs(o2, sa2, "super_admin", o2.orgId);
    const own = await seedPayrollRun(admin, { ...sa2, orgId: o2.orgId }, { submit: true });
    const { data: clock2 } = await admin.rpc("payroll_clock");
    expect(
      (
        await admin.rpc("record_payroll_approval_check", {
          p_organisation_id: o2.orgId,
          p_run_id: own.runId,
          p_actor: sa2.id,
          p_inputs_sha256: SHA,
          p_read_started_at: clock2!,
        })
      ).error,
    ).toBeNull();
    const refused = await sa2.client.rpc("approve_payroll_run", {
      p_organisation_id: o2.orgId,
      p_run_id: own.runId,
    });
    expect(refused.error?.code).toBe("MLPRE");
    expect(
      (
        await admin.rpc("record_payroll_approval_check", {
          p_organisation_id: o2.orgId,
          p_run_id: own.runId,
          p_actor: o2.id,
          p_inputs_sha256: SHA,
          p_read_started_at: clock2!,
        })
      ).error,
    ).toBeNull();
    const byOwner = await o2.client.rpc("approve_payroll_run", {
      p_organisation_id: o2.orgId,
      p_run_id: own.runId,
    });
    expect(byOwner.error).toBeNull();
  });
});

describe("confirmations and the audit log", () => {
  it("lets a super admin record the accountant's confirmation; an admin can't", async () => {
    const refused = await orgAdmin.client.rpc("confirm_billing_accountant", {
      p_organisation_id: owner.orgId,
      p_note: "Confirmed",
    });
    expect(refused.error?.code).toBe(DENIED);
    const ok = await superAdmin.client.rpc("confirm_billing_accountant", {
      p_organisation_id: owner.orgId,
      p_note: "Confirmed by our accountant on 3 Dec 2026",
    });
    expect(ok.error).toBeNull();
  });

  it("lets a super admin past the owner check on the tax adviser's confirmation", async () => {
    // No such rule set: refused for what it names, not for who asks.
    const { error } = await superAdmin.client.rpc("confirm_tax_rule_set", {
      p_organisation_id: owner.orgId,
      p_rule_set_id: crypto.randomUUID(),
      p_note: "Confirmed by our tax adviser",
    });
    expect(error?.code).not.toBe(DENIED);
    const admins = await orgAdmin.client.rpc("confirm_tax_rule_set", {
      p_organisation_id: owner.orgId,
      p_rule_set_id: crypto.randomUUID(),
      p_note: "Confirmed by our tax adviser",
    });
    expect(admins.error?.code).toBe(DENIED);
  });

  it("shows a super admin the whole audit log, payroll included; an admin the rest", async () => {
    const { rows } = await db.query<{ id: string }>(
      `insert into public.audit_log (organisation_id, action, entity)
       values ($1, 'payroll.test_seen', 'payroll_runs'), ($1, 'test.seen', 'test')
       returning id`,
      [owner.orgId],
    );
    const ids = rows.map((r) => r.id);
    const seen = async (client: Client) => {
      const { data, error } = await client.from("audit_log").select("action").in("id", ids);
      expect(error).toBeNull();
      return (data ?? []).map((r) => r.action).sort();
    };
    expect(await seen(superAdmin.client)).toEqual(["payroll.test_seen", "test.seen"]);
    expect(await seen(owner.client)).toEqual(["payroll.test_seen", "test.seen"]);
    expect(await seen(orgAdmin.client)).toEqual(["test.seen"]);
  });
});
