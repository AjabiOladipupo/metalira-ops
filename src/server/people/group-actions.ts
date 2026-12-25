"use server";

import { revalidatePath } from "next/cache";

import { MutationError, mutate } from "@/server/identity/mutate";
import { errorSummary } from "@/lib/observability/scrub";

import { deleteGroupSpec, saveGroupSpec } from "./groups";

export type GroupActionResult = { ok: true } | { ok: false; message: string };

async function run(change: () => Promise<unknown>): Promise<GroupActionResult> {
  try {
    await change();
  } catch (error) {
    if (error instanceof MutationError) {
      const field = Object.values(error.fieldErrors ?? {})[0];
      return { ok: false, message: field ?? error.message };
    }
    console.error("groups.save_failed:", errorSummary(error));
    return { ok: false, message: "That wasn't saved. Try again in a minute." };
  }
  revalidatePath("/app/people/groups");
  return { ok: true };
}

export async function saveGroupAction(input: unknown): Promise<GroupActionResult> {
  return run(() => mutate(saveGroupSpec, input));
}

export async function deleteGroupAction(input: unknown): Promise<GroupActionResult> {
  return run(() => mutate(deleteGroupSpec, input));
}
