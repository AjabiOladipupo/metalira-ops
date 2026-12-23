"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { formatDate } from "@/lib/dates";
import { describeVatVersion } from "@/server/capabilities/billing-previews";
import type { CapabilityPreview } from "@/server/capabilities/types";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { MutationError, mutate } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";

import {
  addVatVersionSpec,
  confirmAccountantSpec,
  declareSmallBusinessSpec,
  previewVatVersionSpec,
  setContractVatOffSpec,
  setContractVatSpec,
  setRemindersSpec,
} from "./billing-settings";
import type { VatVersionPreview } from "./billing-settings-data";

/**
 * Server Actions for Settings > Invoice settings and a contract's VAT treatment (slice 6.0). Each goes
 * through `mutate()` (role, then Zod, then one SQL function as the user, which checks the role
 * again). Registered in src/server/capabilities/registry.ts.
 */

const FAILED = "That was not saved. Try again in a minute.";
const BILLING_PATH = "/app/settings/billing";

export type VatVersionFormState =
  | (NonNullable<CompanyFormState> & {
      /** The dry run's result, shown before "Save version". */
      preview?: CapabilityPreview & { unchanged: boolean };
    })
  | null;

function refusal(error: unknown, values?: Record<string, string>): VatVersionFormState {
  if (error instanceof MutationError) {
    if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
    if (error.code === "forbidden")
      return { ok: false, status: 403, formError: error.message, values };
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
  // Codes only: never the input (rule 9).
  const code =
    cause && typeof cause === "object" && "code" in cause ? String(cause.code) : "unknown";
  console.error("billing_settings.save_failed:", code);
  return { ok: false, status: 500, formError: FAILED, values };
}

/**
 * "Add a version" of the VAT rate: with `intent=preview` (the first press) it runs the dry run
 * and says what changes; with `intent=save` (after the preview) it adds the version.
 */
export async function addVatVersionAction(
  _prev: VatVersionFormState,
  formData: FormData,
): Promise<VatVersionFormState> {
  const fields = formFields(formData);
  if (fields.intent !== "save") {
    try {
      const result = await mutate(previewVatVersionSpec, fields);
      return {
        ok: true,
        status: 200,
        preview: { ...describeVatVersion(result), unchanged: result.unchanged },
        values: fields,
      };
    } catch (error) {
      return refusal(error, fields);
    }
  }
  let result: VatVersionPreview;
  try {
    result = await mutate(addVatVersionSpec, fields);
  } catch (error) {
    return refusal(error, fields);
  }
  revalidatePath(BILLING_PATH);
  if (result.unchanged) {
    return {
      ok: true,
      status: 200,
      message: "Nothing changed: the rate equals the version before.",
      values: fields,
    };
  }
  redirect(`${BILLING_PATH}?added=${encodeURIComponent(formatDate(result.effectiveFrom))}`);
}

/** Records the accountant's confirmation of VAT and WHT handling (owner only). */
export async function confirmAccountantAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  try {
    await mutate(confirmAccountantSpec, fields);
  } catch (error) {
    return refusal(error, fields);
  }
  revalidatePath(BILLING_PATH);
  return { ok: true, status: 200, message: "Accountant's confirmation recorded" };
}

/** Turns invoice reminders on or off. */
export async function setRemindersAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  try {
    await mutate(setRemindersSpec, fields);
  } catch (error) {
    return refusal(error, fields);
  }
  revalidatePath(BILLING_PATH);
  return {
    ok: true,
    status: 200,
    message: fields.enabled === "on" ? "Reminders are on" : "Reminders are off",
  };
}

/** Records the small-business declaration (AC.2): the three conditions, one tick box each. */
export async function declareSmallBusinessAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  let result;
  try {
    result = await mutate(declareSmallBusinessSpec, fields);
  } catch (error) {
    return refusal(error, fields);
  }
  revalidatePath(BILLING_PATH);
  return {
    ok: true,
    status: 200,
    message: result.qualifies
      ? 'Declaration saved. Invoices posted from now print "VAT Exempt – Small Business (NTA 2025)".'
      : "Declaration saved. The company doesn't meet every condition, so invoices print no exemption wording. Speak to your accountant about VAT registration.",
  };
}

/** Sets why a standard contract with VAT off charges none (AC.1). */
export async function setContractVatOffAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  try {
    await mutate(setContractVatOffSpec, fields);
  } catch (error) {
    return refusal(error, fields);
  }
  revalidatePath("/app/clients", "layout");
  return { ok: true, status: 200, message: "Saved. Invoices posted from now print it." };
}

/** Sets a contract's VAT treatment. */
export async function setContractVatAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  try {
    await mutate(setContractVatSpec, fields);
  } catch (error) {
    return refusal(error, fields);
  }
  revalidatePath("/app/clients", "layout");
  return { ok: true, status: 200, message: "VAT treatment saved" };
}
