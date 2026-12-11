"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { formatDate } from "@/lib/dates";
import { probationPreset } from "@/lib/probation";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { MutationError, mutate } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";

import { confirmProbationSpec, endProbationSpec, setProbationPolicySpec } from "./probation";

/**
 * Server Actions for probation (slice L2.18): the preset on Settings > Probation, and confirming
 * or ending employment during probation on the employee's page. Each runs its `mutate()` spec in
 * src/server/people/probation.ts as the person (owner and HR), with the database deciding again.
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
  const cause = error instanceof MutationError ? error.cause : error;
  console.error("people.probation_failed:", cause instanceof Error ? cause.name : "unknown");
  return { ok: false, status: 500, formError: FAILED, values };
}

function refresh(workerId?: string): void {
  revalidatePath("/app/people", "layout");
  revalidatePath("/app/settings/probation");
  if (workerId) revalidatePath(`/app/people/${workerId}`);
}

export async function setProbationPolicyAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  try {
    const saved = await mutate(setProbationPolicySpec, fields);
    refresh();
    const preset = probationPreset(saved.preset);
    return {
      ok: true,
      status: 200,
      message:
        saved.preset === "none"
          ? `No probation for people added from ${formatDate(saved.effectiveFrom)}.`
          : `${preset?.label ?? "The preset"} applies to people added from ${formatDate(saved.effectiveFrom)}.`,
    };
  } catch (error) {
    return refusal(error, {
      preset: fields.preset ?? "",
      effectiveFrom: fields.effectiveFrom ?? "",
    });
  }
}

export async function confirmProbationAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  try {
    const saved = await mutate(confirmProbationSpec, fields);
    refresh(saved.workerId);
    return { ok: true, status: 200, message: "Confirmed. The decision is kept on their record." };
  } catch (error) {
    return refusal(error, { note: fields.note ?? "" });
  }
}

export async function endProbationAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  try {
    const saved = await mutate(endProbationSpec, fields);
    refresh(saved.workerId);
    return {
      ok: true,
      status: 200,
      message: `Employment ends on ${fields.endDate ? formatDate(fields.endDate) : "that day"}.`,
    };
  } catch (error) {
    return refusal(error, { endDate: fields.endDate ?? "", reason: fields.reason ?? "" });
  }
}
