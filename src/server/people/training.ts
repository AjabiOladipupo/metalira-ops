import "server-only";

import type { PostgrestError } from "@supabase/supabase-js";
import { z } from "zod";

import { refusalText } from "@/lib/refusals";
import { MANAGER_ROLES } from "@/lib/roles";
import { TRAINING_KEEPERS, type Confirmed } from "@/lib/training";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";

import { loadPeople } from "./training-data";

/**
 * Training (slice 5.2; docs/PHASE_12_WAVE_5.md). Each change is one call to a database function, which
 * checks who, whose record, the switch and the step. Nothing here reaches pay, and nothing reaches Lira.
 */
const blankToNull = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);
const optional = <T extends z.ZodType>(inner: T) =>
  z.preprocess(blankToNull, inner.nullable().default(null));
const text = (max: number) => z.string().trim().max(max, `Keep it to ${max} characters.`);

/** Turns a refusal of training's functions into words. The database's own sentence says which. */
export function fromTrainingDbError(error: PostgrestError): never {
  if (["42501", "MLAR1", "MLTN0", "MLTN4"].includes(error.code)) {
    throw new MutationError("forbidden", error.message);
  }
  if (error.code === "23514") {
    throw new MutationError("invalid", "Check the details: something isn't allowed there.");
  }
  if (/^(MLTN[1235]|22023)$/.test(error.code)) throw new MutationError("invalid", error.message);
  const words = refusalText(error.code);
  if (words) throw new MutationError("invalid", words, {}, { cause: error });
  throw new Error(`Database refused the change (${error.code})`);
}

export const saveCourseSchema = z.object({
  courseId: optional(z.uuid()),
  name: text(100).min(1, "Name the course."),
  description: optional(text(1000)),
  link: optional(
    text(500).regex(/^https:\/\/[^\s@]+$/, "Type a web address that starts with https://."),
  ),
  certificateTypeId: optional(z.uuid()),
  validMonths: optional(
    z.coerce.number("Type a number of months.").int().min(1, "1 month or more.").max(120),
  ),
});

export const saveCourseSpec: MutationSpec<typeof saveCourseSchema, { id: string }> = {
  area: "people",
  module: "people",
  schema: saveCourseSchema,
  roles: TRAINING_KEEPERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: id, error } = await supabase.rpc("save_training_course", {
      p_organisation_id: organisationId,
      p_course_id: data.courseId ?? undefined,
      p_name: data.name,
      p_description: data.description ?? undefined,
      p_link: data.link ?? undefined,
      p_certificate_type_id: data.certificateTypeId ?? undefined,
      p_valid_months: data.validMonths ?? undefined,
    });
    if (error) fromTrainingDbError(error);
    return { id: id as string };
  },
};

export const courseStatusSchema = z.object({ courseId: z.uuid(), active: z.boolean() });

export const courseStatusSpec: MutationSpec<typeof courseStatusSchema, null> = {
  area: "people",
  module: "people",
  schema: courseStatusSchema,
  roles: TRAINING_KEEPERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("set_training_course_status", {
      p_organisation_id: organisationId,
      p_course_id: data.courseId,
      p_active: data.active,
    });
    if (error) fromTrainingDbError(error);
    return null;
  },
};

export const assignSchema = z
  .object({
    courseId: z.uuid(),
    to: z.enum(["people", "everyone", "group"]),
    workerIds: z.array(z.uuid()).max(5000).default([]),
    groupId: optional(z.uuid()),
    dueOn: optional(z.iso.date("Choose a date.")),
  })
  .refine((v) => v.to !== "people" || v.workerIds.length > 0, {
    message: "Choose who.",
    path: ["workerIds"],
  })
  .refine((v) => v.to !== "group" || v.groupId !== null, {
    message: "Choose a group.",
    path: ["groupId"],
  });

export const assignTrainingSpec: MutationSpec<
  typeof assignSchema,
  { assigned: number; skipped: number }
> = {
  area: "people",
  module: "people",
  schema: assignSchema,
  // Any manager may be a line manager; the database limits them to their own team.
  roles: MANAGER_ROLES,
  run: async ({ supabase, organisationId, data }) => {
    let ids = data.workerIds;
    if (data.to === "group") {
      const group = await supabase.rpc("group_worker_ids", {
        p_organisation_id: organisationId,
        p_group_id: data.groupId!,
      });
      if (group.error) fromTrainingDbError(group.error);
      ids = group.data ?? [];
    } else if (data.to === "everyone") {
      const all = await loadPeople(supabase, organisationId, true);
      ids = all.map((p) => p.id);
    }
    if (ids.length === 0) throw new MutationError("invalid", "Nobody is in that choice now.");
    if (ids.length > 5000) {
      throw new MutationError("invalid", "That is over 5,000 people. Use smaller groups.");
    }
    const { data: result, error } = await supabase.rpc("assign_training", {
      p_organisation_id: organisationId,
      p_course_id: data.courseId,
      p_worker_ids: ids,
      p_due_on: data.dueOn ?? undefined,
    });
    if (error) fromTrainingDbError(error);
    return result as { assigned: number; skipped: number };
  },
};

export const confirmSchema = z.object({
  assignmentIds: z.array(z.uuid()).min(1, "Tick at least one.").max(500),
  completedOn: optional(z.iso.date("Choose a date.")),
});

export const confirmTrainingSpec: MutationSpec<typeof confirmSchema, Confirmed> = {
  area: "people",
  module: "people",
  schema: confirmSchema,
  roles: MANAGER_ROLES,
  run: async ({ supabase, organisationId, data }) => {
    const { data: result, error } = await supabase.rpc("confirm_training", {
      p_organisation_id: organisationId,
      p_assignment_ids: data.assignmentIds,
      p_completed_on: data.completedOn ?? undefined,
    });
    if (error) fromTrainingDbError(error);
    return result as unknown as Confirmed;
  },
};

export const refuseSchema = z.object({
  assignmentId: z.uuid(),
  reason: text(500).min(1, "Say why."),
  cancel: z.boolean(),
});

export const refuseTrainingSpec: MutationSpec<typeof refuseSchema, null> = {
  area: "people",
  module: "people",
  schema: refuseSchema,
  roles: MANAGER_ROLES,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("refuse_training", {
      p_organisation_id: organisationId,
      p_assignment_id: data.assignmentId,
      p_reason: data.reason,
      p_cancel: data.cancel,
    });
    if (error) fromTrainingDbError(error);
    return null;
  },
};

export const saidDoneSchema = z.object({ assignmentId: z.uuid(), note: optional(text(500)) });
