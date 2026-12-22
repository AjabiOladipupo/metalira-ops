"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import type { PayRuleEffectView } from "@/lib/payroll/rule-effect";
import type { CapabilityPreview } from "@/server/capabilities/types";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { MutationError, mutate, type MutationSpec } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";

import { errorTag } from "./error-tag";
import {
  OFFICE_PAY_WRITERS,
  officePaySchema,
  officePaySpec,
  previewOfficePay,
  previewOfficePayEffectSpec,
} from "./office-pay";

/**
 * "How do working days count here?" on one of the company's own premises (slice 12.7). The first
 * press checks and says what it would have cost on the last released payroll; the second saves.
 * Registered as `payroll.set_office_pay_rule` in src/server/capabilities/registry.ts.
 */

export type OfficePayFormState =
  | (NonNullable<CompanyFormState> & {
      preview?: CapabilityPreview;
      moneyEffect?: PayRuleEffectView;
    })
  | null;

const previewSpec: MutationSpec<typeof officePaySchema, CapabilityPreview> = {
  area: "payroll",
  module: "payroll",
  schema: officePaySchema,
  roles: OFFICE_PAY_WRITERS,
  run: (ctx) => previewOfficePay(ctx, ctx.data),
};

export async function setOfficePayRuleAction(
  _prev: OfficePayFormState,
  formData: FormData,
): Promise<OfficePayFormState> {
  const values = formFields(formData);
  try {
    if (values.intent !== "save") {
      const preview = await mutate(previewSpec, values);
      // Never blocks the preview: without a figure the change can still be checked and saved.
      let moneyEffect: PayRuleEffectView | undefined;
      try {
        moneyEffect = await mutate(previewOfficePayEffectSpec, values);
      } catch (error) {
        console.error(
          "office_pay.effect_failed:",
          errorTag(error instanceof MutationError ? error.cause : error),
        );
      }
      return { ok: true, status: 200, preview, values, ...(moneyEffect ? { moneyEffect } : {}) };
    }
    await mutate(officePaySpec, values);
  } catch (error) {
    if (error instanceof MutationError) {
      if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
      if (error.code === "forbidden" || error.code === "invalid") {
        return {
          ok: false,
          status: error.code === "forbidden" ? 403 : 400,
          formError: Object.values(error.fieldErrors).find(Boolean) ?? error.message,
          fieldErrors: error.fieldErrors,
          values,
        };
      }
    }
    console.error(
      "office_pay.failed:",
      errorTag(error instanceof MutationError ? error.cause : error),
    );
    return {
      ok: false,
      status: 500,
      formError: "That was not saved. Try again in a minute.",
      values,
    };
  }
  revalidatePath(`/app/settings/offices/${values.siteId ?? ""}`);
  revalidatePath("/app/payroll", "layout");
  return {
    ok: true,
    status: 200,
    message: "Saved. Draft pay runs it reaches need recalculating.",
  };
}
