"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { MutationError, mutate } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";
import { errorTag } from "@/server/payroll/error-tag";

import { decideBudgetLineSpec, removeBudgetLineSpec, saveBudgetLineSpec } from "./budget";

/**
 * Server Actions for a project's Budget section (slice 8.4): add a line, change one (its next
 * version) and remove one; slice 8.8: approve or reject a waiting version (a second person). Each goes through `mutate()`; registered in
 * src/server/capabilities/registry.ts (`agent: false`: Lira never sets budgets). Logs carry error
 * tags only, never amounts or text.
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
  console.error("projects.budget_failed:", errorTag(cause));
  return { ok: false, status: 500, formError: FAILED, values };
}

/** "Add line" or "Save change": a new line, or a line's next version. */
export async function saveBudgetLineAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  let result: { version: number };
  try {
    result = await mutate(saveBudgetLineSpec, values);
  } catch (error) {
    return refusal(error, values);
  }
  revalidatePath(`${PROJECTS_PATH}/${values.projectId ?? ""}`);
  return {
    ok: true,
    status: 200,
    message:
      result.version > 1
        ? `Line changed (version ${result.version}). It counts once someone else approves it.`
        : "Line added. It counts once someone else approves it.",
  };
}

/** "Remove line", with a reason. */
export async function removeBudgetLineAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  try {
    await mutate(removeBudgetLineSpec, values);
  } catch (error) {
    return refusal(error, values);
  }
  revalidatePath(`${PROJECTS_PATH}/${values.projectId ?? ""}`);
  return {
    ok: true,
    status: 200,
    message: "Removal saved. The line stays until someone else approves the removal.",
  };
}

/** "Approve" or "Reject" a waiting budget line version (slice 8.8): never one's own. */
export async function decideBudgetLineAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  let result: { decision: "approved" | "rejected" };
  try {
    result = await mutate(decideBudgetLineSpec, values);
  } catch (error) {
    return refusal(error, values);
  }
  revalidatePath(`${PROJECTS_PATH}/${values.projectId ?? ""}`);
  return {
    ok: true,
    status: 200,
    message: result.decision === "approved" ? "Approved. It now counts in the budget." : "Rejected",
  };
}
