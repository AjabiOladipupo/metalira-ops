"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { redirect } from "next/navigation";

import { isOwner } from "@/lib/access";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { createServerSupabase } from "@/lib/supabase/server";
import { REAUTH_WINDOW_MINUTES, soloReauthAllowed } from "@/server/billing/solo-bank-change";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { MutationError, mutate, runMutation } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";
import { getSession } from "@/server/identity/session";

import {
  acceptManagerClockLinkSpec,
  cancelManagerClockLinkSpec,
  declineManagerClockLinkSpec,
  emailManagerClockLink,
  emailOwnersOfLinkedOwner,
  linkOwnRecordSoleOwnerSpec,
  startManagerClockLinkSpec,
  unlinkManagerClockLinkSpec,
} from "./manager-clock-links";
import { passwordMissingForSession } from "@/server/identity/google";

/**
 * Server Actions for manager clock-in links (slice MC.1): start, cancel and unlink on the
 * employee page; accept and decline on My time > link. Each goes through `mutate()` (role, area,
 * Zod, then the database as the user, under their own RLS). Registered in
 * src/server/capabilities/registry.ts with `agent: false`.
 */

const FAILED = "That wasn't saved. Try again in a minute.";

function refusal(error: unknown, values?: Record<string, string>): CompanyFormState {
  if (error instanceof MutationError) {
    if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
    if (error.code === "forbidden") {
      return { ok: false, status: 403, formError: error.message || FAILED, values };
    }
    if (error.code === "invalid") {
      return {
        ok: false,
        status: 400,
        formError: error.message,
        fieldErrors: error.fieldErrors,
        values,
      };
    }
  }
  const cause = error instanceof MutationError ? error.cause : error;
  console.error(
    "people.manager_clock_link_failed:",
    cause instanceof Error ? cause.name : "unknown error",
  );
  return { ok: false, status: 500, formError: FAILED, values };
}

function refreshWorker(workerId: string | undefined): void {
  if (workerId) revalidatePath(`/app/people/${workerId}`);
}

/** "Let <name> clock in with their manager login": starts the link and emails the manager. */
export async function startManagerClockLinkAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  try {
    const { linkId } = await mutate(startManagerClockLinkSpec, fields);
    after(() => emailManagerClockLink(linkId));
  } catch (error) {
    return refusal(error, fields);
  }
  refreshWorker(fields.workerId);
  return {
    ok: true,
    status: 200,
    message: "Link sent. They accept it from their own login within 14 days.",
  };
}

export async function cancelManagerClockLinkAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  try {
    await mutate(cancelManagerClockLinkSpec, fields);
  } catch (error) {
    return refusal(error, fields);
  }
  refreshWorker(fields.workerId);
  return { ok: true, status: 200, message: "Link cancelled" };
}

export async function unlinkManagerClockLinkAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  try {
    await mutate(unlinkManagerClockLinkSpec, fields);
  } catch (error) {
    return refusal(error, fields);
  }
  refreshWorker(fields.workerId);
  return {
    ok: true,
    status: 200,
    message: "Unlinked. Their clock-ins and timesheets stay on the record.",
  };
}

export async function acceptManagerClockLinkAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  try {
    await mutate(acceptManagerClockLinkSpec, fields);
  } catch (error) {
    return refusal(error, fields);
  }
  // Security review M2: every owner hears of an owner's or super admin's link (nothing otherwise).
  const linkId = fields.linkId ?? "";
  after(() => emailOwnersOfLinkedOwner(linkId));
  // The sidebar gains My time.
  revalidatePath("/app", "layout");
  return {
    ok: true,
    status: 200,
    message: "Linked. Open My time to see your shifts and clock in.",
  };
}

export async function declineManagerClockLinkAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  try {
    await mutate(declineManagerClockLinkSpec, fields);
  } catch (error) {
    return refusal(error, fields);
  }
  revalidatePath("/app/my-time/link");
  return { ok: true, status: 200, message: "Link declined" };
}

const SOLE_OWNER_ONLY = "Only the company's owner can link their own record this way.";
const WRONG_PASSWORD = "That password isn't right.";

/**
 * Slice MC.3 (owner, 5 Dec 2026): the company's only owner links their own login to their own
 * employee record in one step. As FP.3's solo bank path (billing/company-bank-actions.ts): the
 * password re-entry is counted first (5 in 15 minutes, the same counter), then signs the owner in
 * again on the server, and the link runs with that same client so the database sees a password
 * sign-in from the last 5 minutes. The database decides the rest (one owner, no reset or emailed
 * sign-in link in 14 days, the record's rules). Every owner (here, the owner) is emailed after the
 * response. The password is never logged or echoed.
 */
export async function linkOwnRecordSoleOwnerAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const { password = "", ...fields } = formFields(formData);
  const session = await getSession();
  if (!session) redirect(SIGN_IN_PATH);
  if (!session.active || !isOwner(session.active.access)) {
    return { ok: false, status: 403, formError: SOLE_OWNER_ONLY };
  }
  // Slice GS.1 (owner decision 2): a Google sign-in never counts as a password typed here. A
  // login with no password yet is told how to set one, before any password is asked for.
  const missing = await passwordMissingForSession();
  if (missing) {
    return { ok: false, status: 400, formError: missing };
  }
  if (!password) {
    return {
      ok: false,
      status: 400,
      formError: "Enter your password to confirm it's you.",
      fieldErrors: { password: "Enter your password" },
    };
  }
  if (!(await soloReauthAllowed(session.user.id))) {
    return {
      ok: false,
      status: 400,
      formError: `Too many tries. Wait ${REAUTH_WINDOW_MINUTES} minutes, then enter your password again.`,
    };
  }
  let linked;
  try {
    const supabase = await createServerSupabase();
    const { data, error } = await supabase.auth.signInWithPassword({
      email: session.user.email,
      password,
    });
    if (error || data.user?.id !== session.user.id) {
      if (data.user && data.user.id !== session.user.id) {
        await supabase.auth.signOut({ scope: "local" });
      }
      return {
        ok: false,
        status: 400,
        formError: WRONG_PASSWORD,
        fieldErrors: { password: WRONG_PASSWORD },
      };
    }
    linked = await runMutation(
      {
        supabase,
        userId: session.user.id,
        organisationId: session.active.organisationId,
        role: session.active.role,
        access: session.active.access,
      },
      linkOwnRecordSoleOwnerSpec,
      fields,
    );
  } catch (error) {
    return refusal(error);
  }
  const { linkId, workerId } = linked;
  after(() => emailOwnersOfLinkedOwner(linkId));
  // The sidebar gains the Me pages.
  revalidatePath("/app", "layout");
  refreshWorker(workerId);
  return {
    ok: true,
    status: 200,
    message: "Linked. Your own shifts, hours, leave and pay now show under Me.",
  };
}
