"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { z } from "zod";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { errorSummary } from "@/lib/observability/scrub";
import { MutationError, mutate, type MutationSpec } from "@/server/identity/mutate";

import { setAlertHoursSpec, setCompanyChatGroupsSpec, setCompanyChatSpec } from "./settings";

export type SetCompanyChatResult = { ok: true } | { ok: false; message: string };

async function save<S extends z.ZodType, T>(
  spec: MutationSpec<S, T>,
  input: unknown,
): Promise<SetCompanyChatResult> {
  try {
    await mutate(spec, input);
  } catch (error) {
    if (error instanceof MutationError) {
      if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
      if (error.code === "forbidden") return { ok: false, message: error.message };
      if (error.code === "invalid") {
        return { ok: false, message: Object.values(error.fieldErrors)[0] ?? error.message };
      }
    }
    console.error(
      "company.chat_switch_failed:",
      errorSummary(error instanceof MutationError ? error.cause : error),
    );
    return { ok: false, message: "That was not saved. Try again in a minute." };
  }
  revalidatePath("/app", "layout");
  revalidatePath("/m", "layout");
  return { ok: true };
}

/** Slice 14.0: the owner's team chat switch, through `mutate()`. The database checks again. */
export async function setCompanyChatAction(input: unknown): Promise<SetCompanyChatResult> {
  return save(setCompanyChatSpec, input);
}

/** Slice 14.3: which groups the app makes, and who writes in them. */
export async function setCompanyChatGroupsAction(input: unknown): Promise<SetCompanyChatResult> {
  return save(setCompanyChatGroupsSpec, input);
}

/** Slice 14.5: the owner's working hours for phone alerts to people with no rota. */
export async function setAlertHoursAction(input: unknown): Promise<SetCompanyChatResult> {
  return save(setAlertHoursSpec, input);
}
