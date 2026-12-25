"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { z } from "zod";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { formatDate } from "@/lib/dates";
import { PII_FIELDS } from "@/lib/mask";
import { decodeLineManager } from "@/lib/people";
import { createServerSupabase } from "@/lib/supabase/server";
import { PiiKeyError } from "@/server/crypto/pii";
import type { CompanyFormState as PeopleFormState } from "@/server/identity/company-form-state";
import { MutationError, mutate } from "@/server/identity/mutate";
import { allowanceInput } from "./schemas";
import { formFields } from "@/server/identity/schemas";
import { getSession } from "@/server/identity/session";

import { notifyApproversOfNewWorkerBankDetails } from "./bank-change-notices";
import { createDepartment, updateDepartment } from "./departments";
import { echoableValues, mappingFormInput, workerFormErrors, workerFormInput } from "./form-input";
import { saveMapping } from "./mapping";
import {
  notifyLineManager,
  notifyLineManagerOfEdit,
  shouldNotifyLineManager,
} from "./mapping-notify";
import { loadMappingTargets } from "./people-data";
import { PiiAccessError, PiiRecordNotFoundError, revealPii } from "./pii-access";
import { BulkRefusal } from "./bulk";
import { endEmploymentWithNoticeSpec } from "./offboarding";
import { addPayRate, cancelPayRate, createWorker, updateWorker } from "./workers";
import { errorSummary } from "@/lib/observability/scrub";

/**
 * Server Actions for the People screens (slice 1.5). Each one goes through a helper that runs
 * `mutate()`: the caller's role in the active organisation is checked here, on the server, for
 * every action (owner, admin and hr change people; everyone else is refused with 403), then the
 * input is validated and written with the caller's own client, so RLS and the database's rules
 * apply again and the audit triggers log the change.
 */

const FORBIDDEN = "Only an owner, an admin or HR can change employee records.";
const FAILED = "That was not saved. Try again in a minute.";

function refusal(
  error: unknown,
  values?: Record<string, string>,
  mapErrors: (e: Partial<Record<string, string>>) => Partial<Record<string, string>> = (e) => e,
): PeopleFormState {
  if (error instanceof MutationError) {
    if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
    if (error.code === "forbidden") return { ok: false, status: 403, formError: FORBIDDEN, values };
    if (error.code === "invalid") {
      return {
        ok: false,
        status: 400,
        formError: error.message,
        fieldErrors: mapErrors(error.fieldErrors),
        values,
      };
    }
  }
  // Names and messages only: never the input, which can hold personal data.
  const cause = error instanceof MutationError ? error.cause : error;
  console.error("people.save_failed:", errorSummary(cause));
  return { ok: false, status: 500, formError: FAILED, values };
}

function refreshPeople(): void {
  revalidatePath("/app/people", "layout");
}

// ---------------------------------------------------------------------------
// Workers
// ---------------------------------------------------------------------------

/** Refuses a site the Add form doesn't offer: archived, a client's while billing is off, or not theirs. */
async function assertSiteOffered(siteId: string): Promise<void> {
  const organisationId = (await getSession())?.active?.organisationId;
  if (!organisationId) return; // mutate() refuses next.
  const { sites } = await loadMappingTargets(await createServerSupabase(), organisationId);
  if (!sites.some((s) => s.value === siteId)) {
    const message = "Choose a place from the list.";
    throw new MutationError("invalid", message, { siteId: message });
  }
}

/**
 * Slice 13.5: puts someone just added at the site chosen on the form, through the mapping panel's
 * own save: the same roles, rules, start day (tomorrow, or their start date if later), audit row
 * and line manager email. The person is already on the record, so a refusal here is told on their
 * page instead of the form, which would add them twice.
 */
async function placeNewWorker(
  workerId: string,
  siteId: string,
  fields: Record<string, string>,
): Promise<"clocking" | "refused" | null> {
  try {
    const saved = await saveMapping({
      workerId,
      siteId,
      departmentId: fields.departmentId ?? "",
      ...decodeLineManager(fields.lineManager),
    });
    if (shouldNotifyLineManager(saved)) {
      const supabase = await createServerSupabase();
      after(() => notifyLineManager(supabase, saved));
    }
    return null;
  } catch (error) {
    const cause = error instanceof MutationError ? (error.cause as { code?: unknown }) : null;
    // MLTG2 (slice 12.9): nobody paid by the day or hour goes where people don't clock in.
    if (cause?.code === "MLTG2") return "clocking";
    console.error("people.place_new_failed:", errorSummary(error));
    return "refused";
  }
}

export async function createWorkerAction(
  _prev: PeopleFormState,
  formData: FormData,
): Promise<PeopleFormState> {
  const { siteId = "", ...fields } = formFields(formData);
  let created: Awaited<ReturnType<typeof createWorker>>;
  try {
    // Slice 13.5: a site nobody could be put at is refused before anyone is added.
    if (siteId) await assertSiteOffered(siteId);
    created = await createWorker({
      ...workerFormInput(fields, "create"),
      allowances: allowanceInput(fields),
    });
  } catch (error) {
    return refusal(error, { ...echoableValues(fields), siteId }, workerFormErrors);
  }
  // Bank details given here wait for a second approver (slice 1.7): tell the approvers.
  const organisationId = (await getSession())?.active?.organisationId;
  if (created.bankDetailsPending && organisationId) {
    after(() => notifyApproversOfNewWorkerBankDetails(organisationId, created.id));
  }
  const refused = siteId ? await placeNewWorker(created.id, siteId, fields) : null;
  refreshPeople();
  redirect(`/app/people/${created.id}${refused ? `?place=${refused}` : ""}`);
}

export async function updateWorkerAction(
  _prev: PeopleFormState,
  formData: FormData,
): Promise<PeopleFormState> {
  const fields = formFields(formData);
  let updated: Awaited<ReturnType<typeof updateWorker>>;
  try {
    updated = await updateWorker(workerFormInput(fields, "update"));
  } catch (error) {
    return refusal(error, echoableValues(fields), workerFormErrors);
  }
  // A new line manager is told by email after the response, as from the mapping panel.
  const change = updated.lineManagerChange;
  if (change) {
    const supabase = await createServerSupabase();
    after(() => notifyLineManagerOfEdit(supabase, change));
  }
  refreshPeople();
  redirect(`/app/people/${updated.id}`);
}

// ---------------------------------------------------------------------------
// Pay
// ---------------------------------------------------------------------------

/** "Change pay": a new dated version from the chosen date; the current one closes the day before. */
export async function changePayAction(
  _prev: PeopleFormState,
  formData: FormData,
): Promise<PeopleFormState> {
  const fields = formFields(formData);
  try {
    await addPayRate({ ...fields, allowances: allowanceInput(fields) });
  } catch (error) {
    return refusal(error, echoableValues(fields));
  }
  refreshPeople();
  const from = fields.effectiveFrom ? ` It applies from ${formatDate(fields.effectiveFrom)}.` : "";
  return { ok: true, status: 200, message: `Pay change saved.${from}` };
}

/** Cancels a scheduled pay version and reopens the one before it. */
export async function cancelPayRateAction(
  _prev: PeopleFormState,
  formData: FormData,
): Promise<PeopleFormState> {
  const fields = formFields(formData);
  try {
    await cancelPayRate(fields);
  } catch (error) {
    return refusal(error);
  }
  refreshPeople();
  return { ok: true, status: 200, message: "Scheduled pay change cancelled." };
}

// ---------------------------------------------------------------------------
// End employment
// ---------------------------------------------------------------------------

export async function endEmploymentAction(
  _prev: PeopleFormState,
  formData: FormData,
): Promise<PeopleFormState> {
  const fields = formFields(formData);
  // Slice L2.14: the employee page ends one person with preset A's notice and a leaving reason,
  // through the same spec as Lira's card (mutate(): roles, People area, Zod, audit).
  const input = { ...fields, workerIds: fields.workerId ?? "" };
  let ended: Awaited<ReturnType<typeof endEmploymentWithNoticeSpec.run>>;
  try {
    ended = await mutate(endEmploymentWithNoticeSpec, input);
  } catch (error) {
    if (error instanceof BulkRefusal && error.problems[0]) {
      return refusal(
        new MutationError("invalid", error.problems[0].reason),
        echoableValues(fields),
      );
    }
    return refusal(error, echoableValues(fields), (e) => ({
      ...e,
      ...(e.workerIds ? { endDate: e.workerIds } : {}),
    }));
  }
  refreshPeople();
  const person = ended.people[0];
  const notice =
    person?.noticeOutcome === "in_lieu"
      ? ` Notice runs to ${formatDate(person.noticeEndsOn)}: ${person.unworkedNoticeDays} notice ${person.unworkedNoticeDays === 1 ? "day" : "days"} not worked ${person.unworkedNoticeDays === 1 ? "is" : "are"} paid in lieu.`
      : person?.noticeOutcome === "worked"
        ? ` Notice runs to ${formatDate(person.noticeEndsOn)}.`
        : person && person.noticeDays > 0
          ? ` Notice runs to ${formatDate(person.noticeEndsOn)}; the days after the last day aren't paid in lieu.`
          : "";
  return {
    ok: true,
    status: 200,
    message: `Employment ends on ${formatDate(ended.endDate)}.${notice} Final pay is due by ${formatDate(ended.endDate)}.`,
  };
}

// ---------------------------------------------------------------------------
// Reveal personal data
// ---------------------------------------------------------------------------

const revealInput = z.object({
  workerId: z.uuid(),
  field: z.enum(PII_FIELDS),
});

export type RevealResult = { ok: true; value: string | null } | { ok: false; message: string };

/**
 * Shows one personal data field of one worker in full, for roles allowed to see it (owner and
 * hr every field, finance bank account numbers only). The role is checked against the caller's
 * own membership and every reveal is written to the audit log by `revealPii`.
 */
export async function revealWorkerPii(input: unknown): Promise<RevealResult> {
  const parsed = revealInput.safeParse(input);
  if (!parsed.success) return { ok: false, message: "That can't be shown." };
  const session = await getSession();
  if (!session) redirect(SIGN_IN_PATH);
  if (!session.active) return { ok: false, message: "Your role can't see this in full." };
  try {
    const value = await revealPii({
      organisationId: session.active.organisationId,
      field: parsed.data.field,
      entity: "workers",
      entityId: parsed.data.workerId,
    });
    return { ok: true, value };
  } catch (error) {
    if (error instanceof PiiAccessError || error instanceof PiiRecordNotFoundError) {
      return { ok: false, message: error.message };
    }
    console.error(
      "people.reveal_failed:",
      error instanceof PiiKeyError
        ? "PiiKeyError"
        : error instanceof Error
          ? error.name
          : "unknown",
    );
    return { ok: false, message: "This can't be shown right now. Try again in a minute." };
  }
}

// ---------------------------------------------------------------------------
// Departments
// ---------------------------------------------------------------------------

function refreshDepartments(): void {
  revalidatePath("/app/settings/departments");
  refreshPeople();
}

export async function createDepartmentAction(
  _prev: PeopleFormState,
  formData: FormData,
): Promise<PeopleFormState> {
  const fields = formFields(formData);
  try {
    await createDepartment(fields);
  } catch (error) {
    return refusal(error, echoableValues(fields));
  }
  refreshDepartments();
  return { ok: true, status: 200, message: `${fields.name?.trim() ?? "Department"} added.` };
}

export async function updateDepartmentAction(
  _prev: PeopleFormState,
  formData: FormData,
): Promise<PeopleFormState> {
  const fields = formFields(formData);
  try {
    await updateDepartment(fields);
  } catch (error) {
    return refusal(error, echoableValues(fields));
  }
  refreshDepartments();
  return { ok: true, status: 200, message: "Saved" };
}

// ---------------------------------------------------------------------------
// Mapping (slice 1.6)
// ---------------------------------------------------------------------------

/**
 * "Save mapping": department and line manager change at once; site and project changes apply
 * from the next shift, with the old rows kept and closed the day before. The line manager is
 * told by email after the response.
 */
export async function saveMappingAction(
  _prev: PeopleFormState,
  formData: FormData,
): Promise<PeopleFormState> {
  let saved: Awaited<ReturnType<typeof saveMapping>>;
  try {
    saved = await saveMapping(mappingFormInput(formData));
  } catch (error) {
    return refusal(error, undefined, workerFormErrors);
  }

  if (shouldNotifyLineManager(saved)) {
    const supabase = await createServerSupabase();
    after(() => notifyLineManager(supabase, saved));
  }
  refreshPeople();

  if (!saved.changed) return { ok: true, status: 200, message: "No changes to save." };
  return {
    ok: true,
    status: 200,
    message: saved.assignmentsChanged
      ? `Saved. Site and project changes apply from ${formatDate(saved.effectiveFrom)}.${
          // Slice 6.11: mapped to an office, so off their shifts at clients' sites from then.
          saved.releasedShifts ? ` ${saved.releasedShifts}.` : ""
        }`
      : "Saved",
  };
}
