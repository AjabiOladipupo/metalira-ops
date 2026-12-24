import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import {
  LETTERS_PAGE_SIZE,
  letterFactsSchema,
  lettersByTemplateSchema,
  letterSendsSchema,
  lettersListSchema,
  myLetterSchema,
  myLettersSchema,
  type LetterFacts,
  type LetterKind,
  type LetterList,
  type LetterProgress,
  type LetterSend,
  type LettersList,
  type MyLetter,
  type MyLetterRow,
} from "@/lib/letters";
import type { Database } from "@/types/db";

/**
 * Reads for letters (slice 2.2a), always with the person's own client: the database leaves out what a
 * viewer may not know of. No read here gives a manager a letter's text.
 */
type Client = SupabaseClient<Database>;

export interface LettersFilter {
  templateId?: string | null;
  workerId?: string | null;
  policySendId?: string | null;
  page?: number;
  limit?: number;
}

export async function loadLetters(
  supabase: Client,
  organisationId: string,
  list: LetterList,
  filter: LettersFilter = {},
): Promise<LettersList> {
  const limit = filter.limit ?? LETTERS_PAGE_SIZE;
  const { data, error } = await supabase.rpc("letters_list", {
    p_organisation_id: organisationId,
    p_list: list,
    p_template_id: filter.templateId ?? undefined,
    p_worker_id: filter.workerId ?? undefined,
    p_policy_send_id: filter.policySendId ?? undefined,
    p_limit: limit,
    p_offset: ((filter.page ?? 1) - 1) * limit,
  });
  if (error) throw new Error(`Could not read the letters (${error.code})`);
  return lettersListSchema.parse(data);
}

export async function loadLetterProgress(
  supabase: Client,
  organisationId: string,
): Promise<LetterProgress[]> {
  const { data, error } = await supabase.rpc("letters_by_template", {
    p_organisation_id: organisationId,
  });
  if (error) throw new Error(`Could not read the letters (${error.code})`);
  return lettersByTemplateSchema.parse(data);
}

/** One letter's facts, or null when there is none for this viewer. */
export async function loadLetterFacts(
  supabase: Client,
  organisationId: string,
  letterId: string,
): Promise<LetterFacts | null> {
  const { data, error } = await supabase.rpc("letter_facts", {
    p_organisation_id: organisationId,
    p_letter_id: letterId,
  });
  if (error?.code === "MLLT2") return null;
  if (error) throw new Error(`Could not read the letter (${error.code})`);
  return letterFactsSchema.parse(data);
}

export interface LetterCounts {
  late: number;
  declined: number;
  paused: number;
}

/** For Home: letters past their date, ones people don't agree to with nothing sent since, and paused sends. */
export async function loadLetterCounts(
  supabase: Client,
  organisationId: string,
): Promise<LetterCounts> {
  const { data, error } = await supabase.rpc("letter_counts", {
    p_organisation_id: organisationId,
  });
  if (error) throw new Error(`Could not count letters (${error.code})`);
  const c = data as { late?: unknown; declined_open?: unknown; paused?: unknown } | null;
  if (
    typeof c?.late !== "number" ||
    typeof c.declined_open !== "number" ||
    typeof c.paused !== "number"
  ) {
    throw new Error("Could not count letters (shape)");
  }
  return { late: c.late, declined: c.declined_open, paused: c.paused };
}

export interface LetterTemplateView {
  id: string;
  name: string;
  kind: LetterKind;
  isPrivate: boolean;
  isContract: boolean;
  archived: boolean;
  version: number;
  changedAt: string;
  body: string;
}

/** The company's letters with their latest wording, by name, archived ones last. */
export async function loadLetterTemplates(
  supabase: Client,
  organisationId: string,
): Promise<LetterTemplateView[]> {
  const { data, error } = await supabase
    .from("letter_templates")
    .select(
      "id, name, kind, private, is_contract, status, letter_template_versions ( version, body, created_at )",
    )
    .eq("organisation_id", organisationId)
    .order("status")
    .order("name")
    .order("version", { referencedTable: "letter_template_versions", ascending: false })
    .limit(1, { referencedTable: "letter_template_versions" })
    .limit(300);
  if (error) throw new Error(`Could not read the letters' wording (${error.code})`);
  return (data ?? []).flatMap((t) => {
    const latest = t.letter_template_versions[0];
    // A version this viewer may not read (it has pay in it): nothing to show or send.
    if (!latest) return [];
    return [
      {
        id: t.id,
        name: t.name,
        kind: t.kind === "sign" ? ("sign" as const) : ("confirm" as const),
        isPrivate: t.private,
        isContract: t.is_contract,
        archived: t.status === "archived",
        version: latest.version,
        changedAt: latest.created_at,
        body: latest.body,
      },
    ];
  });
}

/** What was sent to a group: those still going to people who join first, then the newest. */
export async function loadLetterSends(
  supabase: Client,
  organisationId: string,
): Promise<LetterSend[]> {
  const { data, error } = await supabase.rpc("letter_sends", { p_organisation_id: organisationId });
  if (error) throw new Error(`Could not read the sends (${error.code})`);
  return letterSendsSchema.parse(data);
}

// ---------------------------------------------------------------------------
// One's own
// ---------------------------------------------------------------------------

/** The signed-in person's letters, those to answer first. Null while Letters is off. */
export async function loadMyLetters(
  supabase: Client,
  organisationId: string,
): Promise<MyLetterRow[] | null> {
  const { data, error } = await supabase.rpc("my_letters", { p_organisation_id: organisationId });
  if (error?.code === "MLAR1") return null;
  if (error) throw new Error(`Could not read your letters (${error.code})`);
  return myLettersSchema.parse(data);
}

/** One of them with its text, or null when it isn't there for them. */
export async function loadMyLetter(
  supabase: Client,
  organisationId: string,
  letterId: string,
): Promise<MyLetter | null> {
  const { data, error } = await supabase.rpc("my_letter", {
    p_organisation_id: organisationId,
    p_letter_id: letterId,
  });
  if (error && ["MLLT2", "MLAR1", "22P02"].includes(error.code)) return null;
  if (error) throw new Error(`Could not read your letter (${error.code})`);
  return myLetterSchema.parse(data);
}
