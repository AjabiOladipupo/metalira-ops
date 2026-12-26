import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { MySurvey, QuestionKind, SurveyQuestion } from "@/lib/surveys";
import type { Database } from "@/types/db";

/** Reads for surveys (slice 5.5), all as the signed-in person. Nothing here can see who answered what. */
type Client = SupabaseClient<Database>;

/** The open surveys this login was asked, and whether it has answered. */
export async function loadMySurveys(supabase: Client, organisationId: string): Promise<MySurvey[]> {
  const { data, error } = await supabase.rpc("my_surveys", { p_organisation_id: organisationId });
  if (error) throw new Error(`Could not read your surveys (${error.code})`);
  return (data ?? []) as unknown as MySurvey[];
}

export interface SurveySummary {
  id: string;
  title: string;
  status: "draft" | "open" | "closed";
  asked: number | null;
  answers: number | null;
  createdAt: string;
}

export interface SurveyDetail extends SurveySummary {
  intro: string | null;
  audience: "everyone" | "group";
  groupId: string | null;
  questions: SurveyQuestion[];
  results: Map<string, { answers: number; counts: Record<string, number>; texts: string[] }>;
}

const COLUMNS = "id, title, intro, status, audience, group_id, people_asked, answers, created_at";

async function progress(supabase: Client, organisationId: string) {
  const { data, error } = await supabase.rpc("survey_progress", {
    p_organisation_id: organisationId,
  });
  if (error) throw new Error(`Could not read survey progress (${error.code})`);
  return (data ?? {}) as Record<string, number>;
}

/** The company's surveys, newest first, for whoever runs them. */
export async function loadSurveys(
  supabase: Client,
  organisationId: string,
): Promise<SurveySummary[]> {
  const [rows, open] = await Promise.all([
    supabase
      .from("surveys")
      .select(COLUMNS)
      .eq("organisation_id", organisationId)
      .order("created_at", { ascending: false })
      .limit(200),
    progress(supabase, organisationId),
  ]);
  if (rows.error) throw new Error(`Could not read surveys (${rows.error.code})`);
  return rows.data.map((r) => ({
    id: r.id,
    title: r.title,
    status: r.status as SurveySummary["status"],
    asked: r.people_asked,
    answers: r.status === "open" ? (open[r.id] ?? 0) : r.answers,
    createdAt: r.created_at,
  }));
}

export async function loadSurvey(
  supabase: Client,
  organisationId: string,
  id: string,
): Promise<SurveyDetail | null> {
  const [survey, questions, results, open] = await Promise.all([
    supabase
      .from("surveys")
      .select(COLUMNS)
      .eq("organisation_id", organisationId)
      .eq("id", id)
      .maybeSingle(),
    supabase
      .from("survey_questions")
      .select("id, kind, prompt, options")
      .eq("organisation_id", organisationId)
      .eq("survey_id", id)
      .order("position"),
    supabase
      .from("survey_results")
      .select("question_id, answers, counts, texts")
      .eq("organisation_id", organisationId)
      .eq("survey_id", id),
    progress(supabase, organisationId),
  ]);
  const failed = survey.error ?? questions.error ?? results.error;
  if (failed) throw new Error(`Could not read the survey (${failed.code})`);
  const r = survey.data;
  if (!r) return null;
  return {
    id: r.id,
    title: r.title,
    intro: r.intro,
    status: r.status as SurveyDetail["status"],
    audience: r.audience as SurveyDetail["audience"],
    groupId: r.group_id,
    asked: r.people_asked,
    answers: r.status === "open" ? (open[r.id] ?? 0) : r.answers,
    createdAt: r.created_at,
    questions: (questions.data ?? []).map((q) => ({ ...q, kind: q.kind as QuestionKind })),
    results: new Map(
      (results.data ?? []).map((x) => [
        x.question_id,
        { answers: x.answers, counts: x.counts as Record<string, number>, texts: x.texts },
      ]),
    ),
  };
}
