"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { MutationError, mutate } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";
import { getSession } from "@/server/identity/session";
import { errorTag } from "@/server/payroll/error-tag";

import { notifyScopeChangeDecided, notifyScopeChangeRaised } from "./notices";
import { decideScopeChangeSpec, raiseScopeChangeSpec, setProjectScopeSpec } from "./scope";

/**
 * Server Actions for a project's Scope section (slice 8.2): set the first statement, raise a
 * change request, approve, reject or withdraw one. Each goes through `mutate()`; registered in
 * src/server/capabilities/registry.ts (`agent: false` until 8.6). Logs carry error tags only,
 * never scope text.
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
  console.error("projects.scope_failed:", errorTag(cause));
  return { ok: false, status: 500, formError: FAILED, values };
}

/** "Save scope": the project's first statement (version 1). */
export async function setProjectScopeAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  try {
    await mutate(setProjectScopeSpec, values);
  } catch (error) {
    return refusal(error, values);
  }
  revalidatePath(`${PROJECTS_PATH}/${values.projectId ?? ""}`);
  return { ok: true, status: 200, message: "Scope saved as version 1" };
}

/** "Raise change request". */
export async function raiseScopeChangeAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  const organisationId = (await getSession())?.active?.organisationId ?? null;
  let changeId: string;
  try {
    ({ id: changeId } = await mutate(raiseScopeChangeSpec, values));
  } catch (error) {
    return refusal(error, values);
  }
  // Slice 8.8: the people who can decide it are emailed once it is saved.
  if (organisationId && changeId) after(() => notifyScopeChangeRaised(organisationId, changeId));
  revalidatePath(`${PROJECTS_PATH}/${values.projectId ?? ""}`);
  return {
    ok: true,
    status: 200,
    message: "Change request raised. The project's manager or an owner decides it.",
  };
}

/** "Approve", "Reject" or "Withdraw" on a waiting change request. */
export async function decideScopeChangeAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  const organisationId = (await getSession())?.active?.organisationId ?? null;
  let result: { decision: string; version: number | null };
  try {
    result = await mutate(decideScopeChangeSpec, values);
  } catch (error) {
    return refusal(error, values);
  }
  // Slice 8.8: the person who raised it is emailed an approval or a rejection, once saved.
  const changeId = values.changeId ?? "";
  if (organisationId && result.decision !== "withdrawn" && changeId) {
    after(() => notifyScopeChangeDecided(organisationId, changeId));
  }
  revalidatePath(`${PROJECTS_PATH}/${values.projectId ?? ""}`);
  return {
    ok: true,
    status: 200,
    message:
      result.decision === "approved"
        ? result.version === null
          ? "Approved"
          : `Approved. The scope is now version ${result.version}.`
        : result.decision === "rejected"
          ? "Rejected"
          : "Withdrawn",
  };
}
