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
import { randomBytes, randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createClient } from "@supabase/supabase-js";

import type { Database } from "@/types/db";

import { makeLookup } from "./helpers/bank-lookup";
import { approveRun, download, makeBatch, release, seedSubmittedRun } from "./helpers/payout";
import { seedPayrollRun, SHA } from "./helpers/payroll";
import {
  adminClient,
  createTenantUser,
  createTestUser,
  loadLocalEnv,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
  liveClaims,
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
      await liveClaims(db, { sub: userId, role: "authenticated", amr: [{ method: "otp" }] }),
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
       values ($1, 'payroll.test_seen', 'payroll_runs'), ($1, 'test.seen', 'clients')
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

describe("the approver clock and departures (CR.2 review)", () => {
  /** Raises a company bank account request as `by`, with a resolved name lookup. */
  async function requestAccount(orgId: string, by: TestUser, last4: string) {
    const lookup = await makeLookup(admin, {
      orgId,
      userId: by.id,
      purpose: "company_bank",
      last4,
    });
    const { data, error } = await by.client.rpc("request_org_bank_account", {
      p_organisation_id: orgId,
      p_id: randomUUID(),
      p_bank_name: "GTBank",
      p_account_name: "Super Admin Bank Ltd",
      p_bank_account_enc: `\\x${randomBytes(48).toString("hex")}`,
      p_bank_account_last4: last4,
      p_bank_code: lookup.bankCode,
      p_bank_lookup_id: lookup.id,
      p_bank_account_digest: lookup.digest,
      p_name_check: "match",
    });
    expect(error).toBeNull();
    return data![0]!;
  }

  it("starts the clock when an admin is made a super admin, so their approval gets the 7-day hold", async () => {
    const o = await createTenantUser("sa-clock", "Super Admin Clock Ltd");
    const adm = await createTestUser("sa-clock-admin");
    await joinAs(o, adm, "admin", o.orgId);
    // A long-standing owner and admin: joined 30 days ago.
    await db.query("begin");
    try {
      await db.query(
        "alter table public.memberships disable trigger memberships_set_approver_since",
      );
      await db.query(
        `update public.memberships
         set created_at = now() - interval '30 days',
           approver_since = case when role::text = 'owner' then now() - interval '30 days' end
         where organisation_id = $1`,
        [o.orgId],
      );
      await db.query(
        "alter table public.memberships enable always trigger memberships_set_approver_since",
      );
      await db.query("commit");
    } catch (error) {
      await db.query("rollback");
      throw error;
    }
    // The first account during setup is the owner's alone; then setup is done.
    expect((await requestAccount(o.orgId, o, "1101")).status).toBe("active");
    await db.query("update public.organisations set setup_completed_at = now() where id = $1", [
      o.orgId,
    ]);

    const id = await membershipId(adm.id, o.orgId);
    expect(
      (
        await o.client.rpc("change_member_role", {
          p_organisation_id: o.orgId,
          p_membership_id: id,
          p_role: "super_admin",
        })
      ).error,
    ).toBeNull();
    const { rows } = await db.query<{ fresh: boolean }>(
      "select approver_since > now() - interval '5 minutes' as fresh from public.memberships where id = $1",
      [id],
    );
    expect(rows[0]!.fresh).toBe(true);

    const pending = await requestAccount(o.orgId, o, "2202");
    expect(pending.status).toBe("pending");
    const { data, error } = await adm.client.rpc("decide_org_bank_account", {
      p_organisation_id: o.orgId,
      p_id: pending.id,
      p_decision: "approve",
    });
    expect(error).toBeNull();
    expect(data![0]!.status).toBe("approved");
    const held = await db.query<{ hold: boolean; seven: boolean }>(
      `select new_approver_hold as hold, applies_after - decided_at = interval '7 days' as seven
       from public.organisation_bank_accounts where id = $1`,
      [pending.id],
    );
    expect(held.rows[0]).toEqual({ hold: true, seven: true });
  });

  it("closes the solo path for 30 days when a super admin is removed", async () => {
    const o = await createTenantUser("sa-left", "Super Admin Left Ltd");
    const sa = await createTestUser("sa-left-sa");
    await joinAs(o, sa, "super_admin", o.orgId);
    expect(
      (
        await o.client.rpc("remove_member", {
          p_organisation_id: o.orgId,
          p_membership_id: await membershipId(sa.id, o.orgId),
        })
      ).error,
    ).toBeNull();
    const blocker = await db.query("select private.solo_bank_change_blocker($1, $2) as v", [
      o.orgId,
      o.id,
    ]);
    expect(blocker.rows[0].v).toBe("approver_left");
    const { rows } = await db.query<{ old_role: string; new_role: string | null }>(
      `select old_role, new_role from private.company_bank_approver_departures
       where organisation_id = $1 and user_id = $2`,
      [o.orgId, sa.id],
    );
    expect(rows).toEqual([{ old_role: "super_admin", new_role: null }]);
  });

  it("refuses a super admin releasing a payout for a run they prepared", async () => {
    const o = await createTenantUser("sa-payout", "Super Admin Payout Ltd");
    const sa = await createTestUser("sa-payout-sa");
    await joinAs(o, sa, "super_admin", o.orgId);
    const run = await seedSubmittedRun(admin, { ...sa, orgId: o.orgId });
    await approveRun(admin, o.orgId, run.runId, o);
    // The owner approved it and makes the file; the super admin prepared it, so can't release.
    const made = await makeBatch(admin, o.client, o.orgId, run.runId);
    expect(made.error).toBeNull();
    const own = await release(sa.client, o.orgId, run.runId, made.batchId);
    expect(own.error?.code).toBe("MLBF8");
  });
});

describe("owners hear about every sensitive grant (CR.2 review M1)", () => {
  const notices = async (orgId: string, userId: string) =>
    (
      await db.query<{ pack: string; actor_id: string | null }>(
        `select pack::text, actor_id from public.role_grant_notices
         where organisation_id = $1 and member_user_id = $2 order by created_at, pack`,
        [orgId, userId],
      )
    ).rows;

  it("records them in the database, even when the RPC is called directly", async () => {
    const o = await createTenantUser("sa-notice", "Super Admin Notice Ltd");
    const ops = await createTestUser("sa-notice-ops");
    await joinAs(o, ops, "ops_manager", o.orgId);
    expect(await notices(o.orgId, ops.id)).toEqual([]);
    const change = (role: Role) =>
      membershipId(ops.id, o.orgId).then((id) =>
        o.client.rpc("change_member_role", {
          p_organisation_id: o.orgId,
          p_membership_id: id,
          p_role: role,
        }),
      );
    expect((await change("line_manager")).error).toBeNull();
    expect(await notices(o.orgId, ops.id)).toEqual([]);
    expect((await change("finance")).error).toBeNull();
    expect(await notices(o.orgId, ops.id)).toEqual([{ pack: "finance", actor_id: o.id }]);
    expect((await change("super_admin")).error).toBeNull();
    expect(await notices(o.orgId, ops.id)).toEqual([
      { pack: "finance", actor_id: o.id },
      { pack: "super_admin", actor_id: o.id },
    ]);

    // Accepting an invite records it too.
    const invitee = await createTestUser("sa-notice-inv");
    await joinAs(o, invitee, "hr", o.orgId);
    // The giver is the inviter (the membership's created_by), not the person accepting.
    expect(await notices(o.orgId, invitee.id)).toEqual([{ pack: "hr", actor_id: o.id }]);

    // Owners read them; nobody signed in writes or changes them.
    const { data } = await o.client
      .from("role_grant_notices")
      .select("pack")
      .eq("member_user_id", ops.id);
    expect((data ?? []).length).toBe(2);
    const forged = await o.client
      .from("role_grant_notices")
      .insert({ organisation_id: o.orgId, member_user_id: ops.id, pack: "admin" });
    expect(forged.error?.code).toBe(DENIED);
    const marked = await o.client.rpc("mark_role_grant_notice_sent", { p_id: randomUUID() });
    expect(marked.error?.code).toBe(DENIED);
  });
});

describe("self-onboarding a manager (CR.2 review L4)", () => {
  it("is approved by someone other than the super admin who invited them; an owner still may", async () => {
    const o = await createTenantUser("sa-onb", "Super Admin Onboarding Ltd");
    const sa = await createTestUser("sa-onb-sa");
    await joinAs(o, sa, "super_admin", o.orgId);
    const invitee = async (by: TestUser, label: string) => {
      const person = await createTestUser(label, "Ngozi Eze");
      const { data, error } = await by.client.rpc("create_self_onboarding_invite", {
        p_organisation_id: o.orgId,
        p_email: person.email,
        p_role: "finance",
        p_on_payroll: false,
      });
      expect(error).toBeNull();
      const row = data![0]!;
      const sent = await admin.rpc("submit_self_onboarding", {
        p_token: row.token,
        p_user_id: person.id,
        p_details: { first_name: "Ngozi", last_name: "Eze", phone: "08031112222" } as never,
      });
      expect(sent.error).toBeNull();
      return row.invite_id;
    };
    const approve = (by: TestUser, id: string) =>
      by.client.rpc("approve_self_onboarding", { p_organisation_id: o.orgId, p_invite_id: id });

    const bySa = await invitee(sa, "sa-onb-1");
    expect((await approve(sa, bySa)).error?.code).toBe("MLSOA");
    expect((await approve(o, bySa)).error).toBeNull();

    // An owner who invited still approves alone, as before.
    const byOwner = await invitee(o, "sa-onb-2");
    expect((await approve(o, byOwner)).error).toBeNull();
  });
});

describe("Finance a super admin gives waits for an owner before payroll (owner, 3 Dec 2026)", () => {
  const confirmation = async (orgId: string, userId: string) =>
    (
      await db.query<{ at: Date | null; by: string | null }>(
        `select payroll_approver_confirmed_at as at, payroll_approver_confirmed_by as by
         from public.memberships where organisation_id = $1 and user_id = $2`,
        [orgId, userId],
      )
    ).rows[0];
  const confirm = (by: TestUser, orgId: string, id: string) =>
    by.client.rpc("confirm_payroll_approver", { p_organisation_id: orgId, p_membership_id: id });
  const tryApprove = async (orgId: string, runId: string, approver: TestUser) => {
    const { data: clock } = await admin.rpc("payroll_clock");
    expect(
      (
        await admin.rpc("record_payroll_approval_check", {
          p_organisation_id: orgId,
          p_run_id: runId,
          p_actor: approver.id,
          p_inputs_sha256: SHA,
          p_read_started_at: clock!,
        })
      ).error,
    ).toBeNull();
    return approver.client.rpc("approve_payroll_run", {
      p_organisation_id: orgId,
      p_run_id: runId,
    });
  };

  it("refuses approval until an owner confirms; then it works at once", async () => {
    const o = await createTenantUser("sa-conf", "Super Admin Confirm Ltd");
    const sa = await createTestUser("sa-conf-sa");
    const fin = await createTestUser("sa-conf-fin");
    await joinAs(o, sa, "super_admin", o.orgId);
    await joinAs(sa, fin, "finance", o.orgId);
    expect(await confirmation(o.orgId, fin.id)).toEqual({ at: null, by: null });
    const { rows: notice } = await db.query<{ needs: boolean }>(
      `select needs_payroll_confirmation as needs from public.role_grant_notices
       where organisation_id = $1 and member_user_id = $2 and pack = 'finance'`,
      [o.orgId, fin.id],
    );
    expect(notice).toEqual([{ needs: true }]);

    const run = await seedSubmittedRun(admin, o);
    const refused = await tryApprove(o.orgId, run.runId, fin);
    expect(refused.error?.code).toBe("MLCR6");
    expect(refused.error?.message).toBe(
      "An owner needs to confirm your Finance access before you can approve, return, reverse or release payroll, or confirm a bank file went to the bank.",
    );
    // Return, reverse and a reversal's approval are refused the same way.
    for (const [fn, args] of [
      ["return_payroll_run", { p_reason: "Check the overtime" }],
      ["reverse_payroll_run", { p_reason: "Wrong month", p_not_uploaded: false }],
      ["approve_payroll_reversal", { p_not_uploaded: false }],
    ] as const) {
      const r = await fin.client.rpc(
        fn as "return_payroll_run",
        {
          p_organisation_id: o.orgId,
          p_run_id: run.runId,
          ...args,
        } as never,
      );
      expect(r.error?.code, fn).toBe("MLCR6");
    }

    // Only a strict owner confirms: not the super admin, not the person themselves.
    const id = await membershipId(fin.id, o.orgId);
    expect((await confirm(sa, o.orgId, id)).error?.code).toBe(DENIED);
    expect((await confirm(fin, o.orgId, id)).error?.code).toBe(DENIED);
    // Nor the secret key, directly.
    const forged = await admin
      .from("memberships")
      .update({ payroll_approver_confirmed_at: new Date().toISOString() })
      .eq("id", id);
    expect(forged.error?.code).toBe(DENIED);
    expect(await confirmation(o.orgId, fin.id)).toEqual({ at: null, by: null });

    const since = async () =>
      (
        await db.query<{ at: Date | null }>(
          "select approver_since as at from public.memberships where id = $1",
          [id],
        )
      ).rows[0]!.at;
    const sinceBefore = await since();
    const audited = async () =>
      Number(
        (
          await db.query<{ n: string }>(
            `select count(*) as n from public.audit_log
             where organisation_id = $1 and entity = 'memberships' and entity_id = $2`,
            [o.orgId, id],
          )
        ).rows[0]!.n,
      );
    const before = await audited();
    const confirmed = await confirm(o, o.orgId, id);
    expect(confirmed.error).toBeNull();
    expect(await audited()).toBe(before + 1);
    expect((await confirmation(o.orgId, fin.id))?.by).toBe(o.id);
    // Confirming doesn't move the bank-account approver clock (the 7-day hold is unchanged).
    expect(await since()).toEqual(sinceBefore);
    expect((await tryApprove(o.orgId, run.runId, fin)).error).toBeNull();

    // A super admin giving finance again (after it was taken away) needs a new confirmation.
    expect((await changeRoleIn(sa, o.orgId, fin.id, "hr")).error).toBeNull();
    expect(await confirmation(o.orgId, fin.id)).toEqual({ at: null, by: null });
    expect((await changeRoleIn(sa, o.orgId, fin.id, "finance")).error).toBeNull();
    expect(await confirmation(o.orgId, fin.id)).toEqual({ at: null, by: null });
  });

  it("refuses release until an owner confirms", async () => {
    const o = await createTenantUser("sa-conf-rel", "Super Admin Confirm Release Ltd");
    const sa = await createTestUser("sa-conf-rel-sa");
    const fin = await createTestUser("sa-conf-rel-fin");
    await joinAs(o, sa, "super_admin", o.orgId);
    await joinAs(o, fin, "ops_manager", o.orgId);
    expect((await changeRoleIn(sa, o.orgId, fin.id, "finance")).error).toBeNull();
    expect(await confirmation(o.orgId, fin.id)).toEqual({ at: null, by: null });

    const run = await seedSubmittedRun(admin, o);
    await approveRun(admin, o.orgId, run.runId, sa);
    const made = await makeBatch(admin, o.client, o.orgId, run.runId);
    expect(made.error).toBeNull();
    expect((await download(o.client, o.orgId, made.batchId)).error).toBeNull();
    const refused = await release(fin.client, o.orgId, run.runId, made.batchId);
    expect(refused.error?.code).toBe("MLCR6");

    expect((await confirm(o, o.orgId, await membershipId(fin.id, o.orgId))).error).toBeNull();
    expect((await release(fin.client, o.orgId, run.runId, made.batchId)).error).toBeNull();
  });

  it("counts an owner's grant as confirmed at once", async () => {
    const o = await createTenantUser("sa-conf-own", "Super Admin Confirm Owner Ltd");
    const fin = await createTestUser("sa-conf-own-fin");
    await joinAs(o, fin, "finance", o.orgId);
    expect((await confirmation(o.orgId, fin.id))?.by).toBe(o.id);
    const run = await seedSubmittedRun(admin, o);
    expect((await tryApprove(o.orgId, run.runId, fin)).error).toBeNull();
    // Nothing is waiting, so there is nothing to confirm.
    const again = await confirm(o, o.orgId, await membershipId(fin.id, o.orgId));
    expect(again.error).toBeNull();
    const ops = await createTestUser("sa-conf-own-ops");
    await joinAs(o, ops, "ops_manager", o.orgId);
    expect((await confirm(o, o.orgId, await membershipId(ops.id, o.orgId))).error?.code).toBe(
      "MLCR7",
    );
  });
});

function changeRoleIn(by: TestUser, orgId: string, target: string, role: Role) {
  return membershipId(target, orgId).then((id) =>
    by.client.rpc("change_member_role", {
      p_organisation_id: orgId,
      p_membership_id: id,
      p_role: role,
    }),
  );
}

describe("who counts as giving Finance (CR.2 review M1)", () => {
  const confirmed = async (orgId: string, userId: string) =>
    (
      await db.query<{ at: Date | null }>(
        `select payroll_approver_confirmed_at as at from public.memberships
         where organisation_id = $1 and user_id = $2`,
        [orgId, userId],
      )
    ).rows[0]!.at !== null;

  it("never confirms Finance the secret key gives, even with a faked inviter", async () => {
    const o = await createTenantUser("sa-sk", "Secret Key Finance Ltd");
    const plain = await createTestUser("sa-sk-plain");
    const faked = await createTestUser("sa-sk-faked");
    const changed = await createTestUser("sa-sk-changed");
    // The secret key adds Finance directly.
    expect(
      (
        await admin
          .from("memberships")
          .insert({ organisation_id: o.orgId, user_id: plain.id, role: "finance" })
      ).error,
    ).toBeNull();
    expect(await confirmed(o.orgId, plain.id)).toBe(false);
    // Naming the owner as its inviter changes nothing.
    expect(
      (
        await admin.from("memberships").insert({
          organisation_id: o.orgId,
          user_id: faked.id,
          role: "finance",
          created_by: o.id,
        })
      ).error,
    ).toBeNull();
    expect(await confirmed(o.orgId, faked.id)).toBe(false);
    // The owners' email doesn't name the faked giver either (re-review L-2).
    const { rows: fakedNotice } = await db.query<{ actor_id: string | null }>(
      `select actor_id from public.role_grant_notices
       where organisation_id = $1 and member_user_id = $2`,
      [o.orgId, faked.id],
    );
    expect(fakedNotice).toEqual([{ actor_id: null }]);
    // HR changed to Finance by the secret key.
    expect(
      (
        await admin
          .from("memberships")
          .insert({ organisation_id: o.orgId, user_id: changed.id, role: "hr" })
      ).error,
    ).toBeNull();
    expect(
      (
        await admin
          .from("memberships")
          .update({ role: "finance" })
          .eq("organisation_id", o.orgId)
          .eq("user_id", changed.id)
      ).error,
    ).toBeNull();
    expect(await confirmed(o.orgId, changed.id)).toBe(false);
    // So it can't approve payroll.
    const run = await seedSubmittedRun(admin, o);
    const { data: clock } = await admin.rpc("payroll_clock");
    await admin.rpc("record_payroll_approval_check", {
      p_organisation_id: o.orgId,
      p_run_id: run.runId,
      p_actor: plain.id,
      p_inputs_sha256: SHA,
      p_read_started_at: clock!,
    });
    const refused = await plain.client.rpc("approve_payroll_run", {
      p_organisation_id: o.orgId,
      p_run_id: run.runId,
    });
    expect(refused.error?.code).toBe("MLCR6");
  });

  it("follows who gave Finance through a custom role's packs", async () => {
    const o = await createTenantUser("sa-cr", "Custom Role Finance Ltd");
    const sa = await createTestUser("sa-cr-sa");
    await joinAs(o, sa, "super_admin", o.orgId);
    const member = await createTestUser("sa-cr-member");
    const { rows } = await db.query<{ id: string }>(
      `insert into public.custom_roles (organisation_id, name, packs)
       values ($1, 'Payroll clerk', '{hr}') returning id`,
      [o.orgId],
    );
    const roleId = rows[0]!.id;
    await db.query(
      `insert into public.memberships (organisation_id, user_id, role, custom_role_id)
       values ($1, $2, 'custom', $3)`,
      [o.orgId, member.id, roleId],
    );
    // HR (from 3 Dec 2026, second decision) seeded as the table owner counts as confirmed.
    expect(await confirmed(o.orgId, member.id)).toBe(true);
    // The role gains finance, made by each giver in turn (rolled back after each).
    const gainAs = async (claims: Record<string, unknown>) => {
      await db.query("begin");
      try {
        await db.query("select set_config('request.jwt.claims', $1, true)", [
          await liveClaims(db, claims),
        ]);
        await db.query("update public.custom_roles set packs = '{hr,finance}' where id = $1", [
          roleId,
        ]);
        return await confirmed(o.orgId, member.id);
      } finally {
        await db.query("rollback");
      }
    };
    const trusted = { role: "authenticated", amr: [{ method: "otp" }] };
    expect(await gainAs({ role: "service_role" })).toBe(false);
    expect(await gainAs({ ...trusted, sub: sa.id })).toBe(false);
    expect(await gainAs({ ...trusted, sub: o.id })).toBe(true);
  });

  it("is unconfirmed when a super admin gives a custom role with finance; moving a confirmed member keeps it", async () => {
    const o = await createTenantUser("sa-cr2", "Custom Role Move Ltd");
    const sa = await createTestUser("sa-cr2-sa");
    await joinAs(o, sa, "super_admin", o.orgId);
    const { rows } = await db.query<{ id: string }>(
      `insert into public.custom_roles (organisation_id, name, packs)
       values ($1, 'Payroll lead', '{finance,hr}') returning id`,
      [o.orgId],
    );
    const roleId = rows[0]!.id;
    // A role with finance but no hr, for the move below (gaining hr would ask again).
    const { rows: plainRows } = await db.query<{ id: string }>(
      `insert into public.custom_roles (organisation_id, name, packs)
       values ($1, 'Payroll desk', '{finance,line_manager}') returning id`,
      [o.orgId],
    );
    const plainId = plainRows[0]!.id;
    const toCustom = (target: string, customRoleId = roleId) =>
      membershipId(target, o.orgId).then((id) =>
        sa.client.rpc("change_member_role", {
          p_organisation_id: o.orgId,
          p_membership_id: id,
          p_role: "custom",
          p_custom_role_id: customRoleId,
        }),
      );
    // An operations manager given the role by the super admin: waits for an owner.
    const ops = await createTestUser("sa-cr2-ops");
    await joinAs(o, ops, "ops_manager", o.orgId);
    expect((await toCustom(ops.id)).error).toBeNull();
    expect(await confirmed(o.orgId, ops.id)).toBe(false);
    // Finance an owner gave, moved into the role by the super admin: still confirmed.
    const fin = await createTestUser("sa-cr2-fin");
    await joinAs(o, fin, "finance", o.orgId);
    expect(await confirmed(o.orgId, fin.id)).toBe(true);
    expect((await toCustom(fin.id, plainId)).error).toBeNull();
    expect(await confirmed(o.orgId, fin.id)).toBe(true);
    // Moved into a role that also adds hr: the super admin gave hr, so an owner confirms again.
    expect((await toCustom(fin.id)).error).toBeNull();
    expect(await confirmed(o.orgId, fin.id)).toBe(false);
  });

  it("follows whoever sent the invite last", async () => {
    const o = await createTenantUser("sa-resend", "Resent Invite Ltd");
    const sa = await createTestUser("sa-resend-sa");
    await joinAs(o, sa, "super_admin", o.orgId);
    const resendAndAccept = async (first: TestUser, again: TestUser, label: string) => {
      const person = await createTestUser(label);
      const made = await invite(first, person.email, "finance", o.orgId);
      expect(made.error).toBeNull();
      const { data: row } = await admin
        .from("membership_invites")
        .select("id")
        .eq("organisation_id", o.orgId)
        .eq("email", person.email.toLowerCase())
        .is("accepted_at", null)
        .single();
      const resent = await again.client.rpc("resend_membership_invite", {
        p_organisation_id: o.orgId,
        p_invite_id: row!.id,
      });
      expect(resent.error).toBeNull();
      const accepted = await person.client.rpc("accept_membership_invite", {
        p_token: resent.data![0]!.token,
      });
      expect(accepted.error).toBeNull();
      return confirmed(o.orgId, person.id);
    };
    // A super admin's invite an owner sent again: confirmed on acceptance.
    expect(await resendAndAccept(sa, o, "sa-resend-1")).toBe(true);
    // An owner's invite a super admin sent again: waits for an owner.
    expect(await resendAndAccept(o, sa, "sa-resend-2")).toBe(false);
  });

  it("confirms a self-onboarded Finance member an owner approves", async () => {
    const o = await createTenantUser("sa-onb-conf", "Onboarding Confirm Ltd");
    const sa = await createTestUser("sa-onb-conf-sa");
    await joinAs(o, sa, "super_admin", o.orgId);
    const onboard = async (by: TestUser, approver: TestUser, label: string) => {
      const person = await createTestUser(label, "Ngozi Eze");
      const { data, error } = await by.client.rpc("create_self_onboarding_invite", {
        p_organisation_id: o.orgId,
        p_email: person.email,
        p_role: "finance",
        p_on_payroll: false,
      });
      expect(error).toBeNull();
      const row = data![0]!;
      const sent = await admin.rpc("submit_self_onboarding", {
        p_token: row.token,
        p_user_id: person.id,
        p_details: { first_name: "Ngozi", last_name: "Eze", phone: "08031112222" } as never,
      });
      expect(sent.error).toBeNull();
      const approved = await approver.client.rpc("approve_self_onboarding", {
        p_organisation_id: o.orgId,
        p_invite_id: row.invite_id,
      });
      expect(approved.error).toBeNull();
      return confirmed(o.orgId, person.id);
    };
    expect(await onboard(sa, o, "sa-onb-conf-1")).toBe(true);
    // An owner's invite a super admin approves: the approver gave it, so it waits.
    expect(await onboard(o, sa, "sa-onb-conf-2")).toBe(false);
  });

  it("keeps an owner-made super admin confirmed when an owner demotes them to Finance", async () => {
    const o = await createTenantUser("sa-demote", "Demote To Finance Ltd");
    const sa = await createTestUser("sa-demote-sa");
    await joinAs(o, sa, "super_admin", o.orgId);
    expect((await changeRoleIn(o, o.orgId, sa.id, "finance")).error).toBeNull();
    expect(await memberOf(sa.id, o.orgId)).toMatchObject({ role: "finance" });
    expect(await confirmed(o.orgId, sa.id)).toBe(true);
    const run = await seedSubmittedRun(admin, o);
    await approveRun(admin, o.orgId, run.runId, sa);
  });
});

describe("re-review of CR.2 (3 Dec 2026)", () => {
  const confirmedAt = async (orgId: string, userId: string) =>
    (
      await db.query<{ at: Date | null }>(
        `select payroll_approver_confirmed_at as at from public.memberships
         where organisation_id = $1 and user_id = $2`,
        [orgId, userId],
      )
    ).rows[0]!.at;

  it("keeps the confirmation when a super admin takes hr away from a confirmed hr and finance member (L-1)", async () => {
    const o = await createTenantUser("sa-rr-l1", "Re-review Keep Ltd");
    const sa = await createTestUser("sa-rr-l1-sa");
    await joinAs(o, sa, "super_admin", o.orgId);
    const { rows } = await db.query<{ id: string }>(
      `insert into public.custom_roles (organisation_id, name, packs)
       values ($1, 'People and pay', '{hr,finance}') returning id`,
      [o.orgId],
    );
    const member = await createTestUser("sa-rr-l1-member");
    await joinAs(o, member, "ops_manager", o.orgId);
    // An owner gives hr and finance: confirmed.
    const given = await o.client.rpc("change_member_role", {
      p_organisation_id: o.orgId,
      p_membership_id: await membershipId(member.id, o.orgId),
      p_role: "custom",
      p_custom_role_id: rows[0]!.id,
    });
    expect(given.error).toBeNull();
    const before = await confirmedAt(o.orgId, member.id);
    expect(before).not.toBeNull();
    // The super admin takes hr away (finance only now): nothing was gained, so it stays.
    expect((await changeRoleIn(sa, o.orgId, member.id, "finance")).error).toBeNull();
    expect(await memberOf(member.id, o.orgId)).toMatchObject({ role: "finance" });
    expect(await confirmedAt(o.orgId, member.id)).toEqual(before);
    const run = await seedSubmittedRun(admin, o);
    await approveRun(admin, o.orgId, run.runId, member);
  });

  it("refuses an owner's confirmation sent from a Lira card (L-4)", async () => {
    const o = await createTenantUser("sa-rr-l4", "Re-review Lira Ltd");
    const sa = await createTestUser("sa-rr-l4-sa");
    await joinAs(o, sa, "super_admin", o.orgId);
    const fin = await createTestUser("sa-rr-l4-fin");
    await joinAs(sa, fin, "finance", o.orgId);
    const id = await membershipId(fin.id, o.orgId);
    const { data } = await o.client.auth.getSession();
    const { apiUrl, publishableKey } = loadLocalEnv();
    const confirmWith = (card: string) =>
      createClient<Database>(apiUrl, publishableKey, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
        global: {
          headers: {
            Authorization: `Bearer ${data.session!.access_token}`,
            "x-metalira-lira-card": card,
          },
        },
      }).rpc("confirm_payroll_approver", { p_organisation_id: o.orgId, p_membership_id: id });
    for (const card of ["made-up", randomUUID()]) {
      const refused = await confirmWith(card);
      expect(refused.error?.code, card).toBe(DENIED);
    }
    expect(await confirmedAt(o.orgId, fin.id)).toBeNull();
    // Without the header the owner confirms as usual.
    expect(
      (
        await o.client.rpc("confirm_payroll_approver", {
          p_organisation_id: o.orgId,
          p_membership_id: id,
        })
      ).error,
    ).toBeNull();
    expect(await confirmedAt(o.orgId, fin.id)).not.toBeNull();
  });
});
