"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { MutationError } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";

import {
  addOfficePost,
  cancelOfficeChange,
  changeOfficePost,
  closeOfficePost,
} from "./office-posts";

/**
 * Server Actions for an office's posts (slice HO.2): "Add post", "Change hours from", "Close post"
 * and "Cancel change" on Settings > Offices > an office. Each goes through `mutate()` (role, then
 * Zod, then one SQL function as the user, which checks the role again). Registered in
 * src/server/capabilities/registry.ts as screen-only (`agent: false`).
 */

const FORBIDDEN = "Your role can't change office posts.";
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
    "office_post.save_failed:",
    cause instanceof Error ? `${cause.name}: ${cause.message}` : "unknown error",
  );
  return { ok: false, status: 500, formError: FAILED, values };
}

function refresh(siteId: string): void {
  revalidatePath(`/app/settings/offices/${siteId}`);
  revalidatePath("/app/roster");
}

function withDays(formData: FormData) {
  const fields = formFields(formData);
  const days = formData.getAll("days").filter((v): v is string => typeof v === "string");
  return { fields, input: { ...fields, days } };
}

/** "Add post": a post at the office with its first days, hours and people. */
export async function addOfficePostAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const { fields, input } = withDays(formData);
  let result;
  try {
    result = await addOfficePost(input);
  } catch (error) {
    return refusal(error, fields);
  }
  refresh(result.siteId);
  return { ok: true, status: 200, message: `Added ${result.name}` };
}

/** "Change hours from": the post's days, hours and people from a date. */
export async function changeOfficePostAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const { fields, input } = withDays(formData);
  let result;
  try {
    result = await changeOfficePost(input);
  } catch (error) {
    return refusal(error, fields);
  }
  refresh(result.siteId);
  return { ok: true, status: 200, message: "Saved" };
}

/** "Close post": the last day staffed and why. */
export async function closeOfficePostAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  let result;
  try {
    result = await closeOfficePost(fields);
  } catch (error) {
    return refusal(error, fields);
  }
  refresh(result.siteId);
  return { ok: true, status: 200, message: "Post closed" };
}

/** "Cancel change": takes back a change of hours that hasn't started. */
export async function cancelOfficeChangeAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  let result;
  try {
    result = await cancelOfficeChange(fields);
  } catch (error) {
    return refusal(error, fields);
  }
  refresh(result.siteId);
  return { ok: true, status: 200, message: "Change cancelled" };
}
