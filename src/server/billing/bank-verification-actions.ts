"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";

import { isOwner } from "@/lib/access";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { formatDateTime } from "@/lib/dates";
import { errorSummary } from "@/lib/observability/scrub";
import { createServerSupabase } from "@/lib/supabase/server";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { MutationError, mutate, runMutation } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";
import { getSession } from "@/server/identity/session";

import {
  confirmSoloVerificationSpec,
  decideVerificationSpec,
  signVerificationFile,
  startVerificationUploadSpec,
  submitVerificationSpec,
  verificationFileLinkSpec,
  withdrawVerificationSpec,
  type StartedVerificationUpload,
} from "./bank-verification";
import {
  sendVerificationDecidedNotice,
  sendVerificationSoloNotices,
  sendVerificationSubmittedNotices,
} from "./bank-verification-notices";
import { REAUTH_WINDOW_MINUTES, soloReauthAllowed } from "./solo-bank-change";
import { passwordMissingForSession } from "@/server/identity/google";

/**
 * Server Actions for Settings > Where clients pay > Bank account verification (slice 9.5). Each runs
 * through `mutate()` (roles, the Settings area, Zod); the database checks again (two people, the
 * solo path, MLCR8). Emails go after the response. Nothing here logs input: no names, no files.
 * All registered `agent: false` (src/server/capabilities/registry.ts).
 */

const PAGE = "/app/settings/bank-account/verification";
const FAILED = "That was not saved. Try again in a minute.";

type Failure = { ok: false; message: string; fieldErrors?: Partial<Record<string, string>> };

function refusal(error: unknown, values?: Record<string, string>): NonNullable<CompanyFormState> {
  if (error instanceof MutationError) {
    if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
    if (error.code === "forbidden")
      return { ok: false, status: 403, formError: error.message, values };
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
  console.error("billing.bank_verification_failed:", errorSummary(cause));
  return { ok: false, status: 500, formError: FAILED, values };
}

function failure(error: unknown): Failure {
  const r = refusal(error);
  return { ok: false, message: r.formError ?? "Check the details.", fieldErrors: r.fieldErrors };
}

function refresh(): void {
  revalidatePath(PAGE);
  revalidatePath("/app/settings/bank-account");
}

/** Step 1, once per document: where the browser uploads it. */
export async function startVerificationUploadAction(input: {
  fileName: string;
  size: number;
}): Promise<({ ok: true } & StartedVerificationUpload) | Failure> {
  try {
    return { ok: true, ...(await mutate(startVerificationUploadSpec, input)) };
  } catch (error) {
    return failure(error);
  }
}

/** Step 2: the name check, each document's bytes, and the record. */
export async function submitVerificationAction(
  input: Record<string, unknown>,
): Promise<{ ok: true; message: string } | Failure> {
  let submitted;
  try {
    submitted = await mutate(submitVerificationSpec, input);
  } catch (error) {
    return failure(error);
  }
  after(() => sendVerificationSubmittedNotices(submitted.organisationId, submitted.id));
  refresh();
  const lookup =
    submitted.lookup === "checked"
      ? "The bank's name for the account was checked."
      : "Name check not available yet: the approver decides on the documents.";
  return {
    ok: true,
    message: `Sent. ${lookup} Someone other than you checks the documents and approves.`,
  };
}

/** Approve or reject (never one's own). */
export async function decideVerificationAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  let decided;
  try {
    decided = await mutate(decideVerificationSpec, fields);
  } catch (error) {
    return refusal(error);
  }
  if (decided.holdEndsAt) after(() => sendVerificationSoloNotices(decided.organisationId));
  after(() =>
    sendVerificationDecidedNotice(
      decided.organisationId,
      decided.verificationId,
      decided.decisionId,
    ),
  );
  refresh();
  return {
    ok: true,
    status: 200,
    message:
      decided.decision === "approved" && decided.holdEndsAt
        ? `Approved. Someone new is involved, so it counts from ${formatDateTime(decided.holdEndsAt)}, and every owner is emailed a link to cancel it.`
        : decided.decision === "approved"
          ? "Approved. Invoices posted from now say the account name was checked."
          : "Rejected. The person who sent the documents is told why.",
  };
}

export async function withdrawVerificationAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  try {
    await mutate(withdrawVerificationSpec, formFields(formData));
  } catch (error) {
    return refusal(error);
  }
  refresh();
  return { ok: true, status: 200, message: "Withdrawn. Send the documents again when ready." };
}

const WRONG_PASSWORD = "That password isn't right.";

/**
 * The owner, as the company's only possible approver, confirms their own documents alone (FP.3's
 * rules). They sign in again with their password first (the database needs a password sign-in in
 * the last 5 minutes), and the confirm runs with that same client. It counts after 7 days; every
 * owner is emailed a cancel link. The password is never logged or echoed.
 */
export async function confirmSoloVerificationAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const { password = "", ...fields } = formFields(formData);
  const session = await getSession();
  if (!session) redirect(SIGN_IN_PATH);
  if (!session.active || !isOwner(session.active.access)) {
    return { ok: false, status: 403, formError: "Only an owner can confirm alone." };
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
  let confirmed;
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
    confirmed = await runMutation(
      {
        supabase,
        userId: session.user.id,
        organisationId: session.active.organisationId,
        role: session.active.role,
      },
      confirmSoloVerificationSpec,
      fields,
    );
  } catch (error) {
    return refusal(error);
  }
  after(() => sendVerificationSoloNotices(confirmed.organisationId));
  refresh();
  return {
    ok: true,
    status: 200,
    message: `Confirmed. It counts as verified from ${formatDateTime(confirmed.holdEndsAt)}. We emailed every owner a link to cancel it.`,
  };
}

export type VerificationFileLink = { ok: true; url: string } | { ok: false; message: string };

/** "Open": audited, then a 60-second link. */
export async function openVerificationFileAction(input: unknown): Promise<VerificationFileLink> {
  try {
    const file = await mutate(verificationFileLinkSpec, input);
    const url = await signVerificationFile(file);
    if (!url) return { ok: false, message: "The document can't be opened right now." };
    return { ok: true, url };
  } catch (error) {
    return failure(error);
  }
}
