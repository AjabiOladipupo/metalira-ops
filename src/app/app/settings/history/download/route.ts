import { parseHistoryFilters } from "@/lib/change-history/filters";
import { lagosToday } from "@/lib/dates";
import { downloadChangeHistorySpec } from "@/server/change-history/download";
import { MutationError, mutate } from "@/server/identity/mutate";

/**
 * Slice 2.6b: Settings > Change history > Download. A form POST from this app only; `mutate()` checks the
 * person's role and that it shows Settings, the database counts and logs the download, and the file goes
 * out in this answer alone: never stored, never logged.
 */

function plain(message: string, status: number): Response {
  return new Response(message, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "private, no-store" },
  });
}

export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  let same = false;
  try {
    same = origin !== null && new URL(origin).host === new URL(request.url).host;
  } catch {
    same = false;
  }
  if (!same) return plain("Download from Settings > Change history.", 403);
  const filters = parseHistoryFilters(
    Object.fromEntries(new URL(request.url).searchParams),
    lagosToday(),
  );
  try {
    const file = await mutate(downloadChangeHistorySpec, { filters: { ...filters, before: null } });
    return new Response(file.csv, {
      status: 200,
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="${file.fileName}"`,
        "cache-control": "private, no-store, max-age=0",
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
        "x-export-count": String(file.count),
      },
    });
  } catch (error) {
    if (error instanceof MutationError && error.code !== "failed") {
      return plain(
        error.message,
        error.code === "unauthenticated" ? 401 : error.code === "forbidden" ? 403 : 400,
      );
    }
    console.error(
      "change_history.download_failed:",
      error instanceof Error ? error.name : "unknown",
    );
    return plain("The file couldn't be made. Try again in a minute.", 500);
  }
}
