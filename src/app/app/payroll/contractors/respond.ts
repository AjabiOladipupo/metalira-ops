import { errorSummary } from "@/lib/observability/scrub";
import { MutationError } from "@/server/identity/mutate";

/** Download responses for the contractor routes: never cached, nothing logged but error names. */
export function download(body: BodyInit, type: string, fileName: string): Response {
  return new Response(body, {
    headers: {
      "content-type": type,
      "content-disposition": `attachment; filename="${fileName}"`,
      "cache-control": "private, no-store, max-age=0",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    },
  });
}

export function refused(error: unknown): Response {
  let status = 500;
  let message = "The file couldn't be made. Try again in a minute.";
  if (error instanceof MutationError && error.code !== "failed") {
    status = error.code === "unauthenticated" ? 401 : error.code === "forbidden" ? 403 : 400;
    message = error.message;
  } else {
    console.error(
      "contractors.download_failed:",
      errorSummary(error instanceof MutationError ? error.cause : error),
    );
  }
  return new Response(message, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "private, no-store" },
  });
}
