"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { z } from "zod";

import { WORKER_SIGN_IN_PATH } from "@/lib/auth/routes";
import { errorSummary } from "@/lib/observability/scrub";
import { MutationError } from "@/server/identity/mutate";

import { fromReviewDbError, selfReviewSchema, signReviewSchema } from "./reviews";
import { ownContext, type OwnContext } from "./own-requests";

/**
 * One's own review (slice 5.1b): Me > My reviews in the worker app, and for a manager linked to their own
 * record. The company and the person come from the session; the database takes one's own only.
 */
const FAILED = "That was not sent. Try again in a minute.";
type Result = { ok: true } | { ok: false; message: string };

async function run<S extends z.ZodType>(
  schema: S,
  input: unknown,
  call: (ctx: OwnContext, data: z.output<S>) => Promise<void>,
): Promise<Result> {
  try {
    const ctx = await ownContext();
    const parsed = schema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, message: parsed.error.issues[0]?.message ?? "Check the details." };
    }
    await call(ctx, parsed.data);
    revalidatePath("/m/me/reviews");
    revalidatePath("/app/my-reviews");
    return { ok: true };
  } catch (error) {
    if (error instanceof MutationError) {
      if (error.code === "unauthenticated") redirect(WORKER_SIGN_IN_PATH);
      if (error.code !== "failed") return { ok: false, message: error.message || FAILED };
    }
    console.error(
      "reviews.own_failed:",
      errorSummary(error instanceof MutationError ? error.cause : error),
    );
    return { ok: false, message: FAILED };
  }
}

export async function selfReviewAction(input: unknown) {
  return run(selfReviewSchema, input, async (ctx, data) => {
    const { error } = await ctx.supabase.rpc("save_self_review", {
      p_organisation_id: ctx.organisationId,
      p_review_id: data.reviewId,
      p_answers: data.answers,
      p_submit: data.submit,
    });
    if (error) fromReviewDbError(error);
  });
}

export async function signReviewAction(input: unknown) {
  return run(signReviewSchema, input, async (ctx, data) => {
    const { error } = await ctx.supabase.rpc("sign_review", {
      p_organisation_id: ctx.organisationId,
      p_review_id: data.reviewId,
      p_comment: data.comment ?? undefined,
    });
    if (error) fromReviewDbError(error);
  });
}
