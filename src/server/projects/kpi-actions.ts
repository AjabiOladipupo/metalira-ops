"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { KPI_STATUS_LABELS } from "@/lib/project-kpis";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { MutationError, mutate } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";
import { getSession } from "@/server/identity/session";
import { errorTag } from "@/server/payroll/error-tag";

import { logRiskSpec, recordReadingSpec, retireKpiSpec, saveKpiSpec, updateRiskSpec } from "./kpis";
import { notifyKpiReading } from "./notices";

/**
 * Server Actions for a project's KPIs and its risks and issues log (slice 8.3): add or change a
 * KPI, retire one, record or correct a reading, log a risk or issue and record a change to one.
 * Each goes through `mutate()`; registered in src/server/capabilities/registry.ts (`agent: false`
 * until 8.6). Logs carry error tags only, never the text.
 */

const PROJECTS_PATH = "/app/projects";
const FAILED = "That was not saved. Try again in a minute.";

function refusal(error: unknown, values?: Record<string, string>): NonNullable<CompanyFormState> {
  if (error instanceof MutationError) {
    if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
    if (error.code === "forbidden") {
      return { ok: false, status: 403, formError: error.message, values };
    }
    if (error.code === "invalid") {
      return {
        ok: false,
        status: 400,
        formError: Object.keys(error.fieldErrors).length > 0 ? undefined : error.message,
        fieldErrors: error.fieldErrors,
        values,
      };
    }
  }
  const cause = error instanceof MutationError ? error.cause : error;
  console.error("projects.kpis_failed:", errorTag(cause));
  return { ok: false, status: 500, formError: FAILED, values };
}

function done(values: Record<string, string>, message: string): CompanyFormState {
  revalidatePath(`${PROJECTS_PATH}/${values.projectId ?? ""}`);
  return { ok: true, status: 200, message };
}

/** "Add KPI" or "Save KPI". */
export async function saveKpiAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  try {
    await mutate(saveKpiSpec, values);
  } catch (error) {
    return refusal(error, values);
  }
  return done(values, values.kpiId ? "KPI saved" : "KPI added");
}

/** "Retire" on a KPI. */
export async function retireKpiAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  try {
    await mutate(retireKpiSpec, values);
  } catch (error) {
    return refusal(error, values);
  }
  return done(values, "KPI retired. Its readings stay.");
}

/** "Record reading" (or a correction of one). */
export async function recordReadingAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  const organisationId = (await getSession())?.active?.organisationId ?? null;
  let status: string | null;
  let id: string;
  try {
    ({ id, status } = await mutate(recordReadingSpec, values));
  } catch (error) {
    return refusal(error, values);
  }
  // Slice 8.8: a reading that turns the KPI red emails the manager and owners, after it is saved.
  if (organisationId && status === "red" && id) after(() => notifyKpiReading(organisationId, id));
  const word = status ? KPI_STATUS_LABELS[status as keyof typeof KPI_STATUS_LABELS] : null;
  return done(
    values,
    `${values.correctsId ? "Correction recorded" : "Reading recorded"}${word ? `: ${word.toLowerCase()}` : ""}`,
  );
}

/** "Log it": a new risk or issue. */
export async function logRiskAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  try {
    await mutate(logRiskSpec, values);
  } catch (error) {
    return refusal(error, values);
  }
  return done(values, values.kind === "issue" ? "Issue logged" : "Risk logged");
}

/** "Save update" on a risk or issue. */
export async function updateRiskAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  try {
    await mutate(updateRiskSpec, values);
  } catch (error) {
    return refusal(error, values);
  }
  return done(values, "Update saved");
}
