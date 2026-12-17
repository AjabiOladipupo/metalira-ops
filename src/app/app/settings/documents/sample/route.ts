import { isCrossSiteRequest } from "@/lib/cross-site";
import { MutationError, mutate } from "@/server/identity/mutate";
import { documentSamplePdfSpec } from "@/server/pdf/document-style-specs";
import { ReportLimitError } from "@/server/reports/limit";

/**
 * A sample invoice or payslip PDF in a chosen style and colours (slice PDF.1), for Settings >
 * Documents and PDFs: `?doc=invoice&style=bold&main=%230F4C5C&accent=%23C2410C&soft=%23EEF6F4`.
 * `mutate()` checks the signed-in person (owner, super admin, admin, Finance or HR of the active
 * company, Settings shown) and counts it against their download limit (5 a minute, 30 an hour).
 * Only the company's name and logo are real; the file is streamed, never stored or logged.
 */

function plain(message: string, status: number): Response {
  return new Response(message, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "private, no-store" },
  });
}

export async function GET(request: Request) {
  if (isCrossSiteRequest(request)) {
    return plain("Open the sample from Settings > Documents and PDFs in Metalira.", 403);
  }
  const params = new URL(request.url).searchParams;
  let file;
  try {
    file = await mutate(documentSamplePdfSpec, {
      doc: params.get("doc") ?? "",
      style: params.get("style") ?? "",
      main: params.get("main") ?? "",
      accent: params.get("accent") ?? "",
      soft: params.get("soft") ?? "",
    });
  } catch (error) {
    if (error instanceof ReportLimitError) return plain(error.message, 429);
    if (error instanceof MutationError) {
      if (error.code === "unauthenticated") return plain("Sign in to see a sample PDF.", 401);
      if (error.code === "forbidden") return plain("Your role can't see sample PDFs.", 403);
      if (error.code === "invalid") return plain("Pick a style and colours that read.", 400);
    }
    console.error(
      "settings.document_sample_failed:",
      error instanceof MutationError && error.cause instanceof Error
        ? error.cause.name
        : "unknown error",
    );
    return plain("The sample couldn't be made. Try again in a minute.", 500);
  }
  return new Response(file.bytes as BodyInit, {
    status: 200,
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `inline; filename="${file.fileName}"`,
      "cache-control": "private, no-store, max-age=0",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    },
  });
}
