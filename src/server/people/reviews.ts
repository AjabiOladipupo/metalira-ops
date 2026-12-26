import "server-only";

import type { PostgrestError } from "@supabase/supabase-js";
import { z } from "zod";

import { refusalText } from "@/lib/refusals";
import { MANAGER_ROLES } from "@/lib/roles";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import type { Json } from "@/types/db";

/**
 * Review rounds (slice 5.1b; docs/PHASE_12_WAVE_5.md). Each change is one call to a database function,
 * which checks who, whose review, the switch and the step. Nothing here reaches pay or Lira.
 */
const blankToNull = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);
const optional = <T extends z.ZodType>(inner: T) =>
  z.preprocess(blankToNull, inner.nullable().default(null));
const text = (max: number) => z.string().trim().max(max, `Keep it to ${max} characters.`);

/** Turns a refusal of the review functions into words. The database's own sentence says which. */
export function fromReviewDbError(error: PostgrestError): never {
  if (["42501", "MLAR1", "MLRW0", "MLRW4"].includes(error.code)) {
    throw new MutationError("forbidden", error.message);
  }
  if (error.code === "23514") {
    throw new MutationError("invalid", "Check the details: something isn't allowed there.");
  }
  if (/^(MLRW[1235]|22023)$/.test(error.code)) throw new MutationError("invalid", error.message);
  const words = refusalText(error.code);
  if (words) throw new MutationError("invalid", words, {}, { cause: error });
  throw new Error(`Database refused the change (${error.code})`);
}

const answers = z.record(
  z.string().regex(/^q\d{1,2}$/),
  z.object({
    words: z.string().max(2500, "Keep each answer to 2,000 characters.").optional(),
    score: z.union([z.literal(""), z.string().regex(/^[1-7]$/)]).optional(),
  }),
);

export const reviewFormSchema = z.object({
  formId: optional(z.uuid()),
  name: text(100).min(1, "Name the form."),
  questions: z
    .array(z.object({ text: text(300).min(1, "Write each question."), scored: z.boolean() }))
    .min(1, "Add a question.")
    .max(20, "At most 20 questions."),
  scaleName: optional(text(60)),
  scale: z.array(text(40)).max(7, "A scale has at most 7 steps."),
});

export const saveReviewFormSpec: MutationSpec<typeof reviewFormSchema, null> = {
  area: "people",
  module: "people",
  schema: reviewFormSchema,
  roles: MANAGER_ROLES,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("save_review_form", {
      p_organisation_id: organisationId,
      p_name: data.name,
      p_questions: data.questions,
      p_form_id: data.formId ?? undefined,
      p_scale_name: data.scaleName ?? undefined,
      p_scale: data.scale,
    });
    if (error) fromReviewDbError(error);
    return null;
  },
};

export const archiveFormSchema = z.object({ formId: z.uuid() });

export const archiveReviewFormSpec: MutationSpec<typeof archiveFormSchema, null> = {
  area: "people",
  module: "people",
  schema: archiveFormSchema,
  roles: MANAGER_ROLES,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("archive_review_form", {
      p_organisation_id: organisationId,
      p_form_id: data.formId,
    });
    if (error) fromReviewDbError(error);
    return null;
  },
};

const audienceFields = {
  audience: z.enum(["people", "everyone", "group"], "Choose who."),
  workerIds: z.array(z.uuid()).max(2000).default([]),
  groupId: optional(z.uuid()),
};

export interface ReviewsAdded {
  roundId: string;
  added: number;
  skipped: number;
}

export const startRoundSchema = z.object({
  formId: z.uuid("Choose a form."),
  name: text(100).min(1, "Name the round."),
  selfDueOn: z.iso.date("Choose the self-review date."),
  dueOn: z.iso.date("Choose the date it is all due."),
  ...audienceFields,
});

export const startRoundSpec: MutationSpec<typeof startRoundSchema, ReviewsAdded> = {
  area: "people",
  module: "people",
  schema: startRoundSchema,
  roles: MANAGER_ROLES,
  run: async ({ supabase, organisationId, data }) => {
    const { data: result, error } = await supabase.rpc("start_review_round", {
      p_organisation_id: organisationId,
      p_form_id: data.formId,
      p_name: data.name,
      p_self_due_on: data.selfDueOn,
      p_due_on: data.dueOn,
      p_audience: data.audience,
      p_worker_ids: data.workerIds,
      p_group_id: data.groupId ?? undefined,
    });
    if (error) fromReviewDbError(error);
    return result as unknown as ReviewsAdded;
  },
};

export const addPeopleSchema = z.object({ roundId: z.uuid(), ...audienceFields });

export const addReviewPeopleSpec: MutationSpec<typeof addPeopleSchema, ReviewsAdded> = {
  area: "people",
  module: "people",
  schema: addPeopleSchema,
  roles: MANAGER_ROLES,
  run: async ({ supabase, organisationId, data }) => {
    const { data: result, error } = await supabase.rpc("add_review_people", {
      p_organisation_id: organisationId,
      p_round_id: data.roundId,
      p_audience: data.audience,
      p_worker_ids: data.workerIds,
      p_group_id: data.groupId ?? undefined,
    });
    if (error) fromReviewDbError(error);
    return result as unknown as ReviewsAdded;
  },
};

export const managerReviewSchema = z.object({
  reviewId: z.uuid(),
  answers,
  summary: optional(z.string().max(2500)),
  share: z.boolean(),
  seen: optional(z.string().max(40)),
});

export const managerReviewSpec: MutationSpec<typeof managerReviewSchema, null> = {
  area: "people",
  module: "people",
  schema: managerReviewSchema,
  // Any manager may be a line manager; the database limits them to their own team.
  roles: MANAGER_ROLES,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("save_manager_review", {
      p_organisation_id: organisationId,
      p_review_id: data.reviewId,
      p_answers: data.answers as Json,
      p_summary: data.summary ?? undefined,
      p_share: data.share,
      p_seen: data.seen ?? undefined,
    });
    if (error) fromReviewDbError(error);
    return null;
  },
};

export const reviewNoteSchema = z.object({
  reviewId: z.uuid(),
  step: z.enum(["correction", "closed", "cancelled"]),
  reason: text(500).min(1, "Say why."),
  note: optional(z.string().max(1200)),
});

export const reviewNoteSpec: MutationSpec<typeof reviewNoteSchema, null> = {
  area: "people",
  module: "people",
  schema: reviewNoteSchema,
  roles: MANAGER_ROLES,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("review_note", {
      p_organisation_id: organisationId,
      p_review_id: data.reviewId,
      p_step: data.step,
      p_reason: data.reason,
      p_note: data.note ?? undefined,
    });
    if (error) fromReviewDbError(error);
    return null;
  },
};

export const selfReviewSchema = z.object({
  reviewId: z.uuid(),
  answers,
  submit: z.boolean(),
});

export const signReviewSchema = z.object({
  reviewId: z.uuid(),
  comment: optional(z.string().max(2500)),
});
