"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { SIGN_IN_PATH, WORKER_SIGN_IN_PATH } from "@/lib/auth/routes";
import { cleanRunText } from "@/lib/timesheets/clean-chunks";
import { formatMinutes } from "@/lib/timesheets/minutes";
import { noteInWords } from "@/server/identity/action-words";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { MutationError, mutate } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";
import { ownContext } from "@/server/people/own-requests";

import type { WorkerActionState } from "./action-state";
import {
  approveCleanSpec,
  approveLineSpec,
  rejectLineSpec,
  reopenLineSpec,
  runApproveClean,
  runDisputeLine,
  type CleanResult,
} from "./timesheet-approval";
import { adjustDaySpec, fillApproveSpec } from "./timesheet-fill";
import { strictCleanSpec } from "./timesheet-strict";

/**
 * Server Actions for timesheet approval (slice 4.3). Manager actions go through `mutate()` (role,
 * module, then Zod, then one SQL function as the user, which checks the caller again: the
 * worker's line manager, ops_manager, admin or owner, never their own day). "This is wrong" runs
 * with the worker's own session from /m/hours (channel worker_app). Registered in
 * src/server/capabilities/registry.ts. Logs carry error names only.
 */

const TIMESHEETS_PATH = "/app/timesheets";
const FORBIDDEN = "Your role can't decide this timesheet.";
const FAILED = "That was not saved. Try again in a minute.";

function refusal(error: unknown, values?: Record<string, string>): CompanyFormState {
  if (error instanceof MutationError) {
    if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
    if (error.code === "forbidden") {
      return { ok: false, status: 403, formError: error.message || FORBIDDEN, values };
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
  console.error(
    "timesheets.decision_failed:",
    cause instanceof Error ? cause.name : "unknown error",
  );
  return { ok: false, status: 500, formError: FAILED, values };
}

/** Approve: the day is decided and, on a post with minutes, its Work Unit is made. */
export async function approveTimesheetLineAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  let result;
  try {
    result = await mutate(approveLineSpec, fields);
  } catch (error) {
    return refusal(error, fields);
  }
  revalidatePath(TIMESHEETS_PATH);
  const unit = result.workUnitId
    ? result.billable
      ? " · ready to bill"
      : " · billed with the contract"
    : "";
  return {
    ok: true,
    status: 200,
    message: `Approved · ${formatMinutes(result.workedMinutes)} worked${unit}`,
  };
}

/** Reject, with a reason; the worker is told. */
export async function rejectTimesheetLineAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  try {
    await mutate(rejectLineSpec, fields);
  } catch (error) {
    return refusal(error, fields);
  }
  revalidatePath(TIMESHEETS_PATH);
  return { ok: true, status: 200, message: await noteInWords("Rejected · the {worker} is told") };
}

/** Reopen a decided day, with a reason; its Work Unit is cancelled and a late punch counts. */
export async function reopenTimesheetLineAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  let result;
  try {
    result = await mutate(reopenLineSpec, fields);
  } catch (error) {
    return refusal(error, fields);
  }
  revalidatePath(TIMESHEETS_PATH);
  return {
    ok: true,
    status: 200,
    message: `Reopened · ${formatMinutes(result.workedMinutes)} worked${result.cancelledWorkUnitId ? " · approved work cancelled" : ""}`,
  };
}

export type CleanActionState = {
  ok: boolean;
  message?: string;
  formError?: string;
  /** It failed for no reason of its own: the same press may work the next time. */
  again?: boolean;
  /** The dry run's answer, shown before the person confirms. */
  preview?: CleanResult;
  /** What was approved and refused, after confirming. */
  result?: CleanResult;
} | null;

/**
 * "Approve N clean". `mode=preview` runs the dry run (what would be approved and what is refused,
 * by name); `mode=apply` approves. Both through the same checks as one approval. The screen sends 100
 * days at a time (src/lib/timesheets/clean-chunks.ts); `more` says that another part follows, and the
 * list is drawn again after the last.
 */
export async function approveCleanTimesheetLinesAction(
  _prev: CleanActionState,
  formData: FormData,
): Promise<CleanActionState> {
  const fields = formFields(formData);
  const preview = fields.mode !== "apply";
  try {
    if (preview) {
      const spec = {
        ...approveCleanSpec,
        run: ({ supabase, organisationId, data }: Parameters<typeof approveCleanSpec.run>[0]) =>
          runApproveClean(supabase, organisationId, data.lineIds, true),
      };
      const result = await mutate(spec, fields);
      return { ok: true, preview: result };
    }
    const result = await mutate(approveCleanSpec, fields);
    if (fields.more !== "1") revalidatePath(TIMESHEETS_PATH);
    return {
      ok: true,
      result,
      message: cleanRunText({
        approved: result.approved.length,
        refused: result.refused.length,
      }),
    };
  } catch (error) {
    const state = refusal(error);
    return { ok: false, formError: state?.formError ?? FAILED, again: state?.status === 500 };
  }
}

/** "This is wrong" on /m/hours: the worker disputes their own day with a reason. */
export async function disputeTimesheetLineAction(
  _prev: WorkerActionState,
  formData: FormData,
): Promise<WorkerActionState> {
  try {
    await runDisputeLine(await ownContext(), formFields(formData));
  } catch (error) {
    if (error instanceof MutationError) {
      if (error.code === "unauthenticated") redirect(WORKER_SIGN_IN_PATH);
      if (error.code === "invalid" || error.code === "forbidden") {
        return { ok: false, message: error.message };
      }
    }
    console.error(
      "timesheets.dispute_failed:",
      error instanceof Error ? error.name : "unknown error",
    );
    return { ok: false, message: "That was not sent. Try again in a minute." };
  }
  revalidatePath("/m/hours");
  return { ok: true, message: "Sent to your manager. You will see their decision here." };
}

/**
 * Fill and approve (slice L2.7): only Lira's confirmation card runs this change, after showing
 * every day; the spec itself refuses any other caller (src/server/workforce/timesheet-fill.ts).
 * The action exists so the capability registry names it.
 */
export async function fillAndApproveTimesheetsAction(input: unknown): Promise<CompanyFormState> {
  try {
    await mutate(fillApproveSpec, input);
  } catch (error) {
    return refusal(error);
  }
  return { ok: true, status: 200, message: "Saved" };
}

/**
 * Approve the strictly clean days (slice L2.15): only Lira's confirmation card runs this change,
 * after showing the days by site; the spec itself refuses any other caller
 * (src/server/workforce/timesheet-strict.ts). The action exists so the capability registry names
 * it.
 */
export async function approveStrictCleanAction(input: unknown): Promise<CompanyFormState> {
  try {
    await mutate(strictCleanSpec, input);
  } catch (error) {
    return refusal(error);
  }
  return { ok: true, status: 200, message: "Saved" };
}

/**
 * Adjust one day (owner's decision of 3 Dec 2026): only Lira's confirmation card runs this change,
 * after showing the day; the spec itself refuses any other caller. The action exists so the
 * capability registry names it.
 */
export async function adjustTimesheetDayAction(input: unknown): Promise<CompanyFormState> {
  try {
    await mutate(adjustDaySpec, input);
  } catch (error) {
    return refusal(error);
  }
  return { ok: true, status: 200, message: "Saved" };
}
