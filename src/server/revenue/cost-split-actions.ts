"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { MutationError, mutate } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";
import { errorTag } from "@/server/payroll/error-tag";

import { saveCostGrantSpec, setCostSplitSpec } from "./cost-splits";

/** Server Actions for the person page's "Cost split" section (slice 3.11). Lira never. */

const FAILED = "That was not saved. Try again in a minute.";

async function run(
  save: (fields: Record<string, string>) => Promise<unknown>,
  formData: FormData,
  message: string,
  event: string,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  try {
    await save(fields);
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
          // Line problems have no field of their own: show the first of them.
          formError: Object.values(error.fieldErrors)[0] ?? error.message,
          fieldErrors: error.fieldErrors,
          values: fields,
        };
      }
    }
    const cause = error instanceof MutationError ? error.cause : error;
    console.error(`${event}:`, errorTag(cause));
    return { ok: false, status: 500, formError: FAILED, values: fields };
  }
  revalidatePath("/app/people/[id]", "page");
  revalidatePath("/app/revenue");
  return { ok: true, status: 200, message };
}

export async function setCostSplitAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  return run(
    (fields) => mutate(setCostSplitSpec, fields),
    formData,
    "Saved. Reports use this split. Pay is unchanged.",
    "revenue.cost_split_failed",
  );
}

export async function saveCostGrantAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const save = (fields: Record<string, string>) => mutate(saveCostGrantSpec, fields);
  return run(save, formData, "Grant added.", "revenue.cost_grant_failed");
}
