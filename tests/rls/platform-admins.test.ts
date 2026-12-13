/**
 * Slice AP.1, the admin portal's access and log, against the real database (migration
 * 20261213100000_platform_admins; docs/ADMIN_PORTAL.md):
 * - Customer roles read nothing of the admin tables; anon and the secret key can't bootstrap.
 * - An admin counts only at aal2 on a password session (TOTP checked), never at aal1 or after an
 *   email link; platform_admin_me tells the sign-in page the role at any level.
 * - With one admin a change applies at once; with more, a second, different admin confirms
 *   (owner decision, 13 Dec 2026). An add is an invite the server issues and the person accepts
 *   signed in as the invited address at aal2, with or without a login before.
 * - The last owner stays; the log and the admin rows are kept as history; Lira is refused.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ADMIN_CAPABILITIES, ADMIN_ROLES, adminCan } from "@/lib/admin/roles";

import { totpCode } from "../e2e/helpers/totp";

import {
  adminClient,
  anonClient,
  createTenantUser,
  createTestUser,
  liveClaims,
  markPasswordTrusted,
  pgClient,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

let db: pg.Client;
let owner: TenantUser; // the first platform owner, also the owner of a customer company
let second: TestUser;
let third: TestUser;
let outsider: TestUser;

type Level = "aal2" | "aal1" | "link";

const AMR: Record<Level, unknown[]> = {
  aal2: [
    { method: "totp", timestamp: 2 },
    { method: "password", timestamp: 1 },
  ],
  aal1: [{ method: "password", timestamp: 1 }],
  link: [
    { method: "totp", timestamp: 2 },
    { method: "otp", timestamp: 1 },
  ],
};

/** Runs one statement as a signed-in user at a level, in its own committed transaction. */
async function as<T extends pg.QueryResultRow = Record<string, unknown>>(
  user: { id: string },
  sql: string,
  params: unknown[] = [],
  level: Level = "aal2",
  extra?: () => Promise<unknown>,
): Promise<pg.QueryResult<T>> {
  await db.query("begin");
  try {
    const claims = await liveClaims(db, {
      sub: user.id,
      role: "authenticated",
      aal: level === "aal1" ? "aal1" : "aal2",
      amr: AMR[level],
    });
    await db.query("select set_config('request.jwt.claims', $1, true)", [claims]);
    if (extra) await extra();
    await db.query("set local role authenticated");
    const result = await db.query<T>(sql, params);
    await db.query("commit");
    return result;
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

/** As the server's secret key (service_role). */
async function asServer<T extends pg.QueryResultRow = Record<string, unknown>>(
  sql: string,
  params: unknown[] = [],
): Promise<pg.QueryResult<T>> {
  await db.query("begin");
  try {
    await db.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
    await db.query("set local role service_role");
    const result = await db.query<T>(sql, params);
    await db.query("commit");
    return result;
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

const hash = (token: string) => createHash("sha256").update(token).digest("hex");

/** Issues a link for an invite as the server does, and returns its token. */
async function issue(inviteId: string): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await asServer("select * from public.platform_admin_invite_issue($1, $2)", [
    inviteId,
    hash(token),
  ]);
  return token;
}

async function role(userId: string): Promise<string | null> {
  const { rows } = await db.query<{ role: string }>(
    "select role from private.platform_admins where user_id = $1 and removed_at is null",
    [userId],
  );
  return rows[0]?.role ?? null;
}

async function lastAction(): Promise<{ action: string; actor_user_id: string | null }> {
  const { rows } = await db.query<{ action: string; actor_user_id: string | null }>(
    "select action, actor_user_id from private.platform_admin_actions order by id desc limit 1",
  );
  return rows[0]!;
}

beforeAll(async () => {
  db = await pgClient();
  // The file may run again on the same database: close what an earlier run left open, as the
  // database owner (the guards let a row be closed, never removed).
  await db.query(
    "update private.platform_admins set removed_at = now(), removed_reason = 'removed' where removed_at is null",
  );
  await db.query(
    `update private.platform_admin_requests set outcome = 'withdrawn', decided_by = requested_by,
       decided_at = now() where outcome is null`,
  );
  await db.query(
    `update private.platform_admin_invites set cancelled_at = now(), cancelled_by = invited_by,
       cancelled_reason = 'cancelled' where accepted_at is null and cancelled_at is null`,
  );
  owner = await createTenantUser("pa-owner", `Platform Owner Co ${randomUUID().slice(0, 6)}`);
  second = await createTestUser("pa-second");
  third = await createTestUser("pa-third");
  outsider = await createTestUser("pa-outsider");
});

afterAll(async () => {
  await db?.end();
});

describe("nothing for customer roles", () => {
  it("the tables are closed to signed-in users and the Data API", async () => {
    for (const table of [
      "platform_admins",
      "platform_admin_requests",
      "platform_admin_invites",
      "platform_admin_actions",
    ]) {
      await expect(as(owner, `select * from private.${table}`)).rejects.toMatchObject({
        code: "42501",
      });
      await expect(asServer(`select * from private.${table}`)).rejects.toMatchObject({
        code: "42501",
      });
    }
  });

  it("the bootstrap is refused to every API role", async () => {
    await expect(
      as(owner, "select private.bootstrap_platform_admin($1)", [owner.email]),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      asServer("select private.bootstrap_platform_admin($1)", [owner.email]),
    ).rejects.toMatchObject({ code: "42501" });
  });

  it("the invite-link functions are the server's only", async () => {
    await expect(
      as(owner, "select * from public.platform_admin_invite_lookup($1)", ["0".repeat(64)]),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      as(owner, "select * from public.platform_admin_invite_issue($1, $2)", [
        randomUUID(),
        "0".repeat(64),
      ]),
    ).rejects.toMatchObject({ code: "42501" });
  });

  it("anon can call none of the portal's functions", async () => {
    const { rows } = await db.query<{ f: string }>(
      `select p.oid::regprocedure::text as f from pg_proc p
       join pg_namespace n on n.oid = p.pronamespace
       where n.nspname in ('public', 'private') and p.proname like '%platform_admin%'
         and has_function_privilege('anon', p.oid, 'execute')`,
    );
    expect(rows).toEqual([]);
  });
});

describe("the first owner", () => {
  it("is added by the database owner once, and never twice", async () => {
    const { rows } = await db.query<{ id: string }>(
      "select private.bootstrap_platform_admin($1) as id",
      [`  ${owner.email.toUpperCase()} `],
    );
    expect(rows[0]!.id).toBe(owner.id);
    expect(await role(owner.id)).toBe("owner");
    expect(await lastAction()).toMatchObject({ action: "admin.bootstrapped", actor_user_id: null });
    await expect(
      db.query("select private.bootstrap_platform_admin($1)", [second.email]),
    ).rejects.toMatchObject({ code: "MLPAB" });
  });
});

describe("who counts as an admin", () => {
  it("platform_admin_me names the role at any level, and null for anyone else", async () => {
    for (const level of ["aal1", "aal2", "link"] as const) {
      const { rows } = await as<{ r: string | null }>(
        owner,
        "select public.platform_admin_me() as r",
        [],
        level,
      );
      expect(rows[0]!.r).toBe("owner");
    }
    const none = await as<{ r: string | null }>(outsider, "select public.platform_admin_me() as r");
    expect(none.rows[0]!.r).toBeNull();
  });

  it("refuses an admin at aal1 and after an email link", async () => {
    for (const level of ["aal1", "link"] as const) {
      await expect(
        as(owner, "select * from public.platform_admins_list()", [], level),
      ).rejects.toMatchObject({ code: "MLPA1" });
      await expect(
        as(owner, "select public.platform_admin_add($1, 'support')", [second.email], level),
      ).rejects.toMatchObject({ code: "MLPA1" });
    }
  });

  it("refuses a revoked session (9.0)", async () => {
    await db.query("begin");
    try {
      await db.query("select set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({
          sub: owner.id,
          role: "authenticated",
          aal: "aal2",
          amr: AMR.aal2,
          session_id: randomUUID(),
        }),
      ]);
      await db.query("set local role authenticated");
      await expect(db.query("select * from public.platform_admins_list()")).rejects.toMatchObject({
        code: "MLPA1",
      });
    } finally {
      await db.query("rollback");
    }
  });

  it("refuses everything to a signed-in user who is not an admin", async () => {
    for (const sql of [
      "select * from public.platform_admins_list()",
      "select * from public.platform_admin_requests_list()",
      "select * from public.platform_admin_invites_list()",
      "select * from public.platform_admin_actions_list(10, null)",
      `select public.platform_admin_add('someone@example.test', 'owner')`,
      "select public.platform_admin_record_sign_in()",
    ]) {
      await expect(as(outsider, sql)).rejects.toMatchObject({ code: "MLPA1" });
    }
  });

  it("refuses through Lira", async () => {
    await expect(
      as(owner, "select * from public.platform_admins_list()", [], "aal2", () =>
        db.query("select set_config('metalira.audit_channel', 'lira', true)"),
      ),
    ).rejects.toMatchObject({ code: "MLPA0" });
  });

  it("lets an owner at aal2 read the list and the log, and logs the sign-in", async () => {
    await as(owner, "select public.platform_admin_record_sign_in()");
    expect(await lastAction()).toMatchObject({
      action: "session.started",
      actor_user_id: owner.id,
    });
    const list = await as<{ email: string; role: string; is_me: boolean }>(
      owner,
      "select * from public.platform_admins_list()",
    );
    expect(list.rows).toEqual([expect.objectContaining({ role: "owner", is_me: true })]);
    const log = await as<{ action: string }>(
      owner,
      "select * from public.platform_admin_actions_list(5, null)",
    );
    expect(log.rows[0]!.action).toBe("session.started");
  });

  it("matches the role table in src/lib/admin/roles.ts", async () => {
    for (const r of ADMIN_ROLES) {
      for (const c of ADMIN_CAPABILITIES) {
        const { rows } = await db.query<{ ok: boolean }>(
          "select private.platform_admin_role_can($1, $2) as ok",
          [r, c],
        );
        expect(rows[0]!.ok, `${r} ${c}`).toBe(adminCan(r, c));
      }
    }
  });
});

describe("a real TOTP sign-in through Supabase Auth", () => {
  let ownerPassword = "";
  let ownerSecret = "";

  it("the bootstrap ended the login's earlier sessions (review L1)", async () => {
    const me = await owner.client.rpc("platform_admin_me");
    expect(me.data).toBeNull();
  });

  it("reaches aal2 with password and totp in amr, and opens the portal", async () => {
    const client = await passwordSession(owner);
    const before = await client.rpc("platform_admins_list");
    expect(before.error?.code).toBe("MLPA1");
    const enrolled = await client.auth.mfa.enroll({ factorType: "totp", friendlyName: "rls" });
    expect(enrolled.error).toBeNull();
    ownerSecret = enrolled.data!.totp.secret;
    const verified = await client.auth.mfa.challengeAndVerify({
      factorId: enrolled.data!.id,
      code: totpCode(enrolled.data!.totp.secret),
    });
    expect(verified.error).toBeNull();
    const list = await client.rpc("platform_admins_list");
    expect(list.error).toBeNull();
    expect(list.data!.map((a) => a.user_id)).toContain(owner.id);

    // Review L5: an aal1 session of a login with a verified factor can't add or remove factors.
    const aal1 = await passwordSession(owner, ownerPassword);
    const another = await aal1.auth.mfa.enroll({ factorType: "totp", friendlyName: "second" });
    expect(another.error).not.toBeNull();
    const removed = await aal1.auth.mfa.unenroll({ factorId: enrolled.data!.id });
    expect(removed.error).not.toBeNull();
    const still = await adminClient().auth.admin.mfa.listFactors({ userId: owner.id });
    expect(still.data!.factors.filter((f) => f.status === "verified")).toHaveLength(1);
  });

  it("caps wrong codes per login through the Auth hook (review M2)", async () => {
    const client = await passwordSession(owner, ownerPassword);
    const { data: factors } = await client.auth.mfa.listFactors();
    const factor = factors!.totp[0]!;
    for (let i = 0; i < 5; i += 1) {
      const wrong = await client.auth.mfa.challengeAndVerify({
        factorId: factor.id,
        code: "000000",
      });
      expect(wrong.error).not.toBeNull();
    }
    expect(await lastAction()).toMatchObject({ action: "mfa.locked" });
    // Locked: even the right code is refused now.
    const right = await client.auth.mfa.challengeAndVerify({
      factorId: factor.id,
      code: totpCode(ownerSecret),
    });
    expect(right.error).not.toBeNull();
    const notices = await asServer<{ owner_email: string }>(
      "select * from public.platform_admin_mfa_lock_notices()",
    );
    expect(notices.rows.map((r) => r.owner_email)).toContain(owner.email.toLowerCase());
    const again = await asServer("select * from public.platform_admin_mfa_lock_notices()");
    expect(again.rows).toEqual([]);
    await db.query("delete from private.mfa_locks where user_id = $1", [owner.id]);
    await db.query("delete from private.mfa_verification_failures where user_id = $1", [owner.id]);
  });

  async function passwordSession(user: TestUser, keep = ""): Promise<TestUser["client"]> {
    if (!keep) {
      ownerPassword = `${randomBytes(18).toString("base64url")}a1`;
      const changed = await adminClient().auth.admin.updateUserById(user.id, {
        password: ownerPassword,
      });
      expect(changed.error).toBeNull();
      await markPasswordTrusted(user.id);
    }
    const client = anonClient();
    const signed = await client.auth.signInWithPassword({
      email: user.email,
      password: keep || ownerPassword,
    });
    expect(signed.error).toBeNull();
    return client;
  }
});

describe("the hook and the app's own count (review M2)", () => {
  it("only Supabase Auth runs the hook", async () => {
    for (const r of ["anon", "authenticated", "service_role"]) {
      const { rows } = await db.query<{ ok: boolean }>(
        "select has_function_privilege($1, 'private.hook_mfa_verification_attempt(jsonb)', 'execute') as ok",
        [r],
      );
      expect(rows[0]!.ok, r).toBe(false);
    }
    const { rows } = await db.query<{ ok: boolean }>(
      "select has_function_privilege('supabase_auth_admin', 'private.hook_mfa_verification_attempt(jsonb)', 'execute') as ok",
    );
    expect(rows[0]!.ok).toBe(true);
  });

  it("rejects after 5 wrong codes and while locked, as Supabase Auth calls it", async () => {
    const someone = await createTestUser("pa-hook");
    const call = async (valid: boolean) => {
      await db.query("begin");
      try {
        // As the database owner: the role Supabase Auth uses can't be taken from here. Its grant
        // is checked in the test above, and the real Auth API path in the TOTP test.
        const { rows } = await db.query<{ r: { decision: string } }>(
          "select private.hook_mfa_verification_attempt($1::jsonb) as r",
          [JSON.stringify({ factor_id: randomUUID(), user_id: someone.id, valid })],
        );
        await db.query("commit");
        return rows[0]!.r.decision;
      } catch (error) {
        await db.query("rollback");
        throw error;
      }
    };
    expect(await call(false)).toBe("continue");
    expect(await call(true)).toBe("continue");
    for (let i = 0; i < 4; i += 1) expect(await call(false)).toBe("continue");
    expect(await call(false)).toBe("reject");
    expect(await call(true)).toBe("reject");
  });

  // These logins are admins only for the test: closed again so the team stays one owner.
  const closeAdmin = (userId: string) =>
    db.query(
      "update private.platform_admins set removed_at = now(), removed_reason = 'removed' where user_id = $1 and removed_at is null",
      [userId],
    );

  const appFailures = async (userId: string) =>
    Number(
      (
        await db.query<{ n: string }>(
          "select count(*) as n from private.mfa_verification_failures where user_id = $1 and source = 'app'",
          [userId],
        )
      ).rows[0]!.n,
    );

  it("the app's count locks an admin login after 5, and stops counting while locked", async () => {
    const someone = await createTestUser("pa-app-count");
    await db.query("insert into private.platform_admins (user_id, role) values ($1, 'read_only')", [
      someone.id,
    ]);
    for (let i = 0; i < 4; i += 1) {
      const r = await as<{ r: boolean }>(
        someone,
        "select public.platform_admin_mfa_failed() as r",
        [],
        "aal1",
      );
      expect(r.rows[0]!.r).toBe(false);
    }
    const fifth = await as<{ r: boolean }>(
      someone,
      "select public.platform_admin_mfa_failed() as r",
      [],
      "aal1",
    );
    expect(fifth.rows[0]!.r).toBe(true);
    const locked = await as<{ r: boolean }>(
      someone,
      "select public.platform_admin_mfa_locked() as r",
      [],
      "aal1",
    );
    expect(locked.rows[0]!.r).toBe(true);
    // Re-review L4: nothing more is written while locked.
    await as(someone, "select public.platform_admin_mfa_failed()", [], "aal1");
    expect(await appFailures(someone.id)).toBe(5);
    await closeAdmin(someone.id);
  });

  it("re-review L4: a customer login can't fill the count", async () => {
    const customer = await createTestUser("pa-customer-count");
    const r = await as<{ r: boolean }>(
      customer,
      "select public.platform_admin_mfa_failed() as r",
      [],
      "aal1",
    );
    expect(r.rows[0]!.r).toBe(false);
    expect(await appFailures(customer.id)).toBe(0);
  });

  it("re-review L2: only a session past the code step clears the count", async () => {
    const someone = await createTestUser("pa-app-clear");
    await db.query("insert into private.platform_admins (user_id, role) values ($1, 'read_only')", [
      someone.id,
    ]);
    for (let i = 0; i < 3; i += 1) {
      await as(someone, "select public.platform_admin_mfa_failed()", [], "aal1");
    }
    await as(someone, "select public.platform_admin_mfa_passed()", [], "aal1");
    expect(await appFailures(someone.id)).toBe(3);
    await as(someone, "select public.platform_admin_mfa_passed()", [], "link");
    expect(await appFailures(someone.id)).toBe(3);
    await as(someone, "select public.platform_admin_mfa_passed()", [], "aal2");
    expect(await appFailures(someone.id)).toBe(0);
    await closeAdmin(someone.id);
  });
});

describe("the admin team", () => {
  let secondToken = "";

  it("with one admin, an add applies at once as an invite the server issues", async () => {
    const { rows } = await as<{ r: { status: string; invite_id: string } }>(
      owner,
      "select public.platform_admin_add($1, 'support') as r",
      [second.email.toUpperCase()],
    );
    expect(rows[0]!.r.status).toBe("applied");
    secondToken = await issue(rows[0]!.r.invite_id);
    const looked = await asServer<{ email: string; role: string; has_login: boolean }>(
      "select * from public.platform_admin_invite_lookup($1)",
      [hash(secondToken)],
    );
    expect(looked.rows).toEqual([
      expect.objectContaining({
        email: second.email.toLowerCase(),
        role: "support",
        has_login: true,
      }),
    ]);
    // Issued once: a second issue without a resend is refused.
    await expect(issue(rows[0]!.r.invite_id)).rejects.toMatchObject({ code: "MLPAF" });
    // One invite an address at a time.
    await expect(
      as(owner, "select public.platform_admin_add($1, 'billing')", [second.email]),
    ).rejects.toMatchObject({ code: "MLPA8" });
  });

  it("is accepted only by the invited address, at aal2", async () => {
    await expect(
      as(third, "select public.platform_admin_invite_accept($1)", [hash(secondToken)]),
    ).rejects.toMatchObject({ code: "MLPAF" });
    await expect(
      as(second, "select public.platform_admin_invite_accept($1)", [hash(secondToken)], "aal1"),
    ).rejects.toMatchObject({ code: "MLPAF" });
    await expect(
      as(second, "select public.platform_admin_invite_accept($1)", ["f".repeat(64)]),
    ).rejects.toMatchObject({ code: "MLPAF" });
    const ok = await as<{ r: string }>(
      second,
      "select public.platform_admin_invite_accept($1) as r",
      [hash(secondToken)],
    );
    expect(ok.rows[0]!.r).toBe("support");
    expect(await role(second.id)).toBe("support");
    // Used once.
    await expect(
      as(second, "select public.platform_admin_invite_accept($1)", [hash(secondToken)]),
    ).rejects.toMatchObject({ code: "MLPAF" });
  });

  it("support can't manage the team", async () => {
    await expect(
      as(second, "select public.platform_admin_add($1, 'read_only')", [third.email]),
    ).rejects.toMatchObject({ code: "MLPA1" });
  });

  let requestId = "";
  const newEmail = `pa-new-${randomUUID()}@example.test`;

  it("with two admins, an add waits for a second, different admin", async () => {
    const { rows } = await as<{ r: { status: string; request_id: string } }>(
      owner,
      "select public.platform_admin_add($1, 'billing') as r",
      [newEmail],
    );
    expect(rows[0]!.r.status).toBe("pending");
    requestId = rows[0]!.r.request_id;
    const invites = await as<{ email: string }>(
      owner,
      "select * from public.platform_admin_invites_list()",
    );
    expect(invites.rows.map((r) => r.email)).not.toContain(newEmail);
    // Never the person who asked.
    await expect(
      as(owner, "select public.platform_admin_confirm($1)", [requestId]),
    ).rejects.toMatchObject({ code: "MLPAA" });
    const list = await as<{ id: string; can_confirm: boolean; mine: boolean }>(
      second,
      "select * from public.platform_admin_requests_list()",
    );
    expect(list.rows).toEqual([
      expect.objectContaining({ id: requestId, can_confirm: true, mine: false }),
    ]);
  });

  it("the second admin confirms, and an address with no login joins after choosing a password", async () => {
    const { rows } = await as<{ r: { invite_id: string } }>(
      second,
      "select public.platform_admin_confirm($1) as r",
      [requestId],
    );
    const token = await issue(rows[0]!.r.invite_id);
    const looked = await asServer<{ has_login: boolean }>(
      "select * from public.platform_admin_invite_lookup($1)",
      [hash(token)],
    );
    expect(looked.rows[0]!.has_login).toBe(false);
    // Confirmed once only.
    await expect(
      as(second, "select public.platform_admin_confirm($1)", [requestId]),
    ).rejects.toMatchObject({ code: "MLPA9" });
    // The join page makes the login (server, secret key), then the person signs in with TOTP.
    const made = await adminClient().auth.admin.createUser({
      email: newEmail,
      password: `${randomBytes(18).toString("base64url")}a1`,
      email_confirm: true,
      app_metadata: { password_set_at: new Date(Date.now() + 1000).toISOString() },
    });
    expect(made.error).toBeNull();
    const joined = await as<{ r: string }>(
      { id: made.data.user!.id },
      "select public.platform_admin_invite_accept($1) as r",
      [hash(token)],
    );
    expect(joined.rows[0]!.r).toBe("billing");
    expect(await lastAction()).toMatchObject({ action: "admin.joined" });
  });

  it("an admin may confirm their own move down, never their own move up", async () => {
    const down = await as<{ r: { request_id: string } }>(
      owner,
      "select public.platform_admin_change_role($1, 'read_only') as r",
      [second.id],
    );
    await as(second, "select public.platform_admin_confirm($1)", [down.rows[0]!.r.request_id]);
    expect(await role(second.id)).toBe("read_only");

    const up = await as<{ r: { request_id: string } }>(
      owner,
      "select public.platform_admin_change_role($1, 'owner') as r",
      [second.id],
    );
    await expect(
      as(second, "select public.platform_admin_confirm($1)", [up.rows[0]!.r.request_id]),
    ).rejects.toMatchObject({ code: "MLPAA" });
    // One waiting change a person.
    await expect(
      as(owner, "select public.platform_admin_remove($1)", [second.id]),
    ).rejects.toMatchObject({ code: "MLPA8" });
    // The person who asked withdraws it.
    await as(owner, "select public.platform_admin_cancel($1)", [up.rows[0]!.r.request_id]);
    expect(await lastAction()).toMatchObject({ action: "admin_request.withdrawn" });
    await expect(
      as(second, "select public.platform_admin_confirm($1)", [up.rows[0]!.r.request_id]),
    ).rejects.toMatchObject({ code: "MLPA9" });
  });

  it("refuses changes to oneself and to someone who is not an admin", async () => {
    await expect(
      as(owner, "select public.platform_admin_remove($1)", [owner.id]),
    ).rejects.toMatchObject({ code: "MLPA4" });
    await expect(
      as(owner, "select public.platform_admin_add($1, 'support')", [owner.email]),
    ).rejects.toMatchObject({ code: "MLPA4" });
    await expect(
      as(owner, "select public.platform_admin_add($1, 'support')", [second.email]),
    ).rejects.toMatchObject({ code: "MLPA3" });
    await expect(
      as(owner, "select public.platform_admin_change_role($1, 'support')", [outsider.id]),
    ).rejects.toMatchObject({ code: "MLPA6" });
    await expect(
      as(owner, "select public.platform_admin_change_role($1, 'read_only')", [second.id]),
    ).rejects.toMatchObject({ code: "MLPA7" });
    await expect(
      as(owner, "select public.platform_admin_add($1, 'boss')", [third.email]),
    ).rejects.toMatchObject({ code: "MLPA7" });
    await expect(
      as(owner, "select public.platform_admin_add($1, 'support')", ["not an email"]),
    ).rejects.toMatchObject({ code: "MLPA2" });
  });

  it("refuses a worker app login", async () => {
    const worker = await adminClient().auth.admin.createUser({
      email: `pa-worker-${randomUUID()}@example.test`,
      email_confirm: true,
      app_metadata: { login: "worker" },
    });
    expect(worker.error).toBeNull();
    await expect(
      as(owner, "select public.platform_admin_add($1, 'support')", [worker.data.user!.email]),
    ).rejects.toMatchObject({ code: "MLPA2" });
  });

  it("keeps the last owner, at the request and at the confirmation", async () => {
    await expect(
      db.query("select private.platform_admin_change_check('remove', $1, null, null, $2)", [
        owner.id,
        second.id,
      ]),
    ).rejects.toMatchObject({ code: "MLPA5" });
    // Two owners ask to remove each other; once one goes, the other's request lapses.
    const promote = await as<{ r: { request_id: string } }>(
      owner,
      "select public.platform_admin_add($1, 'owner') as r",
      [third.email],
    );
    const invite = await as<{ r: { invite_id: string } }>(
      second,
      "select public.platform_admin_confirm($1) as r",
      [promote.rows[0]!.r.request_id],
    );
    const token = await issue(invite.rows[0]!.r.invite_id);
    await as(third, "select public.platform_admin_invite_accept($1)", [hash(token)]);
    expect(await role(third.id)).toBe("owner");

    const a = await as<{ r: { request_id: string } }>(
      owner,
      "select public.platform_admin_remove($1) as r",
      [third.id],
    );
    const b = await as<{ r: { request_id: string } }>(
      third,
      "select public.platform_admin_change_role($1, 'support') as r",
      [owner.id],
    );
    await as(second, "select public.platform_admin_confirm($1)", [a.rows[0]!.r.request_id]);
    expect(await role(third.id)).toBeNull();
    await expect(
      as(second, "select public.platform_admin_confirm($1)", [b.rows[0]!.r.request_id]),
    ).rejects.toMatchObject({ code: "MLPA9" });
    expect(await role(owner.id)).toBe("owner");
    // Review L2: the removed owner's waiting request lapsed with them.
    const lapsed = await db.query<{ outcome: string }>(
      "select outcome from private.platform_admin_requests where id = $1",
      [b.rows[0]!.r.request_id],
    );
    expect(lapsed.rows[0]!.outcome).toBe("lapsed");
    await expect(
      as(second, "select public.platform_admin_cancel($1)", [b.rows[0]!.r.request_id]),
    ).rejects.toMatchObject({ code: "MLPA9" });
  });
});

describe("invites", () => {
  it("resend replaces the link, cancel ends it, expiry closes it", async () => {
    const email = `pa-inv-${randomUUID()}@example.test`;
    const { rows } = await as<{ r: { request_id: string } }>(
      owner,
      "select public.platform_admin_add($1, 'read_only') as r",
      [email],
    );
    // The other admin declines.
    await as(second, "select public.platform_admin_cancel($1)", [rows[0]!.r.request_id]);
    expect(await lastAction()).toMatchObject({ action: "admin_request.declined" });

    const again = await as<{ r: { request_id: string } }>(
      owner,
      "select public.platform_admin_add($1, 'read_only') as r",
      [email],
    );
    const confirmed = await as<{ r: { invite_id: string } }>(
      second,
      "select public.platform_admin_confirm($1) as r",
      [again.rows[0]!.r.request_id],
    );
    const inviteId = confirmed.rows[0]!.r.invite_id;
    const first = await issue(inviteId);
    await as(owner, "select public.platform_admin_invite_resend($1)", [inviteId]);
    const lookOld = await asServer("select * from public.platform_admin_invite_lookup($1)", [
      hash(first),
    ]);
    expect(lookOld.rows).toEqual([]);
    const fresh = await issue(inviteId);
    const lookNew = await asServer("select * from public.platform_admin_invite_lookup($1)", [
      hash(fresh),
    ]);
    expect(lookNew.rows).toHaveLength(1);
    // Read-only admins can't resend or cancel.
    await expect(
      as(second, "select public.platform_admin_invite_resend($1)", [inviteId]),
    ).rejects.toMatchObject({ code: "MLPA1" });

    // Past its 7 days: no lookup, no accept, no resend; a new add closes it as expired.
    await db.query(
      "update private.platform_admin_invites set expires_at = now() - interval '1 minute' where id = $1",
      [inviteId],
    );
    const lookExpired = await asServer("select * from public.platform_admin_invite_lookup($1)", [
      hash(fresh),
    ]);
    expect(lookExpired.rows).toEqual([]);
    await expect(
      as(owner, "select public.platform_admin_invite_resend($1)", [inviteId]),
    ).rejects.toMatchObject({ code: "MLPAF" });
    const readd = await as<{ r: { request_id: string } }>(
      owner,
      "select public.platform_admin_add($1, 'read_only') as r",
      [email],
    );
    const fourth = await as<{ r: { invite_id: string } }>(
      second,
      "select public.platform_admin_confirm($1) as r",
      [readd.rows[0]!.r.request_id],
    );
    const closed = await db.query<{ cancelled_reason: string }>(
      "select cancelled_reason from private.platform_admin_invites where id = $1",
      [inviteId],
    );
    expect(closed.rows[0]!.cancelled_reason).toBe("expired");

    await as(owner, "select public.platform_admin_invite_cancel($1)", [
      fourth.rows[0]!.r.invite_id,
    ]);
    await expect(issue(fourth.rows[0]!.r.invite_id)).rejects.toMatchObject({ code: "MLPAF" });
  });

  it("stops at 5 links", async () => {
    const email = `pa-cap-${randomUUID()}@example.test`;
    const { rows } = await as<{ r: { request_id: string } }>(
      owner,
      "select public.platform_admin_add($1, 'read_only') as r",
      [email],
    );
    const confirmed = await as<{ r: { invite_id: string } }>(
      second,
      "select public.platform_admin_confirm($1) as r",
      [rows[0]!.r.request_id],
    );
    const id = confirmed.rows[0]!.r.invite_id;
    await issue(id);
    for (let i = 0; i < 4; i += 1) {
      await as(owner, "select public.platform_admin_invite_resend($1)", [id]);
      await issue(id);
    }
    await expect(
      as(owner, "select public.platform_admin_invite_resend($1)", [id]),
    ).rejects.toMatchObject({ code: "MLPAG" });
    await as(owner, "select public.platform_admin_invite_cancel($1)", [id]);
  });
});

describe("history is kept", () => {
  it("the log is insert-only and nothing is truncated or removed", async () => {
    await expect(
      db.query(
        "update private.platform_admin_actions set reason = 'x' where id = (select max(id) from private.platform_admin_actions)",
      ),
    ).rejects.toMatchObject({ code: "MLPAD" });
    await expect(
      db.query(
        "delete from private.platform_admin_actions where id = (select max(id) from private.platform_admin_actions)",
      ),
    ).rejects.toMatchObject({ code: "MLPAD" });
    await expect(
      db.query("delete from private.platform_admins where user_id = $1", [owner.id]),
    ).rejects.toMatchObject({
      code: "MLPAE",
    });
    await expect(
      db.query(
        "update private.platform_admins set role = 'support' where user_id = $1 and removed_at is null",
        [owner.id],
      ),
    ).rejects.toMatchObject({ code: "MLPAE" });
    for (const table of [
      "platform_admins",
      "platform_admin_requests",
      "platform_admin_invites",
      "platform_admin_actions",
    ]) {
      await expect(db.query(`truncate private.${table}`)).rejects.toMatchObject({ code: "MLTRN" });
    }
  });

  it("has no organisation_id column, so 9.2's company deletion leaves it", async () => {
    const { rows } = await db.query<{ table_name: string }>(
      `select table_name from information_schema.columns
       where table_schema = 'private' and column_name = 'organisation_id'
         and table_name like 'platform_admin%'`,
    );
    expect(rows).toEqual([]);
  });
});

describe("an admin never acts on their own company (AP.3 onwards)", () => {
  it("refuses a company the admin belongs to, allows another", async () => {
    const other = await createTenantUser("pa-other-co", `Other Co ${randomUUID().slice(0, 6)}`);
    await db.query("begin");
    try {
      await db.query("select set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ sub: owner.id, role: "authenticated" }),
      ]);
      await expect(
        db.query("select private.platform_admin_assert_outside($1)", [owner.orgId]),
      ).rejects.toMatchObject({ code: "MLPAC" });
    } finally {
      await db.query("rollback");
    }
    await db.query("begin");
    try {
      await db.query("select set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ sub: owner.id, role: "authenticated" }),
      ]);
      await db.query("select private.platform_admin_assert_outside($1)", [other.orgId]);
    } finally {
      await db.query("rollback");
    }
  });
});

describe("review fixes", () => {
  it("L1: a session from before the person became an admin counts for nothing", async () => {
    await db.query("begin");
    try {
      const sessionId = randomUUID();
      await db.query(
        `insert into auth.sessions (id, user_id, created_at, updated_at)
         values ($1, $2, now() - interval '30 days', now())`,
        [sessionId, owner.id],
      );
      await db.query("select set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({
          sub: owner.id,
          role: "authenticated",
          aal: "aal2",
          amr: AMR.aal2,
          session_id: sessionId,
        }),
      ]);
      await db.query("set local role authenticated");
      const me = await db.query<{ r: string | null }>("select public.platform_admin_me() as r");
      expect(me.rows[0]!.r).toBeNull();
      await expect(db.query("select * from public.platform_admins_list()")).rejects.toMatchObject({
        code: "MLPA1",
      });
    } finally {
      await db.query("rollback");
    }
  });

  async function rawInvite(
    invitedBy: string,
    createdDaysAgo = 0,
  ): Promise<{ id: string; token: string }> {
    const token = randomBytes(32).toString("base64url");
    const { rows } = await db.query<{ id: string }>(
      `insert into private.platform_admin_invites
         (email, role, invited_by, created_at, token_hash, issue_due, issued_at, expires_at, sends)
       values ($1, 'read_only', $2, now() - make_interval(days => $3), $4, false,
         now() - interval '1 minute', now() + interval '6 days', 1)
       returning id`,
      [`pa-raw-${randomUUID()}@example.test`, invitedBy, createdDaysAgo, hash(token)],
    );
    return { id: rows[0]!.id, token };
  }

  it("L2: an invite whose inviter is no longer an owner, or older than 14 days, can't be used", async () => {
    const byReadOnly = await rawInvite(second.id);
    const old = await rawInvite(owner.id, 15);
    for (const inv of [byReadOnly, old]) {
      const { rows } = await db.query<{ email: string }>(
        "select email from private.platform_admin_invites where id = $1",
        [inv.id],
      );
      const made = await adminClient().auth.admin.createUser({
        email: rows[0]!.email,
        email_confirm: true,
      });
      await expect(
        as({ id: made.data.user!.id }, "select public.platform_admin_invite_accept($1)", [
          hash(inv.token),
        ]),
      ).rejects.toMatchObject({ code: "MLPAF" });
    }
    const looked = await asServer("select * from public.platform_admin_invite_lookup($1)", [
      hash(old.token),
    ]);
    expect(looked.rows).toEqual([]);
    for (const inv of [byReadOnly, old]) {
      await db.query(
        `update private.platform_admin_invites set cancelled_at = now(), cancelled_by = invited_by,
           cancelled_reason = 'cancelled' where id = $1`,
        [inv.id],
      );
    }
  });

  it("L2: removing an owner closes the invites they sent", async () => {
    const leaver = await createTestUser("pa-leaver");
    await db.query("insert into private.platform_admins (user_id, role) values ($1, 'owner')", [
      leaver.id,
    ]);
    const inv = await rawInvite(leaver.id);
    const req = await as<{ r: { request_id: string } }>(
      owner,
      "select public.platform_admin_remove($1) as r",
      [leaver.id],
    );
    await as(second, "select public.platform_admin_confirm($1)", [req.rows[0]!.r.request_id]);
    const { rows } = await db.query<{ cancelled_reason: string }>(
      "select cancelled_reason from private.platform_admin_invites where id = $1",
      [inv.id],
    );
    expect(rows[0]!.cancelled_reason).toBe("inviter_left");
  });

  it("L4: an admin whose login was deleted counts for nothing", async () => {
    const count = async () =>
      (await db.query<{ n: number }>("select private.platform_admin_active_count('owner') as n"))
        .rows[0]!.n;
    const ghost = await createTestUser("pa-ghost");
    await db.query("insert into private.platform_admins (user_id, role) values ($1, 'owner')", [
      ghost.id,
    ]);
    const before = await count();
    const gone = await adminClient().auth.admin.deleteUser(ghost.id);
    expect(gone.error).toBeNull();
    expect(await count()).toBe(before - 1);
  });

  it("L6: at most 10 new invites an owner in 24 hours", async () => {
    let refused: string | undefined;
    for (let i = 0; i < 12 && !refused; i += 1) {
      try {
        await as(owner, "select public.platform_admin_add($1, 'read_only')", [
          `pa-many-${randomUUID()}@example.test`,
        ]);
      } catch (error) {
        refused = (error as { code?: string }).code;
      }
    }
    expect(refused).toBe("MLPAH");
    const { rows } = await db.query<{ n: string }>(
      `select (select count(*) from private.platform_admin_requests
                where kind = 'add' and requested_by = $1 and requested_at > now() - interval '24 hours')
            + (select count(*) from private.platform_admin_invites
                where request_id is null and invited_by = $1 and created_at > now() - interval '24 hours') as n`,
      [owner.id],
    );
    expect(Number(rows[0]!.n)).toBe(10);
  });

  it("re-review L1: factors are reset only for a real re-add, never for another login", async () => {
    const issueFor = async (email: string): Promise<string | null> => {
      const { rows } = await db.query<{ id: string }>(
        `insert into private.platform_admin_invites (email, role, invited_by)
         values ($1, 'read_only', $2) returning id`,
        [email.toLowerCase(), owner.id],
      );
      const issued = await asServer<{ login_user_id: string | null }>(
        "select * from public.platform_admin_invite_issue($1, $2)",
        [rows[0]!.id, hash(randomBytes(32).toString("base64url"))],
      );
      await db.query(
        `update private.platform_admin_invites set cancelled_at = now(), cancelled_by = invited_by,
           cancelled_reason = 'cancelled' where id = $1`,
        [rows[0]!.id],
      );
      return issued.rows[0]!.login_user_id;
    };
    // A customer login that never held an admin role: its factors are left alone.
    const customer = await createTestUser("pa-customer-factors");
    expect(await issueFor(customer.email)).toBeNull();
    // A login that held a role before: a real re-add.
    const former = await createTestUser("pa-former");
    await db.query(
      `insert into private.platform_admins (user_id, role, removed_at, removed_reason)
       values ($1, 'support', now(), 'removed')`,
      [former.id],
    );
    expect(await issueFor(former.email)).toBe(former.id);
  });
});
