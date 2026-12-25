import "server-only";

import type { PostgrestError } from "@supabase/supabase-js";
import { z } from "zod";

import {
  LETTER_AUDIENCES,
  LETTER_KEEPERS,
  LETTER_KINDS,
  LETTER_MANAGERS,
  MAX_LETTER_CHARACTERS,
  MAX_LETTER_PEOPLE,
  MAX_LETTER_REASON,
  letterPreviewSchema,
  type LetterPreview,
} from "@/lib/letters";
import { refusalText } from "@/lib/refusals";
import { isWorkerCategory } from "@/lib/staff-documents";
import { hasPersonalNumber } from "@/lib/worker-requests";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";

/**
 * Letters on the manager's side (slice 2.2a; docs/PHASE_12_WAVE_2.md "What 2.2a built"). Every rule is the
 * database's: who sends what, what goes in the blanks, and that a sent letter never changes. Each spec is
 * one call to it. Nothing here gives a letter's text back but the preview, before it is sent.
 */
const blankToNull = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);
const flag = z.preprocess((v) => v === true || v === "on" || v === "true", z.boolean());
const optionalId = z.preprocess(blankToNull, z.uuid().nullable().default(null));
const listOf = (v: unknown) =>
  v === undefined || v === null || v === ""
    ? []
    : typeof v === "string"
      ? v.split(",").filter(Boolean)
      : v;
const reason = z
  .string("Say why. They read this.")
  .trim()
  .min(1, "Say why. They read this.")
  .max(MAX_LETTER_REASON, `Keep it to ${MAX_LETTER_REASON} characters.`)
  .regex(/^[^\p{Cc}<>]*$/u, "Use plain text on one line.")
  .refine((v) => !hasPersonalNumber(v), "Leave personal numbers out.");

/** Turns a refusal of the letters functions into words: the database's sentence says which. */
export function fromLetterDbError(error: PostgrestError): never {
  if (error.code === "23505" && error.message.includes("letter_templates_active_name_key")) {
    const message = "You already have a letter with this name.";
    throw new MutationError("invalid", message, { name: message });
  }
  if (error.code === "23514") {
    const name = error.message.includes("letter_templates_name_text");
    const message = name
      ? "Use a plain name, with no amounts, web addresses or personal numbers."
      : "Check the letter: something in it isn't allowed.";
    throw new MutationError("invalid", message, name ? { name: message } : {});
  }
  if (["42501", "MLAR1", "MLLTA", "MLCN1", "MLCN2"].includes(error.code)) {
    throw new MutationError("forbidden", error.message);
  }
  if (/^MLLT[2-9]$/.test(error.code) || error.code === "22023") {
    throw new MutationError("invalid", error.message);
  }
  const plain = refusalText(error.code);
  if (plain) throw new MutationError("invalid", plain, {}, { cause: error });
  throw new Error(`Database refused the change (${error.code})`);
}

// ---------------------------------------------------------------------------
// The wording
// ---------------------------------------------------------------------------

export const saveLetterTemplateSchema = z.object({
  templateId: optionalId,
  name: z
    .string("Name the letter.")
    .trim()
    .min(1, "Name the letter.")
    .max(80, "Keep the name to 80 characters.")
    .regex(/^[^\p{Cc}<>{}]*$/u, "Use plain text."),
  kind: z.enum(LETTER_KINDS, "Choose whether people sign it or read it."),
  isPrivate: flag,
  isContract: flag,
  body: z
    .string("Write the letter.")
    .transform((v) => v.replace(/\r\n?/g, "\n").trim())
    .pipe(
      z
        .string()
        .min(1, "Write the letter.")
        .max(
          MAX_LETTER_CHARACTERS,
          `Keep it to ${MAX_LETTER_CHARACTERS.toLocaleString("en-NG")} characters.`,
        )
        .regex(/^[^<>]*$/, "Leave out the signs < and >."),
    ),
});

export const saveLetterTemplateSpec: MutationSpec<
  typeof saveLetterTemplateSchema,
  { id: string; version: number; numberInOpenLetter: boolean }
> = {
  area: "people",
  module: "people",
  schema: saveLetterTemplateSchema,
  roles: LETTER_KEEPERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: saved, error } = await supabase.rpc("save_letter_template", {
      p_organisation_id: organisationId,
      p_template_id: data.templateId ?? undefined,
      p_name: data.name,
      p_kind: data.kind,
      p_private: data.isPrivate || data.isContract,
      p_is_contract: data.isContract,
      p_body: data.body,
    });
    if (error) fromLetterDbError(error);
    const row = z
      .object({ id: z.uuid(), version: z.number(), number_in_open_letter: z.boolean() })
      .parse(saved);
    return { id: row.id, version: row.version, numberInOpenLetter: row.number_in_open_letter };
  },
};

export const archiveLetterTemplateSchema = z.object({ templateId: z.uuid(), archive: flag });

export const archiveLetterTemplateSpec: MutationSpec<typeof archiveLetterTemplateSchema, null> = {
  area: "people",
  module: "people",
  schema: archiveLetterTemplateSchema,
  roles: LETTER_KEEPERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("archive_letter_template", {
      p_organisation_id: organisationId,
      p_template_id: data.templateId,
      p_archive: data.archive,
    });
    if (error) fromLetterDbError(error);
    return null;
  },
};

// ---------------------------------------------------------------------------
// Looking, then sending
// ---------------------------------------------------------------------------

const ids = (max: number) =>
  z.preprocess(listOf, z.array(z.uuid()).max(max, `Choose at most ${max}.`).default([]));

const whoFields = {
  templateId: z.uuid("Choose the letter."),
  audience: z.enum(LETTER_AUDIENCES, "Choose who gets it."),
  workerIds: ids(MAX_LETTER_PEOPLE),
  departmentIds: ids(100),
  categories: z.preprocess(listOf, z.array(z.string().refine(isWorkerCategory)).default([])),
  officeIds: ids(100),
  /** The saved group, for audience `group` (slice 4.3a). */
  groupId: optionalId,
};

const whoArgs = (d: {
  audience: string;
  workerIds: string[];
  departmentIds: string[];
  categories: string[];
  officeIds: string[];
  groupId: string | null;
}) => ({
  p_audience: d.audience,
  p_worker_ids: d.audience === "people" ? d.workerIds : undefined,
  p_department_ids: d.audience === "departments" ? d.departmentIds : undefined,
  p_categories: d.audience === "categories" ? (d.categories as never) : undefined,
  // For a saved group the database reads the group's id here (slice 4.3a).
  p_office_ids:
    d.audience === "offices"
      ? d.officeIds
      : d.audience === "group" && d.groupId
        ? [d.groupId]
        : undefined,
});

export const previewLetterSchema = z.object({ ...whoFields, showWorkerId: optionalId });

/** Who would get it, who is left out and why, and one real person's letter. Sends nothing. */
export const previewLetterSpec: MutationSpec<typeof previewLetterSchema, LetterPreview> = {
  area: "people",
  module: "people",
  schema: previewLetterSchema,
  roles: LETTER_MANAGERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: raw, error } = await supabase.rpc("letter_preview", {
      p_organisation_id: organisationId,
      p_template_id: data.templateId,
      ...whoArgs(data),
      p_show_worker_id: data.showWorkerId ?? undefined,
    });
    if (error) fromLetterDbError(error);
    return letterPreviewSchema.parse(raw);
  },
};

export const sendLetterSchema = z.object({
  ...whoFields,
  /** The wording the sender looked at: a change since is refused. */
  versionId: z.uuid("Look at the letter first."),
  dueDays: z.preprocess(
    blankToNull,
    z.coerce
      .number("Use whole days.")
      .int("Use whole days.")
      .min(1, "Give them 1 to 365 days.")
      .max(365, "Give them 1 to 365 days.")
      .nullable()
      .default(null),
  ),
  newJoiners: flag,
  leaveOutMissing: flag,
  replaces: optionalId,
});

export interface SentLetters {
  sent: number;
  own: number;
  left: number;
  waiting: number;
  has: number;
  missing: number;
}

const sentSchema = z.object({
  sent: z.number(),
  own: z.number(),
  left: z.number(),
  waiting: z.number(),
  has: z.number(),
  missing: z.number(),
});

export const sendLetterSpec: MutationSpec<
  typeof sendLetterSchema,
  SentLetters & { organisationId: string }
> = {
  area: "people",
  module: "people",
  schema: sendLetterSchema,
  roles: LETTER_MANAGERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: raw, error } = await supabase.rpc("send_letter", {
      p_organisation_id: organisationId,
      p_template_id: data.templateId,
      p_version_id: data.versionId,
      ...whoArgs(data),
      p_due_days: data.dueDays ?? undefined,
      p_new_joiners: data.newJoiners && data.audience !== "people",
      p_leave_out_missing: data.leaveOutMissing,
      p_replaces: data.replaces ?? undefined,
    });
    if (error) fromLetterDbError(error);
    return { ...sentSchema.parse(raw), organisationId };
  },
};

const people = (n: number) => `${n.toLocaleString("en-NG")} ${n === 1 ? "person" : "people"}`;

/** "Sent to 38 people. 2 people have it already." */
export function sentMessage(r: SentLetters): string {
  return [
    `Sent to ${people(r.sent)}.`,
    r.waiting + r.has > 0
      ? `${people(r.waiting + r.has)} ${r.waiting + r.has === 1 ? "has" : "have"} it already.`
      : "",
    r.missing > 0 ? `${people(r.missing)} left out: a detail is missing.` : "",
    r.left > 0 ? `${people(r.left)} no longer ${r.left === 1 ? "works" : "work"} here.` : "",
    r.own > 0 ? "You are left out: somebody else sends you yours." : "",
  ]
    .filter(Boolean)
    .join(" ");
}

// ---------------------------------------------------------------------------
// After sending
// ---------------------------------------------------------------------------

export const withdrawLetterSchema = z.object({
  letterId: z.uuid(),
  reason,
  /** It was about somebody else: a copy of this person's data says only that it was sent and taken back. */
  wrongPerson: flag,
});

export const withdrawLetterSpec: MutationSpec<typeof withdrawLetterSchema, null> = {
  area: "people",
  module: "people",
  schema: withdrawLetterSchema,
  roles: LETTER_MANAGERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("withdraw_letter", {
      p_organisation_id: organisationId,
      p_letter_id: data.letterId,
      p_reason: data.reason,
      p_wrong_person: data.wrongPerson,
    });
    if (error) fromLetterDbError(error);
    return null;
  },
};

export const stopPolicySchema = z
  .object({
    policySendId: z.uuid(),
    withdraw: flag,
    reason: z.preprocess(blankToNull, reason.nullable().default(null)),
  })
  .refine((v) => !v.withdraw || v.reason !== null, {
    message: "Say why. They read this.",
    path: ["reason"],
  });

export const stopPolicySpec: MutationSpec<typeof stopPolicySchema, { withdrawn: number }> = {
  area: "people",
  module: "people",
  schema: stopPolicySchema,
  roles: LETTER_MANAGERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: withdrawn, error } = await supabase.rpc("stop_policy_send", {
      p_organisation_id: organisationId,
      p_policy_send_id: data.policySendId,
      p_withdraw: data.withdraw,
      p_reason: data.reason ?? undefined,
    });
    if (error) fromLetterDbError(error);
    return { withdrawn: withdrawn ?? 0 };
  },
};

export const paperLetterSchema = z.object({
  letterId: z.uuid(),
  documentId: z.uuid("Choose the scan."),
});

export const paperLetterSpec: MutationSpec<typeof paperLetterSchema, null> = {
  area: "people",
  module: "people",
  schema: paperLetterSchema,
  roles: LETTER_KEEPERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("letter_signed_on_paper", {
      p_organisation_id: organisationId,
      p_letter_id: data.letterId,
      p_document_id: data.documentId,
    });
    if (error) fromLetterDbError(error);
    return null;
  },
};

export const remindLettersSchema = z.object({
  letterIds: z.preprocess(
    listOf,
    z.array(z.uuid()).min(1, "Choose who to remind.").max(MAX_LETTER_PEOPLE),
  ),
});

export interface LetterNotice {
  organisationId: string;
  workerId: string;
  itemId: string;
}

/** "Remind them": one notice in the app each, and an email after. At most one in 3 days a letter. */
export const remindLettersSpec: MutationSpec<
  typeof remindLettersSchema,
  { sent: LetterNotice[]; skipped: number }
> = {
  area: "people",
  module: "people",
  schema: remindLettersSchema,
  roles: LETTER_MANAGERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: raw, error } = await supabase.rpc("remind_letters", {
      p_organisation_id: organisationId,
      p_letter_ids: data.letterIds,
    });
    if (error) fromLetterDbError(error);
    const sent = z
      .array(z.object({ worker_id: z.uuid(), item_id: z.uuid() }))
      .parse(raw)
      .map((r) => ({ organisationId, workerId: r.worker_id, itemId: r.item_id }));
    return { sent, skipped: data.letterIds.length - sent.length };
  },
};

export function remindedMessage(r: { sent: readonly unknown[]; skipped: number }): string {
  return [
    `Reminded ${people(r.sent.length)}.`,
    r.skipped > 0
      ? `${people(r.skipped)} ${r.skipped === 1 ? "was" : "were"} told in the last 3 days, or answered already.`
      : "",
  ]
    .filter(Boolean)
    .join(" ");
}
