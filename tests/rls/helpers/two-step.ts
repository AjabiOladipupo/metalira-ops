/** Slice 2.6a: two-step sign-in in tests, with real codes against the local Supabase Auth. */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import type pg from "pg";

import { totpCode } from "../../e2e/helpers/totp";
import {
  adminClient,
  anonClient,
  insertMembership,
  liveClaims,
  markPasswordTrusted,
  type Client,
} from "./supabase";

/** The file an owner of the database pastes to take the check out. */
export const TAKE_OUT = readFileSync(
  path.join(process.cwd(), "supabase", "take-out", "two-step-sign-in.sql"),
  "utf8",
);
/** The file that puts it back. */
export const PUT_BACK = readFileSync(
  path.join(process.cwd(), "supabase", "take-out", "two-step-sign-in-back.sql"),
  "utf8",
);
/** Without its own begin and commit, to run inside a test's transaction. */
export const inside = (file: string) => file.replace(/^begin;$/m, "").replace(/^commit;$/m, "");

/** private.session_trusted() as it was before 2.6a, under another name, to compare answers. */
export function oldCheckAs(name: string): string {
  const start = TAKE_OUT.indexOf("CREATE OR REPLACE FUNCTION private.session_trusted()");
  const end = TAKE_OUT.indexOf("$function$\n;", start);
  if (start < 0 || end < 0) throw new Error("The take-out file has no session_trusted()");
  return `${TAKE_OUT.slice(start, end)}$function$`.replace(
    "private.session_trusted()",
    `${name}()`,
  );
}

export interface Login {
  id: string;
  email: string;
  password: string;
}

export async function makeLogin(label: string, fullName = "Ada Obi"): Promise<Login> {
  const email = `rls-${label}-${randomUUID()}@example.test`;
  const password = `${randomBytes(18).toString("base64url")}a1`;
  const { data, error } = await adminClient().auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: fullName },
  });
  if (error || !data.user) throw new Error(`Could not make ${label}: ${error?.message}`);
  await markPasswordTrusted(data.user.id);
  return { id: data.user.id, email, password };
}

export async function signIn(login: Login): Promise<Client> {
  const client = anonClient();
  const { error } = await client.auth.signInWithPassword(login);
  if (error) throw new Error(`Could not sign in: ${error.message}`);
  return client;
}

export async function member(orgId: string, login: Login, role: string): Promise<Login> {
  const { error } = await insertMembership(adminClient(), {
    organisation_id: orgId,
    user_id: login.id,
    role,
  });
  if (error) throw new Error(`Could not add ${role}: ${error.message}`);
  return login;
}

export interface Device {
  id: string;
  secret: string;
}

/** Sets a phone app up and types its first code, as Settings > Your account does. */
export async function addDevice(client: Client, name = "Phone"): Promise<Device> {
  const { data, error } = await client.auth.mfa.enroll({ factorType: "totp", friendlyName: name });
  if (error) throw new Error(`Could not set up a device: ${error.code}`);
  const device = { id: data.id, secret: data.totp.secret };
  await typeCode(client, device);
  return device;
}

export async function typeCode(client: Client, device: Device, code?: string): Promise<void> {
  const { error } = await client.auth.mfa.challengeAndVerify({
    factorId: device.id,
    code: code ?? totpCode(device.secret),
  });
  if (error) throw new Error(`Code refused: ${error.code ?? `${error.status} ${error.message}`}`);
}

/** The code sent to the person's own email, typed in this session, as the page asks for it. */
export async function confirmEmail(client: Client): Promise<void> {
  const { data } = await client.auth.getUser();
  const code = String(10_000_000 + Math.floor(Math.random() * 89_999_999));
  // 5 an hour is the limit; tests that need more start the hour again.
  await adminClient().rpc("two_step_email_code_issue", {
    p_user_id: data.user!.id,
    p_code_hash: `\\x${createHash("sha256").update(code).digest("hex")}`,
  });
  const typed = await client.rpc("two_step_confirm_email", { p_code: code });
  if (typed.data !== true) throw new Error(`Email not confirmed: ${typed.error?.code ?? "wrong"}`);
}

/** Two-step on, all the way. */
export async function turnOn(client: Client): Promise<Device> {
  await confirmEmail(client);
  const device = await addDevice(client);
  const { error } = await client.rpc("two_step_turn_on");
  if (error) throw new Error(`Could not turn it on: ${error.code} ${error.message}`);
  return device;
}

export function claimsOf(client: Client): Promise<Record<string, unknown>> {
  return client.auth.getSession().then(({ data }) => {
    const part = data.session!.access_token.split(".")[1]!;
    return JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as Record<string, unknown>;
  });
}

/** Runs `run` as these claims in a transaction that is always rolled back. */
export async function withClaims<T>(
  db: pg.Client,
  claims: Record<string, unknown> | null,
  run: () => Promise<T>,
  setup?: () => Promise<unknown>,
): Promise<T> {
  await db.query("begin");
  try {
    if (setup) await setup();
    await db.query("select set_config('request.jwt.claims', $1, true)", [
      claims ? await liveClaims(db, claims) : "",
    ]);
    return await run();
  } finally {
    await db.query("rollback");
  }
}
