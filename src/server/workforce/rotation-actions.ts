"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { MutationError, mutate } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";

import { applyRotationsSpec } from "./rotation-apply";
import { archivePattern, createPattern, setWorkerRotation, stopWorkerRotation } from "./rotations";

/**
 * Server Actions for rotations (slice L2.19): add and archive a pattern (Settings > Rotation
 * patterns), set and stop a worker's rotation (the worker page), and apply rotations to the roster
 * (Roster > Rotations, the ticked people only). Each goes through `mutate()` (role, Shifts on,
 * area, Zod, then the database as the user, under their own RLS). Registered in
 * src/server/capabilities/registry.ts.
 */

const FORBIDDEN = "Your role can't change rotations.";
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
    "rotations.save_failed:",
    cause instanceof Error ? `${cause.name}: ${cause.message}` : "unknown error",
  );
  return { ok: false, status: 500, formError: FAILED, values };
}

function refresh(): void {
  revalidatePath("/app/settings/rotations");
  revalidatePath("/app/people", "layout");
  revalidatePath("/app/roster", "layout");
}

export async function createPatternAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  try {
    await createPattern(fields);
  } catch (error) {
    return refusal(error, fields);
  }
  refresh();
  return { ok: true, status: 200, message: "Pattern added" };
}

export async function archivePatternAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  try {
    await archivePattern(fields);
  } catch (error) {
    return refusal(error, fields);
  }
  refresh();
  return { ok: true, status: 200, message: "Pattern archived" };
}

export async function setWorkerRotationAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  try {
    await setWorkerRotation(fields);
  } catch (error) {
    return refusal(error, fields);
  }
  refresh();
  return {
    ok: true,
    status: 200,
    message: "Rotation saved. Apply it on the roster to add shifts.",
  };
}

export async function stopWorkerRotationAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  try {
    await stopWorkerRotation(fields);
  } catch (error) {
    return refusal(error, fields);
  }
  refresh();
  return {
    ok: true,
    status: 200,
    message: "Rotation stopped. Shifts already on the roster stay until you remove them.",
  };
}

/** Applies the ticked people's rotations from the list on Roster > Rotations. */
export async function applyRotationsAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const fields = formFields(formData);
  let rows: unknown;
  try {
    rows = JSON.parse(fields.rows ?? "[]");
  } catch {
    return { ok: false, status: 400, formError: "That list can't be confirmed. Make it again." };
  }
  const selected = formData.getAll("selected").filter((v): v is string => typeof v === "string");
  if (selected.length === 0) {
    return { ok: false, status: 400, formError: "Tick at least one person." };
  }
  try {
    const result = await mutate(applyRotationsSpec, {
      from: fields.from,
      weeks: fields.weeks,
      siteId: fields.siteId,
      rows,
      selected,
    });
    refresh();
    const missed = result.rows.filter((r) => r.outcome !== "assigned");
    return {
      ok: true,
      status: 200,
      message: [
        `${result.assigned} ${result.assigned === 1 ? "shift" : "shifts"} assigned.`,
        ...missed.map((r) =>
          `${r.person}: ${r.assigned} of ${r.planned}. ${r.reason ?? ""}`.trim(),
        ),
        "Nothing is published yet.",
      ].join(" "),
    };
  } catch (error) {
    return refusal(error);
  }
}
