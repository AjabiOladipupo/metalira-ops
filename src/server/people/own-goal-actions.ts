"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { z } from "zod";

import { WORKER_SIGN_IN_PATH } from "@/lib/auth/routes";
import { errorSummary } from "@/lib/observability/scrub";
import { MutationError } from "@/server/identity/mutate";

import { fromGoalDbError, progressSchema, proposeGoalSchema, withdrawGoalSchema } from "./goals";
import { ownContext, type OwnContext } from "./own-requests";

/**
 * One's own goals (slice 5.1a): Me > My goals in the worker app, and for a manager linked to their own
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
    revalidatePath("/m/me/goals");
    revalidatePath("/app/my-goals");
    return { ok: true };
  } catch (error) {
    if (error instanceof MutationError) {
      if (error.code === "unauthenticated") redirect(WORKER_SIGN_IN_PATH);
      if (error.code !== "failed") return { ok: false, message: error.message || FAILED };
    }
    console.error(
      "goals.own_failed:",
      errorSummary(error instanceof MutationError ? error.cause : error),
    );
    return { ok: false, message: FAILED };
  }
}

export async function proposeGoalAction(input: unknown) {
  return run(proposeGoalSchema, input, async (ctx, data) => {
    const { error } = await ctx.supabase.rpc("propose_goal", {
      p_organisation_id: ctx.organisationId,
      p_title: data.title,
      p_due_on: data.dueOn,
      p_description: data.description ?? undefined,
    });
    if (error) fromGoalDbError(error);
  });
}

export async function withdrawGoalAction(input: unknown) {
  return run(withdrawGoalSchema, input, async (ctx, data) => {
    const { error } = await ctx.supabase.rpc("withdraw_goal", {
      p_organisation_id: ctx.organisationId,
      p_goal_id: data.goalId,
    });
    if (error) fromGoalDbError(error);
  });
}

export async function ownGoalProgressAction(input: unknown) {
  return run(progressSchema, input, async (ctx, data) => {
    const { error } = await ctx.supabase.rpc("record_goal_progress", {
      p_organisation_id: ctx.organisationId,
      p_goal_id: data.goalId,
      p_progress: data.progress,
      p_note: data.note ?? undefined,
    });
    if (error) fromGoalDbError(error);
  });
}
