import "server-only";

import type { PostgrestError } from "@supabase/supabase-js";

import { refusalText } from "@/lib/refusals";
import { MutationError, mutate, type MutationSpec } from "@/server/identity/mutate";

import { throwAttendanceRefusal } from "./attendance-refusal";
import { createDepartmentSchema, updateDepartmentSchema } from "./schemas";
import { PEOPLE_EDITORS } from "./workers";

/**
 * Departments (slice 1.5): add, rename and set the head. Owner, admin and hr, as for workers.
 * Each write goes through `mutate()` with the signed-in user's client, so RLS applies and the
 * row audit trigger on `departments` logs the before and after.
 *
 * Slice 12.6: a department can sit under another, 3 levels at most. The database decides (loops
 * MLDL1, a fourth level MLDL2, another company's department by foreign key); this only puts its
 * answer on the "Sits under" field.
 */

function fromDbError(error: PostgrestError): never {
  const text = `${error.message} ${error.details ?? ""}`;
  throwAttendanceRefusal(error);
  if (error.code === "42501") {
    throw new MutationError("forbidden", "Your role can't make this change.");
  }
  if (error.code === "23505" && text.includes("departments_organisation_name_key")) {
    const message = "A department with this name already exists.";
    throw new MutationError("invalid", message, { name: message });
  }
  if (error.code === "23503" && text.includes("head_worker")) {
    const message = "That employee wasn't found.";
    throw new MutationError("invalid", message, { headWorkerId: message });
  }
  if (error.code === "23503" && text.includes("departments_parent_fkey")) {
    const message = "That department wasn't found.";
    throw new MutationError("invalid", message, { parentId: message });
  }
  if (error.code === "MLDL1" || error.code === "MLDL2") {
    const message = refusalText(error.code) ?? error.message;
    throw new MutationError("invalid", message, { parentId: message });
  }
  throw new Error(`Database refused the change (${error.code}): ${error.message}`);
}

export const createDepartmentSpec: MutationSpec<typeof createDepartmentSchema, { id: string }> = {
  area: "settings",
  schema: createDepartmentSchema,
  roles: PEOPLE_EDITORS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: row, error } = await supabase
      .from("departments")
      .insert({
        organisation_id: organisationId,
        name: data.name,
        head_worker_id: data.headWorkerId,
        parent_id: data.parentId,
      })
      .select("id")
      .single();
    if (error) fromDbError(error);
    return { id: row.id };
  },
};

export function createDepartment(input: unknown): Promise<{ id: string }> {
  return mutate(createDepartmentSpec, input);
}

export const updateDepartmentSpec: MutationSpec<typeof updateDepartmentSchema, { id: string }> = {
  area: "settings",
  schema: updateDepartmentSchema,
  roles: PEOPLE_EDITORS,
  run: async ({ supabase, organisationId, data }) => {
    const update = supabase
      .from("departments")
      .update({
        name: data.name,
        head_worker_id: data.headWorkerId,
        ...(data.parentId !== undefined ? { parent_id: data.parentId } : {}),
      })
      .eq("id", data.departmentId)
      .eq("organisation_id", organisationId);
    // Review L3: a page opened before someone else's change never puts the old name, head or place
    // back. The condition is part of the write, so two saves at once can't both pass it.
    const { data: row, error } = await (
      data.expectedUpdatedAt ? update.eq("updated_at", data.expectedUpdatedAt) : update
    )
      .select("id")
      .maybeSingle();
    if (error) fromDbError(error);
    if (!row) {
      throw new MutationError(
        "invalid",
        data.expectedUpdatedAt
          ? "This department changed. Reload."
          : "That department wasn't found.",
      );
    }
    return { id: row.id };
  },
};

export function updateDepartment(input: unknown): Promise<{ id: string }> {
  return mutate(updateDepartmentSpec, input);
}
