"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { after } from "next/server";

import { ACCOUNT_PATH, canUnlinkGoogle, googleIdentityOf } from "@/lib/auth/google";
import { APP_HOME_PATH, SIGN_IN_PATH } from "@/lib/auth/routes";
import { CUSTOMER_DPA } from "@/lib/legal/documents";
import { errorSummary } from "@/lib/observability/scrub";
import { createServerSupabase } from "@/lib/supabase/server";
import { REAUTH_WINDOW_MINUTES, soloReauthAllowed } from "@/server/billing/solo-bank-change";
import { legalDocumentApproved } from "@/server/legal/approved";
import { acceptDpaAtSignUp } from "@/server/legal/dpa";

import { emailLinkAllowed } from "./email-link-limit";
import { GOOGLE_TEST_COOKIE, googleEnabled, hasTrustedPassword, sessionFromGoogle } from "./google";
import { endOtherSessions, sendSetPasswordLink } from "./invite-password";
import { companyNameSchema, fullNameSchema } from "./names";
import { formFields, newPasswordSchema } from "./schemas";
import { configuredAppOrigin } from "./origin";
import { createOwnerCompany, type CreatedOrganisation } from "./sign-up";
import { sendOwnerWelcome } from "./welcome";

/**
 * Slice GS.1: the actions around Sign in with Google (docs/GOOGLE_SIGN_IN.md): naming a new
 * company after a Google sign-up, and Settings > Your account (link and unlink Google, set or
 * change the password). Lira is never involved; none of these is a registry capability for it.
 */

const FAILED = "That didn't work. Try again in a minute.";

export type CreateCompanyState = {
  formError?: string;
  fieldErrors?: { fullName?: string; companyName?: string; dpa?: string };
  values?: { fullName?: string; companyName?: string };
} | null;

/**
 * A new owner who signed up with Google names their company (the email sign-up asks on
 * /set-password instead). Only from a Google session; public.create_first_organisation makes the
 * company only for a trusted session (private.google_session_trusted) with no membership yet, one
 * per login, under a per-login lock.
 */
export async function createCompanyWithGoogleAction(
  _prev: CreateCompanyState,
  formData: FormData,
): Promise<CreateCompanyState> {
  const fields = formFields(formData);
  const values = { fullName: fields.fullName ?? "", companyName: fields.companyName ?? "" };
  const supabase = await createServerSupabase();
  const { data } = await supabase.auth.getUser();
  const user = data.user;
  if (!user) redirect(SIGN_IN_PATH);
  if (!(await sessionFromGoogle(supabase))) {
    return { formError: "Sign up from the Create an account page.", values };
  }
  const fullName = fullNameSchema.safeParse(values.fullName);
  const companyName = companyNameSchema.safeParse(values.companyName);
  const dpaApproved = legalDocumentApproved(CUSTOMER_DPA);
  const dpaMissing = dpaApproved && fields.dpa !== "yes";
  if (!fullName.success || !companyName.success || dpaMissing) {
    return {
      fieldErrors: {
        ...(fullName.success
          ? {}
          : { fullName: fullName.error.issues[0]?.message ?? "Enter your full name." }),
        ...(companyName.success
          ? {}
          : { companyName: companyName.error.issues[0]?.message ?? "Enter your company name." }),
        ...(dpaMissing ? { dpa: "Tick the box to accept the agreement." } : {}),
      },
      values,
    };
  }
  let created: CreatedOrganisation | null;
  try {
    // The user's own client: RLS (own row) and the audit trigger apply.
    await supabase.from("profiles").update({ full_name: fullName.data }).eq("user_id", user.id);
    // Null when the login already belongs to a company: nothing more is made.
    created = await createOwnerCompany(supabase, companyName.data);
    if (created) {
      await acceptDpaAtSignUp(supabase, created.organisationId, fields.dpa === "yes", dpaApproved);
    }
  } catch (error) {
    console.error("identity.google_company_failed:", errorSummary(error));
    return { formError: FAILED, values };
  }
  if (created) {
    const org = created;
    const name = fullName.data;
    after(() => sendOwnerWelcome(user, org, name));
  }
  redirect(APP_HOME_PATH);
}

export type AccountState = { ok?: boolean; message?: string; formError?: string } | null;

/**
 * Link Google to the signed-in login (Supabase's manual linking). Sends the browser to Google;
 * it comes back through /auth/callback, which keeps the link only when the Google address is the
 * login's own, verified address (else it is unlinked and the session signed out).
 */
export async function linkGoogleAction(): Promise<AccountState> {
  const supabase = await createServerSupabase();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect(SIGN_IN_PATH);
  if (!googleEnabled((await cookies()).get(GOOGLE_TEST_COOKIE)?.value)) {
    return { formError: "Sign in with Google isn't available." };
  }
  if (googleIdentityOf(data.user.identities)) return { message: "Google is already linked." };
  // Back to this same site (the PKCE cookie is set here). The Server Action's own Origin header,
  // when NEXT_PUBLIC_APP_URL isn't set; Supabase Auth only redirects to its allow list.
  const base = configuredAppOrigin() ?? (await headers()).get("origin") ?? "";
  if (!/^https?:\/\//.test(base)) return { formError: FAILED };
  const { data: link, error } = await supabase.auth.linkIdentity({
    provider: "google",
    options: {
      redirectTo: `${base}/auth/callback?next=${encodeURIComponent(ACCOUNT_PATH)}`,
      queryParams: { prompt: "select_account" },
      skipBrowserRedirect: true,
    },
  });
  if (error || !link.url) {
    if (error) console.error("identity.google_link_failed:", error.code ?? "unknown");
    return { formError: FAILED };
  }
  redirect(link.url);
}

/** Unlink Google, refused while it would leave no password to sign in with. */
export async function unlinkGoogleAction(): Promise<AccountState> {
  const supabase = await createServerSupabase();
  const { data } = await supabase.auth.getUser();
  const user = data.user;
  if (!user) redirect(SIGN_IN_PATH);
  const google = (user.identities ?? []).find((i) => i.provider === "google");
  if (!google) return { message: "Google isn't linked." };
  if (!canUnlinkGoogle({ hasPassword: hasTrustedPassword(user), googleLinked: true })) {
    return {
      formError: "Set a password first. Without one, Google is your only way in with this login.",
    };
  }
  const { error } = await supabase.auth.unlinkIdentity(google);
  if (error) {
    console.error("identity.google_unlink_failed:", error.code ?? "unknown");
    return { formError: FAILED };
  }
  // The Google sessions of this login end with it: they would be untrusted anyway.
  if (await sessionFromGoogle(supabase)) {
    await supabase.auth.signOut({ scope: "local" });
    redirect(SIGN_IN_PATH);
  }
  return { ok: true, message: "Google is unlinked. Sign in with your password or an email link." };
}

/**
 * A login with no trusted password (a Google-only owner) sets one through the app's existing
 * secure path: a sign-in link to their own address that lands on /set-password, where the
 * password is chosen from that email-link session (slice 1.13), the login's other sessions end and
 * it is recorded as trusted. Counted as every email link is.
 */
export async function sendPasswordSetupLinkAction(): Promise<AccountState> {
  const supabase = await createServerSupabase();
  const { data } = await supabase.auth.getUser();
  const user = data.user;
  if (!user?.email) redirect(SIGN_IN_PATH);
  if (hasTrustedPassword(user)) return { message: "Your password is already set." };
  if (!(await emailLinkAllowed({ kind: "email", value: user.email }, await headers()))) {
    return { formError: "Too many emails. Wait an hour and try again." };
  }
  await sendSetPasswordLink(user.email, ACCOUNT_PATH);
  return {
    ok: true,
    message: `We emailed ${user.email} a link. Open it on this device to choose your password.`,
  };
}

/**
 * Change a trusted password: the current one is required (Supabase checks it), counted as the
 * other password re-entries (5 in 15 minutes a login). The login's other sessions end.
 */
export async function changePasswordAction(
  _prev: AccountState,
  formData: FormData,
): Promise<AccountState> {
  const fields = formFields(formData);
  const supabase = await createServerSupabase();
  const { data } = await supabase.auth.getUser();
  const user = data.user;
  if (!user) redirect(SIGN_IN_PATH);
  if (!hasTrustedPassword(user)) {
    return { formError: "You haven't set a password yet. Use Set a password." };
  }
  const current = fields.currentPassword ?? "";
  const next = newPasswordSchema.safeParse(fields.newPassword ?? "");
  if (!current) return { formError: "Enter your current password." };
  if (!next.success) {
    return { formError: next.error.issues[0]?.message ?? "Choose a new password." };
  }
  if (!(await soloReauthAllowed(user.id))) {
    return {
      formError: `Too many tries. Wait ${REAUTH_WINDOW_MINUTES} minutes, then try again.`,
    };
  }
  const { error } = await supabase.auth.updateUser({
    password: next.data,
    current_password: current,
  });
  if (error) {
    if (error.code === "same_password") return { formError: "Choose a different password." };
    if (error.code === "weak_password") {
      return { formError: "Choose a stronger password with letters and numbers." };
    }
    if (error.code === "reauthentication_needed" || error.code === "reauthentication_not_valid") {
      return {
        formError: "For your safety, sign out and sign in again, then change your password.",
      };
    }
    // A wrong current password and anything else read the same.
    return { formError: "That didn't work. Check your current password and try again." };
  }
  try {
    await endOtherSessions(supabase);
  } catch (sessionsError) {
    console.error("identity.change_password_sessions_failed:", errorSummary(sessionsError));
  }
  return { ok: true, message: "Password changed. Your other sessions were signed out." };
}
