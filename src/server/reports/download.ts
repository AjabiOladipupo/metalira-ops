import "server-only";

import type { z } from "zod";

import { isCrossSiteRequest } from "@/lib/cross-site";
import { MutationError, mutate, type MutationSpec } from "@/server/identity/mutate";
import { getSession } from "@/server/identity/session";

import { ReportLimitError } from "./limit";
import { checkReportLink, type ReportFile } from "./links";
import type { ReportDownload } from "./specs";

/**
 * Serves one of slice L2.12's downloads from its route handler:
 *
 * 1. A request from another site is refused before any work (as the cancelled receipt's GET).
 * 2. The person must be signed in, and the link must be one made for them in their active
 *    company, for this file, still in time (./links.ts).
 * 3. `mutate()` checks their packs and areas again, reads under their RLS, builds the file and
 *    writes `report.downloaded`.
 * 4. The file is streamed in this response only: `no-store`, an attachment, never stored. The
 *    error path logs only the error's name, never the request, the link or the data.
 */

export function plain(message: string, status: number): Response {
  return new Response(message, {
    status,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "private, no-store",
      "referrer-policy": "no-referrer",
    },
  });
}

export async function serveReport<S extends z.ZodType, R extends ReportDownload>(
  request: Request,
  file: ReportFile,
  spec: MutationSpec<S, R>,
  input: z.input<S>,
): Promise<Response> {
  if (isCrossSiteRequest(request)) {
    return plain("Make the download from Reports in Metalira.", 403);
  }
  const session = await getSession();
  if (!session) return plain("Sign in to download reports.", 401);
  if (!session.active) return plain("Your role can't download this report.", 403);
  const params = new URL(request.url).searchParams;
  const check = checkReportLink(
    file,
    { organisationId: session.active.organisationId, userId: session.user.id },
    { exp: params.get("exp"), sig: params.get("sig") },
  );
  if (check === "expired") {
    return plain("This download link has expired. Make a new one from Reports.", 410);
  }
  if (check !== "ok") {
    return plain("This download link isn't valid for you. Make a new one from Reports.", 403);
  }

  return sendReport(spec, input);
}

/** Runs a download's spec and streams what it made: `no-store`, an attachment, never stored. */
export async function sendReport<S extends z.ZodType, R extends ReportDownload>(
  spec: MutationSpec<S, R>,
  input: z.input<S>,
): Promise<Response> {
  let result: ReportDownload;
  try {
    result = await mutate(spec, input);
  } catch (error) {
    if (error instanceof ReportLimitError) return plain(error.message, 429);
    if (error instanceof MutationError) {
      if (error.code === "unauthenticated") return plain("Sign in to download reports.", 401);
      if (error.code === "forbidden") return plain(error.message, 403);
      if (error.code === "invalid") return plain(error.message, 404);
    }
    console.error(
      "report.download_failed:",
      error instanceof MutationError && error.cause instanceof Error
        ? error.cause.name
        : "unknown error",
    );
    return plain("The file couldn't be made. Try again in a minute.", 500);
  }
  return new Response(result.bytes as BodyInit, {
    status: 200,
    headers: {
      "content-type": result.contentType,
      "content-disposition": `attachment; filename="${result.fileName}"`,
      "cache-control": "private, no-store, max-age=0",
      pragma: "no-cache",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    },
  });
}
