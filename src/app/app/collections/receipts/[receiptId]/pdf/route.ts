import { isCrossSiteRequest } from "@/lib/cross-site";
import { MutationError, mutate } from "@/server/identity/mutate";
import { cancelledReceiptPdfSpec } from "@/server/business/collections/receipts";

/**
 * Downloads a cancelled receipt's copy marked "Cancelled" (slice 6.10). `mutate()` checks the
 * signed-in user (owner or Finance of the active company); the receipt is read under RLS and must
 * be cancelled; `open_receipt_document` audits the download as the user before the copy is
 * rendered. The copy is streamed in this response only: never stored, `no-store`, saved as an
 * attachment. Nothing here is logged.
 *
 * It is a GET that writes an audit row, so a request from another site is refused before any
 * work (6.10 follow-up, security review L3): `Sec-Fetch-Site` cross-site or same-site, or an
 * Origin or Referer that isn't this app. A same-origin click and a typed or bookmarked link work.
 */

function plain(message: string, status: number): Response {
  return new Response(message, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "private, no-store" },
  });
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ receiptId: string }> },
) {
  if (isCrossSiteRequest(request)) {
    return plain("Open the receipt from its payment in Metalira to download it.", 403);
  }
  const { receiptId } = await params;
  let file;
  try {
    file = await mutate(cancelledReceiptPdfSpec, { receiptId });
  } catch (error) {
    if (error instanceof MutationError) {
      if (error.code === "unauthenticated") return plain("Sign in to download receipts.", 401);
      if (error.code === "forbidden") return plain("Your role can't download receipt PDFs.", 403);
      if (error.code === "invalid") return plain("That receipt wasn't found.", 404);
    }
    console.error(
      "receipt.cancelled_pdf_failed:",
      error instanceof Error ? error.name : "unknown error",
    );
    return plain("The PDF couldn't be made. Try again in a minute.", 500);
  }
  if (!file.ok) {
    if (file.reason === "forbidden") return plain("Your role can't download receipt PDFs.", 403);
    if (file.reason === "not_ready")
      return plain("The PDF isn't ready yet. Try again in a minute.", 503);
    return plain("That receipt wasn't found, or it isn't cancelled.", 404);
  }
  return new Response(file.bytes as BodyInit, {
    status: 200,
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `attachment; filename="${file.fileName}"`,
      "cache-control": "private, no-store, max-age=0",
      pragma: "no-cache",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    },
  });
}
