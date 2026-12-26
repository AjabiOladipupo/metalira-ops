import { z } from "zod";

/**
 * Slice 5.5: surveys (docs/PHASE_12_WAVE_5.md). Isomorphic. Answers are anonymous always: the database
 * keeps running totals only, shows them once the survey is closed, and only from MIN_ANSWERS. Every rule
 * here is repeated there (migration 20270118110000_surveys).
 */
export const MIN_ANSWERS = 5;
export const MAX_QUESTIONS = 10;

export const QUESTION_KINDS = [
  { value: "scale", label: "Scale of 1 to 5" },
  { value: "yesno", label: "Yes or no" },
  { value: "choice", label: "Pick one from a list" },
  { value: "text", label: "Written answer" },
] as const;

export type QuestionKind = (typeof QUESTION_KINDS)[number]["value"];

export interface SurveyQuestion {
  id: string;
  kind: QuestionKind;
  prompt: string;
  options: string[];
}

export interface MySurvey {
  id: string;
  title: string;
  intro: string | null;
  answered: boolean;
  questions: SurveyQuestion[];
}

/** What somebody reads before answering. */
export const ANONYMITY_NOTICE = [
  "Your answers are anonymous. They're not saved with your name, staff ID, device or the time.",
  `Results show only after the survey closes, and only when at least ${MIN_ANSWERS} people have answered.`,
  "Written answers are shown word for word, so your wording could identify you. Don't write names or anything only you would say. They're deleted 12 months after the survey closes.",
  "Once sent, an answer can't be changed or taken back.",
];

export const saveSurveySchema = z.object({
  id: z.uuid().nullable(),
  title: z.string().trim().min(1, "Give the survey a title.").max(100),
  intro: z.string().trim().max(500),
  audience: z.enum(["everyone", "group"]),
  groupId: z.uuid().nullable(),
  questions: z
    .array(
      z.object({
        kind: z.enum(["scale", "yesno", "choice", "text"]),
        prompt: z.string().trim().min(1, "Write every question.").max(200),
        options: z.array(z.string().trim().max(80)).max(20),
      }),
    )
    .min(1, "Add a question.")
    .max(MAX_QUESTIONS, `Keep it to ${MAX_QUESTIONS} questions.`),
});

export const surveyIdSchema = z.object({ id: z.uuid() });

export const submitSurveySchema = z.object({
  id: z.uuid(),
  answers: z.record(z.uuid(), z.union([z.number().int(), z.boolean(), z.string().max(500)])),
});

export interface ResultRow {
  label: string;
  count: number;
}

/** A closed question's totals as labelled rows, zeros included. */
export function resultRows(question: SurveyQuestion, counts: Record<string, number>): ResultRow[] {
  const keys: [string, string][] =
    question.kind === "scale"
      ? ["1", "2", "3", "4", "5"].map((k) => [k, k])
      : question.kind === "yesno"
        ? [
            ["yes", "Yes"],
            ["no", "No"],
          ]
        : question.kind === "choice"
          ? question.options.map((o, i) => [String(i), o])
          : [];
  return keys.map(([key, label]) => ({ label, count: counts[key] ?? 0 }));
}
