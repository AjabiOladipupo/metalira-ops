import "server-only";

import { isCrossSiteRequest } from "@/lib/cross-site";
import { STAFF_DOCUMENTS_BUCKET } from "@/lib/staff-documents";
import { createServerSupabase } from "@/lib/supabase/server";
import { createAdminSupabase } from "@/server/supabase/admin";

import { checkDocumentLink } from "./staff-document-links";

/**
 * Answers a staff document's 60-second link (slice 2.1) with the file itself, so no link to the store
 * ever leaves the server:
 *
 * 1. a request from another site is refused;
 * 2. the login must be the one the link was made for, and the link in time;
 * 3. the database checks, as that login, that they may still open this paper (`worker_document_file`),
 *    so a type made stricter or a paper withdrawn since closes it at once;
 * 4. the bytes go out as a download with the type the server checked at upload, `nosniff`, `no-store`
 *    and a name that says nothing of the person or the paper.
 *
 * Logs error names only: never the link, the path or the person.
 */
export async function serveStaffDocument(request: Request, own: boolean): Promise<Response> {
  if (isCrossSiteRequest(request)) return plain("Open the document from Metalira.", 403);
  const supabase = await createServerSupabase(own ? { channel: "worker_app" } : undefined);
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return plain("Sign in to open the document.", 401);
  const link = checkDocumentLink(new URL(request.url).searchParams, auth.user.id, own);
  if (!link.ok) {
    return link.expired
      ? plain("This link lasted 60 seconds. Go back and open the document again.", 410)
      : plain("You can't open that document.", 403);
  }
  const { data, error } = await supabase.rpc("worker_document_file", {
    p_organisation_id: link.organisationId,
    p_document_id: link.documentId,
    p_own: own,
  });
  const file = data?.[0];
  if (error || !file) return plain("You can't open that document.", 403);
  const stored = await createAdminSupabase()
    .storage.from(STAFF_DOCUMENTS_BUCKET)
    .download(file.storage_path);
  if (stored.error || !stored.data) {
    console.error("staff_documents.file_read_failed:", stored.error?.name ?? "empty");
    return plain("The file couldn't be read. Try again in a minute.", 502);
  }
  return new Response(stored.data.stream(), {
    status: 200,
    headers: {
      "content-type": file.mime_type,
      "content-length": String(stored.data.size),
      "content-disposition": `attachment; filename="document.${file.file_ext}"`,
      ...PRIVATE,
    },
  });
}

const PRIVATE = {
  "cache-control": "private, no-store, max-age=0",
  pragma: "no-cache",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "content-security-policy": "default-src 'none'; sandbox",
} as const;

function plain(message: string, status: number): Response {
  return new Response(message, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", ...PRIVATE },
  });
}
