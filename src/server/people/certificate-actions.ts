"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { z } from "zod";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { CERTIFICATE_READERS } from "@/lib/certificates/presets";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { MutationError, mutate, type MutationSpec } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";
import { getSession } from "@/server/identity/session";
import { PiiAccessError, PiiRecordNotFoundError, revealPii } from "@/server/people/pii-access";

import { emailCertificateReminders } from "./certificate-notices";
import {
  addCertificatePresetSpec,
  addCertificateSpec,
  addRoleRequirementSpec,
  archiveCertificateTypeSpec,
  confirmCertificateSpec,
  createCertificateTypeSpec,
  rejectCertificateSpec,
  remindCertificatesSpec,
  remindMessage,
  removeCertificateSpec,
  removeRoleRequirementSpec,
  startCertificateUploadSpec,
  updateCertificateTypeSpec,
  type StartedUpload,
} from "./certificates";
import { certificateFileLink } from "./certificates-data";

/**
 * Certificates and licences on the manager screens (slice L2.16): Settings > Certificates, the
 * person page's Certificates section and People > Certificates. Every change goes through
 * `mutate()` (roles, People on, the People area, Zod, RLS and the row audit). Logs carry error
 * names only, never a number, a name or a file.
 */

const SETTINGS_PATH = "/app/settings/certificates";
const LIST_PATH = "/app/people/certificates";

function refusal(error: unknown): NonNullable<CompanyFormState> {
  if (error instanceof MutationError) {
    if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
    if (error.code === "forbidden") return { ok: false, status: 403, formError: error.message };
    if (error.code === "invalid") {
      return {
        ok: false,
        status: 400,
        formError: Object.keys(error.fieldErrors).length > 0 ? undefined : error.message,
        fieldErrors: error.fieldErrors,
      };
    }
  }
  const cause = error instanceof MutationError ? error.cause : error;
  console.error("certificates.failed:", cause instanceof Error ? cause.name : "unknown error");
  return { ok: false, status: 500, formError: "The change was not saved. Try again." };
}

type Failure = { ok: false; message: string; fieldErrors?: Partial<Record<string, string>> };

function failure(error: unknown): Failure {
  const r = refusal(error);
  const field = Object.values(r.fieldErrors ?? {}).find(Boolean);
  return {
    ok: false,
    message: r.formError ?? field ?? "Check the details.",
    fieldErrors: r.fieldErrors,
  };
}

async function formAction(
  spec: MutationSpec<z.ZodType, unknown>,
  formData: FormData,
  message: (result: unknown) => string,
  paths: string[] = [SETTINGS_PATH],
): Promise<CompanyFormState> {
  let result: unknown;
  try {
    result = await mutate(spec, formFields(formData));
  } catch (error) {
    return refusal(error);
  }
  for (const p of paths) revalidatePath(p);
  return { ok: true, status: 200, message: message(result) };
}

// ---------------------------------------------------------------------------
// Settings > Certificates
// ---------------------------------------------------------------------------

export async function createCertificateTypeAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  return formAction(createCertificateTypeSpec as never, formData, () => "Certificate type added");
}

export async function updateCertificateTypeAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  return formAction(updateCertificateTypeSpec as never, formData, () => "Saved");
}

export async function archiveCertificateTypeAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  return formAction(archiveCertificateTypeSpec as never, formData, () =>
    formData.get("archive") === "on" ? "Archived" : "Back in use",
  );
}

export async function addCertificatePresetAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  return formAction(addCertificatePresetSpec as never, formData, (r) => {
    const { added, kept } = r as { added: number; kept: number };
    return kept > 0 ? `Added ${added} · ${kept} you already had` : `Added ${added}`;
  });
}

export async function addRoleRequirementAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  return formAction(addRoleRequirementSpec as never, formData, () => "Role added", [
    SETTINGS_PATH,
    "/app/roster",
  ]);
}

export async function removeRoleRequirementAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  return formAction(removeRoleRequirementSpec as never, formData, () => "Role removed", [
    SETTINGS_PATH,
    "/app/roster",
  ]);
}

// ---------------------------------------------------------------------------
// A person's certificates
// ---------------------------------------------------------------------------

export type StartUploadResult = ({ ok: true } & StartedUpload) | Failure;

/** Step 1 of adding a certificate with a file: where the browser uploads it. */
export async function startCertificateUploadAction(input: {
  workerId: string;
  fileName: string;
  size: number;
}): Promise<StartUploadResult> {
  try {
    return { ok: true, ...(await mutate(startCertificateUploadSpec, input)) };
  } catch (error) {
    return failure(error);
  }
}

/** Step 2: the file (if any) is in the bucket; check it and add the certificate. */
export async function addCertificateAction(
  input: Record<string, unknown>,
): Promise<{ ok: true } | Failure> {
  try {
    await mutate(addCertificateSpec, input);
  } catch (error) {
    return failure(error);
  }
  revalidatePath(`/app/people/${String(input.workerId ?? "")}`);
  revalidatePath(LIST_PATH);
  revalidatePath("/app/roster");
  return { ok: true };
}

export async function removeCertificateAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const workerId = String(formData.get("workerId") ?? "");
  return formAction(removeCertificateSpec as never, formData, () => "Removed", [
    `/app/people/${workerId}`,
    LIST_PATH,
    "/app/roster",
  ]);
}

/** "Confirm" a worker's own upload: it becomes their certificate and replaces the one before. */
export async function confirmCertificateAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const workerId = String(formData.get("workerId") ?? "");
  return formAction(confirmCertificateSpec as never, formData, () => "Confirmed", [
    `/app/people/${workerId}`,
    LIST_PATH,
    "/app/roster",
  ]);
}

/** "Reject" a worker's own upload, with the reason they see; the one before stays. */
export async function rejectCertificateAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const workerId = String(formData.get("workerId") ?? "");
  return formAction(rejectCertificateSpec as never, formData, () => "Not accepted", [
    `/app/people/${workerId}`,
    LIST_PATH,
  ]);
}

/** "Remind to renew" on the list or the person page: inbox now, email just after. */
export async function remindCertificatesAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const session = await getSession();
  const organisationId = session?.active?.organisationId;
  let result;
  try {
    result = await mutate(remindCertificatesSpec, {
      certificateIds: formData.getAll("certificateIds").map(String).join(","),
    });
  } catch (error) {
    return refusal(error);
  }
  if (organisationId && result.sent > 0) {
    after(() => emailCertificateReminders(organisationId, result));
  }
  revalidatePath(LIST_PATH);
  const workerId = formData.get("workerId");
  if (typeof workerId === "string" && workerId) revalidatePath(`/app/people/${workerId}`);
  return { ok: true, status: 200, message: remindMessage(result) };
}

// ---------------------------------------------------------------------------
// Opening a file and showing a number
// ---------------------------------------------------------------------------

const certificateIdSchema = z.object({ certificateId: z.uuid() });

const fileLinkSpec: MutationSpec<typeof certificateIdSchema, { url: string }> = {
  area: "people",
  module: "people",
  schema: certificateIdSchema,
  roles: CERTIFICATE_READERS,
  run: async ({ supabase, organisationId, data }) => {
    const url = await certificateFileLink(supabase, organisationId, data.certificateId);
    if (!url) throw new MutationError("invalid", "There's no file for this certificate.");
    return { url };
  },
  event: ({ data }) => ({
    action: "certificate.file_opened",
    entity: "worker_certificates",
    entityId: data.certificateId,
  }),
};

/** "View file": a 60-second link, made as the person (the bucket's policy decides). */
export async function certificateFileLinkAction(input: {
  certificateId: string;
}): Promise<{ ok: true; url: string } | Failure> {
  try {
    return { ok: true, ...(await mutate(fileLinkSpec, input)) };
  } catch (error) {
    return failure(error);
  }
}

export type RevealResult = { ok: true; value: string | null } | { ok: false; message: string };

/** Shows a certificate's number in full for owner, super admin and HR; audited by revealPii. */
export async function revealCertificateNumber(input: unknown): Promise<RevealResult> {
  const parsed = certificateIdSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "That can't be shown." };
  const session = await getSession();
  if (!session) redirect(SIGN_IN_PATH);
  if (!session.active) return { ok: false, message: "Your role can't see this in full." };
  try {
    const value = await revealPii({
      organisationId: session.active.organisationId,
      field: "certificate_number",
      entity: "worker_certificates",
      entityId: parsed.data.certificateId,
    });
    return { ok: true, value };
  } catch (error) {
    if (error instanceof PiiAccessError || error instanceof PiiRecordNotFoundError) {
      return { ok: false, message: error.message };
    }
    console.error("certificates.reveal_failed:", error instanceof Error ? error.name : "unknown");
    return { ok: false, message: "This can't be shown right now. Try again in a minute." };
  }
}
