import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import {
  DEFAULT_DOCUMENT_STYLE,
  documentStyleOrDefault,
  type DocumentStyle,
} from "@/lib/pdf-theme";
import type { Database } from "@/types/db";

/**
 * Slice PDF.1 (owner, 17 Dec 2026): which PDF style and colours a document prints in.
 *
 * `company_document_styles` holds insert-only versions; the latest is in force. Posted documents
 * are never edited (CLAUDE.md rule 5), so a document's PDF uses the version that was in force at
 * the document's own moment, never "now":
 *
 * - invoices (and deposit and final invoices): `invoices.posted_at`;
 * - credit notes: `credit_notes.created_at` (a credit note is posted when it is made);
 * - receipts and a cancelled receipt's copy: `receipts.issued_at`;
 * - payslips: the run's `released_at`;
 * - the client service report, made on request and never stored: now.
 *
 * Each stored PDF is made once and never made again (upload without overwrite), so it keeps the
 * look it was made with. A PDF made late (its first make failed, or a cancelled receipt's copy
 * rendered on download) still looks as it would have at that moment. With no version yet, or one
 * the checks would refuse, the defaults apply (Classic, #0A0A0A, #6D4CFF, #F4F4F5).
 *
 * `client` is the secret-key client for the renderers (server only) or a member's client for the
 * settings screen (RLS: members of the company).
 */

type Client = SupabaseClient<Database>;

export interface DocumentStyleVersion extends DocumentStyle {
  setAt: string | null;
}

function fromRow(
  row: {
    style: string;
    main_colour: string;
    accent_colour: string;
    soft_colour: string;
    set_at: string;
  } | null,
): DocumentStyleVersion {
  if (!row) return { ...DEFAULT_DOCUMENT_STYLE, setAt: null };
  return {
    ...documentStyleOrDefault({
      style: row.style,
      main: row.main_colour,
      accent: row.accent_colour,
      soft: row.soft_colour,
    }),
    setAt: row.set_at,
  };
}

/**
 * The version in force at `at` (an ISO timestamp), or the latest when `at` is null. A read error
 * throws: a document is never printed in a look it didn't have.
 */
export async function loadDocumentStyle(
  client: Client,
  organisationId: string,
  at: string | null = null,
): Promise<DocumentStyleVersion> {
  let query = client
    .from("company_document_styles")
    .select("style, main_colour, accent_colour, soft_colour, set_at")
    .eq("organisation_id", organisationId);
  if (at) query = query.lte("set_at", at);
  const { data, error } = await query
    .order("set_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Could not read the company's PDF style (${error.code})`);
  return fromRow(data);
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A document's moment for its style (security review L1): the first of `candidates` that is set,
 * most exact first (posted, issued or released time, then the issue date, then when the row was
 * made). A plain date counts as the end of that day in Lagos (UTC+1), so a style set on the issue
 * day applies. Never null: a legacy row with no posting time still gets the style in force at its
 * issue, not the latest one.
 */
export function documentMoment(...candidates: (string | null | undefined)[]): string {
  for (const c of candidates) {
    if (!c) continue;
    return DATE_ONLY.test(c) ? `${c}T23:59:59.999+01:00` : c;
  }
  throw new Error("A document has no moment to take its PDF style from");
}

/** Just the style and colours, for a renderer's options. */
export function styleOnly(v: DocumentStyleVersion): DocumentStyle {
  return { style: v.style, main: v.main, accent: v.accent, soft: v.soft };
}
