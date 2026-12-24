"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { z } from "zod";

import { WORKER_SIGN_IN_PATH } from "@/lib/auth/routes";
import { errorSummary } from "@/lib/observability/scrub";
import { MutationError } from "@/server/identity/mutate";

import { ownContext, type OwnContext } from "./own-requests";
import {
  addDocument,
  addDocumentSchema,
  openDocument,
  openDocumentSchema,
  startDocumentUpload,
  startDocumentUploadSchema,
  type StartedDocumentUpload,
} from "./staff-documents";

/**
 * One's own documents (slice 2.1): Me > My documents in the worker app, and for a manager linked to
 * their own record. The company and the person come from the session, never from the form; the database
 * takes only what was asked for, and it waits for somebody else's check.
 */
type Refused = { ok: false; message: string };
const FAILED = "That was not sent. Try again in a minute.";

async function own<S extends z.ZodType, R>(
  schema: S,
  input: unknown,
  run: (ctx: OwnContext, data: z.output<S>) => Promise<R>,
): Promise<{ ok: true; result: R } | Refused> {
  try {
    const ctx = await ownContext();
    const parsed = schema.safeParse({ ...(input as object), workerId: ctx.workerId });
    if (!parsed.success) {
      return { ok: false, message: parsed.error.issues[0]?.message ?? "Check the details." };
    }
    return { ok: true, result: await run(ctx, parsed.data) };
  } catch (error) {
    if (error instanceof MutationError) {
      if (error.code === "unauthenticated") redirect(WORKER_SIGN_IN_PATH);
      if (error.code !== "failed") return { ok: false, message: error.message || FAILED };
    }
    console.error(
      "staff_documents.own_failed:",
      errorSummary(error instanceof MutationError ? error.cause : error),
    );
    return { ok: false, message: FAILED };
  }
}

export async function startOwnDocumentUploadAction(
  input: unknown,
): Promise<({ ok: true } & StartedDocumentUpload) | Refused> {
  const r = await own(startDocumentUploadSchema, input, (ctx, data) =>
    startDocumentUpload(ctx, data, true),
  );
  return r.ok ? { ok: true, ...r.result } : r;
}

export async function addOwnDocumentAction(input: unknown): Promise<{ ok: true } | Refused> {
  const r = await own(addDocumentSchema, input, (ctx, data) => addDocument(ctx, data, true));
  if (!r.ok) return r;
  revalidatePath("/m/me/documents");
  revalidatePath("/app/my-documents");
  return { ok: true };
}

export async function openOwnDocumentAction(
  input: unknown,
): Promise<{ ok: true; url: string } | Refused> {
  const r = await own(openDocumentSchema, input, (ctx, data) =>
    openDocument(ctx, data.documentId, true),
  );
  return r.ok ? { ok: true, url: r.result.url } : r;
}
