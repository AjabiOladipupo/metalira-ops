"use server";

import { headers } from "next/headers";
import { after } from "next/server";
import { z } from "zod";

import { companyActionMessage } from "@/lib/admin/refusals";
import { supportInviteMessage } from "@/lib/admin/support";
import { createServerSupabase } from "@/lib/supabase/server";
import { emailLinkAllowed } from "@/server/identity/email-link-limit";
import { sendResetConfirm } from "@/server/identity/two-step-reset";
import { formFields } from "@/server/identity/schemas";

import type { AdminActionState } from "./actions";
import {
  issueSupportInvite,
  sendSupportNotice,
  sendSupportPasswordLink,
  supportLoginEmail,
} from "./support-notices";
import {
  supportFindSchema,
  supportInviteSchema,
  supportLoginSchema,
  supportPersonSchema,
  supportWorkerSchema,
  type SupportPerson,
} from "./support-schemas";
import { requireAdmin } from "./session";

/**
 * Slice AP.5: the support desk's actions (owner and support admins). Each checks the capability
 * here and calls one database function as the signed-in admin; the database checks the role, the
 * aal2 session, the own-company refusal (MLPAC), the person and every limit again, and writes the
 * platform log and the company's own audit_log ("Metalira support"). Emails go only where the
 * customer app would send them (the invitee, the person's own address), after the change commits.
 * Lira is never involved (the functions refuse it, MLPA0).
 */

export type SupportFindState =
  | { ok: true; person: SupportPerson; query: string }
  | { ok: false; message: string; query: string }
  | null;

function firstIssue(error: z.ZodError): { ok: false; message: string } {
  return { ok: false, message: error.issues[0]?.message ?? "Check the form." };
}

/** Finds one person in the chosen company by an exact email address or staff ID. */
export async function findPersonAction(
  _prev: SupportFindState,
  formData: FormData,
): Promise<SupportFindState> {
  await requireAdmin("support");
  const fields = formFields(formData);
  const query = (fields.query ?? "").slice(0, 320);
  const parsed = supportFindSchema.safeParse(fields);
  if (!parsed.success) return { ...firstIssue(parsed.error), query };
  const supabase = await createServerSupabase();
  const { data, error } = await supabase.rpc("platform_admin_support_find", {
    p_organisation_id: parsed.data.organisationId,
    p_query: parsed.data.query,
  });
  if (error) return { ok: false, message: companyActionMessage(error), query };
  const person = supportPersonSchema.safeParse(data);
  if (!person.success) {
    return { ok: false, message: companyActionMessage(null), query };
  }
  return { ok: true, person: person.data, query };
}

const lockedResult = z.object({
  locked_until: z.string(),
  email: z.email(),
  log_id: z.number().int(),
  organisation_name: z.string(),
});
const signOutResult = z.object({
  sessions: z.number().int(),
  email: z.email().nullable(),
  log_id: z.number().int(),
  organisation_name: z.string(),
});

export async function resendManagerInviteAction(
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  await requireAdmin("support");
  const parsed = supportInviteSchema.safeParse(formFields(formData));
  if (!parsed.success) return firstIssue(parsed.error);
  const supabase = await createServerSupabase();
  const { data, error } = await supabase.rpc("platform_admin_support_resend_manager_invite", {
    p_organisation_id: parsed.data.organisationId,
    p_invite_id: parsed.data.inviteId,
    p_reason: parsed.data.reason,
  });
  if (error) return { ok: false, message: companyActionMessage(error) };
  const { link_id: linkId } = z.object({ link_id: z.uuid() }).parse(data);
  return supportInviteMessage(await issueSupportInvite(linkId), "manager");
}

export async function resendWorkerInviteAction(
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  await requireAdmin("support");
  const parsed = supportWorkerSchema.safeParse(formFields(formData));
  if (!parsed.success) return firstIssue(parsed.error);
  const supabase = await createServerSupabase();
  const { data, error } = await supabase.rpc("platform_admin_support_resend_worker_invite", {
    p_organisation_id: parsed.data.organisationId,
    p_worker_id: parsed.data.workerId,
    p_reason: parsed.data.reason,
  });
  if (error) return { ok: false, message: companyActionMessage(error) };
  const { link_id: linkId } = z.object({ link_id: z.uuid() }).parse(data);
  return supportInviteMessage(await issueSupportInvite(linkId), "worker");
}

export async function sendPasswordLinkAction(
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  await requireAdmin("support");
  const parsed = supportLoginSchema.safeParse(formFields(formData));
  if (!parsed.success) return firstIssue(parsed.error);
  const supabase = await createServerSupabase();
  const args = {
    p_organisation_id: parsed.data.organisationId,
    p_user_id: parsed.data.userId,
    p_reason: parsed.data.reason,
  };
  // Review L2: every check first (nothing written), then the customer app's own limit on email
  // links (5 an address an hour), and only then the logged call, so the logs and the 3 a day hold
  // only links that went to Supabase Auth. Re-review N-L1: the dry run returns no address; the
  // server reads it with the secret key, and the logged call returns it again.
  const check = await supabase.rpc("platform_admin_support_reset_link", {
    ...args,
    p_dry_run: true,
  });
  if (check.error) return { ok: false, message: companyActionMessage(check.error) };
  const email = await supportLoginEmail(parsed.data.userId);
  if (!email) return { ok: false, message: companyActionMessage(null) };
  if (!(await emailLinkAllowed({ kind: "email", value: email }, await headers()))) {
    return {
      ok: false,
      message: "Too many links went to this address in the last hour. Nothing was sent; try later.",
    };
  }
  const { data, error } = await supabase.rpc("platform_admin_support_reset_link", args);
  if (error) return { ok: false, message: companyActionMessage(error) };
  const sent = z.object({ email: z.email(), log_id: z.number().int() }).parse(data);
  const outcome = await sendSupportPasswordLink(sent.email, sent.log_id);
  return outcome === "sent"
    ? {
        ok: true,
        message:
          "A link to choose a new password is emailed to the person's own address. Nobody else sees it.",
      }
    : { ok: false, message: "The link didn't go, and it doesn't count. Try again later." };
}

export async function unlockSignInAction(
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  await requireAdmin("support");
  const parsed = supportLoginSchema.safeParse(formFields(formData));
  if (!parsed.success) return firstIssue(parsed.error);
  const supabase = await createServerSupabase();
  const { data, error } = await supabase.rpc("platform_admin_support_unlock_sign_in", {
    p_organisation_id: parsed.data.organisationId,
    p_user_id: parsed.data.userId,
    p_reason: parsed.data.reason,
  });
  if (error) return { ok: false, message: companyActionMessage(error) };
  const done = lockedResult.parse(data);
  // Review M2: the login's own address hears about it, after the change commits.
  after(() =>
    sendSupportNotice("sign_in_unlocked", done.email, done.organisation_name, done.log_id),
  );
  return {
    ok: true,
    message:
      "Sign-in unlocked. The person can sign in with their password now, and is emailed about it.",
  };
}

export async function unlockPinAction(
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  await requireAdmin("support");
  const parsed = supportWorkerSchema.safeParse(formFields(formData));
  if (!parsed.success) return firstIssue(parsed.error);
  const supabase = await createServerSupabase();
  const { error } = await supabase.rpc("platform_admin_support_unlock_pin", {
    p_organisation_id: parsed.data.organisationId,
    p_worker_id: parsed.data.workerId,
    p_reason: parsed.data.reason,
  });
  if (error) return { ok: false, message: companyActionMessage(error) };
  return { ok: true, message: "PIN sign-in unlocked. The worker can sign in with their PIN now." };
}

export async function signOutEverywhereAction(
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  await requireAdmin("support");
  const parsed = supportLoginSchema.safeParse(formFields(formData));
  if (!parsed.success) return firstIssue(parsed.error);
  const supabase = await createServerSupabase();
  const { data, error } = await supabase.rpc("platform_admin_support_sign_out", {
    p_organisation_id: parsed.data.organisationId,
    p_user_id: parsed.data.userId,
    p_reason: parsed.data.reason,
  });
  if (error) return { ok: false, message: companyActionMessage(error) };
  const done = signOutResult.parse(data);
  const email = done.email;
  // Review L7: a manager login's own address hears about it (a worker app login has none).
  if (email) {
    after(() => sendSupportNotice("signed_out", email, done.organisation_name, done.log_id));
  }
  const n = done.sessions;
  return {
    ok: true,
    message: `Signed out everywhere: ${n} ${n === 1 ? "session" : "sessions"} ended.${
      email ? " The person is emailed about it." : ""
    }`,
  };
}

/**
 * Slice 2.6a (decision 8): a manager who can't type a code and whom nobody in the company can help. This
 * only emails them a link: they confirm it, and it takes effect 3 days later.
 */
export async function startTwoStepResetAction(
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  await requireAdmin("support");
  const parsed = supportLoginSchema.safeParse(formFields(formData));
  if (!parsed.success) return firstIssue(parsed.error);
  const supabase = await createServerSupabase();
  const { data, error } = await supabase.rpc("platform_admin_support_two_step_start", {
    p_organisation_id: parsed.data.organisationId,
    p_user_id: parsed.data.userId,
    p_reason: parsed.data.reason,
  });
  if (error) return { ok: false, message: companyActionMessage(error) };
  const { reset_id: resetId } = z.object({ reset_id: z.uuid() }).parse(data);
  return (await sendResetConfirm(resetId, parsed.data.userId))
    ? {
        ok: true,
        message:
          "We emailed the person a link. If they confirm it within 24 hours, two-step sign-in comes off 3 days later.",
      }
    : { ok: false, message: "The email didn't go, so nothing will change. Try again later." };
}
