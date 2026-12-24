import { errorSummary } from "@/lib/observability/scrub";
import { isCrossSiteRequest } from "@/lib/cross-site";
import { ensureOfferPdf } from "@/server/people/offer-files";
import { openOffer } from "@/server/people/offer-links";
import { readLetterPdf } from "@/server/people/letter-files";

/**
 * The PDF of a job offer for whoever has the link and types the address it went to (slice 2.2b). By POST
 * only, with the address in the body, so an address in a history or a log opens nothing. Checked and counted
 * as opening the letter is. The file's name says nothing.
 */
const PRIVATE = {
  "cache-control": "private, no-store, max-age=0",
  pragma: "no-cache",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-robots-tag": "noindex, nofollow, noarchive",
  "content-security-policy": "default-src 'none'; sandbox",
} as const;

const plain = (message: string, status: number) =>
  new Response(message, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", ...PRIVATE },
  });
const NOT_OPENED = "That didn't open a letter. Go back, and open it again.";

export async function POST(request: Request, { params }: RouteContext<"/letter/[token]/file">) {
  if (isCrossSiteRequest(request)) return plain(NOT_OPENED, 403);
  const size = Number(request.headers.get("content-length") ?? "0");
  if (size > 4_000) return plain(NOT_OPENED, 413);
  const form = await request.formData().catch(() => null);
  const email = form?.get("email");
  const { token } = await params;
  const found = await openOffer({
    token,
    email: typeof email === "string" ? email : "",
    headers: request.headers,
  });
  if (found === "failed") return plain("That didn't work. Try again in a minute.", 502);
  if (!found?.organisationId || !found.offerId) return plain(NOT_OPENED, 403);
  const which =
    form?.get("copy") === "signed" && found.offer.state === "accepted" ? "signed" : "sent";
  try {
    const recorded = await ensureOfferPdf(found.organisationId, found.offerId, which);
    const bytes = await readLetterPdf(found.organisationId, found.offerId, which, recorded);
    return new Response(new Blob([bytes as Uint8Array<ArrayBuffer>]), {
      status: 200,
      headers: {
        "content-type": "application/pdf",
        "content-length": String(bytes.length),
        "content-disposition": 'attachment; filename="letter.pdf"',
        ...PRIVATE,
      },
    });
  } catch (error) {
    console.error("offers.file_failed:", errorSummary(error));
    return plain("The letter couldn't be read. Try again in a minute.", 502);
  }
}
