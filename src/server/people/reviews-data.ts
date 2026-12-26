import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type {
  Review,
  ReviewAnswers,
  ReviewForm,
  ReviewNote,
  ReviewQuestion,
  ReviewRound,
  ReviewStatus,
  ReviewWords,
} from "@/lib/reviews";
import { idParts, readAllById } from "@/server/supabase/read-all";
import type { Database } from "@/types/db";

/** Review rounds, read as the viewer: RLS decides every row and every part of a review. */
type Client = SupabaseClient<Database>;

const ROUND = "id, name, questions, scale_name, scale, self_due_on, due_on, created_at" as const;
const REVIEW =
  "id, round_id, worker_id, status, self_submitted_at, manager_saved_at, shared_at, signed_at, closed_without_signature" as const;

function fail(error: { code?: string } | null): void {
  if (error) throw new Error(`Could not read reviews (${error.code})`);
}

function round(r: {
  id: string;
  name: string;
  questions: unknown;
  scale_name: string | null;
  scale: string[];
  self_due_on: string;
  due_on: string;
}): ReviewRound {
  return {
    id: r.id,
    name: r.name,
    questions: r.questions as ReviewQuestion[],
    scale: { name: r.scale_name, steps: r.scale },
    selfDueOn: r.self_due_on,
    dueOn: r.due_on,
  };
}

function review(r: {
  id: string;
  round_id: string;
  worker_id: string;
  status: string;
  self_submitted_at: string | null;
  manager_saved_at: string | null;
  shared_at: string | null;
  signed_at: string | null;
  closed_without_signature: boolean;
}): Review {
  return {
    id: r.id,
    roundId: r.round_id,
    workerId: r.worker_id,
    status: r.status as ReviewStatus,
    selfSubmittedAt: r.self_submitted_at,
    managerSavedAt: r.manager_saved_at,
    sharedAt: r.shared_at,
    signedAt: r.signed_at,
    closedWithoutSignature: r.closed_without_signature,
  };
}

export async function loadForms(supabase: Client, organisationId: string): Promise<ReviewForm[]> {
  const { data, error } = await supabase
    .from("review_forms")
    .select("id, name, questions, scale_name, scale")
    .eq("organisation_id", organisationId)
    .eq("archived", false)
    .order("name")
    .limit(50);
  fail(error);
  return (data ?? []).map((f) => ({
    id: f.id,
    name: f.name,
    questions: f.questions as unknown as ReviewQuestion[],
    scale: { name: f.scale_name, steps: f.scale },
  }));
}

/** The latest 100 rounds the viewer may see. */
export async function loadRounds(supabase: Client, organisationId: string): Promise<ReviewRound[]> {
  const { data, error } = await supabase
    .from("review_rounds")
    .select(ROUND)
    .eq("organisation_id", organisationId)
    .order("created_at", { ascending: false })
    .limit(100);
  fail(error);
  return (data ?? []).map(round);
}

export async function loadRound(
  supabase: Client,
  organisationId: string,
  id: string,
): Promise<ReviewRound | null> {
  const { data, error } = await supabase
    .from("review_rounds")
    .select(ROUND)
    .eq("organisation_id", organisationId)
    .eq("id", id)
    .maybeSingle();
  fail(error);
  return data ? round(data) : null;
}

/** Every review of a round the viewer may see. */
export async function loadRoundReviews(
  supabase: Client,
  organisationId: string,
  roundId: string,
): Promise<Review[]> {
  const { data, error } = await readAllById(() =>
    supabase
      .from("reviews")
      .select(REVIEW)
      .eq("organisation_id", organisationId)
      .eq("round_id", roundId),
  );
  fail(error);
  return data.map(review);
}

export async function loadReview(
  supabase: Client,
  organisationId: string,
  id: string,
): Promise<Review | null> {
  const { data, error } = await supabase
    .from("reviews")
    .select(REVIEW)
    .eq("organisation_id", organisationId)
    .eq("id", id)
    .maybeSingle();
  fail(error);
  return data ? review(data) : null;
}

export async function loadReviewText(
  supabase: Client,
  organisationId: string,
  reviewIds: string[],
): Promise<Map<string, ReviewWords & { notes: ReviewNote[] }>> {
  const out = new Map<string, ReviewWords & { notes: ReviewNote[] }>(
    reviewIds.map((id) => [
      id,
      { self: null, manager: null, summary: null, comment: null, notes: [] },
    ]),
  );
  for (const part of idParts(reviewIds)) {
    const [words, notes] = await Promise.all([
      supabase
        .from("review_words")
        .select("review_id, kind, answers, summary")
        .eq("organisation_id", organisationId)
        .in("review_id", part),
      supabase
        .from("review_notes")
        .select("id, review_id, kind, note, reason, written_at")
        .eq("organisation_id", organisationId)
        .in("review_id", part)
        .order("written_at"),
    ]);
    fail(words.error);
    fail(notes.error);
    for (const w of words.data ?? []) {
      const into = out.get(w.review_id);
      if (!into) continue;
      if (w.kind === "self") into.self = w.answers as ReviewAnswers;
      else if (w.kind === "manager") {
        into.manager = w.answers as ReviewAnswers;
        into.summary = w.summary;
      } else into.comment = w.summary;
    }
    for (const n of notes.data ?? []) {
      out.get(n.review_id)?.notes.push({
        id: n.id,
        reviewId: n.review_id,
        kind: n.kind as ReviewNote["kind"],
        note: n.note,
        reason: n.reason,
        writtenAt: n.written_at,
      });
    }
  }
  return out;
}

export interface MyReview extends Review {
  round: ReviewRound;
  text: ReviewWords & { notes: ReviewNote[] };
}

/** One's own reviews, newest first. Null: the company has review rounds off. */
export async function loadMyReviews(
  supabase: Client,
  organisationId: string,
  workerId: string,
): Promise<MyReview[] | null> {
  const org = await supabase
    .from("organisations")
    .select("people_enabled, reviews_enabled")
    .eq("id", organisationId)
    .maybeSingle();
  if (!org.data?.people_enabled || !org.data.reviews_enabled) return null;
  const { data, error } = await supabase
    .from("reviews")
    .select(REVIEW)
    .eq("organisation_id", organisationId)
    .eq("worker_id", workerId)
    .order("created_at", { ascending: false })
    .limit(20);
  fail(error);
  const rows = (data ?? []).map(review);
  if (rows.length === 0) return [];
  const [rounds, text] = await Promise.all([
    supabase
      .from("review_rounds")
      .select(ROUND)
      .eq("organisation_id", organisationId)
      .in("id", [...new Set(rows.map((r) => r.roundId))]),
    loadReviewText(
      supabase,
      organisationId,
      rows.map((r) => r.id),
    ),
  ]);
  fail(rounds.error);
  const byId = new Map((rounds.data ?? []).map((r) => [r.id, round(r)]));
  return rows.flatMap((r) => {
    const mine = byId.get(r.roundId);
    return mine ? [{ ...r, round: mine, text: text.get(r.id)! }] : [];
  });
}
