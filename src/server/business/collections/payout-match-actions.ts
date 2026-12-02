"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { MutationError, mutate } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";

import {
  confirmPayoutMatchSpec,
  markPaidOutsideSpec,
  reversePayoutMatchSpec,
} from "./payout-matches";

/**
 * Server Actions for payroll payout debits (slice 6.9). Each goes through `mutate()` (role, Zod,
 * then the SQL functions, which check the role again). Messages never carry a narration, a name
 * from a narration or an account number; failures are logged by error name only. Registered in
 * src/server/capabilities/registry.ts.
 */

const FAILED = "That didn't work. Try again in a minute.";
const MONEY_OUT_PATH = "/app/collections/money-out";

function failure(error: unknown, values: Record<string, string>): NonNullable<CompanyFormState> {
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
  console.error("payout_matching.failed:", cause instanceof Error ? cause.name : "unknown error");
  return { ok: false, status: 500, formError: FAILED, values };
}

function revalidate(runId: string | undefined) {
  revalidatePath(MONEY_OUT_PATH);
  revalidatePath("/app/collections/statements");
  if (runId && /^[0-9a-f-]{36}$/i.test(runId)) revalidatePath(`/app/payroll/${runId}`);
}

/** Accept a suggested match: this debit paid that file or worker. */
export async function confirmPayoutMatchAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  try {
    await mutate(confirmPayoutMatchSpec, values);
  } catch (error) {
    return failure(error, values);
  }
  revalidate(values.runId);
  return { ok: true, status: 200, message: "Matched to the statement." };
}

/** Reverse a standing match, with a reason. */
export async function reversePayoutMatchAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  try {
    await mutate(reversePayoutMatchSpec, values);
  } catch (error) {
    return failure(error, values);
  }
  revalidate(values.runId);
  return { ok: true, status: 200, message: "Match reversed." };
}

/** A left-out payslip the company paid by its own transfer. */
export async function markPaidOutsideAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  try {
    await mutate(markPaidOutsideSpec, values);
  } catch (error) {
    return failure(error, values);
  }
  revalidate(values.runId);
  return { ok: true, status: 200, message: "Recorded as paid outside the file." };
}
