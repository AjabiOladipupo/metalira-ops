"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { z } from "zod";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { HIRING_PATH } from "@/lib/hiring";
import { errorSummary } from "@/lib/observability/scrub";
import { MutationError, mutate, type MutationSpec } from "@/server/identity/mutate";

import {
  addApplicantSpec,
  attachCvSpec,
  deleteApplicantSpec,
  holdSpec,
  noteSpec,
  openingStatusSpec,
  publicPageSpec,
  saveOpeningSpec,
  stageSpec,
  startCvSpec,
  updateApplicantSpec,
} from "./hiring";

/** Hiring on the manager's screens (slice 5.4a). Every one goes through `mutate()`. */
type Refused = { ok: false; message: string };
export type HiringResult<T = unknown> = ({ ok: true } & T) | Refused;

async function run<S extends z.ZodType, R>(
  spec: MutationSpec<S, R>,
  input: unknown,
  /** False after a delete: the page being left no longer has anything to draw. */
  revalidate = true,
): Promise<{ ok: true; result: R } | Refused> {
  try {
    const result = await mutate(spec, input);
    if (revalidate) revalidatePath(HIRING_PATH, "layout");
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
      "hiring.failed:",
      errorSummary(error instanceof MutationError ? error.cause : error),
    );
    return { ok: false, message: "That was not saved. Try again in a minute." };
  }
}

export async function saveOpeningAction(input: unknown) {
  return run(saveOpeningSpec, input);
}

export async function openingStatusAction(input: unknown) {
  return run(openingStatusSpec, input);
}

export async function publicPageAction(input: unknown) {
  return run(publicPageSpec, input);
}

export async function addApplicantAction(input: unknown) {
  return run(addApplicantSpec, input);
}

export async function updateApplicantAction(input: unknown) {
  return run(updateApplicantSpec, input);
}

export async function applicantStageAction(input: unknown) {
  return run(stageSpec, input);
}

export async function applicantHoldAction(input: unknown) {
  return run(holdSpec, input);
}

export async function applicantNoteAction(input: unknown) {
  return run(noteSpec, input);
}

export async function deleteApplicantAction(input: unknown) {
  return run(deleteApplicantSpec, input, false);
}

export async function startCvAction(input: unknown) {
  return run(startCvSpec, input);
}

export async function attachCvAction(input: unknown) {
  return run(attachCvSpec, input);
}
