"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { mutate, MutationError } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";

import { setLineBreakSpec, setWorkRulesSpec } from "./work-rules";

/** Server Actions for slice 3.5: the working time rules, and a day's break recorded by a manager. */

function refusal(error: unknown, values: Record<string, string>): CompanyFormState {
  if (error instanceof MutationError) {
    if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
    return {
      ok: false,
      status: error.code === "forbidden" ? 403 : 400,
      formError: error.message,
      fieldErrors: error.fieldErrors,
      values,
    };
  }
  console.error("workforce.work_rules_failed:", error instanceof Error ? error.name : "unknown");
  return {
    ok: false,
    status: 500,
    formError: "That was not saved. Try again in a minute.",
    values,
  };
}

export async function setWorkRulesAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  try {
    await mutate(setWorkRulesSpec, fields);
  } catch (error) {
    return refusal(error, fields);
  }
  revalidatePath("/app/settings/working-time");
  return { ok: true, status: 200, message: "Saved" };
}

export async function setLineBreakAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  try {
    await mutate(setLineBreakSpec, fields);
  } catch (error) {
    return refusal(error, fields);
  }
  revalidatePath("/app/timesheets");
  return { ok: true, status: 200, message: "Saved" };
}
