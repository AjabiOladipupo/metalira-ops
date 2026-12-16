"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";
import type { z } from "zod";

import { isOwner } from "@/lib/access";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { formatDate } from "@/lib/dates";
import { createServerSupabase } from "@/lib/supabase/server";
import { REAUTH_WINDOW_MINUTES, soloReauthAllowed } from "@/server/billing/solo-bank-change";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { MutationError, runMutation, type MutationSpec } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";
import { getSession } from "@/server/identity/session";

import { closeCompanySpec, emailClosureNotice, reopenCompanySpec } from "./closure";
import { passwordMissingForSession } from "@/server/identity/google";

/**
 * Close and reopen the company's account (slice 9.2), on Settings > Data and export. Owners only,
 * never Lira. As FP.3's solo bank path and MC.3's self-link: the password re-entry is counted
 * first (5 in 15 minutes, the same counter), then the owner is signed in again on the server and
 * the change runs with that same client, so the database sees a password sign-in from the last 5
 * minutes (MLCL2). Every owner is emailed after the response. The password is never logged or
 * echoed.
 */

const FAILED = "That wasn't saved. Try again in a minute.";
const WRONG_PASSWORD = "That password isn't right.";
const OWNERS_ONLY = "Only an owner can close or reopen the company's account.";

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
    "data_export.closure_failed:",
    cause instanceof Error ? cause.name : "unknown error",
  );
  return { ok: false, status: 500, formError: FAILED, values };
}

async function withFreshPassword<S extends z.ZodType, R>(
  formData: FormData,
  spec: MutationSpec<S, R>,
  input: Record<string, string>,
): Promise<{ ok: true; result: R } | { ok: false; state: CompanyFormState }> {
  const password =
    typeof formData.get("password") === "string" ? String(formData.get("password")) : "";
  const session = await getSession();
  if (!session) redirect(SIGN_IN_PATH);
  if (!session.active || !isOwner(session.active.access)) {
    return { ok: false, state: { ok: false, status: 403, formError: OWNERS_ONLY } };
  }
  // Slice GS.1 (owner decision 2): a Google sign-in never counts as a password typed here. A
  // login with no password yet is told how to set one, before any password is asked for.
  const missing = await passwordMissingForSession();
  if (missing) {
    return { ok: false, state: { ok: false, status: 400, formError: missing, values: input } };
  }
  if (!password) {
    return {
      ok: false,
      state: {
        ok: false,
        status: 400,
        formError: "Enter your password to confirm it's you.",
        fieldErrors: { password: "Enter your password" },
        values: input,
      },
    };
  }
  if (!(await soloReauthAllowed(session.user.id))) {
    return {
      ok: false,
      state: {
        ok: false,
        status: 400,
        formError: `Too many tries. Wait ${REAUTH_WINDOW_MINUTES} minutes, then enter your password again.`,
        values: input,
      },
    };
  }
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
        state: {
          ok: false,
          status: 400,
          formError: WRONG_PASSWORD,
          fieldErrors: { password: WRONG_PASSWORD },
          values: input,
        },
      };
    }
    const result = await runMutation(
      {
        supabase,
        userId: session.user.id,
        organisationId: session.active.organisationId,
        role: session.active.role,
        access: session.active.access,
      },
      spec,
      input,
    );
    return { ok: true, result };
  } catch (error) {
    return { ok: false, state: refusal(error, input) };
  }
}

export async function closeCompanyAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const { confirm = "", reason = "" } = formFields(formData);
  const outcome = await withFreshPassword(formData, closeCompanySpec, { confirm, reason });
  if (!outcome.ok) return outcome.state;
  const { closureId, deletionDueOn } = outcome.result;
  after(() => emailClosureNotice(closureId, "closed"));
  revalidatePath("/app/settings/data");
  revalidatePath("/app", "layout");
  return {
    ok: true,
    status: 200,
    message: `Account closed. The company's data is due for deletion on ${formatDate(deletionDueOn)}.`,
  };
}

export async function reopenCompanyAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const outcome = await withFreshPassword(formData, reopenCompanySpec, {});
  if (!outcome.ok) return outcome.state;
  const { closureId } = outcome.result;
  after(() => emailClosureNotice(closureId, "reopened"));
  revalidatePath("/app/settings/data");
  revalidatePath("/app", "layout");
  return { ok: true, status: 200, message: "Account open again. Nothing will be deleted." };
}
