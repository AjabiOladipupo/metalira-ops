import "server-only";

import { createHash } from "node:crypto";

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import {
  DOCUMENT_TYPES,
  MAX_DOCUMENT_BYTES,
  checkUploadedBytes,
  extensionOf,
  type DocumentExt,
} from "@/lib/contract-documents";
import { refusalText } from "@/lib/refusals";
import {
  DOCUMENT_ACCESS,
  MAX_DOCUMENT_REASON,
  REQUIRED_OF,
  STAFF_DOCUMENTS_BUCKET,
  STAFF_DOCUMENT_KEEPERS,
  STAFF_DOCUMENT_MANAGERS,
  STAFF_DOCUMENT_READERS,
  WRONG_KINDS,
  accessFlags,
  isWorkerCategory,
} from "@/lib/staff-documents";
import { hasPersonalNumber } from "@/lib/worker-requests";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import { createAdminSupabase } from "@/server/supabase/admin";
import type { Database } from "@/types/db";

import { signedDocumentLink } from "./staff-document-links";

/**
 * Staff documents (slice 2.1; docs/PHASE_12_WAVE_2.md "What 2.1 built").
 *
 * - A file goes on in two steps, as certificates do. Start: the database says whether this person may
 *   add this type here, and the server gives an upload token for one exact path that names the company
 *   and a file number, never the person. Add: the server reads the file back, checks what it is from its
 *   first bytes and tells the database its size and fingerprint; then the person's own call records the
 *   file and puts it on the person, together or not at all. A refused file is deleted.
 * - The file's own name is read for its ending only and never kept.
 * - Everything else is one call to a database function that checks the role, the record and the switch.
 * - Nothing here reaches Lira: the database refuses it, and every registry entry is `agent: false`.
 */
type Client = SupabaseClient<Database>;

export interface DocumentWriteContext {
  supabase: Client;
  organisationId: string;
  userId: string;
}

const blankToNull = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);
const optionalDate = z.preprocess(
  blankToNull,
  z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2027-01-12.")
    .nullable()
    .default(null),
);
const optionalId = z.preprocess(blankToNull, z.uuid().nullable().default(null));
const flag = z.preprocess((v) => v === true || v === "on" || v === "true", z.boolean());
const idList = (max: number, message: string) =>
  z.preprocess(
    (v) => (typeof v === "string" ? v.split(",").filter(Boolean) : v),
    z.array(z.uuid()).min(1, message).max(max, `At most ${max} at a time.`),
  );
const reason = (message: string) =>
  z
    .string(message)
    .trim()
    .min(1, message)
    .max(MAX_DOCUMENT_REASON, `Keep it to ${MAX_DOCUMENT_REASON} characters.`)
    .regex(/^[^\p{Cc}<>]*$/u, "Use plain text on one line.")
    .refine((v) => !hasPersonalNumber(v), "Leave personal numbers out.");

/** Turns a refusal of the documents functions into words. */
export function fromDocumentDbError(error: PostgrestError): never {
  if (error.code === "23505" && error.message.includes("document_types_active_name_key")) {
    const message = "You already have a type with this name.";
    throw new MutationError("invalid", message, { name: message });
  }
  if (error.code === "23514") {
    throw new MutationError("invalid", "Check the details: something isn't allowed there.");
  }
  if (["42501", "MLAR1", "MLSD7"].includes(error.code)) {
    throw new MutationError("forbidden", error.message);
  }
  // The database's sentence says which limit or which date.
  if (["MLSD3", "MLSD4", "MLSD5", "MLSD6", "MLSD8", "22023"].includes(error.code)) {
    throw new MutationError("invalid", error.message);
  }
  const plain = refusalText(error.code);
  if (plain) throw new MutationError("invalid", plain, {}, { cause: error });
  throw new Error(`Database refused the change (${error.code})`);
}

// ---------------------------------------------------------------------------
// Adding a file
// ---------------------------------------------------------------------------

export const startDocumentUploadSchema = z.object({
  workerId: z.uuid(),
  typeId: z.uuid("Choose the type."),
  fileName: z
    .string()
    .trim()
    .min(1, "Choose the file.")
    .max(255, "Rename the file to something shorter."),
  size: z.coerce
    .number()
    .int()
    .min(1, "The file is empty. Choose another.")
    .max(MAX_DOCUMENT_BYTES, "The file is larger than 10 MB. Upload a smaller copy."),
});

export interface StartedDocumentUpload {
  fileId: string;
  path: string;
  token: string;
  fileExt: DocumentExt;
  contentType: string;
}

/** Step 1. Changes no record. `own`: the person's own upload, which the database checks was asked for. */
export async function startDocumentUpload(
  ctx: DocumentWriteContext,
  data: z.output<typeof startDocumentUploadSchema>,
  own: boolean,
): Promise<StartedDocumentUpload> {
  const fileExt = extensionOf(data.fileName);
  if (!fileExt) throw new MutationError("invalid", "Upload a PDF, PNG or JPEG file.");
  // The database says whether, counts it, and gives the file its number.
  const started = await ctx.supabase.rpc("start_worker_document_upload", {
    p_organisation_id: ctx.organisationId,
    p_worker_id: data.workerId,
    p_type_id: data.typeId,
    p_file_ext: fileExt,
    p_own: own,
  });
  if (started.error) fromDocumentDbError(started.error);
  const { id: fileId, path } = z.object({ id: z.uuid(), path: z.string() }).parse(started.data);
  const { data: signed, error } = await createAdminSupabase()
    .storage.from(STAFF_DOCUMENTS_BUCKET)
    .createSignedUploadUrl(path);
  if (error || !signed) throw new Error("Could not prepare the upload");
  return { fileId, path, token: signed.token, fileExt, contentType: DOCUMENT_TYPES[fileExt].mime };
}

export const addDocumentSchema = z.object({
  workerId: z.uuid(),
  typeId: z.uuid("Choose the type."),
  fileId: z.uuid("Choose the file."),
  fileExt: z.enum(["pdf", "png", "jpg"]),
  issuedOn: optionalDate,
  expiresOn: optionalDate,
  replaces: optionalId,
});

/**
 * Deletes this login's refused upload. The database forgets what was found in it first and says where it
 * is, or nothing when its paper was added (the same file sent twice at once): that one stays.
 */
async function deleteRefused(ctx: DocumentWriteContext, fileId: string): Promise<void> {
  try {
    const admin = createAdminSupabase();
    const { data: path, error } = await admin.rpc("refuse_worker_document_upload", {
      p_organisation_id: ctx.organisationId,
      p_file_id: fileId,
      p_actor: ctx.userId,
    });
    if (error || !path) return;
    await admin.storage.from(STAFF_DOCUMENTS_BUCKET).remove([path]);
  } catch (cause) {
    // The daily sweep takes what is left.
    console.error(
      "staff_documents.cleanup_failed:",
      cause instanceof Error ? cause.name : "unknown",
    );
  }
}

/** Step 2: check the file, then put it on the person's record as the person asking. */
export async function addDocument(
  ctx: DocumentWriteContext,
  data: z.output<typeof addDocumentSchema>,
  own: boolean,
): Promise<{ id: string }> {
  const path = `${ctx.organisationId}/${data.fileId}.${data.fileExt}`;
  const admin = createAdminSupabase();
  const download = await admin.storage.from(STAFF_DOCUMENTS_BUCKET).download(path);
  if (download.error || !download.data) {
    throw new MutationError("invalid", "The file didn't arrive. Choose it again.");
  }
  const bytes = new Uint8Array(await download.data.arrayBuffer());
  const check = checkUploadedBytes(bytes, data.fileExt);
  if (!check.ok) {
    await deleteRefused(ctx, data.fileId);
    throw new MutationError("invalid", check.message);
  }
  const checked = await admin.rpc("check_worker_document_upload", {
    p_organisation_id: ctx.organisationId,
    p_file_id: data.fileId,
    p_actor: ctx.userId,
    p_size_bytes: bytes.length,
    p_sha256: createHash("sha256").update(bytes).digest("hex"),
  });
  if (checked.error) {
    await deleteRefused(ctx, data.fileId);
    fromDocumentDbError(checked.error);
  }
  const { data: id, error } = await ctx.supabase.rpc("add_worker_document", {
    p_organisation_id: ctx.organisationId,
    p_worker_id: data.workerId,
    p_type_id: data.typeId,
    p_file_id: data.fileId,
    p_issued_on: data.issuedOn ?? undefined,
    p_expires_on: data.expiresOn ?? undefined,
    p_replaces: own ? undefined : (data.replaces ?? undefined),
    p_own: own,
  });
  if (error) {
    // Nothing was recorded: the file and the paper go on together or not at all.
    await deleteRefused(ctx, data.fileId);
    fromDocumentDbError(error);
  }
  return { id: id! };
}

export const startDocumentUploadSpec: MutationSpec<
  typeof startDocumentUploadSchema,
  StartedDocumentUpload
> = {
  area: "people",
  module: "people",
  schema: startDocumentUploadSchema,
  roles: STAFF_DOCUMENT_MANAGERS,
  run: (ctx) => startDocumentUpload(ctx, ctx.data, false),
};

export const addDocumentSpec: MutationSpec<typeof addDocumentSchema, { id: string }> = {
  area: "people",
  module: "people",
  schema: addDocumentSchema,
  roles: STAFF_DOCUMENT_MANAGERS,
  run: (ctx) => addDocument(ctx, ctx.data, false),
};

// ---------------------------------------------------------------------------
// Checking, correcting, asking
// ---------------------------------------------------------------------------

export interface PersonNotice {
  organisationId: string;
  workerId: string;
  itemId: string;
}

export const checkDocumentSchema = z.discriminatedUnion("accept", [
  z.object({
    accept: z.literal("yes"),
    documentId: z.uuid(),
    issuedOn: optionalDate,
    expiresOn: optionalDate,
    replaces: optionalId,
  }),
  z.object({
    accept: z.literal("no"),
    documentId: z.uuid(),
    reason: reason("Say why it isn't accepted. They will read this."),
  }),
]);

/** Accepts or turns down a person's own upload. Never one's own, nor one the checker sent (MLSD7). */
export const checkDocumentSpec: MutationSpec<
  typeof checkDocumentSchema,
  { rejected: PersonNotice | null }
> = {
  area: "people",
  module: "people",
  schema: checkDocumentSchema,
  roles: STAFF_DOCUMENT_MANAGERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: done, error } = await supabase.rpc("check_worker_document", {
      p_organisation_id: organisationId,
      p_document_id: data.documentId,
      p_accept: data.accept === "yes",
      ...(data.accept === "yes"
        ? {
            p_issued_on: data.issuedOn ?? undefined,
            p_expires_on: data.expiresOn ?? undefined,
            p_replaces: data.replaces ?? undefined,
          }
        : { p_reason: data.reason }),
    });
    if (error) fromDocumentDbError(error);
    const row = z
      .object({ status: z.string(), worker_id: z.uuid().optional(), item_id: z.uuid().optional() })
      .parse(done);
    return {
      rejected:
        row.worker_id && row.item_id
          ? { organisationId, workerId: row.worker_id, itemId: row.item_id }
          : null,
    };
  },
};

export const correctDocumentSchema = z
  .object({
    documentId: z.uuid(),
    kind: z.enum(WRONG_KINDS, "Say what is wrong with it."),
    reason: reason("Say what happened."),
    toWorkerId: optionalId,
    toTypeId: optionalId,
    issuedOn: optionalDate,
    expiresOn: optionalDate,
  })
  .refine((v) => v.kind !== "wrong_person" || v.toWorkerId !== null, {
    message: "Choose the person it belongs to.",
    path: ["toWorkerId"],
  });

/**
 * "Something is wrong with it": the entry closes at once, and a new one is made on the right person, or
 * with the right type or dates. Owner, super admin and HR.
 */
export const correctDocumentSpec: MutationSpec<
  typeof correctDocumentSchema,
  { movedTo: string | null }
> = {
  area: "people",
  module: "people",
  schema: correctDocumentSchema,
  roles: STAFF_DOCUMENT_KEEPERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("correct_worker_document", {
      p_organisation_id: organisationId,
      p_document_id: data.documentId,
      p_kind: data.kind,
      p_reason: data.reason,
      p_to_worker_id: data.kind === "wrong_person" ? (data.toWorkerId ?? undefined) : undefined,
      p_to_type_id: data.kind === "wrong_file" ? undefined : (data.toTypeId ?? undefined),
      p_issued_on: data.kind === "wrong_file" ? undefined : (data.issuedOn ?? undefined),
      p_expires_on: data.kind === "wrong_file" ? undefined : (data.expiresOn ?? undefined),
    });
    if (error) fromDocumentDbError(error);
    return { movedTo: data.kind === "wrong_person" ? data.toWorkerId : null };
  },
};

export const requestDocumentsSchema = z.object({
  workerIds: idList(200, "Choose who to ask."),
  typeIds: idList(10, "Choose what to ask for."),
});

const askedSchema = z.array(
  z.object({
    worker_id: z.uuid(),
    status: z.enum(["sent", "asked", "capped", "left", "own"]),
    item_id: z.uuid().optional(),
    asked: z.number().optional(),
  }),
);

export interface AskedResult {
  sent: PersonNotice[];
  already: number;
  capped: number;
  skipped: number;
}

/** "Ask for it": one inbox item a person, and an email after. */
export const requestDocumentsSpec: MutationSpec<typeof requestDocumentsSchema, AskedResult> = {
  area: "people",
  module: "people",
  schema: requestDocumentsSchema,
  roles: STAFF_DOCUMENT_MANAGERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: raw, error } = await supabase.rpc("request_worker_documents", {
      p_organisation_id: organisationId,
      p_worker_ids: data.workerIds,
      p_type_ids: data.typeIds,
    });
    if (error) fromDocumentDbError(error);
    const rows = askedSchema.parse(raw);
    const count = (status: string) => rows.filter((r) => r.status === status).length;
    return {
      sent: rows.flatMap((r) =>
        r.status === "sent" && r.item_id
          ? [{ organisationId, workerId: r.worker_id, itemId: r.item_id }]
          : [],
      ),
      already: count("asked"),
      capped: count("capped"),
      skipped: count("left") + count("own"),
    };
  },
};

/** "Asked 4 people. 1 was asked in the last 3 days or has sent it." */
export function askedMessage(r: AskedResult): string {
  const people = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;
  return [
    `Asked ${people(r.sent.length)}.`,
    r.already > 0
      ? `${people(r.already)} ${r.already === 1 ? "was" : "were"} asked in the last 3 days, or sent it already.`
      : "",
    r.capped > 0 ? `${people(r.capped)} had 3 notices today.` : "",
    r.skipped > 0 ? `${people(r.skipped)} can't be asked.` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

export const cancelDocumentRequestSchema = z.object({ requestId: z.uuid() });

export const cancelDocumentRequestSpec: MutationSpec<typeof cancelDocumentRequestSchema, null> = {
  area: "people",
  module: "people",
  schema: cancelDocumentRequestSchema,
  roles: STAFF_DOCUMENT_MANAGERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("cancel_worker_document_request", {
      p_organisation_id: organisationId,
      p_request_id: data.requestId,
    });
    if (error) fromDocumentDbError(error);
    return null;
  },
};

// ---------------------------------------------------------------------------
// Opening one
// ---------------------------------------------------------------------------

export const openDocumentSchema = z.object({ documentId: z.uuid() });

/** The database checks the person and writes the audit row; the link then works for 60 seconds, for them. */
export async function openDocument(
  ctx: DocumentWriteContext,
  documentId: string,
  own: boolean,
): Promise<{ url: string }> {
  const { error } = await ctx.supabase.rpc("open_worker_document", {
    p_organisation_id: ctx.organisationId,
    p_document_id: documentId,
    p_own: own,
  });
  if (error) fromDocumentDbError(error);
  return {
    url: signedDocumentLink({
      organisationId: ctx.organisationId,
      userId: ctx.userId,
      documentId,
      own,
    }),
  };
}

export const openDocumentSpec: MutationSpec<typeof openDocumentSchema, { url: string }> = {
  area: "people",
  module: "people",
  schema: openDocumentSchema,
  roles: STAFF_DOCUMENT_READERS,
  run: (ctx) => openDocument(ctx, ctx.data.documentId, false),
};

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

const listOf = (v: unknown) => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

export const saveDocumentTypeSchema = z
  .object({
    typeId: optionalId,
    name: z
      .string("Name the document.")
      .trim()
      .min(1, "Name the document.")
      .max(60, "Keep the name to 60 characters.")
      .regex(/^[^\p{Cc}<>]*$/u, "Use plain text.")
      .refine((v) => !/(:\/\/|www\.)/i.test(v), "Leave web addresses out."),
    access: z.enum(DOCUMENT_ACCESS, "Choose who opens it."),
    needsExpiry: flag,
    requiredOf: z.enum(REQUIRED_OF, "Choose who must have it."),
    categories: z.preprocess(listOf, z.array(z.string().refine(isWorkerCategory))),
    departmentIds: z.preprocess(listOf, z.array(z.uuid()).max(100)),
    warnDays: z.coerce
      .number("Say how many days before to warn.")
      .int("Use whole days.")
      .min(1, "Warn 1 to 180 days before.")
      .max(180, "Warn 1 to 180 days before."),
    /** How many files the person was told this opens. */
    filesSeen: z.preprocess(blankToNull, z.coerce.number().int().min(0).nullable().default(null)),
  })
  .refine((v) => v.requiredOf !== "categories" || v.categories.length > 0, {
    message: "Choose at least one category.",
    path: ["categories"],
  })
  .refine((v) => v.requiredOf !== "departments" || v.departmentIds.length > 0, {
    message: "Choose at least one department.",
    path: ["departmentIds"],
  });

export type SavedDocumentType = { saved: true; id: string } | { saved: false; opens: number };

/**
 * Adds or changes a type. Letting more people in comes back with how many files that opens, and is saved
 * only when the person confirms that number (MLSD8).
 */
export const saveDocumentTypeSpec: MutationSpec<typeof saveDocumentTypeSchema, SavedDocumentType> =
  {
    area: "people",
    module: "people",
    schema: saveDocumentTypeSchema,
    roles: STAFF_DOCUMENT_KEEPERS,
    run: async ({ supabase, organisationId, data }) => {
      const flags = accessFlags(data.access);
      const { data: id, error } = await supabase.rpc("save_document_type", {
        p_organisation_id: organisationId,
        p_type_id: data.typeId ?? undefined,
        p_name: data.name,
        p_restricted: flags.restricted,
        p_hr_only: flags.hrOnly,
        p_manager_reads: flags.managerReads,
        p_needs_expiry: data.needsExpiry,
        p_required_of: data.requiredOf,
        p_required_categories: data.requiredOf === "categories" ? data.categories : undefined,
        p_required_department_ids:
          data.requiredOf === "departments" ? data.departmentIds : undefined,
        p_warn_days: data.warnDays,
        p_files_seen: data.filesSeen ?? undefined,
      });
      if (error?.code === "MLSD8") return { saved: false, opens: Number(error.details) || 0 };
      if (error) fromDocumentDbError(error);
      return { saved: true, id: id! };
    },
  };

export const archiveDocumentTypeSchema = z.object({ typeId: z.uuid(), archive: flag });

export const archiveDocumentTypeSpec: MutationSpec<typeof archiveDocumentTypeSchema, null> = {
  area: "people",
  module: "people",
  schema: archiveDocumentTypeSchema,
  roles: STAFF_DOCUMENT_KEEPERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("archive_document_type", {
      p_organisation_id: organisationId,
      p_type_id: data.typeId,
      p_archive: data.archive,
    });
    if (error) fromDocumentDbError(error);
    return null;
  },
};

export const findPersonSchema = z.object({
  text: z.string().trim().min(2, "Type a name or a staff ID.").max(80),
});

export interface FoundPerson {
  id: string;
  name: string;
  staffId: string;
}

/** The person a wrong upload belongs to, by name or staff ID: up to 8, leavers too. */
export const findDocumentPersonSpec: MutationSpec<typeof findPersonSchema, FoundPerson[]> = {
  area: "people",
  module: "people",
  schema: findPersonSchema,
  roles: STAFF_DOCUMENT_KEEPERS,
  run: async ({ supabase, organisationId, data }) => {
    // Letters, digits, spaces, hyphens and apostrophes only: nothing that means something in a filter.
    const words = data.text
      .replace(/[^\p{L}\p{N}\s'-]/gu, " ")
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 3);
    if (words.length === 0) return [];
    let query = supabase
      .from("workers")
      .select("id, first_name, last_name, staff_id")
      .eq("organisation_id", organisationId);
    for (const w of words) {
      query = query.or(`first_name.ilike.%${w}%,last_name.ilike.%${w}%,staff_id.ilike.%${w}%`);
    }
    const { data: rows, error } = await query.order("last_name").order("first_name").limit(8);
    if (error) throw new Error(`Could not search people (${error.code})`);
    return (rows ?? []).map((r) => ({
      id: r.id,
      name: `${r.first_name} ${r.last_name}`.trim(),
      staffId: r.staff_id,
    }));
  },
};
