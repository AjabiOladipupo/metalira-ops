"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { MutationError } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";

import { cancelJob, recordJob } from "./jobs";

/**
 * Server Actions for recorded jobs (slice 6.1): "Record a completed job" and "Cancel job" on a
 * per_job contract's Jobs tab. Each goes through `mutate()` (role, then Zod, then one SQL function
 * as the user, which checks the role again and writes the Work Unit and its audit event in one
 * transaction). Registered in src/server/capabilities/registry.ts.
 */

const FORBIDDEN = "Your role can't record jobs.";
const FAILED = "That was not saved. Try again in a minute.";

function refusal(error: unknown, values?: Record<string, string>): CompanyFormState {
  if (error instanceof MutationError) {
    if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
    if (error.code === "forbidden") return { ok: false, status: 403, formError: FORBIDDEN, values };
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
  console.error(
    "job.save_failed:",
    cause instanceof Error ? `${cause.name}: ${cause.message}` : "unknown error",
  );
  return { ok: false, status: 500, formError: FAILED, values };
}

const UUID = /^[0-9a-f-]{36}$/i;

function jobsTab(fields: Record<string, string>): string | null {
  const clientId = fields.clientId ?? "";
  const contractId = fields.contractId ?? "";
  if (!UUID.test(clientId) || !UUID.test(contractId)) return null;
  return `/app/clients/${clientId}/contracts/${contractId}?tab=jobs`;
}

function refresh(fields: Record<string, string>): void {
  const clientId = fields.clientId ?? "";
  if (UUID.test(clientId)) revalidatePath(`/app/clients/${clientId}`, "layout");
  revalidatePath("/app/unbilled");
}

/** "Record a completed job": a billable Work Unit at once. */
export async function recordJobAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  try {
    await recordJob(fields);
  } catch (error) {
    return refusal(error, fields);
  }
  refresh(fields);
  const back = jobsTab(fields);
  if (back) redirect(back);
  return { ok: true, status: 200, message: "Job recorded" };
}

/** "Cancel job": a recorded job that isn't billed, with a reason. */
export async function cancelJobAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  try {
    await cancelJob(fields);
  } catch (error) {
    return refusal(error, fields);
  }
  refresh(fields);
  return { ok: true, status: 200, message: "Job cancelled" };
}
