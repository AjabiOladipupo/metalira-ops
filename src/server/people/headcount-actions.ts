"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { errorSummary } from "@/lib/observability/scrub";
import { MutationError, mutate } from "@/server/identity/mutate";

import { setHeadcountSpec } from "./headcount";

/** The headcount plan on screen (slice 5.3a). */
export async function setHeadcountAction(
  input: unknown,
): Promise<{ ok: true } | { ok: false; message: string }> {
  try {
    await mutate(setHeadcountSpec, input);
    revalidatePath("/app/people/headcount");
    return { ok: true };
  } catch (error) {
    if (error instanceof MutationError) {
      if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
      if (error.code !== "failed") {
        const first = Object.values(error.fieldErrors).find(Boolean);
        return { ok: false, message: first ?? error.message };
      }
    }
    console.error(
      "headcount.failed:",
      errorSummary(error instanceof MutationError ? error.cause : error),
    );
    return { ok: false, message: "That was not saved. Try again in a minute." };
  }
}
