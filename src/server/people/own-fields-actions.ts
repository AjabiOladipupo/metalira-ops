"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { z } from "zod";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { MutationError, mutate, type MutationSpec } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";

import {
  checkOwnFieldFileSpec,
  fillOwnFieldsSpec,
  moveOwnFieldSpec,
  saveOwnFieldFileSpec,
  saveOwnFieldSpec,
  type OwnFieldFilePreview,
} from "./own-fields";

/**
 * Your own fields on screen (slice 2.5): Settings > Your own fields, a person's More details, and
 * filling in many people from a file. Logs carry error names only, never a field's name or a value.
 */

const SETTINGS_PATH = "/app/settings/own-fields";

function refusal(error: unknown): NonNullable<CompanyFormState> {
  if (error instanceof MutationError) {
    if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
    if (error.code === "forbidden") return { ok: false, status: 403, formError: error.message };
    if (error.code === "invalid") {
      const fields = Object.keys(error.fieldErrors).length > 0;
      return {
        ok: false,
        status: 400,
        formError: fields ? undefined : error.message,
        fieldErrors: error.fieldErrors,
      };
    }
  }
  const cause = error instanceof MutationError ? error.cause : error;
  console.error("own_fields.failed:", cause instanceof Error ? cause.name : "unknown error");
  return { ok: false, status: 500, formError: "The change was not saved. Try again." };
}

async function save<S extends z.ZodType, R>(
  spec: MutationSpec<S, R>,
  input: unknown,
  message: (result: R) => string,
  path: string,
): Promise<CompanyFormState> {
  let result: R;
  try {
    result = await mutate(spec, input);
  } catch (error) {
    return refusal(error);
  }
  revalidatePath(path);
  return { ok: true, status: 200, message: message(result) };
}

export async function saveOwnFieldAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  return save(
    saveOwnFieldSpec,
    values,
    () => (values.archive ? "Archived" : values.fieldId ? "Saved" : "Field added"),
    SETTINGS_PATH,
  );
}

export async function moveOwnFieldAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  return save(moveOwnFieldSpec, formFields(formData), () => "Moved", SETTINGS_PATH);
}

/**
 * A person's fields. Each input `f_<field>` comes with `was_<field>`, what it said when the page was
 * opened: only what this person changed is sent, and the database refuses it when somebody else changed
 * the same answer meanwhile, so a page left open never undoes theirs.
 */
export async function fillOwnFieldsAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const workerId = String(formData.get("workerId") ?? "");
  const values: Record<string, string> = {};
  const was: Record<string, string> = {};
  for (const [name, value] of formData) {
    if (!name.startsWith("f_") || typeof value !== "string") continue;
    const id = name.slice(2);
    const before = String(formData.get(`was_${id}`) ?? "");
    if (value.trim() === before) continue;
    values[id] = value;
    was[id] = before;
  }
  return save(
    fillOwnFieldsSpec,
    { workerId, values, was },
    ({ changes }) =>
      changes === 0
        ? "Nothing changed"
        : `${changes} ${changes === 1 ? "answer" : "answers"} saved`,
    `/app/people/${workerId}`,
  );
}

export type OwnFieldFileState =
  (NonNullable<CompanyFormState> & { preview?: OwnFieldFilePreview }) | null;

/** The first press checks the file and shows what would change; the second saves it. */
export async function ownFieldFileAction(
  _prev: OwnFieldFileState,
  formData: FormData,
): Promise<OwnFieldFileState> {
  const input = { file: formData.get("file"), digest: formData.get("digest") ?? undefined };
  try {
    if (formData.get("intent") !== "save") {
      return { ok: true, status: 200, preview: await mutate(checkOwnFieldFileSpec, input) };
    }
    const { people, changes } = await mutate(saveOwnFieldFileSpec, input);
    revalidatePath("/app/people");
    return {
      ok: true,
      status: 200,
      message: `${changes.toLocaleString("en-NG")} ${changes === 1 ? "answer" : "answers"} saved for ${people.toLocaleString("en-NG")} ${people === 1 ? "person" : "people"}.`,
    };
  } catch (error) {
    return refusal(error);
  }
}
