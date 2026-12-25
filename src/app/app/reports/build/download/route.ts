import { isCrossSiteRequest } from "@/lib/cross-site";
import { getSession } from "@/server/identity/session";
import { builtReportSpec } from "@/server/reports/builder";
import { plain, sendReport } from "@/server/reports/download";

/**
 * The CSV of a built report (slice 4.4a): the query is the builder page's own. A request from
 * another site is refused; `builtReportSpec` checks the role, the kind of report and the download
 * limit, reads under the person's row-level security and audits `report.downloaded`. Built on
 * request and streamed: never stored, never emailed.
 */
export async function GET(request: Request) {
  if (isCrossSiteRequest(request)) {
    return plain("Make the download from Reports in Metalira.", 403);
  }
  const session = await getSession();
  if (!session) return plain("Sign in to download reports.", 401);
  if (!session.active) return plain("Your role can't download this report.", 403);
  return sendReport(builtReportSpec, { query: new URL(request.url).searchParams.toString() });
}
