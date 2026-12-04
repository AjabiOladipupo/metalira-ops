import { serveReport } from "@/server/reports/download";
import { accountantPackSpec } from "@/server/reports/specs";

/**
 * Downloads the accountant pack for one calendar year as a ZIP of CSVs (slice L2.12, Lira
 * decision 41), from a signed link made on Reports or by Lira: `?year=2026&exp=…&sig=…`. Owner
 * and Finance (and super admin) only; the link must be the signed-in person's own, in their
 * active company, for this year. `accountantPackSpec` reads under their RLS and audits
 * `report.downloaded`. Built on request and streamed: never stored, never emailed.
 */
export async function GET(request: Request) {
  const year = new URL(request.url).searchParams.get("year") ?? "";
  return serveReport(request, { kind: "accountant", year }, accountantPackSpec, { year });
}
