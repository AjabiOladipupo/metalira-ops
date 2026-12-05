"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { redirect } from "next/navigation";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { MutationError, mutate } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";

import {
  acceptManagerClockLinkSpec,
  cancelManagerClockLinkSpec,
  declineManagerClockLinkSpec,
  emailManagerClockLink,
  emailOwnersOfLinkedOwner,
  startManagerClockLinkSpec,
  unlinkManagerClockLinkSpec,
} from "./manager-clock-links";

/**
 * Server Actions for manager clock-in links (slice MC.1): start, cancel and unlink on the
 * employee page; accept and decline on My time > link. Each goes through `mutate()` (role, area,
 * Zod, then the database as the user, under their own RLS). Registered in
 * src/server/capabilities/registry.ts with `agent: false`.
 */

const FAILED = "That wasn't saved. Try again in a minute.";

function refusal(error: unknown, values?: Record<string, string>): CompanyFormState {
  if (error instanceof MutationError) {
    if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
    if (error.code === "forbidden") {
      return { ok: false, status: 403, formError: error.message || FAILED, values };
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
  console.error(
    "people.manager_clock_link_failed:",
    cause instanceof Error ? cause.name : "unknown error",
  );
  return { ok: false, status: 500, formError: FAILED, values };
}

function refreshWorker(workerId: string | undefined): void {
  if (workerId) revalidatePath(`/app/people/${workerId}`);
}

/** "Let <name> clock in with their manager login": starts the link and emails the manager. */
export async function startManagerClockLinkAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  try {
    const { linkId } = await mutate(startManagerClockLinkSpec, fields);
    after(() => emailManagerClockLink(linkId));
  } catch (error) {
    return refusal(error, fields);
  }
  refreshWorker(fields.workerId);
  return {
    ok: true,
    status: 200,
    message: "Link sent. They accept it from their own login within 14 days.",
  };
}

export async function cancelManagerClockLinkAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  try {
    await mutate(cancelManagerClockLinkSpec, fields);
  } catch (error) {
    return refusal(error, fields);
  }
  refreshWorker(fields.workerId);
  return { ok: true, status: 200, message: "Link cancelled" };
}

export async function unlinkManagerClockLinkAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  try {
    await mutate(unlinkManagerClockLinkSpec, fields);
  } catch (error) {
    return refusal(error, fields);
  }
  refreshWorker(fields.workerId);
  return {
    ok: true,
    status: 200,
    message: "Unlinked. Their punches and timesheets stay on the record.",
  };
}

export async function acceptManagerClockLinkAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  try {
    await mutate(acceptManagerClockLinkSpec, fields);
  } catch (error) {
    return refusal(error, fields);
  }
  // Security review M2: every owner hears of an owner's or super admin's link (nothing otherwise).
  const linkId = fields.linkId ?? "";
  after(() => emailOwnersOfLinkedOwner(linkId));
  // The sidebar gains My time.
  revalidatePath("/app", "layout");
  return {
    ok: true,
    status: 200,
    message: "Linked. Open My time to see your shifts and clock in.",
  };
}

export async function declineManagerClockLinkAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  try {
    await mutate(declineManagerClockLinkSpec, fields);
  } catch (error) {
    return refusal(error, fields);
  }
  revalidatePath("/app/my-time/link");
  return { ok: true, status: 200, message: "Link declined" };
}
