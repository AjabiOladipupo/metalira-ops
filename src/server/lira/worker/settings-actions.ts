"use server";

import { revalidatePath } from "next/cache";

import { MutationError, mutate } from "@/server/identity/mutate";

import { setWorkerLiraSpec } from "./settings";

export type SetWorkerLiraResult =
  | { ok: true; enabled: boolean; dailyCap: number }
  | { ok: false; message: string };

/** Settings > Company > Lira: the owner switches Lira for workers and sets the daily pool. */
export async function setWorkerLiraAction(input: unknown): Promise<SetWorkerLiraResult> {
  try {
    const result = await mutate(setWorkerLiraSpec, input);
    revalidatePath("/app/settings/company");
    revalidatePath("/m", "layout");
    return { ok: true, enabled: result.enabled, dailyCap: result.dailyCap };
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
