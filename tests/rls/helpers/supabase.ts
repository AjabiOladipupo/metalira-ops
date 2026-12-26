/**
 * Test-only helpers for the RLS suite. They talk to the LOCAL Supabase stack
 * (`pnpm db:start`) and refuse any other host, so a stray environment variable
 * can never point these tests at a hosted project.
 *
 * Reading the secret key here is a deliberate, test-only exception to the
 * "secret key only under src/server/" rule (see tests/unit/secret-key-boundary.test.ts).
 */
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import pg from "pg";

import type { Database } from "@/types/db";

export type Client = SupabaseClient<Database>;

export interface LocalEnv {
  apiUrl: string;
  publishableKey: string;
  secretKey: string;
  dbUrl: string;
}

let cachedEnv: LocalEnv | undefined;

function assertLocal(url: string, name: string): void {
  const host = new URL(url).hostname;
  if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(host)) {
    throw new Error(`${name} must point at the local Supabase stack, got host "${host}".`);
  }
}

function readStatus(): Record<string, string> {
  const cli = path.join(process.cwd(), "node_modules", "supabase", "dist", "supabase.js");
  if (!existsSync(cli)) {
    throw new Error("Supabase CLI not installed: run pnpm install.");
  }
  const out = execFileSync(process.execPath, [cli, "status", "-o", "json"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const start = out.indexOf("{");
  if (start === -1) {
    throw new Error(`Unexpected output from supabase status: ${out.slice(0, 200)}`);
  }
  return JSON.parse(out.slice(start)) as Record<string, string>;
}

/**
 * Local stack settings. Uses SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY,
 * SUPABASE_SECRET_KEY and SUPABASE_DB_URL when all four are set, otherwise
 * parses `supabase status -o json`.
 */
export function loadLocalEnv(): LocalEnv {
  if (cachedEnv) return cachedEnv;

  const env = process.env;
  let result: LocalEnv;
  if (
    env.SUPABASE_URL &&
    env.SUPABASE_PUBLISHABLE_KEY &&
    env.SUPABASE_SECRET_KEY &&
    env.SUPABASE_DB_URL
  ) {
    result = {
      apiUrl: env.SUPABASE_URL,
      publishableKey: env.SUPABASE_PUBLISHABLE_KEY,
      secretKey: env.SUPABASE_SECRET_KEY,
      dbUrl: env.SUPABASE_DB_URL,
    };
  } else {
    const status = readStatus();
    const apiUrl = status.API_URL;
    const publishableKey = status.PUBLISHABLE_KEY ?? status.ANON_KEY;
    const secretKey = status.SECRET_KEY ?? status.SERVICE_ROLE_KEY;
    const dbUrl = status.DB_URL;
    if (!apiUrl || !publishableKey || !secretKey || !dbUrl) {
      throw new Error("supabase status did not return API_URL, keys and DB_URL.");
    }
    result = { apiUrl, publishableKey, secretKey, dbUrl };
  }

  assertLocal(result.apiUrl, "Supabase API URL");
  assertLocal(result.dbUrl, "Supabase DB URL");
  cachedEnv = result;
  return result;
}

const noSession = { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false };

/** Secret-key client. Bypasses RLS, but not grants or triggers. */
export function adminClient(): Client {
  const { apiUrl, secretKey } = loadLocalEnv();
  return createClient<Database>(apiUrl, secretKey, { auth: noSession });
}

/** Publishable-key client with no session (the anon role). */
export function anonClient(headers?: Record<string, string>): Client {
  const { apiUrl, publishableKey } = loadLocalEnv();
  return createClient<Database>(apiUrl, publishableKey, {
    auth: noSession,
    ...(headers ? { global: { headers } } : {}),
  });
}

export interface TestUser {
  id: string;
  email: string;
  client: Client;
}

/** Creates a confirmed user with a random email and returns a signed-in client. */
export async function createTestUser(label: string, fullName?: string): Promise<TestUser> {
  const email = `rls-${label}-${randomUUID()}@example.test`;
  // The "a1" suffix guarantees the letters_digits password rule in config.toml.
  const password = `${randomBytes(18).toString("base64url")}a1`;

  const { data, error } = await adminClient().auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: fullName ? { full_name: fullName } : {},
  });
  if (error || !data.user) {
    throw new Error(`Could not create test user ${label}: ${error?.message ?? "no user"}`);
  }
  await markPasswordTrusted(data.user.id);

  const client = anonClient();
  const signIn = await client.auth.signInWithPassword({ email, password });
  if (signIn.error) {
    throw new Error(`Could not sign in test user ${label}: ${signIn.error.message}`);
  }

  return { id: data.user.id, email, client };
}

/** A user with their own organisation, created through the public RPC. */
export interface TenantUser extends TestUser {
  orgId: string;
}

export async function createTenantUser(label: string, orgName: string): Promise<TenantUser> {
  const user = await createTestUser(label);
  const { data, error } = await user.client.rpc("create_organisation", { p_name: orgName });
  if (error || !data) {
    throw new Error(`Could not create organisation for ${label}: ${error?.message ?? "no id"}`);
  }
  return { ...user, orgId: data };
}

/** node-postgres client connected as `postgres` (owner of the public tables). */
export async function pgClient(): Promise<pg.Client> {
  const client = new pg.Client({ connectionString: loadLocalEnv().dbUrl });
  await client.connect();
  return client;
}

/**
 * Slice 1.13: a password counts only once chosen after the address was confirmed
 * (app_metadata.password_set_at, which the app writes after an email link). Test users made with
 * the secret key get it here, as accounts confirmed before the 1.13 migration got it there.
 */
export async function markPasswordTrusted(userId: string): Promise<void> {
  const { error } = await adminClient().auth.admin.updateUserById(userId, {
    app_metadata: { password_set_at: new Date(Date.now() + 1000).toISOString() },
  });
  if (error) throw new Error(`Could not mark the password: ${error.message}`);
}

/**
 * Slice 9.0 (security review M3): a signed-in request is trusted only while its access token's
 * session is still a row of auth.sessions (private.session_trusted calls private.session_live).
 * Claims a test sets by hand with a `sub` get a real session row for that user, inserted on `db`
 * (inside the caller's transaction it goes with the rollback), and its `session_id`. Claims with
 * no `sub`, or that already name a session, come back unchanged. Call it before `set local role`.
 */
export async function liveClaims(
  db: pg.ClientBase,
  claims: Record<string, unknown>,
): Promise<string> {
  if (typeof claims.sub !== "string" || "session_id" in claims) return JSON.stringify(claims);
  const sessionId = randomUUID();
  await db.query(
    "insert into auth.sessions (id, user_id, created_at, updated_at) values ($1, $2, now(), now())",
    [sessionId, claims.sub],
  );
  return JSON.stringify({ ...claims, session_id: sessionId });
}

/**
 * Slice 9.0 (security review M3): a new email-link session for an existing login, as the app's
 * own sign-in makes one (the worker app's PIN sign-in and an emailed link both end in verifyOtp).
 * Used where a test needs a session made after something signed the user out everywhere (ending
 * a worker's employment deletes their sessions, and their old token is no longer trusted).
 */
export async function freshSession(email: string): Promise<Client> {
  const link = await adminClient().auth.admin.generateLink({ type: "magiclink", email });
  if (link.error) throw new Error(`Could not make a sign-in link: ${link.error.message}`);
  const client = anonClient();
  const verified = await client.auth.verifyOtp({
    type: "email",
    token_hash: link.data.properties!.hashed_token,
  });
  if (verified.error) throw new Error(`Could not sign in again: ${verified.error.message}`);
  return client;
}

/** A membership row for test setup. */
export interface MembershipSeed {
  organisation_id: string;
  user_id: string;
  role: string;
  worker_id?: string | null;
}

/**
 * Kinds seeded as the table owner, not with the secret key: the secret key can't make owners
 * (slice 1.13) or super admins (CR.1), and Finance it adds can't decide on payroll until an owner
 * confirms it (CR.2, owner decision 3 Dec 2026).
 */
const SEEDED_AS_TABLE_OWNER = new Set(["owner", "super_admin", "hr", "finance"]);

/**
 * Adds a membership for test setup: owners, super admins, HR and Finance as the table owner (as a
 * migration would; HR and Finance the secret key gives wait for an owner's confirmation), every
 * other kind with the secret key. Returns the error rather than throwing.
 */
export async function insertMembership(
  admin: Client,
  row: MembershipSeed,
): Promise<{ error: { message: string; code?: string } | null }> {
  if (!SEEDED_AS_TABLE_OWNER.has(row.role)) {
    const { error } = await admin.from("memberships").insert(row as never);
    return { error };
  }
  const db = await pgClient();
  try {
    await db.query(
      `insert into public.memberships (organisation_id, user_id, role, worker_id)
       values ($1, $2, $3::public.membership_role, $4)`,
      [row.organisation_id, row.user_id, row.role, row.worker_id ?? null],
    );
    return { error: null };
  } catch (error) {
    const e = error as { message?: string; code?: string };
    return { error: { message: e.message ?? "insert failed", code: e.code } };
  } finally {
    await db.end();
  }
}

/**
 * Adds a membership as the database owner (postgres), for seeding what only the definer
 * functions may write, such as an extra owner: the secret key can't make owners (slice 1.13).
 */
export async function insertMembershipAsOwner(
  orgId: string,
  userId: string,
  role: string,
): Promise<void> {
  const db = await pgClient();
  try {
    await db.query(
      "insert into public.memberships (organisation_id, user_id, role) values ($1, $2, $3::public.membership_role)",
      [orgId, userId, role],
    );
  } finally {
    await db.end();
  }
}

/**
 * Slice PJ.S: a new company starts on Simple project tools. Tests of the Advanced tools (targets,
 * risks, the work statement, budgets, stage checks, dependencies, checklists) switch their
 * company to Advanced first, as an owner would in Settings.
 */
export async function useAdvancedProjectTools(orgId: string): Promise<void> {
  const { error } = await adminClient()
    .from("organisations")
    .update({ project_tools: "advanced" })
    .eq("id", orgId);
  if (error) throw new Error(`Could not switch project tools: ${error.message}`);
}
