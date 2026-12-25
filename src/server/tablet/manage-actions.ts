"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { errorSummary } from "@/lib/observability/scrub";
import { formatCode } from "@/lib/tablet/shared";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { MutationError, mutate } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";

import { addTabletSpec, switchOffTabletSpec, tabletSwitchSpec } from "./manage";

/** Server Actions for Settings > Clock-in tablets (slice 3.4). Each goes through `mutate()`. */

const PAGE = "/app/settings/tablets";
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
  console.error("tablet.save_failed:", errorSummary(cause));
  return { ok: false, status: 500, formError: FAILED, values };
}

export async function saveTabletSwitchAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  let result;
  try {
    result = await mutate(tabletSwitchSpec, fields);
  } catch (error) {
    return refusal(error, fields);
  }
  revalidatePath(PAGE);
  return {
    ok: true,
    status: 200,
    message: result.enabled ? "Saved. Tablet clock-in is on." : "Saved. Tablet clock-in is off.",
  };
}

export async function addTabletAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  let result;
  try {
    result = await mutate(addTabletSpec, fields);
  } catch (error) {
    return refusal(error, fields);
  }
  revalidatePath(PAGE);
  return { ok: true, status: 200, message: formatCode(result.code) };
}

export async function switchOffTabletAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  try {
    await mutate(switchOffTabletSpec, fields);
  } catch (error) {
    return refusal(error, fields);
  }
  revalidatePath(PAGE);
  return { ok: true, status: 200, message: "Switched off." };
}
