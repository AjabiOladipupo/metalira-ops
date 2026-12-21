"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { SIGN_IN_PATH } from "@/lib/auth/routes";

import type { AttendanceEffectView } from "@/lib/attendance-effect";

import { previewAttendanceEffectSpec, saveAttendanceSpec } from "./attendance-settings";
import type { CompanyFormState } from "./company-form-state";
import { MutationError, mutate } from "./mutate";
import { formFields } from "./schemas";

const FORBIDDEN = "Only an owner or an admin can change company settings.";
const FAILED = "That was not saved. Try again in a minute.";

/** Settings -> Company -> Attendance: save the grace period and the no-show time. */
export async function saveAttendance(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  try {
    await mutate(saveAttendanceSpec, values);
  } catch (error) {
    if (error instanceof MutationError) {
      if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
      if (error.code === "forbidden") {
        return { ok: false, status: 403, formError: FORBIDDEN, values };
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
    console.error(
      "company.attendance_save_failed:",
      error instanceof Error ? error.name : "unknown error",
    );
    return { ok: false, status: 500, formError: FAILED, values };
  }
  revalidatePath("/app/settings/company");
  return { ok: true, status: 200, message: "Saved" };
}

/** What the attendance form keeps between its two presses (slice 11.12). */
export type AttendanceFormState =
  (NonNullable<CompanyFormState> & { effect?: AttendanceEffectView }) | null;

/**
 * Settings -> Company -> Attendance in two presses (slice 11.12, Phase 11 R17): the first
 * (`intent` not "save") shows what the minutes would have done to the last released payroll
 * period, writing nothing; the second saves exactly as `saveAttendance` does. The two presses are
 * a convenience, not a gate: a hand-made request with `intent=save` saves without a preview, as
 * the old form did, through the same specification (roles, Zod, audit).
 */
export async function saveAttendanceStep(
  prev: CompanyFormState,
  formData: FormData,
): Promise<AttendanceFormState> {
  const values = formFields(formData);
  if (values.intent === "save") return saveAttendance(prev, formData);
  try {
    const effect = await mutate(previewAttendanceEffectSpec, values);
    return { ok: true, status: 200, effect, values };
  } catch (error) {
    if (error instanceof MutationError) {
      if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
      if (error.code === "forbidden") {
        return { ok: false, status: 403, formError: FORBIDDEN, values };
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
    console.error(
      "company.attendance_preview_failed:",
      error instanceof Error ? error.name : "unknown error",
    );
    return { ok: false, status: 500, formError: FAILED, values };
  }
}
