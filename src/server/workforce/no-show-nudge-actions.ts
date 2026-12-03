"use server";

import { MutationError, mutate } from "@/server/identity/mutate";

import { nudgeNoShowSpec, nudgeSentMessage } from "./no-show-nudge";

export type NudgeNoShowResult = { ok: true; message: string } | { ok: false; message: string };

/**
 * Sends one no-show nudge (slice L2.8, decision 34): the worker's line manager, one shift, fixed
 * words. Lira's card runs the same spec; the database decides who, when and at most once a shift.
 */
export async function nudgeNoShowAction(input: unknown): Promise<NudgeNoShowResult> {
  try {
    const sent = await mutate(nudgeNoShowSpec, input);
    return { ok: true, message: nudgeSentMessage(sent.email) };
  } catch (error) {
    if (error instanceof MutationError && error.code !== "failed") {
      return {
        ok: false,
        message: error.code === "unauthenticated" ? "Sign in again to send this." : error.message,
      };
    }
    console.error(
      "workforce.nudge_failed:",
      error instanceof Error ? error.name : "unknown error",
    );
    return { ok: false, message: "That wasn't sent. Try again in a minute." };
  }
}
