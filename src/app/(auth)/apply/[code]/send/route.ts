import { MAX_APPLICATION_BYTES, NOT_TAKING, type ApplicationResult } from "@/lib/applications";
import { isCrossSiteRequest } from "@/lib/cross-site";
import { submitApplication } from "@/server/people/application-public";

/**
 * Where the signed-out application page sends (slice 5.4b). A route, not a Server Function, so that a CV
 * of up to 4 MB fits without raising the limit for every other one.
 */
const answer = (result: ApplicationResult, status = 200) =>
  Response.json(result, { status, headers: { "cache-control": "no-store" } });

export async function POST(request: Request, context: RouteContext<"/apply/[code]/send">) {
  if (isCrossSiteRequest(request)) return answer({ ok: false, message: NOT_TAKING }, 403);
  // The length is checked before the body is read.
  const length = Number(request.headers.get("content-length") ?? Number.NaN);
  if (!Number.isFinite(length) || length > MAX_APPLICATION_BYTES) {
    return answer(
      { ok: false, field: "cv", message: "Attach your CV as a PDF of 4 MB or less." },
      413,
    );
  }
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return answer({ ok: false, message: NOT_TAKING }, 400);
  }
  const { code } = await context.params;
  return answer(await submitApplication(code, form, request.headers));
}
