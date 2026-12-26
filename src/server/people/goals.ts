import "server-only";

import type { PostgrestError } from "@supabase/supabase-js";
import { z } from "zod";

import { GOAL_STEPS } from "@/lib/goals";
import { refusalText } from "@/lib/refusals";
import { MANAGER_ROLES } from "@/lib/roles";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";

/**
 * Goals (slice 5.1a; docs/PHASE_12_WAVE_5.md). Each change is one call to a database function, which
 * checks who, whose record, the switch and the step. Nothing here reaches pay, and nothing reaches Lira.
 */
const blankToNull = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);
const optional = <T extends z.ZodType>(inner: T) =>
  z.preprocess(blankToNull, inner.nullable().default(null));
const text = (max: number) => z.string().trim().max(max, `Keep it to ${max} characters.`);

/** Turns a refusal of the goal functions into words. The database's own sentence says which. */
export function fromGoalDbError(error: PostgrestError): never {
  if (["42501", "MLAR1", "MLGL0", "MLGL4"].includes(error.code)) {
    throw new MutationError("forbidden", error.message);
  }
  if (error.code === "23514") {
    throw new MutationError("invalid", "Check the details: something isn't allowed there.");
  }
  if (/^(MLGL[1235]|22023)$/.test(error.code)) throw new MutationError("invalid", error.message);
  const words = refusalText(error.code);
  if (words) throw new MutationError("invalid", words, {}, { cause: error });
  throw new Error(`Database refused the change (${error.code})`);
}

const goalFields = {
  title: text(150).min(1, "Say what the goal is."),
  description: optional(text(1000)),
  dueOn: z.iso.date("Choose a due date."),
};

export const setGoalSchema = z.object({
  workerIds: z.array(z.uuid()).min(1, "Choose who.").max(500),
  ...goalFields,
});

export const setGoalSpec: MutationSpec<typeof setGoalSchema, { added: number; skipped: number }> = {
  area: "people",
  module: "people",
  schema: setGoalSchema,
  // Any manager may be a line manager; the database limits them to their own team.
  roles: MANAGER_ROLES,
  run: async ({ supabase, organisationId, data }) => {
    const { data: result, error } = await supabase.rpc("set_goal", {
      p_organisation_id: organisationId,
      p_worker_ids: data.workerIds,
      p_title: data.title,
      p_due_on: data.dueOn,
      p_description: data.description ?? undefined,
    });
    if (error) fromGoalDbError(error);
    return result as { added: number; skipped: number };
  },
};

export const editGoalSchema = z.object({ goalId: z.uuid(), ...goalFields });

export const editGoalSpec: MutationSpec<typeof editGoalSchema, null> = {
  area: "people",
  module: "people",
  schema: editGoalSchema,
  roles: MANAGER_ROLES,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("edit_goal", {
      p_organisation_id: organisationId,
      p_goal_id: data.goalId,
      p_title: data.title,
      p_due_on: data.dueOn,
      p_description: data.description ?? undefined,
    });
    if (error) fromGoalDbError(error);
    return null;
  },
};

export const decideGoalSchema = z.object({
  goalId: z.uuid(),
  step: z.enum(GOAL_STEPS),
  reason: optional(text(500)),
  seen: z.string().max(40),
});

export const decideGoalSpec: MutationSpec<typeof decideGoalSchema, null> = {
  area: "people",
  module: "people",
  schema: decideGoalSchema,
  roles: MANAGER_ROLES,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("decide_goal", {
      p_organisation_id: organisationId,
      p_goal_id: data.goalId,
      p_step: data.step,
      p_reason: data.reason ?? undefined,
      p_seen: data.seen,
    });
    if (error) fromGoalDbError(error);
    return null;
  },
};

export const progressSchema = z.object({
  goalId: z.uuid(),
  // A blank box is refused, not read as 0.
  progress: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    z.coerce
      .number("Type a number from 0 to 100.")
      .int("Type a whole number.")
      .min(0, "0 or more.")
      .max(100, "100 or less."),
  ),
  note: optional(text(500)),
});

export const goalProgressSpec: MutationSpec<typeof progressSchema, null> = {
  area: "people",
  module: "people",
  schema: progressSchema,
  roles: MANAGER_ROLES,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("record_goal_progress", {
      p_organisation_id: organisationId,
      p_goal_id: data.goalId,
      p_progress: data.progress,
      p_note: data.note ?? undefined,
    });
    if (error) fromGoalDbError(error);
    return null;
  },
};

export const proposeGoalSchema = z.object(goalFields);
export const withdrawGoalSchema = z.object({ goalId: z.uuid() });
