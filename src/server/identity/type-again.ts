import "server-only";

import { headers } from "next/headers";
import { after } from "next/server";

import { workerMessages } from "@/lib/messages/worker";
import { createServerSupabase } from "@/lib/supabase/server";
import { REAUTH_WINDOW_MINUTES, soloReauthAllowed } from "@/server/billing/solo-bank-change";
import { createAdminSupabase } from "@/server/supabase/admin";

import { passwordMissingForSession } from "./google";
import { notifyCompanyThrottled } from "./sign-in-alerts";
import { samePersonAgain } from "./two-step";
import { checkWorkerPin, clientIp, databaseSignInStore, ipKey } from "./worker-sign-in";

/**
 * "Type your PIN (or password) again", for a step that needs to know it is still the same person holding
 * the phone (slice 2.2a: signing a letter). One place for both, so two-step sign-in (2.6a) has one place
 * to change.
 *
 * - A PIN counts with the worker sign-in's own counters: 5 wrong ones lock signing in for 15 minutes. The
 *   session the person has stays open, and the words say so.
 * - A password is checked in a session of its own that is closed at once. The person's own session is not
 *   replaced (with two-step sign-in on, its code is asked for too), so it keeps whatever it was signed in with. 5 tries in 15 minutes, right ones too,
 *   counted apart from the bank steps that ask for the password.
 *
 * Says only whether it was right. What it lets the person do is the caller's to record.
 */
/** `needsCode`: the password was right, or not looked at, and the two-step code is what is missing or wrong. */
export type TypedAgain = { ok: true } | { ok: false; message: string; needsCode?: true };

const NOT_CHECKED = "That couldn't be checked. Try again in a minute.";

export async function pinTypedAgain(
  worker: { workerId: string; organisationId: string; staffId: string; userId: string },
  pin: string,
): Promise<TypedAgain> {
  if (!/^[0-9]{6}$/.test(pin)) return { ok: false, message: "Type your 6-digit PIN." };
  const admin = createAdminSupabase({ channel: "worker_app" });
  const { data: org, error } = await admin
    .from("organisations")
    .select("company_code")
    .eq("id", worker.organisationId)
    .maybeSingle();
  if (error || !org?.company_code) return { ok: false, message: NOT_CHECKED };
  const result = await checkWorkerPin(
    databaseSignInStore(admin),
    { companyCode: org.company_code, staffId: worker.staffId, pin },
    ipKey(clientIp(await headers())),
  );
  const alert = result.alertOrganisationId;
  if (alert) after(() => notifyCompanyThrottled(alert));
  switch (result.status) {
    case "signed_in":
      return result.workerId === worker.workerId && result.authUserId === worker.userId
        ? { ok: true }
        : { ok: false, message: NOT_CHECKED };
    case "invalid":
      return {
        ok: false,
        message:
          "That PIN isn't right. After 5 wrong tries, signing in is locked for 15 minutes. Don't sign out, or you can't clock in until then.",
      };
    case "locked":
      return {
        ok: false,
        message:
          "5 wrong PINs, so signing in is locked for 15 minutes. You are still signed in here: don't sign out, and you can still clock in. Then try again.",
      };
    case "held":
      return {
        ok: false,
        message:
          "Your PIN was locked 3 times in a day, so it needs a new one. Ask HR. You are still signed in here: don't sign out, and you can still clock in.",
      };
    case "company_throttled":
      return { ok: false, message: workerMessages.signIn.companyThrottled };
    case "ip_blocked":
      return { ok: false, message: workerMessages.signIn.ipBlocked };
  }
}

export async function passwordTypedAgain(
  user: { id: string; email: string },
  password: string,
  code?: unknown,
): Promise<TypedAgain> {
  // Slice GS.1: a login that only ever used Google has none yet, and is told how to set one.
  const missing = await passwordMissingForSession();
  if (missing) return { ok: false, message: missing };
  if (!password) return { ok: false, message: "Type your password." };
  if (!(await soloReauthAllowed(user.id, "letter-sign"))) {
    return {
      ok: false,
      message: `Too many tries. Wait ${REAUTH_WINDOW_MINUTES} minutes, then type your password again.`,
    };
  }
  // With two-step sign-in on, its code too (slice 2.6a). The sign-in it opens to check is always closed.
  const checked = await samePersonAgain(user, password, code);
  if (checked.ok) return checked;
  return {
    ok: false,
    message: checked.message,
    ...(checked.field === "code" ? { needsCode: true as const } : {}),
  };
}

/** The signed-in session's own id, for the database's record of what was checked in it. */
export async function currentSessionId(): Promise<string | null> {
  const supabase = await createServerSupabase();
  const { data } = await supabase.auth.getClaims();
  const id = data?.claims?.session_id;
  return typeof id === "string" ? id : null;
}
