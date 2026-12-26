"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { z } from "zod";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { errorSummary } from "@/lib/observability/scrub";
import { MutationError, mutate, type MutationSpec } from "@/server/identity/mutate";

import { decideGoalSpec, editGoalSpec, goalProgressSpec, setGoalSpec } from "./goals";

/** Goals on the manager's screens (slice 5.1a). Every one goes through `mutate()`. */
type Refused = { ok: false; message: string };

async function run<S extends z.ZodType, R>(
  spec: MutationSpec<S, R>,
  input: unknown,
): Promise<{ ok: true; result: R } | Refused> {
  try {
    const result = await mutate(spec, input);
    revalidatePath("/app/people/goals", "layout");
    return { ok: true, result };
  } catch (error) {
    if (error instanceof MutationError) {
      if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
      if (error.code !== "failed") {
        const first = Object.values(error.fieldErrors).find(Boolean);
        return { ok: false, message: first ?? error.message };
      }
    }
    console.error(
      "goals.failed:",
      errorSummary(error instanceof MutationError ? error.cause : error),
    );
    return { ok: false, message: "That was not saved. Try again in a minute." };
  }
}

export async function setGoalAction(
  input: unknown,
): Promise<{ ok: true; added: number; skipped: number } | Refused> {
  const r = await run(setGoalSpec, input);
  return r.ok ? { ok: true, ...r.result } : r;
}

export async function editGoalAction(input: unknown) {
  return run(editGoalSpec, input);
}

export async function decideGoalAction(input: unknown) {
  return run(decideGoalSpec, input);
}

export async function goalProgressAction(input: unknown) {
  return run(goalProgressSpec, input);
}
