import "server-only";

import { z } from "zod";

import { isCrossSiteRequest } from "@/lib/cross-site";
import { errorSummary } from "@/lib/observability/scrub";
import { refusalText } from "@/lib/refusals";
import { createServerSupabase } from "@/lib/supabase/server";
import { MutationError } from "@/server/identity/mutate";
import { getSession } from "@/server/identity/session";

import { ensureLetterPdf, readLetterPdf } from "./letter-files";
import { ownRecord } from "./own-record";

/**
 * Sends a letter's PDF (slice 2.2a): `?copy=signed` for the signed copy, else the one they were shown.
 *
 * As the signed-in person, the database first says whether they may open it, counts it with the other files
 * opened (60 an hour) and writes the line in the change log for a manager. Then the server makes the PDF if
 * nobody has yet, checks the stored bytes against the recorded fingerprint, and sends them as a download
 * whose name says nothing. No link to the store leaves the server. Logs error names only.
 */
export async function serveLetter(request: Request, id: string, own: boolean): Promise<Response> {
  if (isCrossSiteRequest(request)) return plain("Open the letter from Metalira.", 403);
  const letterId = z.uuid().safeParse(id);
  if (!letterId.success) return plain("You can't open that letter.", 404);
  const which = new URL(request.url).searchParams.get("copy") === "signed" ? "signed" : "sent";
  try {
    let supabase;
    let organisationId: string;
    if (own) {
      ({ supabase, organisationId } = await ownRecord());
    } else {
      const session = await getSession();
      if (!session) return plain("Sign in to open the letter.", 401);
      if (!session.active) return plain("You can't open that letter.", 403);
      ({ organisationId } = session.active);
      supabase = await createServerSupabase();
    }
    const { error } = await supabase.rpc("open_letter_file", {
      p_organisation_id: organisationId,
      p_letter_id: letterId.data,
      p_which: which,
      p_own: own,
    });
    if (error?.code === "MLLT9") return plain(error.message, 429);
    if (error) return plain(refusalText(error.code) ?? "You can't open that letter.", 403);
    const recorded = await ensureLetterPdf(organisationId, letterId.data, which);
    const bytes = await readLetterPdf(organisationId, letterId.data, which, recorded);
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
    if (error instanceof MutationError) {
      return plain(
        error.code === "unauthenticated"
          ? "Sign in to open the letter."
          : "You can't open that letter.",
        error.code === "unauthenticated" ? 401 : 403,
      );
    }
    console.error("letters.file_failed:", errorSummary(error));
    return plain("The letter couldn't be read. Try again in a minute.", 502);
  }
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
