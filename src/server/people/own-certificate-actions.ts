"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { WORKER_SIGN_IN_PATH } from "@/lib/auth/routes";
import { MutationError } from "@/server/identity/mutate";

import {
  addCertificate,
  addCertificateSchema,
  startUpload,
  startUploadSchema,
} from "./certificates";
import { certificateFileLink } from "./certificates-data";
import { ownContext } from "./own-requests";

/**
 * The worker's own certificates in the worker app (/m/me/certificates, slice L2.16): upload a
 * renewal and open their own file. Written with the worker's own session (channel worker_app);
 * the organisation and worker come from the session, never from the form, and the database
 * decides (add_worker_certificate lets a worker add only their own, 10 a day). Logs carry error
 * names only, never a number or a file.
 */

type Failure = { ok: false; message: string };
const FAILED = "That was not sent. Try again in a minute.";

function refusal(error: unknown): Failure {
  if (error instanceof MutationError) {
    if (error.code === "unauthenticated") redirect(WORKER_SIGN_IN_PATH);
    if (error.code === "forbidden" || error.code === "invalid") {
      const field = Object.values(error.fieldErrors).find(Boolean);
      return { ok: false, message: field ?? (error.message || FAILED) };
    }
  }
  const cause = error instanceof MutationError ? error.cause : error;
  console.error("certificates.own_failed:", cause instanceof Error ? cause.name : "unknown error");
  return { ok: false, message: FAILED };
}

function parse<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      const key = String(issue.path[0] ?? "");
      if (key && !fieldErrors[key]) fieldErrors[key] = issue.message;
    }
    throw new MutationError("invalid", "Check the details.", fieldErrors);
  }
  return parsed.data;
}

/** Step 1: where the phone uploads the file. */
export async function startOwnCertificateUploadAction(input: {
  fileName: string;
  size: number;
}): Promise<
  | { ok: true; fileId: string; path: string; token: string; fileExt: string; contentType: string }
  | Failure
> {
  try {
    const ctx = await ownContext();
    const data = parse(startUploadSchema, { ...input, workerId: ctx.workerId });
    return { ok: true, ...(await startUpload(ctx, data)) };
  } catch (error) {
    return refusal(error);
  }
}

/** Step 2: check the file and add the certificate, which replaces the one of the same type. */
export async function addOwnCertificateAction(
  input: Record<string, unknown>,
): Promise<{ ok: true } | Failure> {
  try {
    const ctx = await ownContext();
    const data = parse(addCertificateSchema, { ...input, workerId: ctx.workerId });
    await addCertificate(ctx, data);
  } catch (error) {
    return refusal(error);
  }
  revalidatePath("/m/me/certificates");
  return { ok: true };
}

/** "View file" on the worker's own certificate: a 60-second link to their own file (the worker app writes no audit events). */
export async function ownCertificateFileLinkAction(input: {
  certificateId: string;
}): Promise<{ ok: true; url: string } | Failure> {
  try {
    const ctx = await ownContext();
    const { certificateId } = parse(z.object({ certificateId: z.uuid() }), input);
    const { data, error } = await ctx.supabase
      .from("worker_certificates")
      .select("id")
      .eq("organisation_id", ctx.organisationId)
      .eq("worker_id", ctx.workerId)
      .eq("id", certificateId)
      .maybeSingle();
    if (error) throw new Error(`Could not read the certificate (${error.code})`);
    if (!data) throw new MutationError("invalid", "That certificate wasn't found.");
    const url = await certificateFileLink(ctx.supabase, ctx.organisationId, certificateId);
    if (!url) throw new MutationError("invalid", "There's no file for this certificate.");
    return { ok: true, url };
  } catch (error) {
    return refusal(error);
  }
}
