import { MutationError, mutate } from "@/server/identity/mutate";
import { healthRegisterFileSpec } from "@/server/people/health-plans";

/**
 * The health plan register as CSV (slice 3.8): `mutate()` checks the signed-in owner, super admin or
 * HR, the file is built on the server, sent in this response only (`no-store`) and logged with its
 * row count. Nothing here is logged.
 */
function plain(message: string, status: number): Response {
  return new Response(message, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "private, no-store" },
  });
}

export async function GET(request: Request) {
  // Only a click on our own page starts a download that holds member numbers.
  if (request.headers.get("sec-fetch-site") === "cross-site") {
    return plain("Download from the register.", 403);
  }
  let file;
  try {
    file = await mutate(healthRegisterFileSpec, {});
  } catch (error) {
    if (error instanceof MutationError) {
      if (error.code === "unauthenticated") return plain("Sign in to download.", 401);
      if (error.code === "forbidden") return plain(error.message, 403);
      if (error.code === "invalid") return plain(error.message, 400);
    }
    console.error(
      "health_plans.export_failed:",
      error instanceof MutationError && error.cause instanceof Error
        ? error.cause.name
        : "unknown error",
    );
    return plain("The file couldn't be made. Try again in a minute.", 500);
  }
  return new Response(file.csv, {
    status: 200,
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${file.fileName}"`,
      "cache-control": "private, no-store, max-age=0",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    },
  });
}
