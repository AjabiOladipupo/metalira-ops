"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { MutationError, mutate } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";
import { errorTag } from "@/server/payroll/error-tag";

import { saveProjectSpec, setProjectMemberSpec, setProjectWorkSpec } from "./projects";

/**
 * Server Actions for the Projects pages (slice 8.0): add or edit a project, add or remove a
 * member, tag or untag work. Each goes through `mutate()`; registered in
 * src/server/capabilities/registry.ts (`agent: false` until 8.6). Logs carry error tags only,
 * never a name or a description.
 */

const PROJECTS_PATH = "/app/projects";
const FAILED = "That was not saved. Try again in a minute.";

function refusal(error: unknown, values?: Record<string, string>): NonNullable<CompanyFormState> {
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
  console.error("projects.save_failed:", errorTag(cause));
  return { ok: false, status: 500, formError: FAILED, values };
}

/** "Add project": saves it, then opens its page. */
export async function createProjectAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  let id: string;
  try {
    ({ id } = await mutate(saveProjectSpec, { ...values, projectId: "" }));
  } catch (error) {
    return refusal(error, values);
  }
  revalidatePath(PROJECTS_PATH);
  // Slice PJ.S (money review L4): the page confirms it and names the contract picked.
  redirect(`${PROJECTS_PATH}/${id}?new=1`);
}

/** "Save" on a project's details. */
export async function updateProjectAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  try {
    await mutate(saveProjectSpec, values);
  } catch (error) {
    return refusal(error, values);
  }
  revalidatePath(PROJECTS_PATH);
  revalidatePath(`${PROJECTS_PATH}/${values.projectId ?? ""}`);
  return { ok: true, status: 200, message: "Saved" };
}

/** "Add to project" or "Remove" on the members list. */
export async function setProjectMemberAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  let removed: boolean;
  try {
    ({ removed } = await mutate(setProjectMemberSpec, values));
  } catch (error) {
    return refusal(error, values);
  }
  revalidatePath(`${PROJECTS_PATH}/${values.projectId ?? ""}`);
  revalidatePath(PROJECTS_PATH);
  return { ok: true, status: 200, message: removed ? "Removed" : "Added" };
}

/** "Tag work" or "Untag work" for a date range. */
export async function setProjectWorkAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  let result: { count: number; untagged: boolean; skipped: number };
  try {
    result = await mutate(setProjectWorkSpec, values);
  } catch (error) {
    return refusal(error, values);
  }
  revalidatePath(`${PROJECTS_PATH}/${values.projectId ?? ""}`);
  const days =
    result.count === 1 ? "1 work record" : `${result.count.toLocaleString("en-NG")} work records`;
  const done =
    result.count === 0
      ? result.untagged
        ? "No work in that range was tagged to this project."
        : "No untagged approved work in that range."
      : result.untagged
        ? `${days} untagged`
        : `${days} tagged`;
  // 8.7 re-review L1: days whose pay is in a released run keep their tag.
  const skipped =
    result.skipped === 0
      ? ""
      : ` ${result.skipped.toLocaleString("en-NG")} ${result.skipped === 1 ? "day is" : "days are"} paid in a released payroll run and kept as they were.`;
  return { ok: true, status: 200, message: `${done}${skipped}` };
}
