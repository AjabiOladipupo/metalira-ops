"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { errorSummary } from "@/lib/observability/scrub";
import { MutationError, mutate } from "@/server/identity/mutate";

import { setCompanyChatSpec } from "./settings";

export type SetCompanyChatResult = { ok: true } | { ok: false; message: string };

/** Slice 14.0: the owner's team chat switch, through `mutate()`. The database checks again. */
export async function setCompanyChatAction(input: unknown): Promise<SetCompanyChatResult> {
  try {
    await mutate(setCompanyChatSpec, input);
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
