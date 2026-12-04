import "server-only";

import { createHash, randomUUID } from "node:crypto";

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import {
  DOCUMENT_TYPES,
  checkUploadedBytes,
  extensionOf,
  sanitiseFileName,
  MAX_DOCUMENT_BYTES,
  type DocumentExt,
} from "@/lib/contract-documents";
import { CERTIFICATE_NUMBER, numberLast4 } from "@/lib/certificates/expiry";
import {
  CERTIFICATES_BUCKET,
  CERTIFICATE_EDITORS,
  CERTIFICATE_SECTORS,
  findPreset,
} from "@/lib/certificates/presets";
import { encryptPiiForDb } from "@/server/crypto/pii";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import { createAdminSupabase } from "@/server/supabase/admin";
import type { Database } from "@/types/db";

/**
 * Certificates and licences (slice L2.16; docs/LIRA.md "What L2.16 built").
 *
 * - Types and role requirements: owner, super admin, admin, HR and ops managers, on Settings >
 *   Certificates, through `mutate()` with their own client (RLS, the row audit trigger).
 * - A certificate is added in two steps. Start: a signed upload token for one exact path in the
 *   private `certificates` bucket ({organisation_id}/{worker_id}/{file_id}.{ext}), made with the
 *   secret key after an RLS-checked read of the worker. The browser uploads there. Add: the
 *   server reads the object back, checks its type from its magic bytes and its size, works out its
 *   sha256 and records the file with the secret key (`record_certificate_file`, naming the person
 *   it verified); then the person's own call (`add_worker_certificate`) adds the certificate,
 *   which replaces the active one of the same type. A refused file is deleted.
 * - The number is sealed here for `worker_certificates.number_enc` of the new row id (rule 9);
 *   only its last four characters are stored in clear. It never reaches a log, the audit log or
 *   Lira.
 * - Managers and the worker (the worker app, own-certificate-actions.ts) share the same steps
 *   (`startUpload`, `addCertificate`), with the organisation and worker taken from a verified
 *   session, never from the form for the worker.
 */

type Client = SupabaseClient<Database>;

export interface CertificateWriteContext {
  supabase: Client;
  organisationId: string;
  userId: string;
}

const NO_CONTROL = /^[^\p{Cc}<>]*$/u;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const optionalDate = z.preprocess(
  (v) => (typeof v === "string" && v.trim() === "" ? null : v),
  z.string().trim().regex(ISO_DATE, "Use a date like 2027-01-12.").nullable().default(null),
);

const boolField = z.preprocess(
  (v) => v === true || v === "on" || v === "true" || v === "yes",
  z.boolean(),
);

// ---------------------------------------------------------------------------
// Refusals
// ---------------------------------------------------------------------------

export function fromCertificateDbError(error: PostgrestError): never {
  const text = `${error.message} ${error.details ?? ""}`;
  if (error.code === "42501") {
    throw new MutationError("forbidden", "Your role can't make this change.");
  }
  if (error.code === "23505" && text.includes("certificate_types_active_name_key")) {
    const message = "A certificate type with this name already exists.";
    throw new MutationError("invalid", message, { name: message });
  }
  if (error.code === "23505" && text.includes("certificate_role_requirements_once")) {
    const message = "That role already needs this certificate.";
    throw new MutationError("invalid", message, { role: message });
  }
  if (error.code === "MLAR1") throw new MutationError("forbidden", error.message);
  if (error.code === "MLCFA") throw new MutationError("forbidden", error.message);
  if (/^MLCF[1-9]$/.test(error.code) || error.code === "22023") {
    throw new MutationError("invalid", error.message);
  }
  if (error.code === "23514") {
    throw new MutationError("invalid", "Check the details: something isn't allowed there.");
  }
  throw new Error(`Database refused the change (${error.code}): ${error.message}`);
}

// ---------------------------------------------------------------------------
// Types and role requirements
// ---------------------------------------------------------------------------

const typeName = z
  .string("Name the certificate.")
  .trim()
  .min(1, "Name the certificate.")
  .max(80, "Keep the name to 80 characters.")
  .regex(NO_CONTROL, "Use plain text.")
  .refine((v) => !/(:\/\/|www\.)/i.test(v), "Leave web addresses out.");

const warnDays = z.coerce
  .number("Say how many days before expiry to warn.")
  .int("Use whole days.")
  .min(1, "Warn 1 to 180 days before.")
  .max(180, "Warn 1 to 180 days before.");

export const createCertificateTypeSchema = z.object({
  name: typeName,
  sector: z.enum(CERTIFICATE_SECTORS).default("other"),
  needsNumber: boolField,
  needsFile: boolField,
  warnDays: warnDays.default(30),
});

export const updateCertificateTypeSchema = createCertificateTypeSchema.extend({
  typeId: z.uuid(),
});

export const archiveCertificateTypeSchema = z.object({
  typeId: z.uuid(),
  archive: boolField,
});

export const addPresetSchema = z.object({ presetId: z.string().trim().min(1).max(40) });

export const roleRequirementSchema = z.object({
  typeId: z.uuid(),
  role: z
    .string("Name the role, as on the posts.")
    .trim()
    .min(1, "Name the role, as on the posts.")
    .max(80, "Keep the role to 80 characters.")
    .regex(NO_CONTROL, "Use plain text."),
});

export const removeRoleRequirementSchema = z.object({ requirementId: z.uuid() });

export const createCertificateTypeSpec: MutationSpec<
  typeof createCertificateTypeSchema,
  { id: string }
> = {
  area: "people",
  module: "people",
  schema: createCertificateTypeSchema,
  roles: CERTIFICATE_EDITORS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: row, error } = await supabase
      .from("certificate_types")
      .insert({
        organisation_id: organisationId,
        name: data.name,
        sector: data.sector,
        needs_number: data.needsNumber,
        needs_file: data.needsFile,
        warn_days: data.warnDays,
      })
      .select("id")
      .single();
    if (error) fromCertificateDbError(error);
    return { id: row.id };
  },
};

export const updateCertificateTypeSpec: MutationSpec<
  typeof updateCertificateTypeSchema,
  { id: string }
> = {
  area: "people",
  module: "people",
  schema: updateCertificateTypeSchema,
  roles: CERTIFICATE_EDITORS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: row, error } = await supabase
      .from("certificate_types")
      .update({
        name: data.name,
        sector: data.sector,
        needs_number: data.needsNumber,
        needs_file: data.needsFile,
        warn_days: data.warnDays,
      })
      .eq("organisation_id", organisationId)
      .eq("id", data.typeId)
      .select("id")
      .maybeSingle();
    if (error) fromCertificateDbError(error);
    if (!row) throw new MutationError("invalid", "That certificate type wasn't found.");
    return { id: row.id };
  },
};

export const archiveCertificateTypeSpec: MutationSpec<
  typeof archiveCertificateTypeSchema,
  { id: string }
> = {
  area: "people",
  module: "people",
  schema: archiveCertificateTypeSchema,
  roles: CERTIFICATE_EDITORS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: row, error } = await supabase
      .from("certificate_types")
      .update({ status: data.archive ? "archived" : "active" })
      .eq("organisation_id", organisationId)
      .eq("id", data.typeId)
      .select("id")
      .maybeSingle();
    if (error) fromCertificateDbError(error);
    if (!row) throw new MutationError("invalid", "That certificate type wasn't found.");
    return { id: row.id };
  },
};

/**
 * Adds a starter list's types the company doesn't have yet (by name, without case), and its
 * suggested roles. Types it already has are left as they are.
 */
export const addCertificatePresetSpec: MutationSpec<
  typeof addPresetSchema,
  { added: number; kept: number }
> = {
  area: "people",
  module: "people",
  schema: addPresetSchema,
  roles: CERTIFICATE_EDITORS,
  run: async ({ supabase, organisationId, data }) => {
    const preset = findPreset(data.presetId);
    if (!preset) throw new MutationError("invalid", "That starter list wasn't found.");
    const { data: existing, error } = await supabase
      .from("certificate_types")
      .select("id, name")
      .eq("organisation_id", organisationId)
      .eq("status", "active");
    if (error) fromCertificateDbError(error);
    const byName = new Map((existing ?? []).map((t) => [t.name.toLowerCase(), t.id]));
    let added = 0;
    for (const t of preset.types) {
      let id = byName.get(t.name.toLowerCase());
      if (!id) {
        const inserted = await supabase
          .from("certificate_types")
          .insert({
            organisation_id: organisationId,
            name: t.name,
            sector: preset.sector,
            needs_number: t.needsNumber,
            needs_file: t.needsFile,
            warn_days: t.warnDays,
          })
          .select("id")
          .single();
        if (inserted.error) fromCertificateDbError(inserted.error);
        id = inserted.data.id;
        byName.set(t.name.toLowerCase(), id);
        added += 1;
      }
      for (const role of t.roles) {
        const req = await supabase.from("certificate_role_requirements").insert({
          organisation_id: organisationId,
          certificate_type_id: id,
          role_label: role,
        });
        if (req.error && req.error.code !== "23505") fromCertificateDbError(req.error);
      }
    }
    return { added, kept: preset.types.length - added };
  },
};

export const addRoleRequirementSpec: MutationSpec<typeof roleRequirementSchema, { id: string }> = {
  area: "people",
  module: "people",
  schema: roleRequirementSchema,
  roles: CERTIFICATE_EDITORS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: row, error } = await supabase
      .from("certificate_role_requirements")
      .insert({
        organisation_id: organisationId,
        certificate_type_id: data.typeId,
        role_label: data.role,
      })
      .select("id")
      .single();
    if (error) fromCertificateDbError(error);
    return { id: row.id };
  },
};

export const removeRoleRequirementSpec: MutationSpec<
  typeof removeRoleRequirementSchema,
  { id: string }
> = {
  area: "people",
  module: "people",
  schema: removeRoleRequirementSchema,
  roles: CERTIFICATE_EDITORS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: row, error } = await supabase
      .from("certificate_role_requirements")
      .delete()
      .eq("organisation_id", organisationId)
      .eq("id", data.requirementId)
      .select("id")
      .maybeSingle();
    if (error) fromCertificateDbError(error);
    if (!row) throw new MutationError("invalid", "That requirement wasn't found.");
    return { id: row.id };
  },
};

// ---------------------------------------------------------------------------
// Adding a certificate: start the upload, then add
// ---------------------------------------------------------------------------

export const startUploadSchema = z.object({
  workerId: z.uuid(),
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

export interface StartedUpload {
  fileId: string;
  path: string;
  token: string;
  fileExt: DocumentExt;
  contentType: string;
}

export const addCertificateSchema = z.object({
  workerId: z.uuid(),
  typeId: z.uuid("Choose the certificate."),
  number: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? null : v),
    z
      .string()
      .trim()
      .regex(CERTIFICATE_NUMBER, "Use the number as printed: letters, digits, / or -.")
      .nullable()
      .default(null),
  ),
  issuedOn: optionalDate,
  expiresOn: optionalDate,
  fileId: z.uuid().nullable().default(null),
  fileExt: z.enum(["pdf", "png", "jpg"]).nullable().default(null),
  fileName: z.string().trim().max(255).nullable().default(null),
});

export type AddCertificateInput = z.output<typeof addCertificateSchema>;

/** The worker as the person reads them (RLS), or a refusal. */
async function readableWorker(ctx: CertificateWriteContext, workerId: string): Promise<void> {
  const { data, error } = await ctx.supabase
    .from("workers")
    .select("id, status")
    .eq("organisation_id", ctx.organisationId)
    .eq("id", workerId)
    .maybeSingle();
  if (error) throw new Error(`Could not read the person (${error.code})`);
  if (!data) throw new MutationError("invalid", "That person wasn't found.");
  if (data.status === "ended") throw new MutationError("invalid", "That person has left.");
}

/** Files a person may record in 24 hours (record_certificate_file's MLCF7). */
export const MAX_CERTIFICATE_FILES_A_DAY = 20;

/**
 * Step 1: where the browser uploads the file. Changes no row. Refused once the person has
 * recorded 20 files in 24 hours (security review M2), so a person at the cap can't keep filling
 * the bucket with uploads the database would refuse anyway. Counted with the secret key, because
 * the database's cap counts the person's files in every company, some of which they may no
 * longer read.
 */
export async function startUpload(
  ctx: CertificateWriteContext,
  data: z.output<typeof startUploadSchema>,
): Promise<StartedUpload> {
  const fileExt = extensionOf(data.fileName);
  if (!fileExt) throw new MutationError("invalid", "Upload a PDF, PNG or JPEG file.");
  await readableWorker(ctx, data.workerId);
  const admin = createAdminSupabase();
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const { count, error: countError } = await admin
    .from("certificate_files")
    .select("id", { count: "exact", head: true })
    .eq("uploaded_by", ctx.userId)
    .gt("created_at", since);
  if (countError) throw new Error(`Could not count certificate files (${countError.code})`);
  if ((count ?? 0) >= MAX_CERTIFICATE_FILES_A_DAY) {
    throw new MutationError(
      "invalid",
      `That's ${MAX_CERTIFICATE_FILES_A_DAY} certificate files today. Try again tomorrow.`,
    );
  }
  const fileId = randomUUID();
  const path = `${ctx.organisationId}/${data.workerId}/${fileId}.${fileExt}`;
  const { data: signed, error } = await admin.storage
    .from(CERTIFICATES_BUCKET)
    .createSignedUploadUrl(path);
  if (error || !signed) throw new Error("Could not prepare the certificate upload");
  return { fileId, path, token: signed.token, fileExt, contentType: DOCUMENT_TYPES[fileExt].mime };
}

/**
 * The refusals of record_certificate_file after which the upload is deleted at once (security
 * review M2): the role (42501), the area (MLAR1), a person who has left (MLCF3), the daily cap
 * (MLCF7) and an object that doesn't match (MLCF8). A failed magic-byte check deletes it too.
 */
export const DELETE_UPLOAD_ON = new Set(["42501", "MLAR1", "MLCF3", "MLCF7", "MLCF8"]);

/**
 * Deletes a refused upload, but never one a certificate_files row names: a path someone else
 * already recorded (a replayed file id) keeps its object. Anything missed here is swept daily.
 */
export async function deleteRefusedFile(path: string): Promise<void> {
  try {
    const admin = createAdminSupabase();
    const { data: recorded, error: readError } = await admin
      .from("certificate_files")
      .select("id")
      .eq("storage_path", path)
      .maybeSingle();
    if (readError) throw readError;
    if (recorded) return;
    const { error } = await admin.storage.from(CERTIFICATES_BUCKET).remove([path]);
    if (error) throw error;
  } catch (cause) {
    console.error(
      "certificates.cleanup_failed:",
      cause instanceof Error ? cause.name : "unknown error",
    );
  }
}

/** Step 2: check and record the file (if any), then add the certificate as the person. */
export async function addCertificate(
  ctx: CertificateWriteContext,
  data: AddCertificateInput,
): Promise<{ id: string }> {
  await readableWorker(ctx, data.workerId);
  if (data.fileId) {
    if (!data.fileExt) throw new MutationError("invalid", "Choose the file again.");
    const path = `${ctx.organisationId}/${data.workerId}/${data.fileId}.${data.fileExt}`;
    const admin = createAdminSupabase();
    const download = await admin.storage.from(CERTIFICATES_BUCKET).download(path);
    if (download.error || !download.data) {
      throw new MutationError("invalid", "The file didn't arrive. Choose it again.");
    }
    const bytes = new Uint8Array(await download.data.arrayBuffer());
    const check = checkUploadedBytes(bytes, data.fileExt);
    if (!check.ok) {
      await deleteRefusedFile(path);
      throw new MutationError("invalid", check.message);
    }
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const { error } = await admin.rpc("record_certificate_file", {
      p_organisation_id: ctx.organisationId,
      p_worker_id: data.workerId,
      p_file_id: data.fileId,
      p_actor: ctx.userId,
      p_file_ext: data.fileExt,
      p_file_name: sanitiseFileName(data.fileName ?? "certificate", data.fileExt),
      p_size_bytes: bytes.length,
      p_sha256: sha256,
    });
    if (error) {
      if (DELETE_UPLOAD_ON.has(error.code)) await deleteRefusedFile(path);
      fromCertificateDbError(error);
    }
  }

  const id = randomUUID();
  const sealed = data.number
    ? encryptPiiForDb(data.number, {
        organisationId: ctx.organisationId,
        table: "worker_certificates",
        column: "number_enc",
        rowId: id,
      })
    : null;
  const last4 = data.number ? numberLast4(data.number) : null;
  const { data: added, error } = await ctx.supabase.rpc("add_worker_certificate", {
    p_organisation_id: ctx.organisationId,
    p_certificate_id: id,
    p_worker_id: data.workerId,
    p_certificate_type_id: data.typeId,
    p_number_enc: sealed as unknown as string,
    p_number_last4: last4 as unknown as string,
    p_issued_on: data.issuedOn as unknown as string,
    p_expires_on: data.expiresOn as unknown as string,
    p_file_id: data.fileId as unknown as string,
  });
  if (error) fromCertificateDbError(error);
  return { id: added ?? id };
}

export const startCertificateUploadSpec: MutationSpec<typeof startUploadSchema, StartedUpload> = {
  area: "people",
  module: "people",
  schema: startUploadSchema,
  roles: CERTIFICATE_EDITORS,
  run: ({ supabase, organisationId, userId, data }) =>
    startUpload({ supabase, organisationId, userId }, data),
};

export const addCertificateSpec: MutationSpec<typeof addCertificateSchema, { id: string }> = {
  area: "people",
  module: "people",
  schema: addCertificateSchema,
  roles: CERTIFICATE_EDITORS,
  run: ({ supabase, organisationId, userId, data }) =>
    addCertificate({ supabase, organisationId, userId }, data),
};

export const removeCertificateSchema = z.object({
  certificateId: z.uuid(),
  reason: z
    .string("Say why it is being removed.")
    .trim()
    .min(1, "Say why it is being removed.")
    .max(500, "Keep the reason to 500 characters.")
    .regex(NO_CONTROL, "Use plain text."),
});

export const removeCertificateSpec: MutationSpec<typeof removeCertificateSchema, null> = {
  area: "people",
  module: "people",
  schema: removeCertificateSchema,
  roles: CERTIFICATE_EDITORS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("remove_worker_certificate", {
      p_organisation_id: organisationId,
      p_certificate_id: data.certificateId,
      p_reason: data.reason,
    });
    if (error) fromCertificateDbError(error);
    return null;
  },
};

// ---------------------------------------------------------------------------
// Checking a worker's own upload (owner decision, 4 Dec 2026)
// ---------------------------------------------------------------------------

export const confirmCertificateSchema = z.object({ certificateId: z.uuid() });

/**
 * "Confirm": a worker's own upload, waiting for a check, becomes their certificate of its type
 * and replaces the one before. Editors only, never one's own (MLCFA); the row trigger audits it.
 */
export const confirmCertificateSpec: MutationSpec<typeof confirmCertificateSchema, null> = {
  area: "people",
  module: "people",
  schema: confirmCertificateSchema,
  roles: CERTIFICATE_EDITORS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("confirm_worker_certificate", {
      p_organisation_id: organisationId,
      p_certificate_id: data.certificateId,
    });
    if (error) fromCertificateDbError(error);
    return null;
  },
};

export const rejectCertificateSchema = z.object({
  certificateId: z.uuid(),
  reason: z
    .string("Say why it isn't accepted.")
    .trim()
    .min(1, "Say why it isn't accepted.")
    .max(500, "Keep the reason to 500 characters.")
    .regex(NO_CONTROL, "Use plain text."),
});

/** "Reject": the upload isn't accepted; the worker sees the reason and the one before stays. */
export const rejectCertificateSpec: MutationSpec<typeof rejectCertificateSchema, null> = {
  area: "people",
  module: "people",
  schema: rejectCertificateSchema,
  roles: CERTIFICATE_EDITORS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("reject_worker_certificate", {
      p_organisation_id: organisationId,
      p_certificate_id: data.certificateId,
      p_reason: data.reason,
    });
    if (error) fromCertificateDbError(error);
    return null;
  },
};

// ---------------------------------------------------------------------------
// Renewal reminders
// ---------------------------------------------------------------------------

export const remindCertificatesSchema = z.object({
  certificateIds: z.preprocess(
    (v) => (typeof v === "string" ? v.split(",").filter(Boolean) : v),
    z.array(z.uuid()).min(1, "Choose who to remind.").max(30, "Remind at most 30 at a time."),
  ),
});

export interface ReminderOutcome {
  certificateId: string;
  status: "sent" | "recent" | "capped" | "not_current" | "unsendable";
  workerId?: string;
  itemId?: string;
  title?: string;
  body?: string;
}

export interface RemindResult {
  outcomes: ReminderOutcome[];
  sent: number;
  recent: number;
  /** Workers who already had 3 reminders in 24 hours. */
  capped: number;
  skipped: number;
}

const outcomeSchema = z.object({
  certificate_id: z.uuid(),
  status: z.enum(["sent", "recent", "capped", "not_current", "unsendable"]),
  worker_id: z.uuid().optional(),
  item_id: z.uuid().optional(),
  title: z.string().optional(),
  body: z.string().optional(),
});

/**
 * "Remind to renew": one fixed inbox message per certificate (and an email after, from the
 * action's `after()` or Lira's follow step), at most once in 7 days per certificate, enforced by
 * the database. Used by the Certificates list, the person page and Lira's `credentials.remind`.
 */
export const remindCertificatesSpec: MutationSpec<typeof remindCertificatesSchema, RemindResult> = {
  area: "people",
  module: "people",
  schema: remindCertificatesSchema,
  roles: CERTIFICATE_EDITORS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: raw, error } = await supabase.rpc("remind_certificate_renewals", {
      p_organisation_id: organisationId,
      p_certificate_ids: data.certificateIds,
    });
    if (error) fromCertificateDbError(error);
    const rows = z.array(outcomeSchema).parse(raw ?? []);
    const outcomes: ReminderOutcome[] = rows.map((r) => ({
      certificateId: r.certificate_id,
      status: r.status,
      ...(r.worker_id ? { workerId: r.worker_id } : {}),
      ...(r.item_id ? { itemId: r.item_id } : {}),
      ...(r.title ? { title: r.title } : {}),
      ...(r.body ? { body: r.body } : {}),
    }));
    const sent = outcomes.filter((o) => o.status === "sent").length;
    const recent = outcomes.filter((o) => o.status === "recent").length;
    const capped = outcomes.filter((o) => o.status === "capped").length;
    return { outcomes, sent, recent, capped, skipped: outcomes.length - sent - recent - capped };
  },
};

/** The sentence after a reminder: "Reminded 3 · 1 reminded in the last 7 days". */
export function remindMessage(r: RemindResult): string {
  const parts = [`Reminded ${r.sent}`];
  if (r.recent > 0) parts.push(`${r.recent} already reminded in the last 7 days`);
  if (r.capped > 0) parts.push(`${r.capped} held back: 3 reminders a person a day`);
  if (r.skipped > 0) parts.push(`${r.skipped} not current any more`);
  return parts.join(" · ");
}
