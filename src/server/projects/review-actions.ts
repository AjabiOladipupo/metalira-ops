"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { MutationError, mutate } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";
import { errorTag } from "@/server/payroll/error-tag";

import {
  decideReviewSpec,
  issueReviewLinkSpec,
  removeMilestoneSpec,
  requestReviewSpec,
  setMilestoneSpec,
  stopMilestoneBillingSpec,
} from "./reviews";

/**
 * Server Actions for a project's phase reviews and milestones (slice 8.5): set, change or remove
 * a milestone, ask for a review, approve, return or withdraw it, and make a client accept link.
 * Each goes through `mutate()`; registered in src/server/capabilities/registry.ts (`agent: false`:
 * Lira never sets amounts or signs a phase off). Logs carry error tags only, never amounts, text
 * or links.
 */

const PROJECTS_PATH = "/app/projects";
const FAILED = "That was not saved. Try again in a minute.";

function refusal(error: unknown, values?: Record<string, string>): NonNullable<CompanyFormState> {
  if (error instanceof MutationError) {
    if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
    if (error.code === "forbidden") {
      return { ok: false, status: 403, formError: error.message, values };
    }
    if (error.code === "invalid") {
      return {
        ok: false,
        status: 400,
        formError: Object.keys(error.fieldErrors).length > 0 ? undefined : error.message,
        fieldErrors: error.fieldErrors,
        values,
      };
    }
  }
  const cause = error instanceof MutationError ? error.cause : error;
  console.error("projects.review_failed:", errorTag(cause));
  return { ok: false, status: 500, formError: FAILED, values };
}

function done(values: Record<string, string>, message: string): CompanyFormState {
  revalidatePath(`${PROJECTS_PATH}/${values.projectId ?? ""}`);
  revalidatePath("/app/unbilled");
  return { ok: true, status: 200, message };
}

/** "Set milestone" or "Save change". */
export async function setMilestoneAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  let result: { version: number };
  try {
    result = await mutate(setMilestoneSpec, values);
  } catch (error) {
    return refusal(error, values);
  }
  return done(
    values,
    result.version > 1 ? `Milestone saved (version ${result.version})` : "Milestone set",
  );
}

/** "Remove milestone", with a reason. */
export async function removeMilestoneAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  try {
    await mutate(removeMilestoneSpec, values);
  } catch (error) {
    return refusal(error, values);
  }
  return done(values, "Milestone removed");
}

/** "Ask for sign-off". */
export async function requestReviewAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  try {
    await mutate(requestReviewSpec, values);
  } catch (error) {
    return refusal(error, values);
  }
  return done(values, "Sign-off asked for");
}

/** "Sign off", "Return" or "Withdraw". */
export async function decideReviewAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  let result: { decision: string };
  try {
    result = await mutate(decideReviewSpec, values);
  } catch (error) {
    return refusal(error, values);
  }
  return done(
    values,
    result.decision === "approved"
      ? "Phase signed off"
      : result.decision === "returned"
        ? "Review returned"
        : "Review withdrawn",
  );
}

/** "Make a client link": the page then shows it to copy. */
export async function issueReviewLinkAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  try {
    await mutate(issueReviewLinkSpec, values);
  } catch (error) {
    return refusal(error, values);
  }
  return done(values, "Client link ready to copy");
}

/** Unbilled's "Don't bill again" on a returned milestone, with a reason (slice 8.7, review L1). */
export async function stopMilestoneBillingAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  try {
    await mutate(stopMilestoneBillingSpec, values);
  } catch (error) {
    return refusal(error, values);
  }
  return done(values, "Kept off invoices");
}
