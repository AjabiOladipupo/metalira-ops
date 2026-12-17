"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { createServerSupabase } from "@/lib/supabase/server";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { MutationError, mutate } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";
import { errorTag } from "@/server/payroll/error-tag";

import { setMilestoneSpec } from "./reviews";
import { markStageDoneSpec, setProjectToolsSpec } from "./simple";
import { savePhaseSpec, saveTaskSpec, setTaskStatusSpec } from "./tasks";

/**
 * Server Actions for slice PJ.S (docs/PHASE_8.md "What PJ.S built"): the project tools switch,
 * "Mark done and bill", "Add stage", and the task list's quick edits (add a task with a title,
 * change its status, who it's for, its due date, title or description). Every write goes through
 * `mutate()` with the screens' own specs (Zod, roles, area, audit); the quick edits return a plain
 * result so the list can update at once and roll back quietly when refused. Logs carry error tags
 * only, never a title, a note or an amount.
 */

const PROJECTS_PATH = "/app/projects";
const FAILED = "That was not saved. Try again in a minute.";

export type QuickResult =
  { ok: true; id?: string; updatedAt?: string } | { ok: false; message: string };

function quickRefusal(error: unknown): { ok: false; message: string } {
  if (error instanceof MutationError) {
    if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
    if (error.code === "forbidden") return { ok: false, message: error.message };
    if (error.code === "invalid") {
      const first = Object.values(error.fieldErrors)[0];
      return { ok: false, message: first ?? error.message };
    }
  }
  const cause = error instanceof MutationError ? error.cause : error;
  console.error("projects.quick_save_failed:", errorTag(cause));
  return { ok: false, message: FAILED };
}

function formRefusal(
  error: unknown,
  values?: Record<string, string>,
): NonNullable<CompanyFormState> {
  if (error instanceof MutationError) {
    if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
    if (error.code === "forbidden")
      return { ok: false, status: 403, formError: error.message, values };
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
  console.error("projects.simple_save_failed:", errorTag(cause));
  return { ok: false, status: 500, formError: FAILED, values };
}

function refresh(projectId: unknown) {
  if (typeof projectId === "string" && projectId) revalidatePath(`${PROJECTS_PATH}/${projectId}`);
  revalidatePath(PROJECTS_PATH);
  revalidatePath("/app/my-tasks");
}

const record = (input: unknown): Record<string, unknown> =>
  typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};

/** The row's version after a save, so the next quick edit saves against it (MLPTC). */
async function taskVersion(taskId: string): Promise<string | undefined> {
  const supabase = await createServerSupabase();
  const { data } = await supabase
    .from("project_tasks")
    .select("updated_at")
    .eq("id", taskId)
    .maybeSingle();
  return data?.updated_at ?? undefined;
}

/** "+ Add task": a title, and the group's status. */
export async function quickAddTaskAction(input: unknown): Promise<QuickResult> {
  const values = record(input);
  try {
    const { id } = await mutate(saveTaskSpec, {
      projectId: values.projectId,
      title: values.title,
      status: values.status ?? "todo",
      phaseId: values.phaseId ?? "",
    });
    refresh(values.projectId);
    return { ok: true, id };
  } catch (error) {
    return quickRefusal(error);
  }
}

/** The status control on a row, a board card or the task panel. */
export async function quickTaskStatusAction(input: unknown): Promise<QuickResult> {
  const values = record(input);
  try {
    await mutate(setTaskStatusSpec, { taskId: values.taskId, status: values.status });
    refresh(values.projectId);
    return { ok: true, updatedAt: await taskVersion(String(values.taskId ?? "")) };
  } catch (error) {
    return quickRefusal(error);
  }
}

/** Who it's for, the due date, the title or the description: the whole task, as the panel holds it. */
export async function quickSaveTaskAction(input: unknown): Promise<QuickResult> {
  const values = record(input);
  try {
    const { id } = await mutate(saveTaskSpec, values);
    refresh(values.projectId);
    return { ok: true, id, updatedAt: await taskVersion(id) };
  } catch (error) {
    return quickRefusal(error);
  }
}

/** Settings, Company: Simple or Advanced project tools. */
export async function setProjectToolsAction(input: unknown): Promise<QuickResult> {
  try {
    await mutate(setProjectToolsSpec, input);
  } catch (error) {
    return quickRefusal(error);
  }
  revalidatePath("/app", "layout");
  return { ok: true };
}

/** "Mark done and bill" (Simple): one person; the stage's amount goes to Unbilled once. */
export async function markStageDoneAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  let billed: boolean;
  try {
    ({ billed } = await mutate(markStageDoneSpec, values));
  } catch (error) {
    return formRefusal(error, values);
  }
  refresh(values.projectId);
  revalidatePath("/app/unbilled");
  return {
    ok: true,
    status: 200,
    message: billed ? "Done. Its amount is on Unbilled, ready for the next invoice." : "Done",
  };
}

/** "Add stage": a name and, for a project that bills, its amount before VAT. */
export async function addStageAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  let phaseId: string;
  try {
    ({ id: phaseId } = await mutate(savePhaseSpec, {
      projectId: values.projectId,
      name: values.name,
    }));
  } catch (error) {
    return formRefusal(error, values);
  }
  refresh(values.projectId);
  if (values.amount) {
    try {
      await mutate(setMilestoneSpec, {
        projectId: values.projectId,
        phaseId,
        amount: values.amount,
        serviceType: values.serviceType || "services",
        whtRate: "",
      });
    } catch (error) {
      const refused = formRefusal(error, values);
      const why = refused.fieldErrors ? Object.values(refused.fieldErrors)[0] : refused.formError;
      return {
        ok: false,
        status: refused.status,
        formError:
          `Stage added, but its amount wasn't saved. ${why ?? ""} Set it on the stage.`.trim(),
      };
    }
  }
  return { ok: true, status: 200, message: "Stage added" };
}
