"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { MutationError, mutate } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";

import { setContractRebillTermsSpec } from "./rebill-terms";

/**
 * Server Action for a contract's rebill terms (slice 7.4): through `mutate()` (role, area, then
 * Zod, then one SQL function as the user, which checks them again). Registered in
 * src/server/capabilities/registry.ts.
 */

const FAILED = "That was not saved. Try again in a minute.";

export async function setContractRebillTermsAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  try {
    await mutate(setContractRebillTermsSpec, fields);
  } catch (error) {
    if (error instanceof MutationError) {
      if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
      if (error.code === "forbidden") {
        return { ok: false, status: 403, formError: error.message, values: fields };
      }
      if (error.code === "invalid") {
        return {
          ok: false,
          status: 400,
          formError: error.message,
          fieldErrors: error.fieldErrors,
          values: fields,
        };
      }
    }
    const cause = error instanceof MutationError ? error.cause : error;
    // Codes only: never the input.
    const code =
      cause && typeof cause === "object" && "code" in cause ? String(cause.code) : "unknown";
    console.error("rebill_terms.save_failed:", code);
    return { ok: false, status: 500, formError: FAILED, values: fields };
  }
  revalidatePath("/app/clients", "layout");
  revalidatePath("/app/unbilled");
  return { ok: true, status: 200, message: "Rebill terms saved. New drafts use them." };
}
