import "server-only";

import { createHash, randomUUID } from "node:crypto";

import type { PostgrestError } from "@supabase/supabase-js";
import { z } from "zod";

import { sanitiseFileName, sniffDocumentType } from "@/lib/contract-documents";
import { CV_BUCKET, HIRING_ROLES, MAX_CV_BYTES, STAGES } from "@/lib/hiring";
import { refusalText } from "@/lib/refusals";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import { createAdminSupabase } from "@/server/supabase/admin";

import { applicationPageUnlocked } from "./application-public";

/**
 * Openings and applicants (slice 5.4a; docs/PHASE_12_WAVE_5.md). Each change is one call to a database
 * function, which checks who, the switch and the step. Nothing here reaches pay, and nothing reaches Lira.
 * Logs carry error names only, never a name, an address or a file.
 */
const blankToNull = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);
const optional = <T extends z.ZodType>(inner: T) =>
  z.preprocess(blankToNull, inner.nullable().default(null));
const text = (max: number) => z.string().trim().max(max, `Keep it to ${max} characters.`);

export function fromHiringDbError(error: PostgrestError): never {
  if (["42501", "MLAR1", "MLHG0", "MLHG4"].includes(error.code)) {
    throw new MutationError("forbidden", error.message);
  }
  if (error.code === "23514") {
    throw new MutationError(
      "invalid",
      "Check the details: a long number or something else there isn't allowed.",
    );
  }
  if (/^(MLHG[12356]|22023)$/.test(error.code)) {
    throw new MutationError("invalid", error.message);
  }
  if (error.code === "23505") {
    throw new MutationError(
      "invalid",
      "Somebody with that email address is already on this opening.",
    );
  }
  const words = refusalText(error.code);
  if (words) throw new MutationError("invalid", words, {}, { cause: error });
  throw new Error(`Database refused the change (${error.code})`);
}

export const openingSchema = z.object({
  openingId: optional(z.uuid()),
  title: text(100).min(1, "Name the job."),
  description: optional(text(4000)),
  departmentId: optional(z.uuid()),
  siteId: optional(z.uuid()),
  positions: z.coerce.number("Type a number.").int().min(1, "1 or more.").max(1000).default(1),
});

export const saveOpeningSpec: MutationSpec<typeof openingSchema, { id: string }> = {
  area: "people",
  module: "people",
  schema: openingSchema,
  roles: HIRING_ROLES,
  run: async ({ supabase, organisationId, data }) => {
    const { data: id, error } = await supabase.rpc("save_job_opening", {
      p_organisation_id: organisationId,
      p_opening_id: data.openingId ?? undefined,
      p_title: data.title,
      p_description: data.description ?? undefined,
      p_department_id: data.departmentId ?? undefined,
      p_site_id: data.siteId ?? undefined,
      p_positions: data.positions,
    });
    if (error) fromHiringDbError(error);
    return { id: id! };
  },
};

export const openingStatusSchema = z.object({ openingId: z.uuid(), open: z.boolean() });
export const openingStatusSpec: MutationSpec<typeof openingStatusSchema, { decided: number }> = {
  area: "people",
  module: "people",
  schema: openingStatusSchema,
  roles: HIRING_ROLES,
  run: async ({ supabase, organisationId, data }) => {
    const { data: decided, error } = await supabase.rpc("set_job_opening_status", {
      p_organisation_id: organisationId,
      p_opening_id: data.openingId,
      p_open: data.open,
    });
    if (error) fromHiringDbError(error);
    return { decided: decided ?? 0 };
  },
};

const details = {
  firstName: text(100).min(1, "Type their first name."),
  lastName: text(100).min(1, "Type their last name."),
  email: optional(z.email("Check the email address.").max(254)),
  phone: optional(
    text(20).regex(/^\+?[0-9][0-9 ()-]{5,18}[0-9]$/, "Type a phone number, 7 digits or more."),
  ),
  summary: optional(text(2000)),
};

/** Slice 5.4b: an opening's public link, on or off. The database refuses "on" while it is locked. */
export const publicPageSchema = z.object({
  openingId: z.uuid(),
  on: z.boolean(),
  privacyEmail: optional(z.email("Check the email address.").max(254)),
  privacyUrl: optional(
    z
      .string()
      .trim()
      .max(300)
      .regex(
        /^https:\/\/[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+(\/[^\s<>"'\\]*)?$/,
        "Type a web address starting with https://.",
      ),
  ),
});
export const publicPageSpec: MutationSpec<typeof publicPageSchema, null> = {
  area: "people",
  module: "people",
  schema: publicPageSchema,
  roles: HIRING_ROLES,
  run: async ({ supabase, organisationId, data }) => {
    // The server's half of the lock; turning a link off always works.
    if (data.on && !data.privacyUrl) {
      throw new MutationError("invalid", "Add the web address of your full notice for applicants.");
    }
    if (data.on && !applicationPageUnlocked()) {
      throw new MutationError(
        "invalid",
        "The public application page is locked until the applicant notice is approved.",
      );
    }
    const { error } = await supabase.rpc("set_opening_public", {
      p_organisation_id: organisationId,
      p_opening_id: data.openingId,
      p_on: data.on,
      p_privacy_email: data.privacyEmail ?? undefined,
      p_privacy_url: data.privacyUrl ?? undefined,
    });
    if (error) fromHiringDbError(error);
    return null;
  },
};

export const addApplicantSchema = z.object({ openingId: z.uuid(), ...details });
export const addApplicantSpec: MutationSpec<typeof addApplicantSchema, { id: string }> = {
  area: "people",
  module: "people",
  schema: addApplicantSchema,
  roles: HIRING_ROLES,
  run: async ({ supabase, organisationId, data }) => {
    const { data: id, error } = await supabase.rpc("add_job_applicant", {
      p_organisation_id: organisationId,
      p_opening_id: data.openingId,
      p_first_name: data.firstName,
      p_last_name: data.lastName,
      p_email: data.email ?? undefined,
      p_phone: data.phone ?? undefined,
      p_summary: data.summary ?? undefined,
    });
    if (error) fromHiringDbError(error);
    return { id: id! };
  },
};

export const updateApplicantSchema = z.object({ applicantId: z.uuid(), ...details });
export const updateApplicantSpec: MutationSpec<typeof updateApplicantSchema, null> = {
  area: "people",
  module: "people",
  schema: updateApplicantSchema,
  roles: HIRING_ROLES,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("update_job_applicant", {
      p_organisation_id: organisationId,
      p_applicant_id: data.applicantId,
      p_first_name: data.firstName,
      p_last_name: data.lastName,
      p_email: data.email ?? undefined,
      p_phone: data.phone ?? undefined,
      p_summary: data.summary ?? undefined,
    });
    if (error) fromHiringDbError(error);
    return null;
  },
};

export const stageSchema = z.object({ applicantId: z.uuid(), stage: z.enum(STAGES) });
export const stageSpec: MutationSpec<typeof stageSchema, null> = {
  area: "people",
  module: "people",
  schema: stageSchema,
  roles: HIRING_ROLES,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("set_job_applicant_stage", {
      p_organisation_id: organisationId,
      p_applicant_id: data.applicantId,
      p_stage: data.stage,
    });
    if (error) fromHiringDbError(error);
    return null;
  },
};

export const holdSchema = z.object({ applicantId: z.uuid(), reason: optional(text(300)) });
export const holdSpec: MutationSpec<typeof holdSchema, null> = {
  area: "people",
  module: "people",
  schema: holdSchema,
  roles: HIRING_ROLES,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("set_job_applicant_hold", {
      p_organisation_id: organisationId,
      p_applicant_id: data.applicantId,
      p_reason: data.reason ?? undefined,
    });
    if (error) fromHiringDbError(error);
    return null;
  },
};

export const noteSchema = z.object({
  applicantId: z.uuid(),
  body: text(1000).min(1, "Write the note."),
});
export const noteSpec: MutationSpec<typeof noteSchema, null> = {
  area: "people",
  module: "people",
  schema: noteSchema,
  roles: HIRING_ROLES,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("add_job_applicant_note", {
      p_organisation_id: organisationId,
      p_applicant_id: data.applicantId,
      p_body: data.body,
    });
    if (error) fromHiringDbError(error);
    return null;
  },
};

export const deleteApplicantSchema = z.object({ applicantId: z.uuid() });
export const deleteApplicantSpec: MutationSpec<typeof deleteApplicantSchema, null> = {
  area: "people",
  module: "people",
  schema: deleteApplicantSchema,
  roles: HIRING_ROLES,
  run: async ({ supabase, organisationId, data }) => {
    // Read first: once the application is gone nothing says which file was its CV.
    const found = await supabase
      .from("job_applicants")
      .select("cv_path")
      .eq("organisation_id", organisationId)
      .eq("id", data.applicantId)
      .maybeSingle();
    const { error } = await supabase.rpc("delete_job_applicant", {
      p_organisation_id: organisationId,
      p_applicant_id: data.applicantId,
    });
    if (error) fromHiringDbError(error);
    const path = found.data?.cv_path;
    if (path) {
      // The daily job removes it if this doesn't.
      const removed = await createAdminSupabase().storage.from(CV_BUCKET).remove([path]);
      if (removed.error) console.error("hiring.cv_remove_failed:", removed.error.name);
    }
    return null;
  },
};

export const startCvSchema = z.object({
  applicantId: z.uuid(),
  fileName: z.string().min(1).max(300),
  size: z.coerce.number().int().min(1, "The file is empty.").max(MAX_CV_BYTES, "5 MB or less."),
});

export interface StartedCv {
  fileId: string;
  path: string;
  token: string;
}

/** Step 1: a signed upload for one exact path, after reading the applicant as the caller. */
export const startCvSpec: MutationSpec<typeof startCvSchema, StartedCv> = {
  area: "people",
  module: "people",
  schema: startCvSchema,
  roles: HIRING_ROLES,
  run: async ({ supabase, organisationId, data }) => {
    if (!/\.pdf$/i.test(data.fileName.trim())) {
      throw new MutationError("invalid", "Upload a PDF.");
    }
    const found = await supabase
      .from("job_applicants")
      .select("id")
      .eq("organisation_id", organisationId)
      .eq("id", data.applicantId)
      .maybeSingle();
    if (!found.data) throw new MutationError("invalid", "That application wasn't found.");
    const fileId = randomUUID();
    const path = `${organisationId}/${fileId}.pdf`;
    const { data: signed, error } = await createAdminSupabase()
      .storage.from(CV_BUCKET)
      .createSignedUploadUrl(path);
    if (error || !signed) throw new Error("Could not prepare the CV upload");
    return { fileId, path, token: signed.token };
  },
};

export const attachCvSchema = z.object({
  applicantId: z.uuid(),
  fileId: z.uuid(),
  fileName: z.string().min(1).max(300),
});

/** Step 2: check the bytes in the store, then record them. A refused file is left to the daily sweep. */
export const attachCvSpec: MutationSpec<typeof attachCvSchema, null> = {
  area: "people",
  module: "people",
  schema: attachCvSchema,
  roles: HIRING_ROLES,
  run: async ({ organisationId, userId, data }) => {
    const admin = createAdminSupabase();
    const path = `${organisationId}/${data.fileId}.pdf`;
    const download = await admin.storage.from(CV_BUCKET).download(path);
    if (download.error || !download.data) {
      throw new MutationError("invalid", "The file didn't arrive. Choose it again.");
    }
    const bytes = new Uint8Array(await download.data.arrayBuffer());
    if (bytes.length === 0 || bytes.length > MAX_CV_BYTES || sniffDocumentType(bytes) !== "pdf") {
      await admin.storage.from(CV_BUCKET).remove([path]);
      throw new MutationError(
        "invalid",
        "That file isn't a PDF of 5 MB or less, whatever its name says. Choose another.",
      );
    }
    const { error } = await admin.rpc("set_job_applicant_cv", {
      p_organisation_id: organisationId,
      p_applicant_id: data.applicantId,
      p_actor: userId,
      p_file_id: data.fileId,
      p_file_name: sanitiseFileName(data.fileName, "pdf"),
      p_size_bytes: bytes.length,
      p_sha256: createHash("sha256").update(bytes).digest("hex"),
    });
    if (error) fromHiringDbError(error);
    return null;
  },
};
