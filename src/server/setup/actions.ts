"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { errorSummary } from "@/lib/observability/scrub";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { MutationError, mutate } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";

import {
  dismissBillChecklistSpec,
  dismissPayrollChecklistSpec,
  dismissSetupChecklistSpec,
  saveSetupAnswersSpec,
} from "./answers";

/**
 * Server Actions for the first-day screen and Home's setup checklist (slice 11.5). Each runs its
 * spec as the person (owner, super admin or admin); the database checks the role, the area and
 * every answer again.
 */

const FAILED = "That was not saved. Try again in a minute.";

function refusal(error: unknown, values?: Record<string, string>): CompanyFormState {
  if (error instanceof MutationError) {
    if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
    if (error.code === "forbidden") {
      return { ok: false, status: 403, formError: error.message, values };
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
  console.error("setup.save_failed:", errorSummary(error));
  return { ok: false, status: 500, formError: FAILED, values };
}

/** The first-day screen: answers, modules, setup complete; then Home with the checklist. */
export async function saveSetupAnswers(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  try {
    await mutate(saveSetupAnswersSpec, values);
  } catch (error) {
    return refusal(error, values);
  }
  // The menu, the shell and Home all change with the modules.
  revalidatePath("/app", "layout");
  redirect("/app");
}

/** Home's "Hide this checklist". */
export async function dismissSetupChecklist(): Promise<CompanyFormState> {
  try {
    await mutate(dismissSetupChecklistSpec, {});
  } catch (error) {
    return refusal(error);
  }
  revalidatePath("/app");
  return { ok: true, status: 200, message: "Hidden" };
}

/** Home's "Get ready to bill": "Hide this checklist" (slice 11.7). */
export async function dismissBillChecklist(): Promise<CompanyFormState> {
  try {
    await mutate(dismissBillChecklistSpec, {});
  } catch (error) {
    return refusal(error);
  }
  revalidatePath("/app");
  return { ok: true, status: 200, message: "Hidden" };
}

/** Home's "Get ready for payroll": "Hide this checklist" (slice 11.7). */
export async function dismissPayrollChecklist(): Promise<CompanyFormState> {
  try {
    await mutate(dismissPayrollChecklistSpec, {});
  } catch (error) {
    return refusal(error);
  }
  revalidatePath("/app");
  return { ok: true, status: 200, message: "Hidden" };
}
