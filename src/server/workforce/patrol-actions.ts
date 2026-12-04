"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { MutationError } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";

import { setPatrolSchedule, stopPatrolSchedule } from "./patrol-schedules";

/**
 * Server Actions for a site's patrol rounds (slice L2.11): set rounds from a date, and stop them
 * after a last day. Each goes through `mutate()` (role, Shifts on, the site's area, Zod, then
 * one SQL function as the user, under their own RLS). Registered in
 * src/server/capabilities/registry.ts (`patrols.save_schedule`, `patrols.stop_schedule`).
 */

const FORBIDDEN = "Your role can't change patrol rounds.";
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
    "patrols.save_failed:",
    cause instanceof Error ? `${cause.name}: ${cause.message}` : "unknown error",
  );
  return { ok: false, status: 500, formError: FAILED, values };
}

function refresh(): void {
  revalidatePath("/app/clients", "layout");
  revalidatePath("/app/settings", "layout");
  revalidatePath("/app/attendance/patrols");
}

/** Sets a site's patrol rounds from a date; the ticked days and checkpoints arrive as lists. */
export async function savePatrolScheduleAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  const days = formData.getAll("days").filter((v): v is string => typeof v === "string");
  const ticked = formData
    .getAll("checkpointIds")
    .filter((v): v is string => typeof v === "string");
  const input = {
    ...fields,
    days: days.join(","),
    // "Some" with nothing ticked fails the schema with its own message.
    checkpointIds: fields.which === "some" ? ticked.join(",") || "none" : "all",
  };
  try {
    await setPatrolSchedule(input);
  } catch (error) {
    return refusal(error, fields);
  }
  refresh();
  return { ok: true, status: 200, message: "Patrol rounds saved" };
}

/** Stops a site's patrol rounds after a last day. */
export async function stopPatrolScheduleAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  try {
    await stopPatrolSchedule(fields);
  } catch (error) {
    return refusal(error, fields);
  }
  refresh();
  return { ok: true, status: 200, message: "Patrol rounds stopped" };
}
