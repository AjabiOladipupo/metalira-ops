import { serveDataExport } from "@/server/data-export/serve";

/**
 * Downloads one part of the company's files as a ZIP (slice 2.1), from a signed link made on Settings >
 * Data and export: `?part=2026-3&exp=…&sig=…`. The same people and checks as the full export.
 */
export const maxDuration = 300;

export async function GET(request: Request) {
  const part = new URL(request.url).searchParams.get("part") ?? "";
  return serveDataExport(request, { kind: "files", part });
}
