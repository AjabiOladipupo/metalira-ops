"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { after } from "next/server";

import { passwordTrusted, PASSWORD_SET_AT_KEY } from "@/lib/auth/amr";
import { CHECK_EMAIL_PATH, SIGN_IN_PATH, safeNextPath } from "@/lib/auth/routes";
import { CUSTOMER_DPA } from "@/lib/legal/documents";
import { createServerSupabase } from "@/lib/supabase/server";
import { legalDocumentApproved } from "@/server/legal/approved";
import { acceptDpaAtSignUp } from "@/server/legal/dpa";

import { sessionFromEmailLink } from "./claims";
import { emailLinkAllowed } from "./email-link-limit";
import { chooseOwnPassword, sendSetPasswordLink } from "./invite-password";
import { companyNameSchema, fullNameSchema } from "./names";
import { formFields, newPasswordSchema } from "./schemas";
import { createOwnerCompany } from "./sign-up";
import { sendOwnerWelcome } from "./welcome";
import { errorSummary } from "@/lib/observability/scrub";

/**
 * Set-password (slice 1.13): a manager chooses their password from an email-link session, after
 * confirming their address (owner sign-up, or a password sign-in that wasn't trusted). The
 * password counts once chosen here (app_metadata.password_set_at, written with the secret key);
 * the account's other sessions end.
 */

export type SetPasswordState = {
  formError?: string;
  fieldErrors?: { password?: string; fullName?: string; companyName?: string; dpa?: string };
  values?: { fullName?: string; companyName?: string };
} | null;

const FAILED = "That was not saved. Try again in a minute.";

/** Chooses the password, from an email-link session only. */
export async function setPasswordAction(
  _prev: SetPasswordState,
  formData: FormData,
): Promise<SetPasswordState> {
  const fields = formFields(formData);
  const next = safeNextPath(fields.next);
  const supabase = await createServerSupabase();
  const { data } = await supabase.auth.getUser();
  const user = data.user;
  if (!user) redirect(`${SIGN_IN_PATH}?next=${encodeURIComponent(next)}`);
  if (passwordTrusted(user.app_metadata?.[PASSWORD_SET_AT_KEY], user.email_confirmed_at)) {
    redirect(next);
  }
  // A password sign-in can't choose the trusted password: that is the password in question.
  if (!(await sessionFromEmailLink(supabase))) {
    return { formError: "Open the link we email you to choose your password." };
  }
  // A new company's owner types their name and company name here (prefilled from sign-up), so
  // a name someone else parked on the account before it was confirmed is never used.
  const withCompany = fields.withCompany === "1";
  const values = { fullName: fields.fullName ?? "", companyName: fields.companyName ?? "" };
  const password = newPasswordSchema.safeParse(fields.password ?? "");
  const fullName = withCompany ? fullNameSchema.safeParse(values.fullName) : null;
  const companyName = withCompany ? companyNameSchema.safeParse(values.companyName) : null;
  // Slice 9.3: once the lawyer has approved the DPA, a new company's owner accepts it here.
  const dpaApproved = legalDocumentApproved(CUSTOMER_DPA);
  const dpaMissing = withCompany && dpaApproved && fields.dpa !== "yes";
  if (
    !password.success ||
    fullName?.success === false ||
    companyName?.success === false ||
    dpaMissing
  ) {
    return {
      fieldErrors: {
        ...(dpaMissing ? { dpa: "Tick the box to accept the agreement." } : {}),
        ...(password.success
          ? {}
          : { password: password.error.issues[0]?.message ?? "Choose a password." }),
        ...(fullName && !fullName.success
          ? { fullName: fullName.error.issues[0]?.message ?? "Enter your full name." }
          : {}),
        ...(companyName && !companyName.success
          ? { companyName: companyName.error.issues[0]?.message ?? "Enter your company name." }
          : {}),
      },
      values,
    };
  }
  try {
    const refusal = await chooseOwnPassword(supabase, user.id, password.data);
    if (refusal) return { fieldErrors: { password: refusal }, values };
    if (fullName?.success && companyName?.success) {
      // The user's own client: RLS (own row) and the audit trigger apply.
      await supabase.from("profiles").update({ full_name: fullName.data }).eq("user_id", user.id);
      // The company fields are shown only to someone with no company yet, so no company now
      // means it wasn't created.
      const created = await createOwnerCompany(supabase, companyName.data);
      if (!created) throw new Error("The company was not created");
      // Best effort: Settings asks again if this isn't recorded.
      await acceptDpaAtSignUp(supabase, created.organisationId, fields.dpa === "yes", dpaApproved);
      const name = fullName.data;
      after(() => sendOwnerWelcome(user, created, name));
    }
  } catch (error) {
    console.error("identity.set_password_failed:", errorSummary(error));
    return { formError: FAILED };
  }
  redirect(next);
}

/**
 * For a password session that isn't trusted: signs out and emails a link to choose a password
 * (to the account's own address). Says the same whatever happens.
 */
export async function sendSetPasswordLinkAction(formData: FormData): Promise<void> {
  const next = safeNextPath(formFields(formData).next);
  const supabase = await createServerSupabase();
  const { data } = await supabase.auth.getUser();
  const email = data.user?.email;
  await supabase.auth.signOut({ scope: "local" });
  if (email && (await emailLinkAllowed({ kind: "email", value: email }, await headers()))) {
    await sendSetPasswordLink(email, next);
  }
  redirect(`${CHECK_EMAIL_PATH}?sent=password`);
}
