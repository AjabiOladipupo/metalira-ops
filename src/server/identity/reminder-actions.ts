"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { errorSummary } from "@/lib/observability/scrub";

import { MutationError, mutate } from "./mutate";
import { setReminderSpec } from "./reminders";

/** Turns one ready-made reminder on or off (slice 4.5), through `mutate()`. */
export async function setReminderAction(
  input: unknown,
): Promise<{ ok: true } | { ok: false; message: string }> {
  try {
    await mutate(setReminderSpec, input);
  } catch (error) {
    if (error instanceof MutationError) {
      if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
      if (error.code !== "failed") return { ok: false, message: error.message };
    }
    console.error(
      "company.reminder_failed:",
      errorSummary(error instanceof MutationError ? error.cause : error),
    );
    return { ok: false, message: "That was not saved. Try again in a minute." };
  }
  revalidatePath("/app", "layout");
  return { ok: true };
}
