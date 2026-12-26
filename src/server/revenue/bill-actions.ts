"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { MutationError, mutate, type MutationSpec } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";
import { errorTag } from "@/server/payroll/error-tag";
import type { z } from "zod";

import type { PreviewRow } from "@/lib/suppliers/upload";

import {
  confirmSupplierFileSpec,
  previewSupplierFileSpec,
  readSupplierFileSpec,
  type ReadSupplierFile,
  type UploadSaved,
} from "./bill-upload";
import {
  addBillSpec,
  addSupplierSpec,
  billFileLinkSpec,
  billVatSpec,
  billsNeedRequestSpec,
  cancelBillSpec,
  signBillFile,
  startBillFileSpec,
  type StartedBillFile,
} from "./bills";

/**
 * Server Actions for supplier bills (slice 6.3a). Each goes through `mutate()`; registered in
 * src/server/capabilities/registry.ts, all `agent: false`. Logs carry error tags only.
 */
export type BillActionState = { ok: boolean; message?: string; id?: string } | null;

const FAILED = "That was not saved. Try again in a minute.";

function refusal(error: unknown): { ok: false; message: string } {
  if (error instanceof MutationError) {
    if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
    if (error.code === "forbidden") return { ok: false, message: error.message };
    if (error.code === "invalid") {
      const field = Object.values(error.fieldErrors).find(Boolean);
      return { ok: false, message: field ?? error.message };
    }
  }
  console.error(
    "bills.save_failed:",
    errorTag(error instanceof MutationError ? error.cause : error),
  );
  return { ok: false, message: FAILED };
}

async function save<S extends z.ZodType, R>(
  spec: MutationSpec<S, R>,
  input: unknown,
  message: string,
): Promise<BillActionState & { result?: R }> {
  try {
    const result = await mutate(spec, input);
    revalidatePath("/app/costs/bills");
    revalidatePath("/app/costs/suppliers");
    return { ok: true, message, result };
  } catch (error) {
    return refusal(error);
  }
}

export async function addSupplierAction(
  _state: BillActionState,
  form: FormData,
): Promise<BillActionState> {
  const fields = formFields(form);
  const saved = await save(
    addSupplierSpec,
    { ...fields, resident: fields.resident !== "no", archived: false },
    "Supplier added.",
  );
  return { ok: saved!.ok, message: saved!.message };
}

export async function startBillFileAction(input: {
  fileName: string;
  size: number;
}): Promise<({ ok: true } & StartedBillFile) | { ok: false; message: string }> {
  try {
    return { ok: true, ...(await mutate(startBillFileSpec, input)) };
  } catch (error) {
    return refusal(error);
  }
}

export async function addBillAction(input: Record<string, string>): Promise<BillActionState> {
  const saved = await save(addBillSpec, input, "Bill saved.");
  return { ok: saved!.ok, message: saved!.message, id: saved!.result?.id };
}

export async function billVatAction(
  _state: BillActionState,
  form: FormData,
): Promise<BillActionState> {
  const saved = await save(billVatSpec, formFields(form), "Saved.");
  return { ok: saved!.ok, message: saved!.message };
}

export async function billsNeedRequestAction(
  _state: BillActionState,
  form: FormData,
): Promise<BillActionState> {
  const saved = await save(billsNeedRequestSpec, formFields(form), "Saved.");
  return { ok: saved!.ok, message: saved!.message };
}

export async function cancelBillAction(
  _state: BillActionState,
  form: FormData,
): Promise<BillActionState> {
  const saved = await save(cancelBillSpec, formFields(form), "Bill cancelled.");
  return { ok: saved!.ok, message: saved!.message };
}

export async function billFileAction(input: {
  billId: string;
}): Promise<{ ok: true; url: string } | { ok: false; message: string }> {
  try {
    const url = await signBillFile(await mutate(billFileLinkSpec, input));
    return url ? { ok: true, url } : { ok: false, message: "The file couldn't be opened." };
  } catch (error) {
    return refusal(error);
  }
}

export async function readSupplierFileAction(
  form: FormData,
): Promise<({ ok: true } & ReadSupplierFile) | { ok: false; message: string }> {
  try {
    return { ok: true, ...(await mutate(readSupplierFileSpec, { file: form.get("file") })) };
  } catch (error) {
    return refusal(error);
  }
}

export async function previewSupplierFileAction(
  input: unknown,
): Promise<{ ok: true; rows: PreviewRow[] } | { ok: false; message: string }> {
  try {
    return { ok: true, rows: await mutate(previewSupplierFileSpec, input) };
  } catch (error) {
    return refusal(error);
  }
}

export async function confirmSupplierFileAction(
  input: unknown,
): Promise<({ ok: true } & UploadSaved) | { ok: false; message: string }> {
  try {
    const saved = await mutate(confirmSupplierFileSpec, input);
    revalidatePath("/app/costs/bills");
    revalidatePath("/app/costs/suppliers");
    return { ok: true, ...saved };
  } catch (error) {
    return refusal(error);
  }
}
