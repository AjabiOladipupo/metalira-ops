"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import type { CapabilityPreview } from "@/server/capabilities/types";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { MutationError, mutate, type MutationSpec } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";

import {
  ATTENDANCE_WRITERS,
  attendanceSchema,
  attendanceSpec,
  checkAttendance,
} from "./attendance";

/**
 * Who clocks in (slice 12.9): one form, on Settings > Who clocks in and on a person's page. The
 * first press checks and shows who changes, who can't be off and whose shifts come off the roster
 * first; the second saves. Registered as `attendance.set` in src/server/capabilities/registry.ts.
 */

export type AttendanceFormState =
  (NonNullable<CompanyFormState> & { preview?: CapabilityPreview; blocked?: boolean }) | null;

const checkSpec: MutationSpec<
  typeof attendanceSchema,
  { preview: CapabilityPreview; blocked: boolean }
> = {
  area: "people",
  module: "people",
  schema: attendanceSchema,
  roles: ATTENDANCE_WRITERS,
  run: (ctx) => checkAttendance(ctx, ctx.data),
};

export async function setAttendanceAction(
  _prev: AttendanceFormState,
  formData: FormData,
): Promise<AttendanceFormState> {
  const values = formFields(formData);
  try {
    if (values.intent !== "save") {
      return { ok: true, status: 200, ...(await mutate(checkSpec, values)), values };
    }
    await mutate(attendanceSpec, values);
  } catch (error) {
    if (error instanceof MutationError) {
      if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
      if (error.code === "forbidden" || error.code === "invalid") {
        const field = Object.values(error.fieldErrors).find(Boolean);
        return {
          ok: false,
          status: error.code === "forbidden" ? 403 : 400,
          formError: field ?? error.message,
          fieldErrors: error.fieldErrors,
          values,
        };
      }
    }
    const cause = error instanceof MutationError ? error.cause : error;
    console.error("attendance.failed:", cause instanceof Error ? cause.name : "unknown error");
    return {
      ok: false,
      status: 500,
      formError: "That didn't work. Try again in a minute.",
      values,
    };
  }
  if (values.scope === "worker") revalidatePath(`/app/people/${values.target ?? ""}`);
  revalidatePath("/app/settings/attendance");
  revalidatePath("/app/roster", "layout");
  return { ok: true, status: 200, message: "Saved." };
}
