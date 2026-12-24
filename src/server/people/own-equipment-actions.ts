"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { WORKER_SIGN_IN_PATH } from "@/lib/auth/routes";
import { errorSummary } from "@/lib/observability/scrub";
import { MutationError } from "@/server/identity/mutate";

import { answerEquipment, answerSchema } from "./equipment";
import { ownContext } from "./own-requests";

/**
 * "I received this" and "This is wrong" (slice 2.4): Me > My equipment in the worker app, and for a manager
 * linked to their own record. The company and the person come from the session, never from the form.
 */
const FAILED = "That was not sent. Try again in a minute.";

export async function answerEquipmentAction(
  input: unknown,
): Promise<{ ok: true } | { ok: false; message: string }> {
  try {
    const ctx = await ownContext();
    const parsed = answerSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, message: parsed.error.issues[0]?.message ?? "Check the details." };
    }
    await answerEquipment(ctx, parsed.data);
    revalidatePath("/m/me/equipment");
    revalidatePath("/app/my-equipment");
    return { ok: true };
  } catch (error) {
    if (error instanceof MutationError) {
      if (error.code === "unauthenticated") redirect(WORKER_SIGN_IN_PATH);
      if (error.code !== "failed") return { ok: false, message: error.message || FAILED };
    }
    console.error(
      "equipment.own_failed:",
      errorSummary(error instanceof MutationError ? error.cause : error),
    );
    return { ok: false, message: FAILED };
  }
}
