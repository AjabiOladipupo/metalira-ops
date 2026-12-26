import "server-only";

import { isCrossSiteRequest } from "@/lib/cross-site";
import { CV_BUCKET } from "@/lib/hiring";
import { createServerSupabase } from "@/lib/supabase/server";
import { getSession } from "@/server/identity/session";
import { createAdminSupabase } from "@/server/supabase/admin";

/**
 * An applicant's CV (slice 5.4a). The database checks the caller (owner, super admin or HR, Hiring on,
 * People shown, never their own) and logs the opening; the bytes go out as a download, so no link to the
 * store leaves the server.
 */
const PRIVATE = {
  "cache-control": "private, no-store, max-age=0",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "content-security-policy": "default-src 'none'; sandbox",
} as const;

const plain = (message: string, status: number) =>
  new Response(message, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", ...PRIVATE },
  });

export async function applicantCvResponse(request: Request, id: string): Promise<Response> {
  if (isCrossSiteRequest(request)) return plain("Open the CV from Metalira.", 403);
  const session = await getSession();
  if (!session?.active) return plain("Sign in to open the CV.", 401);
  const supabase = await createServerSupabase();
  const { data, error } = await supabase.rpc("job_applicant_cv", {
    p_organisation_id: session.active.organisationId,
    p_applicant_id: id,
  });
  const file = data?.[0];
  if (error || !file) return plain("You can't open that CV.", 403);
  const stored = await createAdminSupabase().storage.from(CV_BUCKET).download(file.storage_path);
  if (stored.error || !stored.data) {
    console.error("hiring.cv_read_failed:", stored.error?.name ?? "empty");
    return plain("The file couldn't be read. Try again in a minute.", 502);
  }
  return new Response(stored.data.stream(), {
    status: 200,
    headers: {
      "content-type": "application/pdf",
      "content-length": String(stored.data.size),
      // A name that says nothing of the person.
      "content-disposition": 'attachment; filename="cv.pdf"',
      ...PRIVATE,
    },
  });
}
