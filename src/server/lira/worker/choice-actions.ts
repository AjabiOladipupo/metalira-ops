"use server";

import { revalidatePath } from "next/cache";

import { workerLiraMessages } from "@/lib/messages/worker-lira";
import { MutationError, runMutation } from "@/server/identity/mutate";
import { ownContext } from "@/server/people/own-requests";

import { recordWorkerLiraChoiceSpec } from "./choices";
import { workerLiraGateIsOpen } from "./config";

export type WorkerLiraChoiceResult = { ok: true } | { ok: false; message: string };

/**
 * Me > Lira (slice 9.6): "I have read this", "Switch Lira off" and "Switch Lira on", with the
 * worker's own session. Switching off works whatever the gate says, so a worker can always say no;
 * reading the notice or switching on needs the gate open. Logs carry error names only.
 */
export async function recordWorkerLiraChoiceAction(
  input: unknown,
): Promise<WorkerLiraChoiceResult> {
  try {
    const kind = (input as { kind?: unknown } | null)?.kind;
    if (kind !== "off" && !workerLiraGateIsOpen()) {
      return { ok: false, message: workerLiraMessages.notAvailable };
    }
    const ctx = await ownContext();
    await runMutation(
      {
        supabase: ctx.supabase,
        userId: ctx.userId,
        organisationId: ctx.organisationId,
        role: "worker",
      },
      recordWorkerLiraChoiceSpec,
      input,
    );
  } catch (error) {
    if (error instanceof MutationError && error.code !== "failed") {
      return { ok: false, message: error.message || workerLiraMessages.failed };
    }
    console.error(
      "lira.worker_choice_failed:",
      error instanceof Error ? error.name : "unknown error",
    );
    return { ok: false, message: workerLiraMessages.failed };
  }
  revalidatePath("/m", "layout");
  return { ok: true };
}
