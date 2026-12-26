"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { z } from "zod";

import { SIGN_IN_PATH, WORKER_SIGN_IN_PATH } from "@/lib/auth/routes";
import { errorSummary } from "@/lib/observability/scrub";
import { refusalText } from "@/lib/refusals";
import { submitSurveySchema } from "@/lib/surveys";
import { createServerSupabase } from "@/lib/supabase/server";
import { MutationError, mutate, type MutationSpec } from "@/server/identity/mutate";
import { getSession } from "@/server/identity/session";
import { lookupWorkerSession } from "@/server/identity/worker-session";

import { closeSpec, deleteSpec, openSpec, saveSpec } from "./specs";

/**
 * Surveys (slice 5.5). Running them goes through `mutate()`. Answering does not: it writes no audit
 * entry, and its answers are never logged (only an error's name and code).
 */
type Result<T = unknown> = ({ ok: true } & T) | { ok: false; message: string };

async function run<S extends z.ZodType, R>(
  spec: MutationSpec<S, R>,
  input: unknown,
): Promise<Result<{ result: R }>> {
  try {
    const result = await mutate(spec, input);
    revalidatePath("/app/surveys");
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
      "surveys.run_failed:",
      errorSummary(error instanceof MutationError ? error.cause : error),
    );
    return { ok: false, message: "That was not saved. Try again in a minute." };
  }
}

export async function saveSurveyAction(input: unknown) {
  return run(saveSpec, input);
}
export async function openSurveyAction(input: unknown) {
  return run(openSpec, input);
}
export async function closeSurveyAction(input: unknown) {
  return run(closeSpec, input);
}
export async function deleteSurveyAction(input: unknown) {
  return run(deleteSpec, input);
}

/** One's own answers, from the worker app or the manager app. The company comes from the session. */
export async function submitSurveyAction(input: unknown): Promise<Result> {
  const session = await getSession();
  let organisationId = session?.active?.organisationId;
  if (!organisationId) {
    const worker = await lookupWorkerSession();
    if (worker.type === "signed_out") redirect(WORKER_SIGN_IN_PATH);
    if (worker.type === "worker") organisationId = worker.session.organisationId;
  }
  if (!session && !organisationId) redirect(SIGN_IN_PATH);
  if (!organisationId) return { ok: false, message: "That was not sent. Reload the page." };
  const parsed = submitSurveySchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check your answers." };
  const supabase = await createServerSupabase();
  const { error } = await supabase.rpc("submit_survey", {
    p_organisation_id: organisationId,
    p_survey_id: parsed.data.id,
    p_answers: parsed.data.answers,
  });
  if (error) {
    const plain = refusalText(error.code);
    // The code only: never the message, the details or anything that was typed.
    if (!plain) console.error("surveys.answer_failed:", error.code);
    return { ok: false, message: plain ?? "That was not sent. Try again in a minute." };
  }
  revalidatePath("/app/surveys");
  revalidatePath("/m/me/surveys");
  return { ok: true };
}
