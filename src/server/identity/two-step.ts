import "server-only";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { cache } from "react";

import {
  cleanCode,
  functionMissing,
  TWO_STEP_OFF,
  TWO_STEP_TEXT,
  tryOutMode,
  twoStepHref,
  twoStepNext,
  type TwoStepNext,
  type TwoStepState,
} from "@/lib/auth/two-step";
import { errorSummary } from "@/lib/observability/scrub";
import { getSupabasePublicEnv } from "@/lib/supabase/env";
import { createServerSupabase } from "@/lib/supabase/server";
import type { Database } from "@/types/db";

import { sendTwoStepLockNotices } from "./two-step-notices";

/**
 * Slice 2.6a: two-step sign-in, server side. The database is the boundary: a session that owes a code
 * reads and changes nothing there. This finds out what the session owes, so the person sees the right
 * page, and checks codes with Supabase Auth, each try counted first (5 in 15 minutes).
 * The app never sees a device's secret after set-up and never keeps a code.
 */

type Client = SupabaseClient<Database>;

/** The session's level, from its verified token. */
async function aal(supabase: Client): Promise<string | null> {
  const { data, error } = await supabase.auth.getClaims();
  const level = (data?.claims as { aal?: unknown } | undefined)?.aal;
  return !error && typeof level === "string" ? level : null;
}

export interface Device {
  id: string;
  name: string;
  addedAt: string;
}

/** The login's finished phone apps, oldest first. Null when they can't be read. */
export async function listDevices(supabase: Client): Promise<Device[] | null> {
  const { data, error } = await supabase.auth.mfa.listFactors();
  if (error) return null;
  return (data.totp ?? [])
    .filter((f) => f.status === "verified")
    .map((f) => ({ id: f.id, name: f.friendly_name || "Phone app", addedAt: f.created_at }))
    .sort((a, b) => a.addedAt.localeCompare(b.addedAt));
}

/**
 * TRY-OUT ONLY (remove after the merge, src/lib/auth/two-step.ts): on a preview without 2.6a's database
 * part, a login with a phone app is asked for its code by the pages. A read that fails asks for the code,
 * so an error never opens a door.
 */
async function tryOutState(supabase: Client): Promise<TwoStepState> {
  const [devices, level, admin] = await Promise.all([
    listDevices(supabase),
    aal(supabase),
    supabase.rpc("platform_admin_me"),
  ]);
  if (level === null) return TWO_STEP_OFF; // signed out
  const on = devices === null || devices.length > 0;
  return {
    ...TWO_STEP_OFF,
    mode: "tryout",
    on,
    passed: !on || level === "aal2",
    metaliraAdmin: admin.data !== null,
  };
}

/** What the signed-in login owes, read with `supabase`'s own session. */
export async function readTwoStep(supabase: Client): Promise<TwoStepState> {
  const { data, error } = await supabase.rpc("my_two_step");
  if (error) {
    if (tryOutMode(process.env.VERCEL_ENV, error)) return tryOutState(supabase);
    // No 2.6a in the database: sign-in works as before. Anything else opens nothing by itself: the
    // database still refuses a session that owes a code, whatever this says.
    if (!functionMissing(error))
      console.error("identity.two_step_read_failed:", errorSummary(error));
    return TWO_STEP_OFF;
  }
  const row = data?.[0];
  if (!row) return TWO_STEP_OFF;
  return {
    mode: "live",
    on: row.is_on,
    passed: row.passed,
    required: row.required,
    dueAt: row.due_at,
    overdue: row.overdue,
    seesPay: row.sees_pay,
    metaliraAdmin: row.metalira_admin,
    lockedUntil: row.locked_until,
    resetDueAt: row.reset_due_at,
    emailConfirmed: row.email_confirmed,
  };
}

/** The same for this request, read once. */
export const getTwoStep = cache(async (): Promise<TwoStepState> =>
  readTwoStep(await createServerSupabase()),
);

/**
 * Right after a sign-in: what it still owes. A reset support started whose 3 days are over is applied
 * here, so nobody waits for the daily job.
 */
export async function twoStepAfterSignIn(supabase: Client): Promise<TwoStepNext> {
  let state = await readTwoStep(supabase);
  if (state.resetDueAt && Date.parse(state.resetDueAt) <= Date.now()) {
    const { data, error } = await supabase.rpc("two_step_apply_my_reset");
    if (error) console.error("identity.two_step_reset_failed:", errorSummary(error));
    if (data === true) state = await readTwoStep(supabase);
  }
  return twoStepNext(state);
}

/** Whether this session owes a two-step code (or the set-up of it) before anything opens. */
export async function codeOwed(): Promise<boolean> {
  return twoStepNext(await getTwoStep()) !== "none";
}

/** Render only: to the code page when this session owes a code, back to `next` after it. */
export async function redirectIfCodeOwed(next: string): Promise<void> {
  if (await codeOwed()) redirect(twoStepHref(next));
}

/**
 * Supabase itself refuses to change a password or an address from a session with no code once the login
 * has a phone app, on here or not (a Metalira admin's). True when that is this session.
 */
export async function supabaseWantsCode(supabase: Client): Promise<boolean> {
  if ((await aal(supabase)) === "aal2") return false;
  return ((await listDevices(supabase)) ?? []).length > 0;
}

export type CodeResult = "right" | "wrong" | "locked" | "busy" | "failed";

/** Counts a try before the code is looked at. */
async function mayTry(supabase: Client): Promise<"yes" | "locked" | "failed"> {
  const { data, error } = await supabase.rpc("two_step_try_code");
  // Only a try-out has no count: anywhere else a code nobody counts isn't looked at.
  if (error) return tryOutMode(process.env.VERCEL_ENV, error) ? "yes" : "failed";
  return data === true ? "yes" : "locked";
}

/** What a refusal by Supabase Auth means. */
function refusal(error: { status?: number | undefined; code?: string | undefined }): CodeResult {
  if (error.status === 429) return "busy";
  // The Auth hook's own lock (Team plan) reads as a wrong code; the count below finds the lock.
  return error.code === "mfa_verification_failed" || error.code === "mfa_verification_rejected"
    ? "wrong"
    : "failed";
}

/** Checks `code` against the devices given, as one try. A right code raises this very session. */
export async function checkCode(
  supabase: Client,
  code: string,
  deviceIds?: string[],
): Promise<CodeResult> {
  const ids = deviceIds ?? (await listDevices(supabase))?.map((d) => d.id);
  if (!ids || ids.length === 0) return "failed";
  const allowed = await mayTry(supabase);
  if (allowed !== "yes") return allowed;
  let result: CodeResult = "failed";
  for (const factorId of ids) {
    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId, code });
    if (!error) {
      const right = await supabase.rpc("two_step_code_right");
      if (right.error && !functionMissing(right.error)) {
        console.error("identity.two_step_count_failed:", errorSummary(right.error));
      }
      return "right";
    }
    result = refusal(error);
    if (result !== "wrong") return result;
  }
  const { data } = await supabase.rpc("two_step_code_wrong");
  if (data === true) {
    after(() => sendTwoStepLockNotices());
    return "locked";
  }
  return result;
}

/** The sentence for a code that didn't go through. `tries` counts the refusals so far, this one included. */
export function codeMessage(result: Exclude<CodeResult, "right">, tries: number): string {
  if (result === "locked") return TWO_STEP_TEXT.locked;
  if (result === "busy") return TWO_STEP_TEXT.busy;
  if (result === "failed") return TWO_STEP_TEXT.failed;
  return tries >= 2 ? TWO_STEP_TEXT.clock : TWO_STEP_TEXT.wrong;
}

type Wrong = { ok: false; field: "password" | "code"; message: string };
export type SignedInAgain = { ok: true; supabase: Client } | Wrong;

const WRONG_PASSWORD = "That password isn't right.";

/**
 * The password typed again, and the code when `needsCode`, tried on a client of its own. Right: that client,
 * its sign-in still open for the caller to use or close. Wrong: the sign-in is closed here, so none is ever
 * left behind, least of all one that typed the password and not the code.
 */
async function tryApart(
  user: { id: string; email: string },
  password: string,
  needsCode: boolean,
  typedCode: unknown,
): Promise<{ ok: true; apart: Client } | Wrong> {
  const code = needsCode ? cleanCode(typedCode) : null;
  if (needsCode && !code) return { ok: false, field: "code", message: TWO_STEP_TEXT.needCode };
  const { url, publishableKey } = getSupabasePublicEnv();
  const apart = createClient<Database>(url, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const { data, error } = await apart.auth.signInWithPassword({ email: user.email, password });
  if (error || data.user?.id !== user.id) {
    if (data.user) await apart.auth.signOut({ scope: "local" });
    return { ok: false, field: "password", message: WRONG_PASSWORD };
  }
  if (!code) return { ok: true, apart };
  let result: CodeResult = "failed";
  try {
    result = await checkCode(apart, code);
  } finally {
    if (result !== "right") await apart.auth.signOut({ scope: "local" });
  }
  return result === "right"
    ? { ok: true, apart }
    : { ok: false, field: "code", message: codeMessage(result, 1) };
}

/**
 * The steps that ask for the password again (the sole owner's bank change and verification, linking one's
 * own record, closing or reopening the company, turning Google back on). Signs the person in again, on the
 * server, and returns the client whose session typed the password just now. The caller has counted the
 * try and knows the login has a password.
 *
 * With two-step sign-in on, the code is asked for as well, and both are checked apart from the browser's
 * sign-in: it moves to the new one only when both are right, so a wrong code never signs anybody out.
 */
export async function signInAgain(
  user: { id: string; email: string },
  password: string,
  typedCode: unknown,
): Promise<SignedInAgain> {
  const supabase = await createServerSupabase();
  if (!(await readTwoStep(supabase)).on) {
    const { data, error } = await supabase.auth.signInWithPassword({ email: user.email, password });
    if (error || data.user?.id !== user.id) {
      if (data.user && data.user.id !== user.id) await supabase.auth.signOut({ scope: "local" });
      return { ok: false, field: "password", message: WRONG_PASSWORD };
    }
    return { ok: true, supabase };
  }
  const tried = await tryApart(user, password, true, typedCode);
  if (!tried.ok) return tried;
  const { data } = await tried.apart.auth.getSession();
  const moved = data.session
    ? await supabase.auth.setSession({
        access_token: data.session.access_token,
        refresh_token: data.session.refresh_token,
      })
    : null;
  if (!moved || moved.error) {
    await tried.apart.auth.signOut({ scope: "local" });
    return { ok: false, field: "code", message: TWO_STEP_TEXT.failed };
  }
  return { ok: true, supabase };
}

/**
 * Only whether it is the same person (signing a letter): the password, and the code with two-step on. The
 * browser's sign-in stays as it is, and the one tried here is closed whatever the answer.
 */
export async function samePersonAgain(
  user: { id: string; email: string },
  password: string,
  typedCode: unknown,
): Promise<{ ok: true } | Wrong> {
  const { on } = await readTwoStep(await createServerSupabase());
  const tried = await tryApart(user, password, on, typedCode);
  if (!tried.ok) return tried;
  await tried.apart.auth.signOut({ scope: "local" });
  return { ok: true };
}
