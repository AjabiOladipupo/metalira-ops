"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { z } from "zod";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { errorSummary } from "@/lib/observability/scrub";
import { MutationError, mutate, type MutationSpec } from "@/server/identity/mutate";

import {
  addReviewPeopleSpec,
  archiveReviewFormSpec,
  managerReviewSpec,
  reviewNoteSpec,
  saveReviewFormSpec,
  startRoundSpec,
  type ReviewsAdded,
} from "./reviews";

/** Review rounds on the manager's screens (slice 5.1b). Every one goes through `mutate()`. */
type Refused = { ok: false; message: string };

async function run<S extends z.ZodType, R>(
  spec: MutationSpec<S, R>,
  input: unknown,
): Promise<{ ok: true; result: R } | Refused> {
  try {
    const result = await mutate(spec, input);
    revalidatePath("/app/people/reviews", "layout");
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
      "reviews.failed:",
      errorSummary(error instanceof MutationError ? error.cause : error),
    );
    return { ok: false, message: "That was not saved. Try again in a minute." };
  }
}

export async function saveReviewFormAction(input: unknown) {
  return run(saveReviewFormSpec, input);
}

export async function archiveReviewFormAction(input: unknown) {
  return run(archiveReviewFormSpec, input);
}

export async function startRoundAction(
  input: unknown,
): Promise<({ ok: true } & ReviewsAdded) | Refused> {
  const r = await run(startRoundSpec, input);
  return r.ok ? { ok: true, ...r.result } : r;
}

export async function addReviewPeopleAction(
  input: unknown,
): Promise<({ ok: true } & ReviewsAdded) | Refused> {
  const r = await run(addReviewPeopleSpec, input);
  return r.ok ? { ok: true, ...r.result } : r;
}

export async function managerReviewAction(input: unknown) {
  return run(managerReviewSpec, input);
}

export async function reviewNoteAction(input: unknown) {
  return run(reviewNoteSpec, input);
}
