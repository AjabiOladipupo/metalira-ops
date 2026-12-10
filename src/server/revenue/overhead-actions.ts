"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { OVERHEAD_BASIS_LABELS, type OverheadBasis } from "@/lib/revenue/overhead";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { MutationError, mutate } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";
import { errorTag } from "@/server/payroll/error-tag";

import { setOverheadRuleSpec } from "./overhead";

/**
 * Server Action for Settings > Overhead (slice 7.3): a new dated version of the company's
 * overhead rule or of one overhead category's rule. Runs its `mutate()` spec as the person (owner,
 * super admin, Finance), with the database deciding again (set_overhead_rule, MLOH1 to MLOH3).
 * Registered in src/server/capabilities/registry.ts (`agent: false`).
 */

const FAILED = "That was not saved. Try again in a minute.";

export async function setOverheadRuleAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  const values = {
    categoryId: fields.categoryId ?? "",
    basis: fields.basis ?? "",
    fromMonth: fields.fromMonth ?? "",
  };
  try {
    await mutate(setOverheadRuleSpec, fields);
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
          formError: Object.keys(error.fieldErrors).length > 0 ? undefined : error.message,
          fieldErrors: error.fieldErrors,
          values,
        };
      }
    }
    const cause = error instanceof MutationError ? error.cause : error;
    console.error("revenue.overhead_rule_failed:", errorTag(cause));
    return { ok: false, status: 500, formError: FAILED, values };
  }
  revalidatePath("/app/settings/overhead");
  revalidatePath("/app/revenue/overhead");
  const label = OVERHEAD_BASIS_LABELS[values.basis as OverheadBasis] ?? values.basis;
  return {
    ok: true,
    status: 200,
    message: `Overhead is shared by ${label.toLowerCase()} from ${values.fromMonth}.`,
  };
}
