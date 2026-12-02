"use server";

import { revalidatePath } from "next/cache";

import { LIRA_COPY, type AskLiraResult } from "@/lib/lira";
import { MutationError, mutate } from "@/server/identity/mutate";

import { makeAskLiraSpec, setLiraSpec } from "./specs";

/**
 * Lira's Server Actions (docs/LIRA_STAGE_1.md). Both go through `mutate()`: role check, Zod
 * parse, the user's own client. Neither logs the question or the answer.
 */

export type SetLiraResult = { ok: true; enabled: boolean } | { ok: false; message: string };

/** Settings > Company > Lira: the owner turns Lira on or off for the company. */
export async function setCompanyLiraAction(input: unknown): Promise<SetLiraResult> {
  try {
    const { enabled } = await mutate(setLiraSpec, input);
    revalidatePath("/app", "layout");
    return { ok: true, enabled };
  } catch (error) {
    if (error instanceof MutationError && error.code !== "failed") {
      return {
        ok: false,
        message: error.code === "unauthenticated" ? "Sign in again to change this." : error.message,
      };
    }
    return { ok: false, message: "That was not saved. Try again in a minute." };
  }
}

/** The Lira panel: one question, with the conversation so far as context. */
export async function askLiraAction(input: unknown): Promise<AskLiraResult> {
  try {
    return await mutate(makeAskLiraSpec(), input);
  } catch (error) {
    if (error instanceof MutationError) {
      if (error.code === "invalid") {
        return {
          ok: false,
          code: "invalid",
          message: "Type a question of up to 2,000 characters.",
        };
      }
      if (error.code === "forbidden" || error.code === "unauthenticated") {
        return { ok: false, code: "forbidden", message: "Only managers can ask Lira." };
      }
    }
    return { ok: false, code: "failed", message: LIRA_COPY.failed };
  }
}
