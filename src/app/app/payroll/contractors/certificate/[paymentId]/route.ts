import { MutationError, mutate } from "@/server/identity/mutate";
import { certificateSpec } from "@/server/payroll/contractors";

import { download, refused } from "../../respond";

/** One paid payment's withholding tax certificate (slice 3.10), checked and logged by `mutate()`. */
export async function GET(
  request: Request,
  { params }: RouteContext<"/app/payroll/contractors/certificate/[paymentId]">,
) {
  if (request.headers.get("sec-fetch-site") === "cross-site") {
    return refused(new MutationError("forbidden", "Download from the page."));
  }
  try {
    const { paymentId } = await params;
    const { bytes } = await mutate(certificateSpec, { paymentId });
    return download(new Uint8Array(bytes), "application/pdf", `wht-${paymentId.slice(0, 8)}.pdf`);
  } catch (error) {
    return refused(error);
  }
}
