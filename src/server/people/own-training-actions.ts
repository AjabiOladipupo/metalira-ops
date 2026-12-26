"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { WORKER_SIGN_IN_PATH } from "@/lib/auth/routes";
import { errorSummary } from "@/lib/observability/scrub";
import { MutationError } from "@/server/identity/mutate";

import { ownContext } from "./own-requests";
import { fromTrainingDbError, saidDoneSchema } from "./training";

/**
 * "I've done this" (slice 5.2): Me > My training in the worker app, and for a manager linked to their own
 * record. The company and the person come from the session; the database takes one's own only.
 */
const FAILED = "That was not sent. Try again in a minute.";

export async function saidDoneAction(
  input: unknown,
): Promise<{ ok: true } | { ok: false; message: string }> {
  try {
    const ctx = await ownContext();
    const parsed = saidDoneSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, message: parsed.error.issues[0]?.message ?? "Check the details." };
    }
    const { error } = await ctx.supabase.rpc("training_said_done", {
      p_organisation_id: ctx.organisationId,
      p_assignment_id: parsed.data.assignmentId,
      p_note: parsed.data.note ?? undefined,
    });
    if (error) fromTrainingDbError(error);
    revalidatePath("/m/me/training");
    revalidatePath("/app/my-training");
    return { ok: true };
  } catch (error) {
    if (error instanceof MutationError) {
      if (error.code === "unauthenticated") redirect(WORKER_SIGN_IN_PATH);
      if (error.code !== "failed") return { ok: false, message: error.message || FAILED };
    }
    console.error(
      "training.own_failed:",
      errorSummary(error instanceof MutationError ? error.cause : error),
    );
    return { ok: false, message: FAILED };
  }
}
