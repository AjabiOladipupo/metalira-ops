"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { MutationError, mutate } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";

import { pauseRemindersSpec, resumeRemindersSpec } from "./reminders";

/**
 * Server Actions for reminder pauses (slice 6.8). Each goes through `mutate()` (role, Zod, then
 * set_reminder_pause, which checks the role again). Registered in
 * src/server/capabilities/registry.ts. Failures are logged by error name only.
 */

const FAILED = "That didn't work. Try again in a minute.";

function failure(error: unknown, values: Record<string, string>): NonNullable<CompanyFormState> {
  if (error instanceof MutationError) {
    if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
    if (error.code === "forbidden" || error.code === "invalid") {
      return {
        ok: false,
        status: error.code === "forbidden" ? 403 : 400,
        formError: error.message,
        fieldErrors: error.fieldErrors,
        values,
      };
    }
  }
  const cause = error instanceof MutationError ? error.cause : error;
  console.error("reminders.failed:", cause instanceof Error ? cause.name : "unknown error");
  return { ok: false, status: 500, formError: FAILED, values };
}

function revalidate(values: Record<string, string>) {
  revalidatePath("/app/collections");
  revalidatePath("/app/collections/ageing");
  if (values.clientId) revalidatePath(`/app/clients/${values.clientId}`);
  if (values.invoiceId) revalidatePath(`/app/invoices/${values.invoiceId}`);
}

/** "Pause reminders", with a reason, for a client or one invoice. */
export async function pauseRemindersAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  try {
    await mutate(pauseRemindersSpec, values);
  } catch (error) {
    return failure(error, values);
  }
  revalidate(values);
  return { ok: true, status: 200, message: "Reminders paused. No reminder goes until you resume." };
}

/** "Resume reminders". */
export async function resumeRemindersAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  try {
    await mutate(resumeRemindersSpec, values);
  } catch (error) {
    return failure(error, values);
  }
  revalidate(values);
  return {
    ok: true,
    status: 200,
    message: "Reminders resumed. The next one goes when it falls due.",
  };
}
