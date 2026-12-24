"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { z } from "zod";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { errorSummary } from "@/lib/observability/scrub";
import { MutationError, mutate, type MutationSpec } from "@/server/identity/mutate";

import {
  archiveChecklistTemplateSpec,
  markChecklistTaskSpec,
  saveChecklistTemplateSpec,
  startChecklistSpec,
  stopChecklistSpec,
} from "./checklists";

/**
 * Checklists on the manager's screens (slice 2.3): Settings > Checklists, People > Joining and leaving and
 * the person's page. Every one goes through `mutate()`. Logs carry error names only.
 */
export type ChecklistActionResult = { ok: true } | { ok: false; message: string };

async function run<S extends z.ZodType, R>(
  spec: MutationSpec<S, R>,
  input: unknown,
): Promise<ChecklistActionResult> {
  try {
    await mutate(spec, input);
    revalidatePath("/app/people", "layout");
    revalidatePath("/app/settings/checklists");
    revalidatePath("/app");
    return { ok: true };
  } catch (error) {
    if (error instanceof MutationError) {
      if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
      if (error.code !== "failed") {
        const [where, first] = Object.entries(error.fieldErrors).find(([, m]) => m) ?? [];
        const task = /^tasks\.(\d+)/.exec(where ?? "")?.[1];
        return {
          ok: false,
          message: first
            ? task === undefined
              ? first
              : `Task ${Number(task) + 1}: ${first}`
            : error.message,
        };
      }
    }
    console.error(
      "checklists.failed:",
      errorSummary(error instanceof MutationError ? error.cause : error),
    );
    return { ok: false, message: "That was not saved. Try again in a minute." };
  }
}

export async function saveChecklistTemplateAction(input: unknown): Promise<ChecklistActionResult> {
  return run(saveChecklistTemplateSpec, input);
}
export async function archiveChecklistTemplateAction(
  input: unknown,
): Promise<ChecklistActionResult> {
  return run(archiveChecklistTemplateSpec, input);
}
export async function startChecklistAction(input: unknown): Promise<ChecklistActionResult> {
  return run(startChecklistSpec, input);
}
export async function stopChecklistAction(input: unknown): Promise<ChecklistActionResult> {
  return run(stopChecklistSpec, input);
}
export async function markChecklistTaskAction(input: unknown): Promise<ChecklistActionResult> {
  return run(markChecklistTaskSpec, input);
}
