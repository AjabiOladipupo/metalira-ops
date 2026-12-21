import "server-only";

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import {
  CLIENT_SUMMARY_MAX,
  DESCRIPTION_MAX,
  INCIDENT_SEVERITIES,
  KIND_NAME_MAX,
  MANAGER_BACKDATE_DAYS,
  MAX_INCIDENT_PHOTO_BYTES,
  MAX_INCIDENT_PHOTOS,
  NOTE_KINDS,
  NOTE_MAX,
  REASON_MAX,
  TITLE_MAX,
  incidentCodeFromSqlState,
  incidentPhotoPath,
  incidentReportPayloadSchema,
  incidentText,
  instantFromLocal,
  type IncidentPhotoResult,
  type ReportIncidentResult,
} from "@/lib/incidents";
import { hasAnyPack } from "@/lib/access";
import {
  INCIDENT_PHOTO_CONSENT_KIND,
  INCIDENT_PHOTO_NOTICE,
  consentVersionMajor,
} from "@/lib/messages/consent";
import { stripImageMetadata } from "@/lib/image-metadata";
import { sniffSelfie, SELFIE_MIME } from "@/lib/punches/image-bytes";
import { refusalText } from "@/lib/refusals";
import type { ManagerRole } from "@/lib/roles";
import { MutationError, mutate, type MutationSpec } from "@/server/identity/mutate";
import type { OwnContext } from "@/server/people/own-requests";
import { createAdminSupabase } from "@/server/supabase/admin";
import type { Database } from "@/types/db";

import { queueOwnerSchema } from "./punches";

/**
 * Incidents and occurrences (slice L2.17, docs/LIRA.md "What L2.17 built"): the writes.
 *
 * - From the worker app (`runReportIncident`, `runUploadIncidentPhoto`): the worker's own
 *   session, like a clock-in; the database takes the worker and company from the session
 *   (public.report_incident) and checks the queue's owner again. Idempotent by the phone's
 *   client_event_id. Photos: the bytes are checked here (JPEG or WebP by their magic bytes, 600
 *   KB at most) and stripped of EXIF, XMP and IPTC (src/lib/image-metadata.ts), uploaded with
 *   the secret key to the incident's own path, then attached with the
 *   worker's own session (public.attach_incident_photo), which checks the reporter, the object,
 *   the path and the count again; a refused attach removes the object.
 * - From the manager screens and Lira's card: `mutate()` specs (role, Shifts on, the Live
 *   attendance area, Zod), each one SQL function as the person under their own RLS. The audit
 *   rows are written by the tables' triggers in the same transaction.
 *
 * Every failure is a fixed code or a plain sentence: never a database message, and logs carry
 * codes and error names only, never the report's words.
 */

type Client = SupabaseClient<Database>;

export const INCIDENT_PHOTOS_BUCKET = "incident-photos";

/**
 * Who opens the incident screens: every manager role. Owner, admin, HR and ops manager read every
 * incident (HR since FU.1, owner 4 Dec 2026: "Managers and HR still see everything"); any other
 * manager reads only those at their team's sites, as any line manager does (Finance who
 * line-manage included, as for rosters), and RLS decides which rows. Nobody but an owner reads a
 * report about a supervisor that names them, whatever their role (FU.1 security review M1, Claude
 * default under the owner's delegation, 4 Dec 2026). A manager nobody reports to sees an empty list.
 */
export const INCIDENT_READERS: readonly ManagerRole[] = [
  "owner",
  "super_admin",
  "admin",
  "hr",
  "finance",
  "ops_manager",
  "line_manager",
];

/** Who reads every incident in the company, closes and reopens, and edits the kinds. */
export const INCIDENT_MANAGERS: readonly ManagerRole[] = [
  "owner",
  "super_admin",
  "admin",
  "ops_manager",
];

/**
 * Who shares an incident with the client: the operations manager (owner's answer 12, 3 Dec
 * 2026); the owner holds every role's rights, and a super admin holds the ops_manager pack.
 */
export const INCIDENT_SHARERS: readonly ManagerRole[] = ["owner", "ops_manager"];

/**
 * Who may log an incident or add a note: incident managers anywhere, and any manager role named
 * as someone's line manager at their team's sites (the database decides the site).
 */
export const INCIDENT_NOTERS: readonly ManagerRole[] = [
  "owner",
  "super_admin",
  "admin",
  "hr",
  "finance",
  "ops_manager",
  "line_manager",
];

// ---------------------------------------------------------------------------------------------
// The worker app
// ---------------------------------------------------------------------------------------------

export const reportIncidentSchema = z.object({
  owner: queueOwnerSchema,
  client_event_id: z.uuid(),
  payload: incidentReportPayloadSchema,
});

type WorkerCtx = Pick<OwnContext, "supabase" | "organisationId" | "workerId">;

function sameOwner(ctx: WorkerCtx, owner: z.output<typeof queueOwnerSchema>): boolean {
  return owner.organisationId === ctx.organisationId && owner.workerId === ctx.workerId;
}

const reportedSchema = z.object({
  id: z.uuid(),
  duplicate: z.boolean(),
  severity: z.enum(INCIDENT_SEVERITIES),
});

/** Records one queued report. `onHigh` runs once, for a new high-severity incident. */
export async function runReportIncident(
  ctx: WorkerCtx,
  input: unknown,
  onHigh?: (incidentId: string) => void,
): Promise<ReportIncidentResult> {
  const parsed = reportIncidentSchema.safeParse(input);
  if (!parsed.success) {
    // The owner first even on a bad payload, so a stranger's report is never refused for good.
    const owner = queueOwnerSchema.safeParse((input as { owner?: unknown } | null)?.owner);
    if (owner.success && !sameOwner(ctx, owner.data)) return { ok: false, code: "wrong_session" };
    return { ok: false, code: "invalid" };
  }
  const { owner, client_event_id, payload } = parsed.data;
  if (!sameOwner(ctx, owner)) return { ok: false, code: "wrong_session" };

  const { data, error } = await ctx.supabase.rpc("report_incident", {
    p_expected_organisation_id: owner.organisationId,
    p_expected_worker_id: owner.workerId,
    p_client_event_id: client_event_id,
    p_site_id: payload.site_id,
    p_occurred_at: new Date(payload.occurred_at).toISOString(),
    p_kind_id: payload.kind_id,
    p_severity: payload.severity,
    p_title: payload.title,
    p_description: payload.description,
    p_about_supervisor: payload.about_supervisor ?? false,
  });
  if (error) {
    const code = incidentCodeFromSqlState(error.code);
    if (code === "failed") console.error("incidents.report_failed:", error.code ?? "unknown");
    return { ok: false, code };
  }
  const saved = reportedSchema.safeParse(data);
  if (!saved.success) {
    console.error("incidents.report_failed: unexpected answer");
    return { ok: false, code: "failed" };
  }
  if (!saved.data.duplicate && saved.data.severity === "high") onHigh?.(saved.data.id);
  return { ok: true, incidentId: saved.data.id, duplicate: saved.data.duplicate };
}

export const uploadIncidentPhotoSchema = z.object({
  owner: queueOwnerSchema,
  incidentId: z.uuid(),
  position: z.coerce.number().int().min(1).max(MAX_INCIDENT_PHOTOS),
});

/** Why these bytes aren't a photo the bucket takes, or null when they are. */
export function incidentPhotoProblem(bytes: Uint8Array): "empty" | "too_big" | "not_image" | null {
  if (bytes.length === 0) return "empty";
  if (bytes.length > MAX_INCIDENT_PHOTO_BYTES) return "too_big";
  return sniffSelfie(bytes) ? null : "not_image";
}

/** Takes one photo of a report the worker sent (form: owner, incident, position, photo). */
export async function runUploadIncidentPhoto(
  ctx: WorkerCtx,
  input: unknown,
  photo: Blob | null,
): Promise<IncidentPhotoResult> {
  const parsed = uploadIncidentPhotoSchema.safeParse(input);
  if (!parsed.success) return { ok: false, code: "invalid" };
  if (!sameOwner(ctx, parsed.data.owner)) return { ok: false, code: "wrong_session" };
  if (!photo || photo.size === 0 || photo.size > MAX_INCIDENT_PHOTO_BYTES) {
    return { ok: false, code: "photo_invalid" };
  }
  const bytes = new Uint8Array(await photo.arrayBuffer());
  const ext = sniffSelfie(bytes);
  if (incidentPhotoProblem(bytes) !== null || ext === null) {
    return { ok: false, code: "photo_invalid" };
  }

  // The photo notice first (owner, 4 Dec 2026): nothing is uploaded without it. The database
  // refuses the attach as well (MLINA).
  if (!(await hasIncidentPhotoConsent(ctx))) return { ok: false, code: "photo_consent" };

  // The worker's own report, still open to photos (open, unshared, within 24 hours, the worker
  // still here, under 4), asked with their own session before anything is uploaded. Workers
  // don't read the incidents table itself (security review M1).
  const { data: open, error } = await ctx.supabase.rpc("my_incident_photo_open", {
    p_organisation_id: ctx.organisationId,
    p_incident_id: parsed.data.incidentId,
  });
  if (error) {
    console.error("incidents.photo_failed:", error.code ?? "unknown");
    return { ok: false, code: "photo_failed" };
  }
  if (open !== true) return { ok: false, code: "photo_refused" };

  // Camera metadata (EXIF, XMP, IPTC: where and when, the phone's make) never reaches storage,
  // whatever the phone did (security review M3). Bytes that don't parse are refused.
  const clean = stripImageMetadata(bytes, ext);
  if (!clean || incidentPhotoProblem(clean) !== null || sniffSelfie(clean) !== ext) {
    return { ok: false, code: "photo_invalid" };
  }
  return storeAndAttach(ctx.supabase, {
    organisationId: ctx.organisationId,
    incidentId: parsed.data.incidentId,
    position: parsed.data.position,
    bytes: clean,
    ext,
    channel: "worker_app",
  });
}

/**
 * Whether the worker has an open agreement to the current incident photo notice, read with their
 * own session (RLS shows a worker only their own consents).
 */
export async function hasIncidentPhotoConsent(
  ctx: Pick<WorkerCtx, "supabase" | "workerId">,
): Promise<boolean> {
  const { data, error } = await ctx.supabase
    .from("worker_consents")
    .select("notice_version")
    .eq("worker_id", ctx.workerId)
    .eq("kind", INCIDENT_PHOTO_CONSENT_KIND)
    .is("withdrawn_at", null)
    .limit(5);
  if (error) throw new Error(`Could not read the photo notice (${error.code})`);
  // A first check only: any version passes here. The database decides (MLINA): the current
  // version, or 1.0 for an incident reported before 18 December 2026, so a photo queued offline
  // before the notice changed isn't refused (security re-review L-2). The report form asks for
  // the current version.
  return (data ?? []).length > 0;
}

/**
 * Whether the worker has acknowledged the current incident photo notice (the report form shows
 * it again otherwise), read with their own session.
 */
export async function hasCurrentIncidentPhotoNotice(
  supabase: WorkerCtx["supabase"],
  workerId: string,
): Promise<boolean> {
  const { data, error } = await supabase
    .from("worker_consents")
    .select("notice_version")
    .eq("worker_id", workerId)
    .eq("kind", INCIDENT_PHOTO_CONSENT_KIND)
    .is("withdrawn_at", null)
    .limit(5);
  if (error) throw new Error(`Could not read the photo notice (${error.code})`);
  const major = consentVersionMajor(INCIDENT_PHOTO_NOTICE.version);
  return (data ?? []).some((row) => consentVersionMajor(row.notice_version) === major);
}

/**
 * The worker agrees to the incident photo notice the screen showed. Idempotent: an open
 * agreement is kept (public.accept_worker_consent).
 */
export async function runAcceptIncidentPhotoConsent(
  ctx: Pick<WorkerCtx, "supabase" | "organisationId">,
): Promise<{ ok: true } | { ok: false; code: "left" | "not_worker" | "failed" }> {
  const { error } = await ctx.supabase.rpc("accept_worker_consent", {
    p_organisation_id: ctx.organisationId,
    p_kind: INCIDENT_PHOTO_CONSENT_KIND,
    p_notice_version: INCIDENT_PHOTO_NOTICE.version,
  });
  if (!error) return { ok: true };
  if (error.code === "MLCN2") return { ok: false, code: "left" };
  if (error.code === "MLCN1" || error.code === "42501") return { ok: false, code: "not_worker" };
  console.error("incidents.photo_consent_failed:", error.code ?? "unknown");
  return { ok: false, code: "failed" };
}

/**
 * Uploads checked bytes to the incident's own path with the secret key, then attaches them with
 * the caller's own session; removes the object again when the attach refuses it.
 */
async function storeAndAttach(
  supabase: Client,
  photo: {
    organisationId: string;
    incidentId: string;
    position: number;
    bytes: Uint8Array;
    ext: "jpg" | "webp";
    channel: "worker_app" | "web";
  },
): Promise<IncidentPhotoResult> {
  const path = incidentPhotoPath(photo);
  const admin = createAdminSupabase({ channel: photo.channel });
  const upload = await admin.storage.from(INCIDENT_PHOTOS_BUCKET).upload(path, photo.bytes, {
    contentType: SELFIE_MIME[photo.ext],
    upsert: false,
  });
  // An earlier try may have uploaded it and failed to attach it: the attach checks still hold.
  if (upload.error && !/exist|duplicate/i.test(upload.error.message)) {
    console.error("incidents.photo_failed: upload", upload.error.name);
    return { ok: false, code: "photo_failed" };
  }
  const attached = await supabase.rpc("attach_incident_photo", {
    p_organisation_id: photo.organisationId,
    p_incident_id: photo.incidentId,
    p_position: photo.position,
    p_ext: photo.ext,
  });
  if (attached.error) {
    if (
      attached.error.code === "MLIN8" ||
      attached.error.code === "MLINA" ||
      attached.error.code === "42501"
    ) {
      // Never remove an object an earlier, accepted try attached at this same path.
      const { data: kept } = await admin
        .from("incident_photos")
        .select("id")
        .eq("storage_path", path)
        .maybeSingle();
      if (!kept) await admin.storage.from(INCIDENT_PHOTOS_BUCKET).remove([path]);
      return {
        ok: false,
        code: attached.error.code === "MLINA" ? "photo_consent" : "photo_refused",
      };
    }
    console.error("incidents.photo_failed:", attached.error.code ?? "unknown");
    return { ok: false, code: "photo_failed" };
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------
// The manager screens and Lira's card
// ---------------------------------------------------------------------------------------------

const DB_REFUSALS: Record<string, { message: string; field?: string }> = {
  MLIN1: { message: "Incidents are never edited. Add a note or a correction instead." },
  MLIN3: { message: "Choose an active site you look after.", field: "siteId" },
  MLIN4: { message: "Choose one of the kinds on the list.", field: "kindId" },
  MLIN5: { message: "That's the most for today. Try again tomorrow." },
  MLIN6: { message: "Use plain words, with no phone, account or ID numbers." },
  MLIN7: { message: "That doesn't fit the incident as it is now. Refresh the page." },
  MLIN8: { message: "That photo doesn't fit." },
  MLIN9: {
    message: `The time must be in the last ${MANAGER_BACKDATE_DAYS} days.`,
    field: "occurredAt",
  },
  MLINP: { message: "An office's incidents are never shared with a client." },
  MLINQ: {
    message: "This kind is on incidents already, so its name stays. Archive it and add a new one.",
    field: "name",
  },
  MLPU4: { message: "Shifts is switched off for your company." },
  MLAR1: { message: "This part of the app is hidden for your role." },
};

/** Database refusals in plain English, under the field they belong to. */
export function fromIncidentDbError(
  error: PostgrestError,
  overrides: Readonly<Record<string, { message: string; field?: string }>> = {},
): never {
  if (error.code === "42501") {
    throw new MutationError("forbidden", "Your role can't change this incident.");
  }
  const known = overrides[error.code] ?? DB_REFUSALS[error.code];
  if (known) {
    throw new MutationError(
      "invalid",
      known.message,
      known.field ? { [known.field]: known.message } : {},
    );
  }
  if (error.code === "23505") {
    throw new MutationError("invalid", "A kind with that name already exists.", {
      name: "A kind with that name already exists.",
    });
  }
  if (error.code === "23514") throw new MutationError("invalid", "Check the highlighted fields.");
  if (error.code === "23503") throw new MutationError("invalid", "That wasn't found.");
  // Slice 11.0: any other refusal of ours says why in the central map (src/lib/refusals.ts).
  const plain = refusalText(error.code);
  if (plain) throw new MutationError("invalid", plain);
  throw new Error(`Database refused the change (${error.code})`);
}

const LOCAL_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

export const logIncidentSchema = z.object({
  siteId: z.uuid("Choose a site"),
  /** When it happened, in the company's time zone: "2026-12-04T22:30". */
  occurredAt: z.string().trim().regex(LOCAL_DATE_TIME, "Enter the date and time"),
  kindId: z.uuid("Choose a kind"),
  severity: z.enum(INCIDENT_SEVERITIES, "Choose low, medium or high"),
  title: incidentText(TITLE_MAX, false),
  description: incidentText(DESCRIPTION_MAX, true),
});

export type LogIncidentInput = z.input<typeof logIncidentSchema>;

/** The company's time zone, read under RLS (Lagos when unset). */
export async function incidentTimeZone(supabase: Client, organisationId: string): Promise<string> {
  const { data } = await supabase
    .from("organisations")
    .select("timezone")
    .eq("id", organisationId)
    .maybeSingle();
  return data?.timezone ?? "Africa/Lagos";
}

/** Logs an incident as the person (the screen, or Lira's card the person confirmed). */
export const logIncidentSpec: MutationSpec<
  typeof logIncidentSchema,
  { id: string; severity: string }
> = {
  schema: logIncidentSchema,
  roles: INCIDENT_NOTERS,
  module: "shifts",
  area: "attendance",
  run: async ({ supabase, organisationId, data }) => {
    const at = instantFromLocal(data.occurredAt, await incidentTimeZone(supabase, organisationId));
    if (!at) {
      throw new MutationError("invalid", "Enter the date and time", {
        occurredAt: "Enter the date and time",
      });
    }
    const { data: id, error } = await supabase.rpc("log_incident", {
      p_organisation_id: organisationId,
      p_site_id: data.siteId,
      p_occurred_at: at.toISOString(),
      p_kind_id: data.kindId,
      p_severity: data.severity,
      p_title: data.title,
      p_description: data.description,
    });
    if (error) fromIncidentDbError(error);
    if (typeof id !== "string") throw new MutationError("failed", "The incident was not saved.");
    return { id, severity: data.severity };
  },
};

export function logIncident(input: unknown) {
  return mutate(logIncidentSpec, input);
}

const optionalText = (max: number) =>
  z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    incidentText(max, true).optional(),
  );

const blankToUndefined = (value: unknown) =>
  typeof value === "string" && value.trim() === "" ? undefined : value;

export const incidentNoteSchema = z
  .object({
    incidentId: z.uuid(),
    kind: z.enum(NOTE_KINDS),
    body: optionalText(NOTE_MAX),
    reason: optionalText(REASON_MAX),
    newSeverity: z.preprocess(blankToUndefined, z.enum(INCIDENT_SEVERITIES).optional()),
    newKindId: z.preprocess(blankToUndefined, z.uuid().optional()),
  })
  .superRefine((value, ctx) => {
    const need = (key: "body" | "reason", message: string) => {
      if (value[key] === undefined) ctx.addIssue({ code: "custom", path: [key], message });
    };
    switch (value.kind) {
      case "note":
        need("body", "Write the note.");
        break;
      case "correction":
        need("reason", "Say why it's corrected.");
        if (!value.body && !value.newSeverity && !value.newKindId) {
          ctx.addIssue({
            code: "custom",
            path: ["body"],
            message: "Choose a new severity or kind, or write the corrected words.",
          });
        }
        break;
      case "shared":
        need("body", "Write what the client sees.");
        if (value.body && value.body.length > CLIENT_SUMMARY_MAX) {
          ctx.addIssue({
            code: "custom",
            path: ["body"],
            message: `Keep it to ${CLIENT_SUMMARY_MAX.toLocaleString("en-NG")} characters.`,
          });
        }
        break;
      default:
        need("reason", "Say why.");
    }
  });

/** Adds one note, correction, close, reopen, share or unshare, as the person. */
export const addIncidentNoteSpec: MutationSpec<
  typeof incidentNoteSchema,
  { id: string; incidentId: string; kind: string }
> = {
  schema: incidentNoteSchema,
  roles: INCIDENT_NOTERS,
  module: "shifts",
  area: "attendance",
  run: async ({ supabase, organisationId, data, access, role }) => {
    const who = access ?? role;
    if (
      (data.kind === "closed" || data.kind === "reopened") &&
      !hasAnyPack(who, INCIDENT_MANAGERS)
    ) {
      throw new MutationError(
        "forbidden",
        "Owners, admins and operations managers close and reopen incidents.",
      );
    }
    if (
      (data.kind === "shared" || data.kind === "unshared") &&
      !hasAnyPack(who, INCIDENT_SHARERS)
    ) {
      throw new MutationError(
        "forbidden",
        "Operations managers and owners share incidents with the client.",
      );
    }
    const keep = data.kind === "correction" || data.kind === "note" || data.kind === "shared";
    const { data: id, error } = await supabase.rpc("add_incident_note", {
      p_organisation_id: organisationId,
      p_incident_id: data.incidentId,
      p_kind: data.kind,
      p_body: (keep ? (data.body ?? null) : null) as string,
      p_reason: (data.kind === "note" || data.kind === "shared"
        ? null
        : (data.reason ?? null)) as string,
      p_new_severity: (data.kind === "correction" ? (data.newSeverity ?? null) : null) as string,
      p_new_kind_id: (data.kind === "correction" ? (data.newKindId ?? null) : null) as string,
    });
    if (error) fromIncidentDbError(error);
    if (typeof id !== "string") throw new MutationError("failed", "The note was not saved.");
    return { id, incidentId: data.incidentId, kind: data.kind };
  },
};

export function addIncidentNote(input: unknown) {
  return mutate(addIncidentNoteSpec, input);
}

// Kinds ---------------------------------------------------------------------------------------

export const addIncidentKindSchema = z.object({
  name: incidentText(KIND_NAME_MAX, false),
});

export const updateIncidentKindSchema = z.object({
  kindId: z.uuid(),
  name: incidentText(KIND_NAME_MAX, false),
  status: z.enum(["active", "archived"]),
});

export const addIncidentKindSpec: MutationSpec<typeof addIncidentKindSchema, { id: string }> = {
  schema: addIncidentKindSchema,
  roles: INCIDENT_MANAGERS,
  module: "shifts",
  area: "attendance",
  run: async ({ supabase, organisationId, data }) => {
    const { data: row, error } = await supabase
      .from("incident_kinds")
      .insert({ organisation_id: organisationId, name: data.name })
      .select("id")
      .single();
    if (error) fromIncidentDbError(error);
    return { id: row.id };
  },
};

export const updateIncidentKindSpec: MutationSpec<typeof updateIncidentKindSchema, { id: string }> =
  {
    schema: updateIncidentKindSchema,
    roles: INCIDENT_MANAGERS,
    module: "shifts",
    area: "attendance",
    run: async ({ supabase, organisationId, data }) => {
      const { data: row, error } = await supabase
        .from("incident_kinds")
        .update({ name: data.name, status: data.status })
        .eq("organisation_id", organisationId)
        .eq("id", data.kindId)
        .select("id")
        .maybeSingle();
      if (error) fromIncidentDbError(error);
      if (!row) throw new MutationError("invalid", "That kind wasn't found.");
      return { id: row.id };
    },
  };

export function addIncidentKind(input: unknown) {
  return mutate(addIncidentKindSpec, input);
}

export function updateIncidentKind(input: unknown) {
  return mutate(updateIncidentKindSpec, input);
}

/** One incident photo, for a 60-second link (incidentPhotoLinkAction). */
export const incidentPhotoLinkSchema = z.object({ photoId: z.uuid() });
