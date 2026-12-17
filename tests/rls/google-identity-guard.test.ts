/**
 * Slice GS.3 (GS.2 independent security review L1; migration 20261217100000_google_identity_guard;
 * docs/GOOGLE_SIGN_IN.md "GS.3"), against the real database: a `google` identity is written only
 * for the login's own confirmed address, verified by Google, whatever Auth path writes it (the
 * id_token grant's `link_identity`, the hosted flow, auto-linking). The writes run as
 * `supabase_auth_admin`, the role Supabase Auth uses, in the order GoTrue uses:
 * (a) a new Google sign-up: user row, then identity, then the confirm, in one transaction;
 * (b) auto-linking to an existing confirmed login with the same verified address;
 * (c) another address, refused; (d) an unverified Google address, refused;
 * (e) an existing login whose own address was never confirmed, refused;
 * and a repeat sign-in's update (passes) and a Google address change (refused).
 */
import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { adminClient, loadLocalEnv, pgClient } from "./helpers/supabase";

let db: pg.Client;
let auth: pg.Client;
const made: string[] = [];

/** A connection as Supabase Auth's own role (the local stack's password). */
async function authAdminClient(): Promise<pg.Client> {
  const url = new URL(loadLocalEnv().dbUrl);
  url.username = "supabase_auth_admin";
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  return client;
}

async function confirmedLogin(label: string) {
  const email = `rls-gs3-${label}-${randomUUID()}@example.test`;
  const { data, error } = await adminClient().auth.admin.createUser({ email, email_confirm: true });
  if (error || !data.user) throw new Error(`Could not create ${label}: ${error?.message}`);
  made.push(data.user.id);
  return { id: data.user.id, email };
}

const identityData = (email: string, verified: unknown = true) =>
  JSON.stringify({ sub: randomUUID(), email, email_verified: verified, full_name: "Ada Obi" });

/** Inserts a Google identity as Supabase Auth would, on `client` (default: autocommit). */
async function insertGoogle(
  userId: string,
  data: string,
  client: pg.Client = auth,
): Promise<{ providerId: string }> {
  const providerId = `g-${randomUUID()}`;
  await client.query(
    `insert into auth.identities (provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
     values ($1, $2, $3, 'google', now(), now(), now())`,
    [providerId, userId, data],
  );
  return { providerId };
}

async function googleCount(userId: string): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    "select count(*)::int as n from auth.identities where user_id = $1 and provider = 'google'",
    [userId],
  );
  return rows[0]?.n ?? 0;
}

const MLGS2 = { code: "MLGS2" };

beforeAll(async () => {
  db = await pgClient();
  auth = await authAdminClient();
});

afterAll(async () => {
  for (const id of made) await adminClient().auth.admin.deleteUser(id);
  await auth.end();
  await db.end();
});

describe("Google identities only for the login's own verified address (GS.3)", () => {
  it("(a) lets a new Google sign-up through: user, identity, then the confirm, in one transaction", async () => {
    const id = randomUUID();
    const email = `rls-gs3-new-${randomUUID()}@example.test`;
    made.push(id);
    await auth.query("begin");
    try {
      await auth.query(
        `insert into auth.users (instance_id, id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
         values ('00000000-0000-0000-0000-000000000000', $1, 'authenticated', 'authenticated', $2,
           '{"provider":"google","providers":["google"]}', '{}', now(), now())`,
        [id, email],
      );
      // GoTrue inserts the identity before it confirms the new login.
      await insertGoogle(id, identityData(email.toUpperCase()));
      await auth.query(
        "update auth.users set email_confirmed_at = now(), confirmation_token = '' where id = $1",
        [id],
      );
      await auth.query("commit");
    } catch (error) {
      await auth.query("rollback");
      throw error;
    }
    expect(await googleCount(id)).toBe(1);
  });

  it("refuses a new login made in an earlier transaction and still unconfirmed (the mark is per transaction)", async () => {
    const id = randomUUID();
    const email = `rls-gs3-late-${randomUUID()}@example.test`;
    made.push(id);
    await auth.query(
      `insert into auth.users (instance_id, id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
       values ('00000000-0000-0000-0000-000000000000', $1, 'authenticated', 'authenticated', $2, '{}', '{}', now(), now())`,
      [id, email],
    );
    await expect(insertGoogle(id, identityData(email))).rejects.toMatchObject(MLGS2);
  });

  it('(b) auto-links to an existing confirmed login with the same verified address, JSON true or "true"', async () => {
    const login = await confirmedLogin("link");
    await insertGoogle(login.id, identityData(` ${login.email.toUpperCase()} `));
    const second = await confirmedLogin("link-string");
    await insertGoogle(second.id, identityData(second.email, "true"));
    expect(await googleCount(login.id)).toBe(1);
    expect(await googleCount(second.id)).toBe(1);
  });

  it("(c) refuses a Google identity with another address, as `link_identity` with a stolen session would make", async () => {
    const victim = await confirmedLogin("victim");
    await expect(
      insertGoogle(victim.id, identityData(`attacker-${randomUUID()}@example.test`)),
    ).rejects.toMatchObject(MLGS2);
    // Also with the victim's own Google identity already there: the victim's sign-in stays whole.
    await insertGoogle(victim.id, identityData(victim.email));
    await expect(
      insertGoogle(victim.id, identityData(`attacker-${randomUUID()}@example.test`)),
    ).rejects.toMatchObject(MLGS2);
    expect(await googleCount(victim.id)).toBe(1);
  });

  it("(d) refuses an address Google didn't verify, or a missing one", async () => {
    const login = await confirmedLogin("unverified");
    for (const verified of [false, "false", null, "yes"]) {
      await expect(
        insertGoogle(login.id, identityData(login.email, verified)),
      ).rejects.toMatchObject(MLGS2);
    }
    await expect(
      insertGoogle(login.id, JSON.stringify({ sub: randomUUID(), email_verified: true })),
    ).rejects.toMatchObject(MLGS2);
    expect(await googleCount(login.id)).toBe(0);
  });

  it("(e) refuses an existing login whose own address was never confirmed", async () => {
    const email = `rls-gs3-unconfirmed-${randomUUID()}@example.test`;
    const { data, error } = await adminClient().auth.admin.createUser({
      email,
      password: `Pw-${randomUUID()}`,
      email_confirm: false,
    });
    if (error || !data.user) throw new Error(`Could not create: ${error?.message}`);
    made.push(data.user.id);
    await expect(insertGoogle(data.user.id, identityData(email))).rejects.toMatchObject(MLGS2);
    expect(await googleCount(data.user.id)).toBe(0);
  });

  it("lets a repeat sign-in refresh the identity, and refuses a Google address that changed", async () => {
    const login = await confirmedLogin("repeat");
    const { providerId } = await insertGoogle(login.id, identityData(login.email));
    // GoTrue's AccountExists path: identity_data and last_sign_in_at from Google's current claims.
    await auth.query(
      `update auth.identities set identity_data = $2, last_sign_in_at = now()
       where provider_id = $1 and provider = 'google'`,
      [providerId, identityData(login.email)],
    );
    await auth.query(
      "update auth.identities set last_sign_in_at = now() where provider_id = $1 and provider = 'google'",
      [providerId],
    );
    await expect(
      auth.query(
        "update auth.identities set identity_data = $2 where provider_id = $1 and provider = 'google'",
        [providerId, identityData(`moved-${randomUUID()}@example.test`)],
      ),
    ).rejects.toMatchObject(MLGS2);
    await expect(
      auth.query(
        "update auth.identities set identity_data = $2 where provider_id = $1 and provider = 'google'",
        [providerId, identityData(login.email, false)],
      ),
    ).rejects.toMatchObject(MLGS2);
    // Nor can the identity be moved to another login.
    const other = await confirmedLogin("other");
    await expect(
      auth.query("update auth.identities set user_id = $2 where provider_id = $1", [
        providerId,
        other.id,
      ]),
    ).rejects.toMatchObject(MLGS2);
    expect(await googleCount(login.id)).toBe(1);
  });

  it("leaves other providers alone and is skipped in replica mode (restores)", async () => {
    const login = await confirmedLogin("email-identity");
    // createUser made the email identity already; another provider's row isn't checked.
    const { rows } = await db.query<{ n: number }>(
      "select count(*)::int as n from auth.identities where user_id = $1 and provider = 'email'",
      [login.id],
    );
    expect(rows[0]?.n).toBe(1);
    await db.query("begin");
    try {
      await db.query("set local session_replication_role = replica");
      await insertGoogle(login.id, identityData(`restored-${randomUUID()}@example.test`), db);
      await db.query("commit");
    } catch (error) {
      await db.query("rollback");
      throw error;
    }
    expect(await googleCount(login.id)).toBe(1);
  });

  it("keeps the guard's functions private and the triggers out of ENABLE ALWAYS", async () => {
    const { rows } = await db.query<{
      name: string;
      definer: boolean;
      public_exec: boolean;
      auth_exec: boolean;
    }>(
      `select p.proname as name, p.prosecdef as definer,
         has_function_privilege('anon', p.oid, 'execute') as public_exec,
         has_function_privilege('authenticated', p.oid, 'execute') as auth_exec
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'private' and p.proname in ('google_identity_guard', 'mark_auth_user_created')
       order by 1`,
    );
    expect(rows).toEqual([
      { name: "google_identity_guard", definer: true, public_exec: false, auth_exec: false },
      { name: "mark_auth_user_created", definer: true, public_exec: false, auth_exec: false },
    ]);
    const triggers = await db.query<{ name: string; enabled: string }>(
      `select tgname as name, tgenabled as enabled from pg_trigger
       where tgname in ('auth_identities_google_guard', 'auth_identities_google_guard_update', 'auth_users_mark_created')
       order by 1`,
    );
    expect(triggers.rows).toEqual([
      { name: "auth_identities_google_guard", enabled: "O" },
      { name: "auth_identities_google_guard_update", enabled: "O" },
      { name: "auth_users_mark_created", enabled: "O" },
    ]);
  });
});
