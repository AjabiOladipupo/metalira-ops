"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";

import { WORKER_SIGN_IN_PATH } from "@/lib/auth/routes";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { MutationError } from "@/server/identity/mutate";
import { ownContext } from "@/server/people/own-requests";

import { emailDataRequest, requestMyDataCopy } from "./requests";

/**
 * "Ask for a copy of my data" on the worker app's Me page (slice 9.2, NDPA). The worker's own
 * session raises it (`request_my_data_copy`: one open at a time, 3 in 30 days, never Lira); HR is
 * emailed after the response. Logs error names only.
 */
export async function requestMyDataCopyAction(
  _prev: CompanyFormState,
  _formData: FormData,
): Promise<CompanyFormState> {
  let requestId: string;
  try {
    const ctx = await ownContext();
    requestId = await requestMyDataCopy(ctx.supabase, ctx.organisationId);
  } catch (error) {
    if (error instanceof MutationError) {
      if (error.code === "unauthenticated") redirect(WORKER_SIGN_IN_PATH);
      if (error.code === "invalid" || error.code === "forbidden") {
        return {
          ok: false,
          status: error.code === "invalid" ? 400 : 403,
          formError: error.message,
        };
      }
    }
    const cause = error instanceof MutationError ? error.cause : error;
    console.error("data_export.request_failed:", cause instanceof Error ? cause.name : "unknown");
    return { ok: false, status: 500, formError: "That wasn't sent. Try again in a minute." };
  }
  after(() => emailDataRequest(requestId));
  revalidatePath("/m/me");
  return {
    ok: true,
    status: 200,
    message: "Sent. HR will prepare a copy of your data and give it to you.",
  };
}
