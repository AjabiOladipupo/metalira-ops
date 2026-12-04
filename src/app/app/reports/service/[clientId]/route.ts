import { serveReport } from "@/server/reports/download";
import { serviceReportSpec } from "@/server/reports/specs";

/**
 * Downloads one client's monthly service report as a PDF (slice L2.12, Lira decision 31), from
 * a signed link made on Reports or by Lira: `?month=2026-11&exp=…&sig=…`. Owner and ops_manager
 * (and super admin) only; the link must be the signed-in person's own, in their active company,
 * for this client and month. `serviceReportSpec` reads under their RLS and audits
 * `report.downloaded`. Built on request and streamed: never stored, never emailed.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ clientId: string }> },
) {
  const { clientId } = await params;
  const id = clientId.toLowerCase();
  const month = new URL(request.url).searchParams.get("month") ?? "";
  return serveReport(request, { kind: "service", clientId: id, month }, serviceReportSpec, {
    clientId: id,
    month,
  });
}
