"use server";

import { headers } from "next/headers";
import { z } from "zod";

import { companyActionMessage } from "@/lib/admin/refusals";
import { createServerSupabase } from "@/lib/supabase/server";
import { emailLinkAllowed } from "@/server/identity/email-link-limit";
import { formFields } from "@/server/identity/schemas";

import type { AdminActionState } from "./actions";
import {
  issueSupportInvite,
  sendSupportPasswordLink,
  type SupportSendOutcome,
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

function sentMessage(outcome: SupportSendOutcome, what: string): AdminActionState {
  if (outcome === "sent") return { ok: true, message: `${what} is emailed.` };
  if (outcome === "skipped") {
    return {
      ok: true,
      message: `${what} is made, but email isn't set up here, so it wasn't sent.`,
    };
  }
  return { ok: false, message: `${what} didn't go. The old link still works; try again later.` };
}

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
  return sentMessage(await issueSupportInvite(linkId), "A new invite link (7 days)");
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
  return sentMessage(await issueSupportInvite(linkId), "A new worker app invite");
}

export async function sendPasswordLinkAction(
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  await requireAdmin("support");
  const parsed = supportLoginSchema.safeParse(formFields(formData));
  if (!parsed.success) return firstIssue(parsed.error);
  const supabase = await createServerSupabase();
  const { data, error } = await supabase.rpc("platform_admin_support_reset_link", {
    p_organisation_id: parsed.data.organisationId,
    p_user_id: parsed.data.userId,
    p_reason: parsed.data.reason,
  });
  if (error) return { ok: false, message: companyActionMessage(error) };
  const { email } = z.object({ email: z.email() }).parse(data);
  // The customer app's own limit on email links (5 an address an hour).
  if (!(await emailLinkAllowed({ kind: "email", value: email }, await headers()))) {
    return {
      ok: false,
      message: "Too many links went to this address in the last hour. Try later.",
    };
  }
  const outcome = await sendSupportPasswordLink(email);
  return outcome === "sent"
    ? {
        ok: true,
        message:
          "A link to choose a new password is emailed to the person's own address. Nobody else sees it.",
      }
    : { ok: false, message: "The link didn't go. Try again later." };
}

export async function unlockSignInAction(
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  await requireAdmin("support");
  const parsed = supportLoginSchema.safeParse(formFields(formData));
  if (!parsed.success) return firstIssue(parsed.error);
  const supabase = await createServerSupabase();
  const { error } = await supabase.rpc("platform_admin_support_unlock_sign_in", {
    p_organisation_id: parsed.data.organisationId,
    p_user_id: parsed.data.userId,
    p_reason: parsed.data.reason,
  });
  if (error) return { ok: false, message: companyActionMessage(error) };
  return { ok: true, message: "Sign-in unlocked. The person can sign in with their password now." };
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
  const n = typeof data === "number" ? data : 0;
  return {
    ok: true,
    message: `Signed out everywhere: ${n} ${n === 1 ? "session" : "sessions"} ended.`,
  };
}
