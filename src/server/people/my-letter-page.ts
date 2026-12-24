import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { MyLetter } from "@/lib/letters";
import type { Database } from "@/types/db";

import { ensureLetterPdf } from "./letter-files";
import { loadMyLetter } from "./letters-data";

/**
 * One's own letter, ready to answer (slice 2.2a). For one to sign, its PDF is made and its fingerprint
 * recorded before the text is on the screen, so the signature is always of a file that already existed.
 */
export async function loadMyLetterToAnswer(
  supabase: SupabaseClient<Database>,
  organisationId: string,
  letterId: string,
): Promise<MyLetter | null> {
  const letter = await loadMyLetter(supabase, organisationId, letterId);
  if (!letter || letter.kind !== "sign" || letter.status !== "sent" || letter.pdf_sha256) {
    return letter;
  }
  return { ...letter, pdf_sha256: await ensureLetterPdf(organisationId, letterId, "sent") };
}
