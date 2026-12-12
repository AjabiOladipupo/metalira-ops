"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";

import { canSeeArea, hasAnyPack } from "@/lib/access";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import type { IncidentPhotoResult, ReportIncidentResult } from "@/lib/incidents";
import { createServerSupabase } from "@/lib/supabase/server";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { MutationError } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";
import { getSession } from "@/server/identity/session";
import { lookupWorkerSession } from "@/server/identity/worker-session";
import { ownContext, type OwnContext } from "@/server/people/own-requests";

import { notifyHighIncident } from "./incident-notify";
import {
  addIncidentKind,
  addIncidentNote,
  INCIDENT_PHOTOS_BUCKET,
  incidentPhotoLinkSchema,
  INCIDENT_READERS,
  logIncident,
  hasCurrentIncidentPhotoNotice,
  runAcceptIncidentPhotoConsent,
  runReportIncident,
  runUploadIncidentPhoto,
  updateIncidentKind,
} from "./incidents";
import {
  loadWorkerIncidentContext,
  loadWorkerIncidents,
  type WorkerIncidentRow,
} from "./incidents-data";

/**
 * Server Actions for incidents (slice L2.17).
 *
 * - The worker app (`/m/incident`): the report screen's context, one queued report and one photo
 *   of it, with the worker's own session (not `mutate()` specs: a report is the worker's own,
 *   like a clock-in). Answers are fixed codes only. Registered in the capability registry with
 *   `agent: false` (the worker app's, never Lira's).
 * - The manager screens: log an incident, add a note (or a correction, close, reopen, share,
 *   unshare), add and edit kinds, each through `mutate()`; and a 60-second link to a photo, made
 *   with the manager's own session so Storage decides.
 */

// ---------------------------------------------------------------------------------------------
// The worker app
// ---------------------------------------------------------------------------------------------

type OwnResult = { ok: true; ctx: OwnContext } | { ok: false; code: "signed_out" | "not_worker" };

async function own(): Promise<OwnResult> {
  try {
    return { ok: true, ctx: await ownContext() };
  } catch (error) {
    if (error instanceof MutationError && error.code === "unauthenticated") {
      return { ok: false, code: "signed_out" };
    }
    if (error instanceof MutationError) return { ok: false, code: "not_worker" };
    console.error("incidents.session_failed:", error instanceof Error ? error.name : "unknown");
    return { ok: false, code: "signed_out" };
  }
}

export type IncidentReportContext =
  | {
      ok: true;
      organisationId: string;
      workerId: string;
      userId: string;
      left: boolean;
      shiftsEnabled: boolean;
      supervisor: boolean;
      photoConsent: boolean;
      /** The company's name, for the photo notice. */
      companyName: string;
      sites: { id: string; name: string }[];
      kinds: { id: string; name: string }[];
      recent: WorkerIncidentRow[];
    }
  | { ok: false; code: "signed_out" | "not_worker" | "failed" };

/** The signed-in worker's report screen: whose queue, their sites, the kinds, recent reports. */
export async function incidentReportContextAction(): Promise<IncidentReportContext> {
  const session = await own();
  if (!session.ok) return { ok: false, code: session.code };
  const { ctx } = session;
  try {
    const [context, recent, currentNotice, lookup] = await Promise.all([
      loadWorkerIncidentContext(ctx.supabase, ctx.organisationId),
      loadWorkerIncidents(ctx.supabase, ctx.organisationId),
      hasCurrentIncidentPhotoNotice(ctx.supabase, ctx.workerId),
      lookupWorkerSession(),
    ]);
    const names = new Map(context.sites.map((s) => [s.id, s.name]));
    return {
      ok: true,
      organisationId: ctx.organisationId,
      workerId: ctx.workerId,
      userId: ctx.userId,
      left: context.left,
      shiftsEnabled: context.shiftsEnabled,
      supervisor: context.supervisor,
      // The current notice (version 2.0, 4 Dec 2026); the database accepts any version.
      photoConsent: context.photoConsent && currentNotice,
      companyName: lookup.type === "worker" ? lookup.session.organisationName : "",
      sites: context.sites,
      kinds: context.kinds,
      recent: recent.map((r) => ({ ...r, siteName: r.siteName ?? names.get(r.siteId) ?? null })),
    };
  } catch (error) {
    console.error("incidents.context_failed:", error instanceof Error ? error.name : "unknown");
    return { ok: false, code: "failed" };
  }
}

export type WorkerIncidentPhotoLinkResult =
  { ok: true; url: string } | { ok: false; code: "signed_out" | "not_worker" | "not_found" };

/**
 * A 60-second link to one photo of a worker's report, for the crew supervisor who reads it in the
 * worker app (owner, 4 Dec 2026), made with the supervisor's own session. The photo row and
 * Storage use the same rule (private.supervisor_incident_ids: workers' app reports at their
 * crew's sites, same company), so a row the supervisor can't read gives no link. Never logged.
 */
export async function workerIncidentPhotoLinkAction(
  input: unknown,
): Promise<WorkerIncidentPhotoLinkResult> {
  const parsed = incidentPhotoLinkSchema.safeParse(input);
  if (!parsed.success) return { ok: false, code: "not_found" };
  const session = await own();
  if (!session.ok) return { ok: false, code: session.code };
  const { supabase, organisationId } = session.ctx;
  try {
    const { data: photo, error } = await supabase
      .from("incident_photos")
      .select("storage_path")
      .eq("organisation_id", organisationId)
      .eq("id", parsed.data.photoId)
      .maybeSingle();
    if (error || !photo) return { ok: false, code: "not_found" };
    const { data, error: signError } = await supabase.storage
      .from(INCIDENT_PHOTOS_BUCKET)
      .createSignedUrl(photo.storage_path, 60);
    if (signError || !data?.signedUrl) return { ok: false, code: "not_found" };
    return { ok: true, url: data.signedUrl };
  } catch (error) {
    console.error("incidents.photo_link_failed:", error instanceof Error ? error.name : "unknown");
    return { ok: false, code: "not_found" };
  }
}

/** "I acknowledge" on the incident photo notice (owner, 4 Dec 2026), with the worker's own session. */
export async function acceptIncidentPhotoConsentAction(): Promise<
  { ok: true } | { ok: false; code: "signed_out" | "not_worker" | "left" | "failed" }
> {
  const session = await own();
  if (!session.ok) return { ok: false, code: session.code };
  try {
    return await runAcceptIncidentPhotoConsent(session.ctx);
  } catch (error) {
    console.error(
      "incidents.photo_consent_failed:",
      error instanceof Error ? error.name : "unknown",
    );
    return { ok: false, code: "failed" };
  }
}

/** Records one queued report; a new high-severity one emails the ops managers afterwards. */
export async function reportIncidentAction(input: unknown): Promise<ReportIncidentResult> {
  const session = await own();
  if (!session.ok) return { ok: false, code: session.code };
  const { organisationId } = session.ctx;
  try {
    return await runReportIncident(session.ctx, input, (incidentId) => {
      after(() => notifyHighIncident(organisationId, incidentId));
    });
  } catch (error) {
    console.error("incidents.report_failed:", error instanceof Error ? error.name : "unknown");
    return { ok: false, code: "failed" };
  }
}

/** Takes one photo of a report just recorded (owner_org, owner_worker, incident_id, position, photo). */
export async function uploadIncidentPhotoAction(formData: FormData): Promise<IncidentPhotoResult> {
  const session = await own();
  if (!session.ok) return { ok: false, code: session.code };
  const photo = formData.get("photo");
  try {
    return await runUploadIncidentPhoto(
      session.ctx,
      {
        owner: {
          organisationId: formData.get("owner_org"),
          workerId: formData.get("owner_worker"),
        },
        incidentId: formData.get("incident_id"),
        position: formData.get("position"),
      },
      photo instanceof Blob ? photo : null,
    );
  } catch (error) {
    console.error("incidents.photo_failed:", error instanceof Error ? error.name : "unknown");
    return { ok: false, code: "photo_failed" };
  }
}

// ---------------------------------------------------------------------------------------------
// The manager screens
// ---------------------------------------------------------------------------------------------

const FAILED = "That was not saved. Try again in a minute.";

function refusal(error: unknown, values?: Record<string, string>): CompanyFormState {
  if (error instanceof MutationError) {
    if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
    if (error.code === "forbidden") {
      return { ok: false, status: 403, formError: error.message, values };
    }
    if (error.code === "invalid") {
      return {
        ok: false,
        status: 400,
        formError: error.message,
        fieldErrors: error.fieldErrors,
        values,
      };
    }
  }
  const cause = error instanceof MutationError ? error.cause : error;
  console.error("incidents.save_failed:", cause instanceof Error ? cause.name : "unknown error");
  return { ok: false, status: 500, formError: FAILED, values };
}

function refresh(incidentId?: string): void {
  revalidatePath("/app/incidents");
  if (incidentId) revalidatePath(`/app/incidents/${incidentId}`);
  revalidatePath("/app/clients", "layout");
  revalidatePath("/app/settings/offices", "layout");
}

/** Logs an incident from the manager screen, then opens it. */
export async function logIncidentAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  let saved: { id: string; severity: string };
  try {
    saved = await logIncident(fields);
  } catch (error) {
    return refusal(error, fields);
  }
  const session = await getSession();
  const organisationId = session?.active?.organisationId;
  if (saved.severity === "high" && organisationId) {
    after(() => notifyHighIncident(organisationId, saved.id));
  }
  refresh(saved.id);
  redirect(`/app/incidents/${saved.id}`);
}

const NOTE_DONE: Record<string, string> = {
  note: "Note added",
  correction: "Correction saved",
  closed: "Incident closed",
  reopened: "Incident reopened",
  shared: "Shared with the client",
  unshared: "No longer shared with the client",
};

/** Adds a note, correction, close, reopen, share or unshare. */
export async function addIncidentNoteAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  let saved: { id: string; incidentId: string; kind: string };
  try {
    saved = await addIncidentNote(fields);
  } catch (error) {
    return refusal(error, fields);
  }
  if (saved.kind === "correction" && fields.newSeverity === "high") {
    const session = await getSession();
    const organisationId = session?.active?.organisationId;
    if (organisationId) after(() => notifyHighIncident(organisationId, saved.incidentId));
  }
  refresh(saved.incidentId);
  return { ok: true, status: 200, message: NOTE_DONE[saved.kind] ?? "Saved" };
}

/** Adds an incident kind. */
export async function addIncidentKindAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  try {
    await addIncidentKind(fields);
  } catch (error) {
    return refusal(error, fields);
  }
  revalidatePath("/app/incidents", "layout");
  return { ok: true, status: 200, message: "Kind added" };
}

/** Renames, archives or restores an incident kind. */
export async function updateIncidentKindAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  try {
    await updateIncidentKind(fields);
  } catch (error) {
    return refusal(error, fields);
  }
  revalidatePath("/app/incidents", "layout");
  return { ok: true, status: 200, message: "Kind saved" };
}

export type IncidentPhotoLinkResult =
  { ok: true; url: string } | { ok: false; reason: "forbidden" | "not_found" };

/**
 * A 60-second link to one incident photo, made with the manager's own session, so Storage's
 * incident_photos_read policy decides (only a member who reads the photo's row). Never logged.
 */
export async function incidentPhotoLinkAction(input: unknown): Promise<IncidentPhotoLinkResult> {
  const parsed = incidentPhotoLinkSchema.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "not_found" };
  const session = await getSession();
  const active = session?.active;
  if (!active || !hasAnyPack(active.access, INCIDENT_READERS)) {
    return { ok: false, reason: "forbidden" };
  }
  if (!canSeeArea(active.access, "attendance")) return { ok: false, reason: "forbidden" };
  const supabase = await createServerSupabase();
  const { data: photo, error } = await supabase
    .from("incident_photos")
    .select("storage_path")
    .eq("organisation_id", active.organisationId)
    .eq("id", parsed.data.photoId)
    .maybeSingle();
  if (error) {
    console.error("incidents.photo_link_failed:", error.code ?? "unknown");
    return { ok: false, reason: "not_found" };
  }
  if (!photo) return { ok: false, reason: "not_found" };
  const { data, error: signError } = await supabase.storage
    .from(INCIDENT_PHOTOS_BUCKET)
    .createSignedUrl(photo.storage_path, 60);
  if (signError || !data?.signedUrl) return { ok: false, reason: "forbidden" };
  return { ok: true, url: data.signedUrl };
}
