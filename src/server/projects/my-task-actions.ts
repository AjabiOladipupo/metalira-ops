"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { WORKER_SIGN_IN_PATH } from "@/lib/auth/routes";
import { MutationError } from "@/server/identity/mutate";
import { ownContext } from "@/server/people/own-requests";

import { myChecklistTickSchema, myTaskDoneSchema } from "./tasks";

/**
 * The worker's own project tasks in the worker app (/m/tasks, slice 8.1; owner decision 2: view
 * and mark done). Written with the worker's own session (channel worker_app); the organisation
 * comes from the session, never from the form, and the database decides whether the task is the
 * worker's own (set_project_task_status and tick_project_checklist_item, MLPT6) and that a worker
 * only marks it done or not done. Logs carry error names only, never a title.
 */

/** Slice PJ.S (security review L2): what to do when a task waits for another one. */
const WAITS_FOR_WORKER =
  "Another task on this project has to be done first. Ask your supervisor or the project's manager.";

type Result = { ok: true } | { ok: false; message: string };
const FAILED = "That was not saved. Try again in a minute.";

function refusal(error: unknown): Result {
  if (error instanceof MutationError) {
    if (error.code === "unauthenticated") redirect(WORKER_SIGN_IN_PATH);
    return { ok: false, message: error.message || FAILED };
  }
  console.error("projects.my_task_failed:", error instanceof Error ? error.name : "unknown error");
  return { ok: false, message: FAILED };
}

function dbRefusal(error: { code: string; message: string }): never {
  // Slice PJ.S (security review L1): an Advanced tool while the company uses Simple, in plain words.
  if (error.code === "MLJS1") {
    throw new MutationError(
      "invalid",
      "Your company has switched this off. Ask your supervisor or the project's manager.",
    );
  }
  if (error.code === "MLPT5") throw new MutationError("invalid", WAITS_FOR_WORKER);
  if (/^MLPT[1-9A]$/.test(error.code) || error.code === "P0002" || error.code === "42501") {
    throw new MutationError("invalid", error.message);
  }
  throw new Error(`My task write failed (${error.code})`);
}

/** "Mark done" or "Not done yet" on one of the worker's own tasks. */
export async function markMyTaskAction(input: unknown): Promise<Result> {
  try {
    const parsed = myTaskDoneSchema.safeParse(input);
    if (!parsed.success) throw new MutationError("invalid", "Choose the task.");
    const ctx = await ownContext();
    const { error } = await ctx.supabase.rpc("set_project_task_status", {
      p_organisation_id: ctx.organisationId,
      p_task_id: parsed.data.taskId,
      p_status: parsed.data.done ? "done" : "todo",
    });
    if (error) dbRefusal(error);
  } catch (error) {
    return refusal(error);
  }
  revalidatePath("/m/tasks");
  return { ok: true };
}

/** A checklist tick box on one of the worker's own tasks. */
export async function tickMyChecklistItemAction(input: unknown): Promise<Result> {
  try {
    const parsed = myChecklistTickSchema.safeParse(input);
    if (!parsed.success) throw new MutationError("invalid", "Choose the item.");
    const ctx = await ownContext();
    const { error } = await ctx.supabase.rpc("tick_project_checklist_item", {
      p_organisation_id: ctx.organisationId,
      p_item_id: parsed.data.itemId,
      p_done: parsed.data.done,
    });
    if (error) dbRefusal(error);
  } catch (error) {
    return refusal(error);
  }
  revalidatePath("/m/tasks");
  return { ok: true };
}
