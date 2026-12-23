"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { MutationError, mutate } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";

import { acceptDpaSpec } from "./dpa";

/**
 * "Accept the agreement" on Settings > Company details > Data protection (slice 9.3), through `mutate()`
 * (owner, Settings area, Zod, then the database as the owner). Registered in
 * src/server/capabilities/registry.ts as company.accept_dpa (agent: false).
 */
export async function acceptDpaAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  try {
    await mutate(acceptDpaSpec, fields);
  } catch (error) {
    if (error instanceof MutationError) {
      if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
      if (error.code === "forbidden") {
        return { ok: false, status: 403, formError: error.message };
      }
      if (error.code === "invalid") {
        return {
          ok: false,
          status: 400,
          formError: error.message,
          fieldErrors: error.fieldErrors,
        };
      }
    }
    const cause = error instanceof MutationError ? error.cause : error;
    const code =
      cause && typeof cause === "object" && "code" in cause ? String(cause.code) : "unknown";
    console.error("legal.dpa_accept_failed:", code);
    return { ok: false, status: 500, formError: "That was not saved. Try again in a minute." };
  }
  revalidatePath("/app/settings", "layout");
  return { ok: true, status: 200, message: "Accepted. Thank you." };
}
