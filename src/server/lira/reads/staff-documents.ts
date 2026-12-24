import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { readStaffParts } from "@/server/identity/staff-parts";
import { loadStaffDocuments } from "@/server/people/staff-documents-data";
import type { Database } from "@/types/db";

/**
 * Lira's one read of staff documents (slice 2.1): whose papers are missing or running out, as the person
 * asking reads them: names, the type and the date. Never a file, what is in one, or a reason. A
 * restricted type is counted and not named for anyone who can't open it (the database decides, `p_lira`).
 * There is no card: Lira never adds, checks, asks for, corrects or opens a document.
 */
export const MAX_LISTED_DOCUMENTS = 30;

export const documentsInput = z.object({
  which: z
    .enum(["missing", "expiring"])
    .optional()
    .describe('"missing" (default): must have it and has none. "expiring": near or past its date.'),
});

export interface DocumentsAnswer {
  which: "missing" | "expiring";
  total: number;
  people: { name: string; staffId: string | null; document: string; expiresOn: string | null }[];
  more: number;
  /** Restricted documents counted for somebody who may not open them. */
  restrictedNotNamed: number;
  note?: string;
}

export async function loadDocumentsForLira(
  supabase: SupabaseClient<Database>,
  organisationId: string,
  input: z.output<typeof documentsInput>,
): Promise<DocumentsAnswer> {
  const which = input.which ?? "missing";
  if (!(await readStaffParts(supabase, organisationId)).documents) {
    return {
      which,
      total: 0,
      people: [],
      more: 0,
      restrictedNotNamed: 0,
      note: "Documents is switched off for the company. An owner or an admin turns it on in Settings, App and features.",
    };
  }
  const list = await loadStaffDocuments(supabase, organisationId, which, {
    limit: MAX_LISTED_DOCUMENTS,
    lira: true,
  });
  return {
    which,
    total: list.total,
    people: list.rows.map((r) => ({
      name: r.name,
      staffId: r.staff_id,
      document: r.type,
      expiresOn: r.expires_on,
    })),
    more: Math.max(0, list.total - list.rows.length),
    restrictedNotNamed: list.not_named,
    ...(list.total + list.not_named === 0
      ? { note: which === "missing" ? "Nobody is missing one." : "Nothing is running out." }
      : {}),
  };
}
