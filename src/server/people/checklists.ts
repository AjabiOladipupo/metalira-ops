import "server-only";

import type { PostgrestError } from "@supabase/supabase-js";
import { z } from "zod";

import {
  CHECKLIST_CHECKS,
  CHECKLIST_KEEPERS,
  CHECKLIST_KINDS,
  CHECKLIST_READERS,
  CHECKLIST_WHO,
  MAX_CHECKLIST_DAYS,
  MAX_CHECKLIST_NOTE,
  MAX_CHECKLIST_TASKS,
} from "@/lib/checklists";
import { refusalText } from "@/lib/refusals";
import { isWorkerCategory } from "@/lib/staff-documents";
import { hasPersonalNumber } from "@/lib/worker-requests";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import type { Database } from "@/types/db";

/**
 * Joiner and leaver checklists on the manager's side (slice 2.3; docs/PHASE_12_WAVE_2.md "What 2.3 built").
 * Every rule is the database's: who sees and ticks what, and that a task the app checks is never ticked by
 * hand. Each spec is one call to it.
 */
const blankToNull = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);
const flag = z.preprocess((v) => v === true || v === "on" || v === "true", z.boolean());
const optionalId = z.preprocess(blankToNull, z.uuid().nullable().default(null));
const optionalDate = z.preprocess(
  blankToNull,
  z.iso.date("Choose a date.").nullable().default(null),
);
const line = (message: string, max: number) =>
  z
    .string(message)
    .trim()
    .min(1, message)
    .max(max, `Keep it to ${max} characters.`)
    .regex(/^[^\p{Cc}<>]*$/u, "Use plain text on one line.")
    .refine((v) => !hasPersonalNumber(v), "Leave personal numbers out.");
const note = z.preprocess(
  blankToNull,
  line("Write a note.", MAX_CHECKLIST_NOTE).nullable().default(null),
);

/** Turns a refusal of the checklist functions into words: the database's sentence says which. */
export function fromChecklistDbError(error: PostgrestError): never {
  if (error.code === "23505" && error.message.includes("checklist_templates_active_name_key")) {
    const message = "You already have a list with this name.";
    throw new MutationError("invalid", message, { name: message });
  }
  if (error.code === "23514" && error.message.includes("checklist_templates_name_text")) {
    const message = "Use a plain name, with no web address or personal number.";
    throw new MutationError("invalid", message, { name: message });
  }
  if (["42501", "MLAR1", "MLJL6", "MLJL8", "MLCN1", "MLCN2"].includes(error.code)) {
    throw new MutationError("forbidden", error.message);
  }
  if (/^MLJL[2-57]$/.test(error.code) || error.code === "22023") {
    throw new MutationError("invalid", error.message);
  }
  const plain = refusalText(error.code);
  if (plain) throw new MutationError("invalid", plain, {}, { cause: error });
  throw new Error(`Database refused the change (${error.code})`);
}

const taskSchema = z
  .object({
    title: z.preprocess(blankToNull, line("Say what to do.", 120).nullable().default(null)),
    check: z.preprocess(blankToNull, z.enum(CHECKLIST_CHECKS).nullable().default(null)),
    documentTypeId: optionalId,
    who: z.enum(CHECKLIST_WHO, "Choose who does it."),
    managerUserId: optionalId,
    days: z.coerce
      .number("Choose the day.")
      .int("Use a whole number of days.")
      .min(-MAX_CHECKLIST_DAYS, `At most ${MAX_CHECKLIST_DAYS} days before.`)
      .max(MAX_CHECKLIST_DAYS, `At most ${MAX_CHECKLIST_DAYS} days after.`),
  })
  .refine((t) => (t.title === null) !== (t.check === null), "Say what to do.")
  .refine((t) => t.who !== "manager" || t.managerUserId !== null, "Choose the manager.")
  .refine(
    (t) => t.check !== "document" || t.documentTypeId !== null,
    "Choose the type of document.",
  );

const listOf = (v: unknown) =>
  v === undefined || v === null || v === "" ? [] : typeof v === "string" ? v.split(",") : v;

export const saveChecklistTemplateSchema = z.object({
  templateId: optionalId,
  version: z.number().int().positive().nullable().default(null),
  kind: z.enum(CHECKLIST_KINDS, "Choose joining or leaving."),
  name: line("Name the list.", 80),
  appliesTo: z.enum(["everyone", "departments", "categories"], "Choose who it is for."),
  departmentIds: z.preprocess(listOf, z.array(z.uuid()).max(100).default([])),
  categories: z.preprocess(
    listOf,
    z
      .array(z.string().refine(isWorkerCategory, "Choose one of the categories."))
      .max(20)
      .default([]),
  ),
  tasks: z
    .array(taskSchema)
    .min(1, "Add a task.")
    .max(MAX_CHECKLIST_TASKS, `At most ${MAX_CHECKLIST_TASKS} tasks.`),
});

export const saveChecklistTemplateSpec: MutationSpec<
  typeof saveChecklistTemplateSchema,
  { id: string }
> = {
  area: "people",
  module: "people",
  schema: saveChecklistTemplateSchema,
  roles: CHECKLIST_KEEPERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: id, error } = await supabase.rpc("save_checklist_template", {
      p_organisation_id: organisationId,
      p_template_id: data.templateId ?? undefined,
      p_version: data.version ?? undefined,
      p_kind: data.kind,
      p_name: data.name,
      p_applies_to: data.appliesTo,
      p_department_ids: data.departmentIds,
      p_categories: data.categories as Database["public"]["Enums"]["worker_category"][],
      p_tasks: data.tasks.map((t) => ({
        title: t.title,
        check: t.check,
        document_type_id: t.check === "document" ? t.documentTypeId : null,
        who: t.who,
        manager_user_id: t.who === "manager" ? t.managerUserId : null,
        days: t.days,
      })),
    });
    if (error) fromChecklistDbError(error);
    return { id: z.uuid().parse(id) };
  },
};

export const archiveChecklistTemplateSchema = z.object({ templateId: z.uuid(), archive: flag });

export const archiveChecklistTemplateSpec: MutationSpec<
  typeof archiveChecklistTemplateSchema,
  null
> = {
  area: "people",
  module: "people",
  schema: archiveChecklistTemplateSchema,
  roles: CHECKLIST_KEEPERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("archive_checklist_template", {
      p_organisation_id: organisationId,
      p_template_id: data.templateId,
      p_archive: data.archive,
    });
    if (error) fromChecklistDbError(error);
    return null;
  },
};

export const startChecklistSchema = z.object({
  workerId: z.uuid(),
  templateId: z.uuid("Choose the list."),
  countsFrom: optionalDate,
});

export const startChecklistSpec: MutationSpec<typeof startChecklistSchema, null> = {
  area: "people",
  module: "people",
  schema: startChecklistSchema,
  roles: CHECKLIST_KEEPERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("start_checklist", {
      p_organisation_id: organisationId,
      p_worker_id: data.workerId,
      p_template_id: data.templateId,
      p_counts_from: data.countsFrom ?? undefined,
    });
    if (error) fromChecklistDbError(error);
    return null;
  },
};

export const stopChecklistSchema = z.object({
  checklistId: z.uuid(),
  reason: line("Say why.", MAX_CHECKLIST_NOTE),
});

export const stopChecklistSpec: MutationSpec<typeof stopChecklistSchema, null> = {
  area: "people",
  module: "people",
  schema: stopChecklistSchema,
  roles: CHECKLIST_KEEPERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("stop_checklist", {
      p_organisation_id: organisationId,
      p_checklist_id: data.checklistId,
      p_reason: data.reason,
    });
    if (error) fromChecklistDbError(error);
    return null;
  },
};

export const markChecklistTaskSchema = z
  .object({
    taskId: z.uuid(),
    mark: z.enum(["done", "not_done", "skip", "not_skipped"]),
    note,
  })
  .refine((d) => d.mark !== "skip" || d.note !== null, {
    message: "Say why it doesn't apply.",
    path: ["note"],
  });

/** Any manager: the database says whose task it is, and answers "not found" for one they may not know of. */
export const markChecklistTaskSpec: MutationSpec<typeof markChecklistTaskSchema, null> = {
  area: "people",
  module: "people",
  schema: markChecklistTaskSchema,
  roles: CHECKLIST_READERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("mark_checklist_task", {
      p_organisation_id: organisationId,
      p_task_id: data.taskId,
      p_mark: data.mark,
      p_note: data.note ?? undefined,
    });
    if (error) fromChecklistDbError(error);
    return null;
  },
};
