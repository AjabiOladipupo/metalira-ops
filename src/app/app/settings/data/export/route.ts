import { serveDataExport } from "@/server/data-export/serve";

/**
 * Downloads the company's full data export as a ZIP (slice 9.2), from a signed link made on
 * Settings > Data and export: `?files=1&exp=…&sig=…`. Owner and super admin only; the link must be
 * the signed-in person's own, in their active company. Built on request and streamed while it is
 * written: never stored, never emailed.
 */
export const maxDuration = 300;

export async function GET(request: Request) {
  const files = new URL(request.url).searchParams.get("files");
  return serveDataExport(request, { kind: "company", withFiles: files !== "0" });
}
