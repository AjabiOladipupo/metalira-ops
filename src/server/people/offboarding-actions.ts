"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { formatDate } from "@/lib/dates";
import { daysText } from "@/lib/offboarding/presets";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { MutationError, mutate } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";

import { setOffboardingPolicySpec } from "./offboarding";

/**
 * Server Action for Settings > Leavers (slice L2.14): the notice during probation that preset A
 * pre-fills, as a dated version. Runs its `mutate()` spec as the person (owner, super admin, HR),
 * with the database deciding again (set_offboarding_policy, MLOB6).
 */

const FAILED = "That was not saved. Try again in a minute.";

export async function setOffboardingPolicyAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  const values = {
    probationNoticeDays: fields.probationNoticeDays ?? "",
    effectiveFrom: fields.effectiveFrom ?? "",
  };
  try {
    await mutate(setOffboardingPolicySpec, fields);
  } catch (error) {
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
    console.error(
      "people.offboarding_policy_failed:",
      cause instanceof Error ? cause.name : "unknown",
    );
    return { ok: false, status: 500, formError: FAILED, values };
  }
  revalidatePath("/app/settings/leavers");
  revalidatePath("/app/people", "layout");
  const days = Number(values.probationNoticeDays);
  return {
    ok: true,
    status: 200,
    message: `Notice during probation is ${daysText(days)} for notice given from ${formatDate(values.effectiveFrom)}.`,
  };
}
