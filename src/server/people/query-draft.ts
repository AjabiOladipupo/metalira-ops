import "server-only";

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";

import { hasAnyPack, type Access } from "@/lib/access";
import { QUERY_LIMITS, queryTextProblem } from "@/lib/queries";
import {
  checkQueryDraft,
  fillQueryDraft,
  type DraftFacts,
  type DraftKind,
} from "@/lib/query-draft";
import { MutationError } from "@/server/identity/mutate";
import type { Database } from "@/types/db";

import { QUERY_DRAFTERS } from "./queries";
import { checkQueryDraftLink, type QueryDraft } from "./query-draft-link";

/**
 * The server side of Lira's query drafts (slice L2.15, decision 45): the attendance facts, read
 * as the person (public.lira_query_draft_facts, owner and HR only), and the prefilled New query
 * form the draft link opens. The placeholders are filled here, never by the model.
 */

type Client = SupabaseClient<Database>;

export interface LoadedFacts {
  firstName: string;
  dates: string[];
  sites: string[];
}

function fromFactsError(error: PostgrestError): never {
  switch (error.code) {
    case "42501":
      throw new MutationError(
        "forbidden",
        "Only an owner or HR can ask Lira to draft a query. Line managers ask HR.",
      );
    case "MLAR1":
      throw new MutationError("forbidden", "People or Timesheets is hidden for your role.");
    case "P0002":
      throw new MutationError("invalid", "That employee wasn't found.");
    case "MLQY3":
      throw new MutationError("invalid", "This employee has left the company.");
    case "MLQY4":
      throw new MutationError("forbidden", "You can't raise a query about yourself.");
    case "22023":
      throw new MutationError("invalid", error.message);
  }
  throw new MutationError("failed", "Could not read the attendance record.", {}, { cause: error });
}

/** The employee's late or no-show days in the range, as the person may read them. */
export async function loadDraftFacts(
  supabase: Client,
  organisationId: string,
  input: { workerId: string; kind: DraftKind; from: string; to: string },
): Promise<LoadedFacts> {
  const { data, error } = await supabase.rpc("lira_query_draft_facts", {
    p_organisation_id: organisationId,
    p_worker_id: input.workerId,
    p_kind: input.kind,
    p_from: input.from,
    p_to: input.to,
  });
  if (error) fromFactsError(error);
  const r = (typeof data === "object" && data !== null ? data : {}) as Record<string, unknown>;
  const days = Array.isArray(r.days) ? (r.days as Record<string, unknown>[]) : [];
  return {
    firstName: typeof r.first_name === "string" ? r.first_name : "",
    dates: days.map((d) => String(d.work_date ?? "")).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)),
    sites: days
      .map((d) => (typeof d.site_name === "string" ? d.site_name : ""))
      .filter((s) => s !== ""),
  };
}

/** The draft filled in, or null when the filled text breaks the query text rule or its length. */
export function filledDraft(
  draft: Pick<QueryDraft, "subject" | "body" | "replyBy">,
  facts: LoadedFacts,
): { subject: string; body: string } | null {
  const all: DraftFacts = { ...facts, replyBy: draft.replyBy };
  const subject = fillQueryDraft(draft.subject, all).trim();
  const body = fillQueryDraft(draft.body, all).trim();
  if (queryTextProblem(subject, QUERY_LIMITS.subject, false)) return null;
  if (queryTextProblem(body, QUERY_LIMITS.body, true)) return null;
  return { subject, body };
}

export interface QueryPrefill {
  kind: DraftKind;
  subject: string;
  body: string;
  replyBy: string;
}

export type PrefillResult =
  | { status: "ok"; prefill: QueryPrefill }
  | { status: "expired" | "invalid" | "refused" | "empty" };

/**
 * The person page's prefill from a draft link: the link checked against the session, the role
 * checked again (owner and HR), the draft's wording checked again, and the placeholders filled
 * from the attendance record read as the person. Nothing is saved.
 */
export async function prefillFromDraftLink(
  ctx: { supabase: Client; organisationId: string; userId: string; access: Access },
  workerId: string,
  params: { draft: string | null; exp: string | null; sig: string | null },
  today: string,
): Promise<PrefillResult> {
  if (!hasAnyPack(ctx.access, QUERY_DRAFTERS)) return { status: "refused" };
  const link = checkQueryDraftLink(
    workerId,
    { organisationId: ctx.organisationId, userId: ctx.userId },
    params,
  );
  if (link.status !== "ok") return { status: link.status };
  const draft = link.draft;
  if (draft.replyBy < today) return { status: "expired" };
  let facts: LoadedFacts;
  try {
    facts = await loadDraftFacts(ctx.supabase, ctx.organisationId, {
      workerId,
      kind: draft.kind,
      from: draft.from,
      to: draft.to,
    });
  } catch {
    return { status: "refused" };
  }
  if (facts.dates.length === 0) return { status: "empty" };
  if (checkQueryDraft(draft, [facts.firstName]).length > 0) return { status: "invalid" };
  const filled = filledDraft(draft, facts);
  if (!filled) return { status: "invalid" };
  return { status: "ok", prefill: { kind: draft.kind, ...filled, replyBy: draft.replyBy } };
}
