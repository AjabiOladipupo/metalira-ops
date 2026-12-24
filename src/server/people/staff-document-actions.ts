"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";
import type { z } from "zod";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { errorSummary } from "@/lib/observability/scrub";
import { MutationError, mutate, type MutationSpec } from "@/server/identity/mutate";

import { emailDocumentNotices } from "./staff-document-notices";
import {
  addDocumentSpec,
  archiveDocumentTypeSpec,
  askedMessage,
  cancelDocumentRequestSpec,
  checkDocumentSpec,
  correctDocumentSpec,
  findDocumentPersonSpec,
  openDocumentSpec,
  requestDocumentsSpec,
  saveDocumentTypeSpec,
  startDocumentUploadSpec,
  type FoundPerson,
  type StartedDocumentUpload,
} from "./staff-documents";

/**
 * Staff documents on the manager's screens (slice 2.1): the person's page, People > Documents and
 * Settings > Document types. Every one goes through `mutate()`. Logs carry error names only.
 */
type Refused = { ok: false; message: string; fields?: Partial<Record<string, string>> };
export type DocumentActionResult<T = unknown> = ({ ok: true } & T) | Refused;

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
      "staff_documents.failed:",
      errorSummary(error instanceof MutationError ? error.cause : error),
    );
    return { ok: false, message: "That was not saved. Try again in a minute." };
  }
}

function refresh() {
  revalidatePath("/app/people", "layout");
  revalidatePath("/app");
}

export async function startStaffDocumentUploadAction(
  input: unknown,
): Promise<DocumentActionResult<StartedDocumentUpload>> {
  const r = await run(startDocumentUploadSpec, input);
  return r.ok ? { ok: true, ...r.result } : r;
}

export async function addStaffDocumentAction(input: unknown): Promise<DocumentActionResult> {
  const r = await run(addDocumentSpec, input);
  if (!r.ok) return r;
  refresh();
  return { ok: true };
}

export async function checkStaffDocumentAction(input: unknown): Promise<DocumentActionResult> {
  const r = await run(checkDocumentSpec, input);
  if (!r.ok) return r;
  const { rejected } = r.result;
  if (rejected) after(() => emailDocumentNotices([rejected], "rejected"));
  refresh();
  return { ok: true };
}

export async function correctStaffDocumentAction(
  input: unknown,
): Promise<DocumentActionResult<{ movedTo: string | null }>> {
  const r = await run(correctDocumentSpec, input);
  if (!r.ok) return r;
  refresh();
  return { ok: true, movedTo: r.result.movedTo };
}

export async function requestStaffDocumentsAction(
  input: unknown,
): Promise<DocumentActionResult<{ message: string }>> {
  const r = await run(requestDocumentsSpec, input);
  if (!r.ok) return r;
  const { sent } = r.result;
  after(() => emailDocumentNotices(sent, "request"));
  refresh();
  return { ok: true, message: askedMessage(r.result) };
}

export async function cancelStaffDocumentRequestAction(
  input: unknown,
): Promise<DocumentActionResult> {
  const r = await run(cancelDocumentRequestSpec, input);
  if (!r.ok) return r;
  refresh();
  return { ok: true };
}

export async function openStaffDocumentAction(
  input: unknown,
): Promise<DocumentActionResult<{ url: string }>> {
  const r = await run(openDocumentSpec, input);
  return r.ok ? { ok: true, url: r.result.url } : r;
}

export async function saveDocumentTypeAction(
  input: unknown,
): Promise<DocumentActionResult<{ saved: true } | { saved: false; opens: number }>> {
  const r = await run(saveDocumentTypeSpec, input);
  if (!r.ok) return r;
  if (!r.result.saved) return { ok: true, saved: false, opens: r.result.opens };
  revalidatePath("/app/settings/document-types");
  refresh();
  return { ok: true, saved: true };
}

export async function archiveDocumentTypeAction(input: unknown): Promise<DocumentActionResult> {
  const r = await run(archiveDocumentTypeSpec, input);
  if (!r.ok) return r;
  revalidatePath("/app/settings/document-types");
  refresh();
  return { ok: true };
}

export async function findDocumentPersonAction(
  input: unknown,
): Promise<DocumentActionResult<{ people: FoundPerson[] }>> {
  const r = await run(findDocumentPersonSpec, input);
  return r.ok ? { ok: true, people: r.result } : r;
}
