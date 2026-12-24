"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";
import type { z } from "zod";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import type { FreeItem } from "@/lib/equipment";
import { errorSummary } from "@/lib/observability/scrub";
import { MutationError, mutate, type MutationSpec } from "@/server/identity/mutate";

import {
  archiveEquipmentKindSpec,
  equipmentFileSpec,
  equipmentOnPaperSpec,
  findEquipmentPersonSpec,
  findEquipmentSpec,
  recordEquipmentSpec,
  saveEquipmentItemSpec,
  saveEquipmentKindSpec,
  stopEquipmentItemSpec,
  undoEquipmentSpec,
  type EquipmentFileCheck,
  type FoundHolder,
} from "./equipment";
import { emailEquipmentGiven } from "./equipment-notices";

/**
 * The equipment register on the manager's screens (slice 2.4). Every one goes through `mutate()`. Logs
 * carry error names only.
 */
type Refused = { ok: false; message: string; fields?: Partial<Record<string, string>> };
export type EquipmentResult<T = unknown> = ({ ok: true } & T) | Refused;

async function run<S extends z.ZodType, R>(
  spec: MutationSpec<S, R>,
  input: unknown,
): Promise<{ ok: true; result: R } | Refused> {
  try {
    return { ok: true, result: await mutate(spec, input) };
  } catch (error) {
    if (error instanceof MutationError) {
      if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
      if (error.code !== "failed") {
        const first = Object.values(error.fieldErrors).find(Boolean);
        return { ok: false, message: first ?? error.message, fields: error.fieldErrors };
      }
    }
    console.error(
      "equipment.failed:",
      errorSummary(error instanceof MutationError ? error.cause : error),
    );
    return { ok: false, message: "That was not saved. Try again in a minute." };
  }
}

function refresh() {
  revalidatePath("/app/people", "layout");
  revalidatePath("/app/team");
  revalidatePath("/app");
}

/** For the ones that answer with nothing but whether they worked. */
async function save<S extends z.ZodType, R>(
  spec: MutationSpec<S, R>,
  input: unknown,
): Promise<EquipmentResult> {
  const r = await run(spec, input);
  if (!r.ok) return r;
  refresh();
  return { ok: true };
}

export async function recordEquipmentAction(input: unknown): Promise<EquipmentResult> {
  const r = await run(recordEquipmentSpec, input);
  if (!r.ok) return r;
  const { given } = r.result;
  if (given) after(() => emailEquipmentGiven(given));
  refresh();
  return { ok: true };
}

export async function undoEquipmentAction(input: unknown): Promise<EquipmentResult> {
  return save(undoEquipmentSpec, input);
}

export async function equipmentOnPaperAction(input: unknown): Promise<EquipmentResult> {
  return save(equipmentOnPaperSpec, input);
}

export async function saveEquipmentItemAction(
  input: unknown,
): Promise<EquipmentResult<{ id: string }>> {
  const r = await run(saveEquipmentItemSpec, input);
  if (!r.ok) return r;
  refresh();
  return { ok: true, id: r.result.id };
}

export async function stopEquipmentItemAction(input: unknown): Promise<EquipmentResult> {
  return save(stopEquipmentItemSpec, input);
}

export async function saveEquipmentKindAction(input: unknown): Promise<EquipmentResult> {
  const r = await save(saveEquipmentKindSpec, input);
  if (r.ok) revalidatePath("/app/settings/equipment-kinds");
  return r;
}

export async function archiveEquipmentKindAction(input: unknown): Promise<EquipmentResult> {
  const r = await save(archiveEquipmentKindSpec, input);
  if (r.ok) revalidatePath("/app/settings/equipment-kinds");
  return r;
}

export async function findEquipmentPersonAction(
  input: unknown,
): Promise<EquipmentResult<{ people: FoundHolder[] }>> {
  const r = await run(findEquipmentPersonSpec, input);
  return r.ok ? { ok: true, people: r.result } : r;
}

export async function findEquipmentAction(
  input: unknown,
): Promise<EquipmentResult<{ items: FreeItem[] }>> {
  const r = await run(findEquipmentSpec, input);
  return r.ok ? { ok: true, items: r.result } : r;
}

export type EquipmentFileState =
  | ({ ok: true } & EquipmentFileCheck & { saved: boolean })
  | { ok: false; message: string }
  | null;

/** The first press checks the file; Save sends back what the check said. */
export async function equipmentFileAction(
  _prev: EquipmentFileState,
  formData: FormData,
): Promise<EquipmentFileState> {
  const saving = formData.get("intent") === "save";
  const r = await run(equipmentFileSpec, {
    file: formData.get("file"),
    expected: saving ? (formData.get("expected") ?? "") : "",
    press: saving ? (formData.get("press") ?? "") : "",
  });
  if (!r.ok) return r;
  if (r.result.saved) refresh();
  return { ok: true, ...r.result };
}
