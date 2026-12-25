"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { MutationError, mutate } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";
import { errorSummary } from "@/lib/observability/scrub";

import { notifyShiftSwap } from "./shift-swap-notify";
import {
  decideShiftClaimSpec,
  postOpenShiftSpec,
  swapSettingsSpec,
  takeDownOfferSpec,
} from "./shift-swaps";

/**
 * Server Actions for the manager's side of shift swaps (slice 3.1): the company's switch, posting an
 * open shift, taking an offer down, and approving or declining a request. Each goes through `mutate()`
 * and one SQL function as the user, which checks them again. Registered in the capability registry.
 */

const PAGE = "/app/roster/swaps";
const FAILED = "That was not saved. Try again in a minute.";

function refusal(error: unknown, values?: Record<string, string>): CompanyFormState {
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
  console.error("shift_swaps.save_failed:", errorSummary(cause));
  return { ok: false, status: 500, formError: FAILED, values };
}

export async function saveSwapSettingsAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  let result;
  try {
    result = await mutate(swapSettingsSpec, fields);
  } catch (error) {
    return refusal(error, fields);
  }
  revalidatePath(PAGE);
  return {
    ok: true,
    status: 200,
    message: result.enabled ? "Saved. Shift swaps are on." : "Saved. Shift swaps are off.",
  };
}

export async function postOpenShiftAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  let result;
  try {
    result = await mutate(postOpenShiftSpec, fields);
  } catch (error) {
    return refusal(error, fields);
  }
  const { organisationId, offerId } = result;
  after(() => notifyShiftSwap(organisationId, "open_posted", { offerId }));
  revalidatePath(PAGE);
  return { ok: true, status: 200, message: "Posted. People who can take it are told." };
}

export async function takeDownOfferAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  let result;
  try {
    result = await mutate(takeDownOfferSpec, fields);
  } catch (error) {
    return refusal(error, fields);
  }
  const { organisationId, offerId } = result;
  after(() => notifyShiftSwap(organisationId, "closed", { offerId }));
  revalidatePath(PAGE);
  return { ok: true, status: 200, message: "Taken down." };
}

export async function decideShiftClaimAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  let result;
  try {
    result = await mutate(decideShiftClaimSpec, fields);
  } catch (error) {
    return refusal(error, fields);
  }
  const { organisationId, claimId, approved, publications } = result;
  after(async () => {
    await notifyShiftSwap(
      organisationId,
      approved ? "approved" : "declined",
      { claimId },
      publications,
    );
    if (approved) await notifyShiftSwap(organisationId, "closed", { claimId });
  });
  revalidatePath(PAGE);
  revalidatePath("/app/inbox");
  revalidatePath("/app/roster");
  return {
    ok: true,
    status: 200,
    message: approved ? "Approved. The rota is updated." : "Declined.",
  };
}
