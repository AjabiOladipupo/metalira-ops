"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { MutationError, mutate } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";
import { errorTag } from "@/server/payroll/error-tag";

import {
  applyTemplateSpec,
  movePhaseSpec,
  removePhaseSpec,
  saveChecklistItemSpec,
  savePhaseSpec,
  saveTaskSpec,
  setDependencySpec,
  setTaskStatusSpec,
  tickChecklistItemSpec,
} from "./tasks";

/**
 * Server Actions for a project's plan (slice 8.1): phases, tasks, dependencies, checklists and
 * sector templates on the Projects pages, and a manager's own tasks on My tasks. Each goes
 * through `mutate()`; registered in src/server/capabilities/registry.ts (`agent: false` until
 * 8.6). Logs carry error tags only, never a title or a note.
 */

const PROJECTS_PATH = "/app/projects";
const MY_TASKS_PATH = "/app/my-tasks";
const FAILED = "That was not saved. Try again in a minute.";

function refusal(error: unknown, values?: Record<string, string>): NonNullable<CompanyFormState> {
  if (error instanceof MutationError) {
    if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
    if (error.code === "forbidden") {
      return { ok: false, status: 403, formError: error.message, values };
    }
    if (error.code === "invalid") {
      const fields = Object.keys(error.fieldErrors).length > 0;
      return {
        ok: false,
        status: 400,
        formError: fields ? undefined : error.message,
        fieldErrors: error.fieldErrors,
        values,
      };
    }
  }
  const cause = error instanceof MutationError ? error.cause : error;
  console.error("projects.plan_save_failed:", errorTag(cause));
  return { ok: false, status: 500, formError: FAILED, values };
}

function refresh(projectId: string | undefined) {
  if (projectId) {
    revalidatePath(`${PROJECTS_PATH}/${projectId}`);
    revalidatePath(`${PROJECTS_PATH}/${projectId}/tasks/[taskId]`, "page");
  }
  revalidatePath(MY_TASKS_PATH);
}

/** "Add phase" or "Save" on a phase. */
export async function savePhaseAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  try {
    await mutate(savePhaseSpec, values);
  } catch (error) {
    return refusal(error, values);
  }
  refresh(values.projectId);
  return { ok: true, status: 200, message: values.phaseId ? "Saved" : "Phase added" };
}

/** "Move up" or "Move down" on a phase. */
export async function movePhaseAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  try {
    await mutate(movePhaseSpec, values);
  } catch (error) {
    return refusal(error, values);
  }
  refresh(values.projectId);
  return { ok: true, status: 200, message: "Moved" };
}

/** "Remove" on an empty phase. */
export async function removePhaseAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  try {
    await mutate(removePhaseSpec, values);
  } catch (error) {
    return refusal(error, values);
  }
  refresh(values.projectId);
  return { ok: true, status: 200, message: "Removed" };
}

/** "Add task" on the plan, or "Save" on a task's page. */
export async function saveTaskAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  try {
    await mutate(saveTaskSpec, values);
  } catch (error) {
    return refusal(error, values);
  }
  refresh(values.projectId);
  return { ok: true, status: 200, message: values.taskId ? "Saved" : "Task added" };
}

/** A status button on a task: the plan, the task's page or My tasks. */
export async function setTaskStatusAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  try {
    await mutate(setTaskStatusSpec, values);
  } catch (error) {
    return refusal(error, values);
  }
  refresh(values.projectId);
  return { ok: true, status: 200, message: "Saved" };
}

/** "Add" or "Remove" on a task's "Waits for" list. */
export async function setDependencyAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  let removed: boolean;
  try {
    ({ removed } = await mutate(setDependencySpec, values));
  } catch (error) {
    return refusal(error, values);
  }
  refresh(values.projectId);
  return { ok: true, status: 200, message: removed ? "Removed" : "Added" };
}

/** "Add", "Save" or "Remove" on a task's checklist. */
export async function saveChecklistItemAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  let removed: boolean;
  try {
    ({ removed } = await mutate(saveChecklistItemSpec, values));
  } catch (error) {
    return refusal(error, values);
  }
  refresh(values.projectId);
  return { ok: true, status: 200, message: removed ? "Removed" : "Saved" };
}

/** A checklist tick box: the task's page or My tasks. */
export async function tickChecklistItemAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  try {
    await mutate(tickChecklistItemSpec, values);
  } catch (error) {
    return refusal(error, values);
  }
  refresh(values.projectId);
  return { ok: true, status: 200, message: "Saved" };
}

/** "Add the template" on a project's plan. */
export async function applyTemplateAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  let result: { phases: number; tasks: number };
  try {
    result = await mutate(applyTemplateSpec, values);
  } catch (error) {
    return refusal(error, values);
  }
  refresh(values.projectId);
  return {
    ok: true,
    status: 200,
    message: `Added ${result.phases} ${result.phases === 1 ? "phase" : "phases"} and ${result.tasks} ${result.tasks === 1 ? "task" : "tasks"}`,
  };
}
