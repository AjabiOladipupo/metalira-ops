"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { WORKER_SIGN_IN_PATH } from "@/lib/auth/routes";
import { errorSummary } from "@/lib/observability/scrub";
import { MutationError } from "@/server/identity/mutate";

import { fromChecklistDbError } from "./checklists";
import { ownRecord } from "./own-record";

const FAILED = "That was not saved. Try again in a minute.";
const input = z.object({ taskId: z.uuid(), done: z.boolean() });

/**
 * Ticks one of one's own tasks, or takes one's own tick back (slice 2.3), in the worker app and for a
 * manager linked to their own record. The company and the person come from the session.
 */
export async function markOwnTaskAction(
  raw: unknown,
): Promise<{ ok: true } | { ok: false; message: string }> {
  try {
    const parsed = input.safeParse(raw);
    if (!parsed.success) return { ok: false, message: FAILED };
    const me = await ownRecord();
    const { error } = await me.supabase.rpc("mark_my_checklist_task", {
      p_organisation_id: me.organisationId,
      p_task_id: parsed.data.taskId,
      p_done: parsed.data.done,
    });
    if (error) fromChecklistDbError(error);
    revalidatePath("/m", "layout");
    revalidatePath("/app/my-checklist");
    return { ok: true };
  } catch (error) {
    if (error instanceof MutationError) {
      if (error.code === "unauthenticated") redirect(WORKER_SIGN_IN_PATH);
      if (error.code !== "failed") return { ok: false, message: error.message || FAILED };
    }
    console.error(
      "checklists.own_failed:",
      errorSummary(error instanceof MutationError ? error.cause : error),
    );
    return { ok: false, message: FAILED };
  }
}
