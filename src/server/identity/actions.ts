"use server";

import type { User } from "@supabase/supabase-js";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { after } from "next/server";
import type { z } from "zod";

import { ACCOUNT_CLOSED } from "@/lib/auth/account-closed";
import { passwordTrusted, PASSWORD_SET_AT_KEY } from "@/lib/auth/amr";
import {
  APP_HOME_PATH,
  CHECK_EMAIL_PATH,
  NEXT_PATH_KEY,
  SIGN_IN_PATH,
  isWorkerAppMetadata,
  safeNextPath,
} from "@/lib/auth/routes";
import { twoStepHref } from "@/lib/auth/two-step";
import { getSupabasePublicEnv } from "@/lib/supabase/env";
import { createServerSupabase } from "@/lib/supabase/server";

import { forgetCompany, rememberCompany } from "./company-choice";
import { emailLinkAllowed } from "./email-link-limit";
import type { FormState } from "./form-state";
import { sendSetPasswordLink } from "./invite-password";
import {
  beginPasswordSignIn,
  clearPasswordFailures,
  notifyPasswordLock,
  passwordLimitAddress,
  recordPasswordFailure,
} from "./password-sign-in-limit";
import { appOrigin } from "./origin";
import {
  formFields,
  magicLinkSchema,
  signInPasswordSchema,
  signUpSchema,
  switchOrganisationSchema,
} from "./schemas";
import { loginBlocked } from "./login-blocked";
import { getSession } from "./session";
import { ensureOrganisationForNewUser } from "./sign-up";
import { twoStepAfterSignIn } from "./two-step";
import { sendOwnerWelcome } from "./welcome";
import { errorSummary } from "@/lib/observability/scrub";

const NOT_CONFIGURED = "Sign-in is not set up on this deployment yet.";
const TOO_MANY = "Too many attempts. Wait a few minutes and try again.";
const SOMETHING_WRONG = "Something went wrong on our side. Try again in a minute.";

function configured(): boolean {
  try {
    getSupabasePublicEnv();
    return true;
  } catch {
    return false;
  }
}

function invalid(error: z.ZodError, values: Record<string, string>): FormState {
  const fieldErrors: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = String(issue.path[0] ?? "");
    if (key && !fieldErrors[key]) fieldErrors[key] = issue.message;
  }
  return { ok: false, fieldErrors, values };
}

function isRateLimited(error: { status?: number; code?: string }): boolean {
  return error.status === 429 || error.code === "over_request_rate_limit";
}

/**
 * Creates the pending organisation, if any, and queues the welcome email. A failure here never
 * blocks signing in: the user lands on the no-access page and the next sign-in tries again.
 */
async function finishOwnerSignUp(
  supabase: Awaited<ReturnType<typeof createServerSupabase>>,
  user: User,
): Promise<void> {
  let created: Awaited<ReturnType<typeof ensureOrganisationForNewUser>> = null;
  try {
    created = await ensureOrganisationForNewUser(supabase, user);
  } catch (error) {
    // Name and message only: the raw error carries PostgREST details and hints, which can
    // echo the submitted company name into the logs.
    console.error("identity.first_organisation_failed:", errorSummary(error));
  }
  if (created) {
    const org = created;
    after(() => sendOwnerWelcome(user, org, user.user_metadata?.full_name));
  }
}

export async function signInWithPassword(_prev: FormState, formData: FormData): Promise<FormState> {
  const fields = formFields(formData);
  const values = { email: fields.email ?? "" };
  const parsed = signInPasswordSchema.safeParse(fields);
  if (!parsed.success) return invalid(parsed.error, values);
  if (!configured()) return { ok: false, formError: NOT_CONFIGURED, values };

  // Slice 9.0 (security review M2, re-review M-1): the app's own attempt count, per typed address
  // and per visitor address. The attempt is reserved in one atomic step before Supabase Auth sees
  // the password, so attempts sent in parallel count too. A locked address, a busy visitor address
  // and a count that can't be read all get the same message, whether or not the address has an
  // account. Supabase's own 429 leaves the reservation to lapse after 15 minutes.
  const requestHeaders = await headers();
  const attemptId = await beginPasswordSignIn(
    parsed.data.email,
    passwordLimitAddress(requestHeaders),
  );
  if (!attemptId) return { ok: false, formError: TOO_MANY, values };

  const supabase = await createServerSupabase();
  const { data, error } = await supabase.auth.signInWithPassword({
    email: parsed.data.email,
    password: parsed.data.password,
  });
  if (error || !data.user) {
    if (error && isRateLimited(error)) return { ok: false, formError: TOO_MANY, values };
    // Only reachable with the right password, so it reveals nothing to a guesser.
    if (error?.code === "email_not_confirmed") {
      await clearPasswordFailures(attemptId);
      return {
        ok: false,
        formError: "Confirm your email address first. Use the link we sent when you signed up.",
        values,
      };
    }
    const lockId = await recordPasswordFailure(attemptId);
    if (lockId) {
      const email = parsed.data.email;
      after(() => notifyPasswordLock(lockId, email));
    }
    // Never say which of the two was wrong.
    return { ok: false, formError: "That email and password don't match an account.", values };
  }
  await clearPasswordFailures(attemptId);

  // Slice AP.3 (owner decision 2): nobody in a company Metalira banned signs in. The session is
  // already worth nothing in the database; end it here and say so.
  if (await loginBlocked(supabase)) {
    await supabase.auth.signOut({ scope: "local" });
    return { ok: false, formError: ACCOUNT_CLOSED, values };
  }

  // Slice 1.13: a password counts only once it was chosen after the address was confirmed. A
  // password set before that may be someone else's (they signed the address up first), so it
  // opens nothing: sign out and email a link to choose a password, worded the same either way.
  if (
    !isWorkerAppMetadata(data.user.app_metadata) &&
    !passwordTrusted(data.user.app_metadata?.[PASSWORD_SET_AT_KEY], data.user.email_confirmed_at)
  ) {
    await supabase.auth.signOut({ scope: "local" });
    if (await emailLinkAllowed({ kind: "email", value: parsed.data.email }, requestHeaders)) {
      await sendSetPasswordLink(parsed.data.email, safeNextPath(parsed.data.next));
    }
    redirect(`${CHECK_EMAIL_PATH}?sent=password`);
  }

  // Slice 2.6a: the two-step code, when this login owes one. Nothing opens before it, here or in the
  // database, and the code page goes on from where this stops.
  if ((await twoStepAfterSignIn(supabase)) !== "none") {
    redirect(twoStepHref(safeNextPath(parsed.data.next)));
  }

  // Covers an owner who confirmed their email in another browser, where the link could not
  // finish signing them in.
  await finishOwnerSignUp(supabase, data.user);
  redirect(safeNextPath(parsed.data.next));
}

export async function sendMagicLink(_prev: FormState, formData: FormData): Promise<FormState> {
  const fields = formFields(formData);
  const values = { email: fields.email ?? "" };
  const parsed = magicLinkSchema.safeParse(fields);
  if (!parsed.success) return invalid(parsed.error, values);
  if (!configured()) return { ok: false, formError: NOT_CONFIGURED, values };

  const supabase = await createServerSupabase();
  const next = safeNextPath(parsed.data.next);
  // The magic-link template (supabase/templates/magic_link.html) links to the Site URL's
  // /auth/confirm and passes this redirect URL along as `redirect_to`; only the `next` path in
  // it is used (emailLinkNextPath). Without the template, Supabase's default PKCE link lands
  // on /auth/callback with the same `next`.
  const { error } = await supabase.auth.signInWithOtp({
    email: parsed.data.email,
    options: {
      shouldCreateUser: false,
      emailRedirectTo: `${await appOrigin()}/auth/callback?next=${encodeURIComponent(next)}`,
    },
  });
  if (error && isRateLimited(error)) return { ok: false, formError: TOO_MANY, values };
  // Any other error (most often: no account with that email) looks like success, so the form
  // cannot be used to find out who has an account.
  redirect(`${CHECK_EMAIL_PATH}?sent=link`);
}

/**
 * Owner sign-up (slice 1.13): name, company and email first; no password yet. Supabase emails a
 * confirmation link (or, for an address that already has an account, a sign-in link); it signs
 * them in, the company is created (ensureOrganisationForNewUser) and the app asks them to choose
 * their password (/set-password) before anything opens. Whoever typed the address never picks the
 * password, and a password someone set earlier through the Auth API is never trusted.
 */
export async function signUp(_prev: FormState, formData: FormData): Promise<FormState> {
  const fields = formFields(formData);
  const values = {
    fullName: fields.fullName ?? "",
    companyName: fields.companyName ?? "",
    email: fields.email ?? "",
  };
  const parsed = signUpSchema.safeParse(fields);
  if (!parsed.success) return invalid(parsed.error, values);
  if (!configured()) return { ok: false, formError: NOT_CONFIGURED, values };

  const { fullName, companyName, email } = parsed.data;
  if (!(await emailLinkAllowed({ kind: "email", value: email }, await headers()))) {
    return { ok: false, formError: TOO_MANY, values };
  }
  const supabase = await createServerSupabase();
  const { error } = await supabase.auth.signInWithOtp({
    email,
    options: {
      shouldCreateUser: true,
      emailRedirectTo: `${await appOrigin()}/auth/callback?next=${APP_HOME_PATH}`,
      // Used only when the account is new. full_name fills profiles.full_name
      // (private.handle_new_user); company_name waits for the confirmed sign-in
      // (ensureOrganisationForNewUser); next_path is where the confirmation link lands.
      data: { full_name: fullName, company_name: companyName, [NEXT_PATH_KEY]: APP_HOME_PATH },
    },
  });

  if (error) {
    if (isRateLimited(error) || error.code === "over_email_send_rate_limit") {
      return { ok: false, formError: TOO_MANY, values };
    }
    if (error.code === "signup_disabled" || error.code === "otp_disabled") {
      return { ok: false, formError: "New accounts are closed for now.", values };
    }
    return { ok: false, formError: SOMETHING_WRONG, values };
  }

  redirect(`${CHECK_EMAIL_PATH}?sent=signup`);
}

export async function signOut(): Promise<void> {
  if (configured()) {
    const supabase = await createServerSupabase();
    await supabase.auth.signOut();
  }
  await forgetCompany();
  redirect(SIGN_IN_PATH);
}

/**
 * Makes another of the user's organisations the active one. The id is checked against the
 * user's own manager memberships on the server; the cookie only narrows what the app shows,
 * and row-level security still decides what the user can read.
 */
export async function switchOrganisation(formData: FormData): Promise<void> {
  const parsed = switchOrganisationSchema.safeParse(formFields(formData));
  const session = await getSession();
  if (!session) redirect(SIGN_IN_PATH);
  if (!parsed.success) return;

  const target = session.managerMemberships.find(
    (m) => m.organisationId === parsed.data.organisationId,
  );
  if (!target) return;

  await rememberCompany(target.organisationId);
  redirect(APP_HOME_PATH);
}
