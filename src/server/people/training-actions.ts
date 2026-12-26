"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { z } from "zod";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { errorSummary } from "@/lib/observability/scrub";
import type { Confirmed } from "@/lib/training";
import { MutationError, mutate, type MutationSpec } from "@/server/identity/mutate";

import {
  assignTrainingSpec,
  confirmTrainingSpec,
  courseStatusSpec,
  refuseTrainingSpec,
  saveCourseSpec,
} from "./training";

/** Training on the manager's screens (slice 5.2). Every one goes through `mutate()`. */
type Refused = { ok: false; message: string };
export type TrainingResult<T = unknown> = ({ ok: true } & T) | Refused;

async function run<S extends z.ZodType, R>(
  spec: MutationSpec<S, R>,
  input: unknown,
): Promise<{ ok: true; result: R } | Refused> {
  try {
    const result = await mutate(spec, input);
    revalidatePath("/app/people/training", "layout");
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
      "training.failed:",
      errorSummary(error instanceof MutationError ? error.cause : error),
    );
    return { ok: false, message: "That was not saved. Try again in a minute." };
  }
}

export async function saveCourseAction(input: unknown) {
  return run(saveCourseSpec, input);
}

export async function courseStatusAction(input: unknown) {
  return run(courseStatusSpec, input);
}

export async function assignTrainingAction(
  input: unknown,
): Promise<TrainingResult<{ assigned: number; skipped: number }>> {
  const r = await run(assignTrainingSpec, input);
  return r.ok ? { ok: true, ...r.result } : r;
}

export async function confirmTrainingAction(
  input: unknown,
): Promise<TrainingResult<{ confirmed: Confirmed }>> {
  const r = await run(confirmTrainingSpec, input);
  return r.ok ? { ok: true, confirmed: r.result } : r;
}

export async function refuseTrainingAction(input: unknown) {
  return run(refuseTrainingSpec, input);
}
