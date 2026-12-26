import { MutationError, mutate } from "@/server/identity/mutate";
import { billTaxListSpec } from "@/server/revenue/bill-payments";

import { download, refused } from "../../../../payroll/contractors/respond";

/** A month's supplier CSV (slice 6.3b), checked and logged by `mutate()`. */
export async function GET(request: Request) {
  if (request.headers.get("sec-fetch-site") === "cross-site") {
    return refused(new MutationError("forbidden", "Download from the page."));
  }
  try {
    const month = new URL(request.url).searchParams.get("month") ?? "";
    const file = await mutate(billTaxListSpec, { month });
    return download(file.csv, "text/csv; charset=utf-8", file.fileName);
  } catch (error) {
    return refused(error);
  }
}
