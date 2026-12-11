import { serveDataExport } from "@/server/data-export/serve";

/**
 * Downloads one person's data request export as a ZIP (slice 9.2, NDPA), from a signed link made
 * on their employee page. HR, owner and super admin; never one's own record unless an owner. Their
 * personal numbers are in full: the file is for them. Built on request and streamed: never
 * stored, never emailed.
 */
export const maxDuration = 300;

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return serveDataExport(request, { kind: "worker", workerId: id.toLowerCase() });
}
