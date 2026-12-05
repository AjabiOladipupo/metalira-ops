"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import type { CapabilityPreview } from "@/server/capabilities/types";
import { MutationError, mutate, type MutationSpec } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";

import { errorTag } from "./error-tag";
import type { RunFormState } from "./run-actions";
import { PAYROLL_READERS } from "./runs";
import {
  addSetOffAgreementSpec,
  finalSetOffSchema,
  finalSetOffSpec,
  previewFinalSetOff,
  setOffScanFile,
  signSetOffScan,
  startSetOffUploadSpec,
  voidSetOffAgreementSpec,
  type StartedSetOffUpload,
} from "./set-off";

/**
 * Server Actions for slice LW.1's set-off on a leaver's final pay: record a signed agreement (with
 * its scan), void one, open a scan, and add a set-off to a final-pay draft (preview first, then
 * add and recalculate). Each goes through `mutate()`; registered in
 * src/server/capabilities/registry.ts. Logs carry error tags only.
 */

const FAILED = "That was not saved. Try again in a minute.";

type Failure = { ok: false; message: string };

function refusal(error: unknown, values?: Record<string, string>): RunFormState {
  if (error instanceof MutationError) {
    if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
    if (error.code === "forbidden")
      return { ok: false, status: 403, formError: error.message, values };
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
  console.error("payroll_set_off.save_failed:", errorTag(cause));
  return { ok: false, status: 500, formError: FAILED, values };
}

function failure(error: unknown): Failure {
  const r = refusal(error);
  if (r && !r.ok) {
    const field = Object.values(r.fieldErrors ?? {}).find(Boolean);
    return { ok: false, message: r.formError ?? field ?? "Check the details." };
  }
  return { ok: false, message: FAILED };
}

const PAYROLL_PATH = "/app/payroll";

/** Step 1 of recording an agreement with a scan: where the browser uploads it. */
export async function startSetOffUploadAction(input: {
  workerId: string;
  fileName: string;
  size: number;
}): Promise<({ ok: true } & StartedSetOffUpload) | Failure> {
  try {
    return { ok: true, ...(await mutate(startSetOffUploadSpec, input)) };
  } catch (error) {
    return failure(error);
  }
}

/** Step 2: check the scan (if any) and record the agreement. */
export async function addSetOffAgreementAction(
  input: Record<string, unknown>,
): Promise<{ ok: true } | Failure> {
  try {
    await mutate(addSetOffAgreementSpec, input);
  } catch (error) {
    return failure(error);
  }
  revalidatePath(PAYROLL_PATH, "layout");
  return { ok: true };
}

/** "Void": the agreement backs no new set-off; a draft's set-off against it is refused. */
export async function voidSetOffAgreementAction(
  _prev: RunFormState,
  formData: FormData,
): Promise<RunFormState> {
  const values = formFields(formData);
  try {
    await mutate(voidSetOffAgreementSpec, values);
  } catch (error) {
    return refusal(error, values);
  }
  revalidatePath(PAYROLL_PATH, "layout");
  return { ok: true, status: 200, message: "Voided" };
}

const agreementIdSchema = z.object({ agreementId: z.uuid() });

const scanLinkSpec: MutationSpec<
  typeof agreementIdSchema,
  { path: string; fileName: string }
> = {
  area: "payroll",
  module: "payroll",
  schema: agreementIdSchema,
  roles: PAYROLL_READERS,
  run: async ({ supabase, organisationId, data }) => {
    const file = await setOffScanFile(supabase, organisationId, data.agreementId);
    if (!file) throw new MutationError("invalid", "There's no scan for this agreement.");
    return file;
  },
  event: ({ data }) => ({
    action: "payroll.set_off_scan_opened",
    entity: "worker_set_off_agreements",
    entityId: data.agreementId,
  }),
};

/**
 * "View scan": the agreement read under the person's own RLS and the audit row written by
 * `mutate()`, then a 60-second link signed with the secret key (security L1).
 */
export async function setOffScanLinkAction(input: {
  agreementId: string;
}): Promise<{ ok: true; url: string } | Failure> {
  let file: { path: string; fileName: string };
  try {
    file = await mutate(scanLinkSpec, input);
  } catch (error) {
    return failure(error);
  }
  const url = await signSetOffScan(file);
  if (!url) return { ok: false, message: "The scan couldn't be opened. Try again in a minute." };
  return { ok: true, url };
}

const previewSetOffSpec: MutationSpec<typeof finalSetOffSchema, CapabilityPreview> = {
  area: "payroll",
  module: "payroll",
  schema: finalSetOffSchema,
  roles: finalSetOffSpec.roles,
  run: (ctx) => previewFinalSetOff(ctx, ctx.data),
};

/** "Set off against final pay": preview (net before and after), then add and recalculate. */
export async function addFinalSetOffAction(
  _prev: RunFormState,
  formData: FormData,
): Promise<RunFormState> {
  const values = formFields(formData);
  if (values.intent !== "save") {
    try {
      return { ok: true, status: 200, preview: await mutate(previewSetOffSpec, values), values };
    } catch (error) {
      return refusal(error, values);
    }
  }
  let result: { runId: string };
  try {
    result = await mutate(finalSetOffSpec, values);
  } catch (error) {
    return refusal(error, values);
  }
  revalidatePath(`${PAYROLL_PATH}/${result.runId}`);
  return { ok: true, status: 200, message: "Added and recalculated" };
}
