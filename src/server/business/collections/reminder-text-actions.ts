"use server";

import { MutationError, mutate } from "@/server/identity/mutate";

import { reminderTextSpec } from "./reminder-text";

export type ReminderTextResult = { ok: true; text: string } | { ok: false; message: string };

/**
 * Copy a payment reminder the person sends themselves (slice L2.8, decision 38): the opening,
 * the invoice line and the pay line with the company account in full. Owner and Finance only;
 * audited as `pii.reveal`. Nothing is sent. The text is never logged.
 */
export async function reminderTextAction(input: unknown): Promise<ReminderTextResult> {
  try {
    const copied = await mutate(reminderTextSpec, input);
    return { ok: true, text: copied.text };
  } catch (error) {
    if (error instanceof MutationError && error.code !== "failed") {
      const field = Object.values(error.fieldErrors).find(Boolean);
      return {
        ok: false,
        message:
          error.code === "unauthenticated"
            ? "Sign in again to copy this."
            : error.code === "invalid" && field
              ? field
              : error.message,
      };
    }
    console.error(
      "collections.reminder_text_failed:",
      error instanceof Error ? error.name : "unknown error",
    );
    return { ok: false, message: "That couldn't be made just now. Try again in a minute." };
  }
}
