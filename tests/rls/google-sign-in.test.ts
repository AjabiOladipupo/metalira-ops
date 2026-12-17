/**
 * Slice GS.1, Sign in with Google (migration 20261216100000_google_sign_in; docs/GOOGLE_SIGN_IN.md),
 * against the real database:
 * - A Google session (every amr method `oauth`) is trusted only for a non-worker login whose
 *   confirmed address equals a Google identity's verified address; then it reads its own rows and
 *   makes its first company, with no password (owner decision 1).
 * - Never a fresh password (private.fresh_password_sign_in: FP.3, MC.3, 9.2, 9.5) and never the
 *   admin portal (private.platform_admin_role), owner decision 2.
 * - A banned company (AP.3), a revoked session (9.0) and a worker login refuse it as any session.
 * - An invite is accepted by a Google session of the invited address with no password (MLPW1).
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  adminClient,
  createTestUser,
  liveClaims,
  markPasswordTrusted,
  pgClient,
  type TestUser,
} from "./helpers/supabase";

let db: pg.Client;
let google: { id: string; email: string };
let googleOrg: string;
let passwordUser: TestUser;

const OAUTH = [{ method: "oauth", timestamp: Math.floor(Date.now() / 1000) }];

/** A confirmed login with no password at all, as Google sign-up makes one. */
async function googleLogin(label: string, appMetadata: Record<string, unknown> = {}) {
  const email = `rls-gs1-${label}-${randomUUID()}@example.test`;
  const { data, error } = await adminClient().auth.admin.createUser({
    email,
    email_confirm: true,
    app_metadata: appMetadata,
    user_metadata: { full_name: "Ada Obi" },
  });
  if (error || !data.user) throw new Error(`Could not create ${label}: ${error?.message}`);
  return { id: data.user.id, email };
}

/**
 * Gives the login a Google identity with that address and verified flag. Since GS.3 the database
 * refuses a Google identity that isn't the login's own verified address
 * (tests/rls/google-identity-guard.test.ts), so `legacy` writes one with triggers off
 * (session_replication_role replica, as a restore does): a row from before GS.3, which GS.1's
 * google_session_trusted must still refuse.
 */
async function linkGoogle(userId: string, email: string, verified = true, legacy = false) {
  await db.query("begin");
  try {
    if (legacy) await db.query("set local session_replication_role = replica");
    await db.query(
      `insert into auth.identities (provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
       values ($1, $2, $3, 'google', now(), now(), now())`,
      [
        `g-${randomUUID()}`,
        userId,
        JSON.stringify({ sub: userId, email, email_verified: verified, full_name: "Ada Obi" }),
      ],
    );
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

/**
 * Runs `sql` as the user with the given amr (a live session row), then rolls back unless
 * `commit`. `setup` runs first, as the table owner, inside the same transaction.
 */
async function as<T extends pg.QueryResultRow = Record<string, unknown>>(
  userId: string,
  sql: string,
  options: {
    amr?: unknown[];
    aal?: string;
    setup?: () => Promise<unknown>;
    afterClaims?: (claims: { session_id: string }) => Promise<unknown>;
    commit?: boolean;
    params?: unknown[];
    appMetadata?: Record<string, unknown>;
  } = {},
): Promise<pg.QueryResult<T>> {
  await db.query("begin");
  try {
    if (options.setup) await options.setup();
    const claims = await liveClaims(db, {
      sub: userId,
      role: "authenticated",
      aal: options.aal ?? "aal1",
      amr: options.amr ?? OAUTH,
      app_metadata: options.appMetadata ?? { provider: "google" },
    });
    if (options.afterClaims) await options.afterClaims(JSON.parse(claims));
    await db.query("select set_config('request.jwt.claims', $1, true)", [claims]);
    await db.query("set local role authenticated");
    const result = await db.query<T>(sql, options.params ?? []);
    await db.query(options.commit ? "commit" : "rollback");
    return result;
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

/** The same, as the table owner (definer helpers revoked from `authenticated`). */
async function asOwnerWithClaims<T extends pg.QueryResultRow = Record<string, unknown>>(
  userId: string,
  sql: string,
  options: {
    amr?: unknown[];
    aal?: string;
    setup?: () => Promise<unknown>;
    appMetadata?: Record<string, unknown>;
  } = {},
): Promise<T | undefined> {
  await db.query("begin");
  try {
    if (options.setup) await options.setup();
    const claims = await liveClaims(db, {
      sub: userId,
      role: "authenticated",
      aal: options.aal ?? "aal1",
      amr: options.amr ?? OAUTH,
      app_metadata: options.appMetadata ?? { provider: "google" },
    });
    await db.query("select set_config('request.jwt.claims', $1, true)", [claims]);
    const result = await db.query<T>(sql);
    return result.rows[0];
  } finally {
    await db.query("rollback");
  }
}

const trusted = (userId: string, amr: unknown[] = OAUTH) =>
  asOwnerWithClaims<{ ok: boolean }>(userId, "select private.session_trusted() as ok", {
    amr,
  }).then((row) => row?.ok);

beforeAll(async () => {
  db = await pgClient();
  google = await googleLogin("owner");
  await linkGoogle(google.id, google.email.toUpperCase());
  passwordUser = await createTestUser("gs1-password");
  // The Google session makes its own first company (create_first_organisation needs a trusted
  // session): no password was ever set on this login.
  const { rows } = await as<{ id: string }>(
    google.id,
    "select public.create_first_organisation('GS1 Google Co') as id",
    { commit: true },
  );
  googleOrg = rows[0]!.id;
});

afterAll(async () => {
  await db?.end();
});

describe("a Google session", () => {
  it("is trusted for a verified Google identity on the login's own address, with no password", async () => {
    expect(googleOrg).toBeTruthy();
    expect(await trusted(google.id)).toBe(true);
    const { rows } = await as<{ role: string }>(
      google.id,
      "select role from public.memberships where user_id = $1",
      { params: [google.id] },
    );
    expect(rows.map((r) => r.role)).toEqual(["owner"]);
  });

  it("is untrusted when Google didn't verify the address, or it is another address, or there is none", async () => {
    const unverified = await googleLogin("unverified");
    await linkGoogle(unverified.id, unverified.email, false, true);
    expect(await trusted(unverified.id)).toBe(false);

    const other = await googleLogin("other");
    await linkGoogle(other.id, `someone-else-${randomUUID()}@example.test`, true, true);
    expect(await trusted(other.id)).toBe(false);

    const none = await googleLogin("none");
    expect(await trusted(none.id)).toBe(false);
    await expect(as(none.id, "select public.create_first_organisation('Nope Co')")).rejects.toThrow(
      /sign in to create an organisation/,
    );
  });

  it("is untrusted when another Google identity with another address is on the login (review M1)", async () => {
    const victim = await googleLogin("two-googles");
    await linkGoogle(victim.id, victim.email);
    expect(await trusted(victim.id)).toBe(true);
    // An attacker with a stolen session links their own Google account through the Auth API
    // (refused since GS.3; a row from before it, or a restore, is still refused a session).
    await linkGoogle(victim.id, `attacker-${randomUUID()}@example.test`, true, true);
    expect(await trusted(victim.id)).toBe(false);
  });

  it("is trusted with a TOTP step beside Google, never with anything else beside it (review L4)", async () => {
    expect(
      await trusted(google.id, [
        { method: "oauth", timestamp: 1 },
        { method: "totp", timestamp: 2 },
      ]),
    ).toBe(true);
    expect(
      await trusted(google.id, [
        { method: "oauth", timestamp: 1 },
        { method: "otp", timestamp: 2 },
      ]),
    ).toBe(false);
    expect(await trusted(google.id, [{ method: "totp", timestamp: 2 }])).toBe(false);
  });

  it("never falls back to the password for a Google session (independent review H1)", async () => {
    // A login WITH a trusted password: someone with a stolen session linked their own Google
    // account (another address) and signs in with it, skipping the app's callback.
    const victim = await createTestUser("gs1-h1");
    expect(await trusted(victim.id, [{ method: "password", timestamp: 1 }])).toBe(true);
    await linkGoogle(victim.id, `attacker-${randomUUID()}@example.test`, true, true);
    expect(await trusted(victim.id, [{ method: "oauth", timestamp: 1 }])).toBe(false);
    expect(
      await trusted(victim.id, [
        { method: "oauth", timestamp: 1 },
        { method: "totp", timestamp: 2 },
      ]),
    ).toBe(false);
    // The password session itself still counts.
    expect(await trusted(victim.id, [{ method: "password", timestamp: 1 }])).toBe(true);
    // And such a Google session accepts no invite sent to the victim's address.
    const token = randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, "");
    await db.query(
      `insert into public.membership_invites (organisation_id, email, role, token_hash, created_by, expires_at)
       values ($1, $2, 'admin', encode(extensions.digest($3, 'sha256'), 'hex'), $4, now() + interval '7 days')`,
      [googleOrg, victim.email.toLowerCase(), token, google.id],
    );
    await expect(
      as(victim.id, "select public.accept_membership_invite($1)", { params: [token] }),
    ).rejects.toMatchObject({ code: "42501" });
  });

  it("blocks Google after a cancel link until turned back on with a fresh password (re-review M-R1)", async () => {
    const owner = await googleLogin("cancelled");
    await linkGoogle(owner.id, owner.email);
    await markPasswordTrusted(owner.id);
    expect(await trusted(owner.id)).toBe(true);
    const tokenId = randomUUID();
    await db.query("begin");
    try {
      await db.query("set local session_replication_role = replica");
      await db.query(
        `insert into private.solo_bank_cancel_tokens
           (id, organisation_id, account_id, user_id, token_hash, expires_at)
         values ($1, $2, gen_random_uuid(), $3, decode(repeat('cd', 32), 'hex'), now() + interval '6 days')`,
        [tokenId, googleOrg, owner.id],
      );
      await db.query("commit");
    } catch (error) {
      await db.query("rollback");
      throw error;
    }
    await db.query("update private.solo_bank_cancel_tokens set used_at = now() where id = $1", [
      tokenId,
    ]);
    const googles = async () =>
      (
        await db.query<{ n: number }>(
          "select count(*)::int as n from auth.identities where user_id = $1 and provider = 'google'",
          [owner.id],
        )
      ).rows[0]?.n;
    expect(await googles()).toBe(0);
    // Supabase links the same verified address again on the next Google sign-in: still blocked.
    await linkGoogle(owner.id, owner.email);
    expect(await trusted(owner.id)).toBe(false);
    // The block has no time limit (third review L1): 31 days on, still untrusted.
    await db.query(
      "update private.google_sign_in_blocks set blocked_at = now() - interval '31 days' where user_id = $1",
      [owner.id],
    );
    expect(await trusted(owner.id)).toBe(false);
    // Turning it back on needs a password typed in the last 5 minutes.
    await expect(
      as(owner.id, "select public.reenable_google_sign_in()", {
        amr: [{ method: "password", timestamp: Math.floor(Date.now() / 1000) - 3600 }],
      }),
    ).rejects.toMatchObject({ code: "MLGS1" });
    await expect(as(owner.id, "select public.reenable_google_sign_in()")).rejects.toMatchObject({
      code: "MLGS1",
    });
    await as(owner.id, "select public.reenable_google_sign_in()", {
      amr: [{ method: "password", timestamp: Math.floor(Date.now() / 1000) }],
      commit: true,
    });
    expect(await trusted(owner.id)).toBe(true);
  });

  it("blocks Google after support signs the login out everywhere (re-review L-R4)", async () => {
    const login = await googleLogin("support-out");
    await linkGoogle(login.id, login.email);
    expect(await trusted(login.id)).toBe(true);
    await db.query(
      `insert into private.platform_admin_actions (actor_user_id, action, target_user_id, reason)
       values ($1, 'support.signed_out', $2, 'GS.1 test')`,
      [passwordUser.id, login.id],
    );
    expect(await trusted(login.id)).toBe(false);
  });

  it("blocks Google after a password reset from a recovery link, not after a first password (L-R4)", async () => {
    const fresh = await googleLogin("first-password");
    await linkGoogle(fresh.id, fresh.email);
    // A login Google made has no password hash (the Auth admin API sets one, so clear it here).
    await db.query("update auth.users set encrypted_password = '' where id = $1", [fresh.id]);
    await db.query(
      "update auth.users set recovery_sent_at = now(), encrypted_password = crypt('First1pass', gen_salt('bf')) where id = $1",
      [fresh.id],
    );
    expect(await trusted(fresh.id)).toBe(true);
    await db.query(
      "update auth.users set recovery_sent_at = now(), encrypted_password = crypt('Reset2pass', gen_salt('bf')) where id = $1",
      [fresh.id],
    );
    expect(await trusted(fresh.id)).toBe(false);
    // Day 31 with the old identity (made before the block): still untrusted (third review L1).
    await db.query(
      "update private.google_sign_in_blocks set blocked_at = now() - interval '31 days' where user_id = $1",
      [fresh.id],
    );
    expect(await trusted(fresh.id)).toBe(false);
    // Turned back on from a fresh password session: trusted again.
    await markPasswordTrusted(fresh.id);
    await as(fresh.id, "select public.reenable_google_sign_in()", {
      amr: [{ method: "password", timestamp: Math.floor(Date.now() / 1000) }],
      commit: true,
    });
    expect(await trusted(fresh.id)).toBe(true);
  });

  it("writes google.blocked and google.reenabled audit rows in each managed company (third review L3)", async () => {
    const owner = await googleLogin("audit");
    await linkGoogle(owner.id, owner.email);
    const { rows: org } = await as<{ id: string }>(
      owner.id,
      "select public.create_first_organisation('GS1 Audit Co') as id",
      { commit: true },
    );
    const orgId = org[0]!.id;
    await db.query(
      `insert into private.platform_admin_actions (actor_user_id, action, target_user_id, reason)
       values ($1, 'support.signed_out', $2, 'GS.1 audit test')`,
      [passwordUser.id, owner.id],
    );
    await markPasswordTrusted(owner.id);
    await as(owner.id, "select public.reenable_google_sign_in()", {
      amr: [{ method: "password", timestamp: Math.floor(Date.now() / 1000) }],
      commit: true,
    });
    const { rows } = await db.query<{ action: string; cause: string; actor_id: string | null }>(
      `select action, after ->> 'cause' as cause, actor_id from public.audit_log
       where organisation_id = $1 and entity_id = $2 and action like 'google.%' order by at, action`,
      [orgId, owner.id],
    );
    expect(rows.map((r) => [r.action, r.cause])).toEqual([
      ["google.blocked", "support_sign_out"],
      ["google.reenabled", "support_sign_out"],
    ]);
    expect(rows[1]?.actor_id).toBe(owner.id);
  });

  it("records every new Google identity for the owners' email, whatever the path (L-R1)", async () => {
    const login = await googleLogin("outbox");
    await linkGoogle(login.id, login.email);
    const { rows } = await db.query<{ n: number }>(
      "select count(*)::int as n from private.google_link_notices where user_id = $1 and done_at is null",
      [login.id],
    );
    expect(rows[0]?.n).toBe(1);
  });

  it("is untrusted for a worker login, even with a verified Google identity", async () => {
    const worker = await googleLogin("worker", { login: "worker" });
    await linkGoogle(worker.id, worker.email);
    const row = await asOwnerWithClaims<{ ok: boolean; g: boolean }>(
      worker.id,
      "select private.session_trusted() as ok, private.google_session_trusted() as g",
      { appMetadata: { login: "worker" } },
    );
    expect(row).toEqual({ ok: false, g: false });
  });

  it("is untrusted once its session is gone (sign out everywhere, the FP.3 cancel link)", async () => {
    const { rows } = await as<{ ok: boolean }>(
      google.id,
      "select private.session_trusted() as ok",
      {
        afterClaims: (claims) =>
          db.query("delete from auth.sessions where id = $1", [claims.session_id]),
      },
    );
    expect(rows[0]?.ok).toBe(false);
  });

  it("is untrusted while the company is banned (AP.3)", async () => {
    const row = await asOwnerWithClaims<{ ok: boolean }>(
      google.id,
      "select private.session_trusted() as ok",
      {
        setup: () =>
          db.query(
            `insert into private.platform_company_holds (subject_organisation_id, kind, reason, placed_by)
             values ($1, 'ban', 'GS.1 test ban', $2)`,
            [googleOrg, passwordUser.id],
          ),
      },
    );
    expect(row?.ok).toBe(false);
  });
});

describe("a Google sign-in never counts as a password", () => {
  it("fails fresh_password_sign_in, which still passes for a password typed now", async () => {
    const google5 = await asOwnerWithClaims<{ ok: boolean }>(
      google.id,
      "select private.fresh_password_sign_in(interval '5 minutes') as ok",
    );
    expect(google5?.ok).toBe(false);
    const password5 = await asOwnerWithClaims<{ ok: boolean }>(
      passwordUser.id,
      "select private.fresh_password_sign_in(interval '5 minutes') as ok",
      { amr: [{ method: "password", timestamp: Math.floor(Date.now() / 1000) }] },
    );
    expect(password5?.ok).toBe(true);
  });

  it("never opens the admin portal: platform_admin_role is null for Google at aal2", async () => {
    const asAdmin = (userId: string) => () =>
      db.query(
        "insert into private.platform_admins (user_id, role, since) values ($1, 'owner', now() - interval '1 hour')",
        [userId],
      );
    const viaGoogle = await asOwnerWithClaims<{ role: string | null; ok: boolean }>(
      google.id,
      "select private.platform_admin_role() as role, private.platform_admin_session_ok() as ok",
      {
        aal: "aal2",
        amr: [
          { method: "totp", timestamp: Math.floor(Date.now() / 1000) },
          { method: "oauth", timestamp: Math.floor(Date.now() / 1000) },
        ],
        setup: asAdmin(google.id),
      },
    );
    expect(viaGoogle).toEqual({ role: null, ok: false });
    const viaGoogleOnly = await asOwnerWithClaims<{ role: string | null }>(
      google.id,
      "select private.platform_admin_role() as role",
      { aal: "aal2", setup: asAdmin(google.id) },
    );
    expect(viaGoogleOnly?.role).toBeNull();
    // The same row opens the portal for a password plus TOTP session (the control).
    const viaPassword = await asOwnerWithClaims<{ role: string | null }>(
      passwordUser.id,
      "select private.platform_admin_role() as role",
      {
        aal: "aal2",
        amr: [
          { method: "totp", timestamp: Math.floor(Date.now() / 1000) },
          { method: "password", timestamp: Math.floor(Date.now() / 1000) },
        ],
        setup: asAdmin(passwordUser.id),
      },
    );
    expect(viaPassword?.role).toBe("owner");
  });
});

describe("an invite accepted with Google", () => {
  async function invite(email: string): Promise<string> {
    const token = randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, "");
    await db.query(
      `insert into public.membership_invites (organisation_id, email, role, token_hash, created_by, expires_at)
       values ($1, $2, 'admin', encode(extensions.digest($3, 'sha256'), 'hex'), $4, now() + interval '7 days')`,
      [googleOrg, email, token, google.id],
    );
    return token;
  }

  it("joins with no password when the Google address is the invited one", async () => {
    const joiner = await googleLogin("joiner");
    await linkGoogle(joiner.id, joiner.email);
    const token = await invite(joiner.email.toLowerCase());
    const { rows } = await as<{ org: string }>(
      joiner.id,
      "select public.accept_membership_invite($1) as org",
      { params: [token] },
    );
    expect(rows[0]?.org).toBe(googleOrg);
  });

  it("still asks a login with no password and no Google session to choose one (MLPW1)", async () => {
    const joiner = await googleLogin("joiner-pw");
    await linkGoogle(joiner.id, joiner.email);
    const token = await invite(joiner.email.toLowerCase());
    await expect(
      as(joiner.id, "select public.accept_membership_invite($1)", {
        params: [token],
        amr: [{ method: "password", timestamp: 1 }],
      }),
    ).rejects.toMatchObject({ code: "MLPW1" });
  });

  it("refuses a Google login whose address isn't the invited one", async () => {
    const joiner = await googleLogin("joiner-other");
    await linkGoogle(joiner.id, joiner.email);
    const token = await invite(`invited-${randomUUID()}@example.test`);
    await expect(
      as(joiner.id, "select public.accept_membership_invite($1)", { params: [token] }),
    ).rejects.toThrow(/different email address/);
  });
});
