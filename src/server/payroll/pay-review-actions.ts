"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { z } from "zod";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { errorSummary } from "@/lib/observability/scrub";
import { MutationError, mutate, type MutationSpec } from "@/server/identity/mutate";

import {
  decidePayReviewSpec,
  previewPayReviewSpec,
  proposePayReviewSpec,
  type PayReviewLine,
} from "./pay-reviews";

/** Pay reviews on screen (slice 5.3b). */
type Failed = { ok: false; message: string };

async function run<S extends z.ZodType, R>(
  spec: MutationSpec<S, R>,
  input: unknown,
): Promise<{ ok: true; result: R } | Failed> {
  try {
    return { ok: true, result: await mutate(spec, input) };
  } catch (error) {
    if (error instanceof MutationError) {
      if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
      if (error.code !== "failed") {
        const first = Object.values(error.fieldErrors).find(Boolean);
        return { ok: false, message: first ?? error.message };
      }
    }
    console.error(
      "pay_reviews.failed:",
      errorSummary(error instanceof MutationError ? error.cause : error),
    );
    return { ok: false, message: "That did not work. Try again in a minute." };
  }
}

export async function previewPayReviewAction(
  input: unknown,
): Promise<{ ok: true; lines: PayReviewLine[] } | Failed> {
  const done = await run(previewPayReviewSpec, input);
  return done.ok ? { ok: true, lines: done.result.lines } : done;
}

export async function proposePayReviewAction(
  input: unknown,
): Promise<{ ok: true; id: string } | Failed> {
  const done = await run(proposePayReviewSpec, input);
  if (!done.ok) return done;
  revalidatePath("/app/payroll/reviews");
  return { ok: true, id: done.result.id };
}

export async function decidePayReviewAction(input: unknown): Promise<{ ok: true } | Failed> {
  const done = await run(decidePayReviewSpec, input);
  if (!done.ok) return done;
  revalidatePath("/app", "layout");
  return { ok: true };
}
