"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";
import type { z } from "zod";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import type { LetterPreview } from "@/lib/letters";
import { errorSummary } from "@/lib/observability/scrub";
import { MutationError, mutate, type MutationSpec } from "@/server/identity/mutate";

import { emailLetterNotices, emailNewLetters } from "./letter-notices";
import {
  archiveLetterTemplateSpec,
  paperLetterSpec,
  previewLetterSpec,
  remindLettersSpec,
  remindedMessage,
  saveLetterTemplateSpec,
  sendLetterSpec,
  sentMessage,
  stopPolicySpec,
  withdrawLetterSpec,
} from "./letters";

/**
 * Letters on the manager's screens (slice 2.2a): People > Letters, a letter's page, the person's page and
 * Settings > Letter templates. Every one goes through `mutate()`. Logs carry error names only.
 */
type Refused = { ok: false; message: string; fields?: Partial<Record<string, string>> };
export type LetterActionResult<T = unknown> = ({ ok: true } & T) | Refused;

async function run<S extends z.ZodType, R>(
  spec: MutationSpec<S, R>,
  input: unknown,
): Promise<{ ok: true; result: R } | Refused> {
  try {
    return { ok: true, result: await mutate(spec, input) };
  } catch (error) {
    if (error instanceof MutationError) {
      if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
      if (error.code !== "failed") {
        const first = Object.values(error.fieldErrors).find(Boolean);
        return { ok: false, message: first ?? error.message, fields: error.fieldErrors };
      }
    }
    console.error(
      "letters.failed:",
      errorSummary(error instanceof MutationError ? error.cause : error),
    );
    return { ok: false, message: "That was not saved. Try again in a minute." };
  }
}

function refresh() {
  revalidatePath("/app/people", "layout");
  revalidatePath("/app");
}

export async function saveLetterTemplateAction(
  input: unknown,
): Promise<LetterActionResult<{ id: string; version: number; numberInOpenLetter: boolean }>> {
  const r = await run(saveLetterTemplateSpec, input);
  if (!r.ok) return r;
  revalidatePath("/app/settings/letter-templates");
  refresh();
  return { ok: true, ...r.result };
}

export async function archiveLetterTemplateAction(input: unknown): Promise<LetterActionResult> {
  const r = await run(archiveLetterTemplateSpec, input);
  if (!r.ok) return r;
  revalidatePath("/app/settings/letter-templates");
  refresh();
  return { ok: true };
}

export async function previewLetterAction(
  input: unknown,
): Promise<LetterActionResult<{ preview: LetterPreview }>> {
  const r = await run(previewLetterSpec, input);
  return r.ok ? { ok: true, preview: r.result } : r;
}

export async function sendLetterAction(
  input: unknown,
): Promise<LetterActionResult<{ message: string }>> {
  const r = await run(sendLetterSpec, input);
  if (!r.ok) return r;
  const { organisationId, sent } = r.result;
  after(() => emailNewLetters(organisationId, sent));
  refresh();
  return { ok: true, message: sentMessage(r.result) };
}

export async function withdrawLetterAction(input: unknown): Promise<LetterActionResult> {
  const r = await run(withdrawLetterSpec, input);
  if (!r.ok) return r;
  refresh();
  return { ok: true };
}

export async function stopPolicyAction(
  input: unknown,
): Promise<LetterActionResult<{ withdrawn: number }>> {
  const r = await run(stopPolicySpec, input);
  if (!r.ok) return r;
  refresh();
  return { ok: true, withdrawn: r.result.withdrawn };
}

export async function letterOnPaperAction(input: unknown): Promise<LetterActionResult> {
  const r = await run(paperLetterSpec, input);
  if (!r.ok) return r;
  refresh();
  return { ok: true };
}

export async function remindLettersAction(
  input: unknown,
): Promise<LetterActionResult<{ message: string }>> {
  const r = await run(remindLettersSpec, input);
  if (!r.ok) return r;
  const { sent } = r.result;
  after(() => emailLetterNotices(sent, "reminder"));
  refresh();
  return { ok: true, message: remindedMessage(r.result) };
}
