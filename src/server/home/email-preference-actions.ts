"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { errorSummary } from "@/lib/observability/scrub";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { MutationError, mutate } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";

import { setDailyEmailSpec } from "./email-preference";

/**
 * Settings > Your account > "Morning email" (slice 11.14): the signed-in manager switches their
 * own morning email on or off. Runs `setDailyEmailSpec` as the person; the database checks they
 * manage the company and writes the audit row.
 */

const FAILED = "That was not saved. Try again in a minute.";

export async function setDailyEmailAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  try {
    const result = await mutate(setDailyEmailSpec, values);
    revalidatePath("/app/settings/account");
    return {
      ok: true,
      status: 200,
      message: result.dailyEmail ? "On. You'll get it each morning." : "Off. No morning email.",
    };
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
    console.error("home.daily_email_failed:", errorSummary(error));
    return { ok: false, status: 500, formError: FAILED, values };
  }
}
