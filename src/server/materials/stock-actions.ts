"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { MutationError, mutate } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";
import { errorTag } from "@/server/payroll/error-tag";

import {
  postCountSpec,
  recordMovementSpec,
  saveItemSpec,
  saveStoreSpec,
  seedItemsSpec,
} from "./stock";

/**
 * Server Actions for the Stores page (slice 7.2): stores, items, movements and counts. Each goes
 * through `mutate()`; registered in src/server/capabilities/registry.ts (`agent: false`; Lira's
 * stock.issue card is 7.6). Logs carry error tags only, never a quantity, amount or name.
 */

const STORES_PATH = "/app/stores";
const FAILED = "That was not saved. Try again in a minute.";

function refusal(error: unknown, values?: Record<string, string>): NonNullable<CompanyFormState> {
  if (error instanceof MutationError) {
    if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
    if (error.code === "forbidden") {
      return { ok: false, status: 403, formError: error.message, values };
    }
    if (error.code === "invalid") {
      return {
        ok: false,
        status: 400,
        formError: Object.keys(error.fieldErrors).length > 0 ? undefined : error.message,
        fieldErrors: error.fieldErrors,
        values,
      };
    }
  }
  const cause = error instanceof MutationError ? error.cause : error;
  console.error("stores.save_failed:", errorTag(cause));
  return { ok: false, status: 500, formError: FAILED, values };
}

/** Add a store, or rename, move, give a keeper, archive or restore one. */
export async function saveStoreAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  try {
    await mutate(saveStoreSpec, values);
  } catch (error) {
    return refusal(error, values);
  }
  revalidatePath(STORES_PATH);
  return { ok: true, status: 200, message: "Saved" };
}

/** Add an item, or change, archive or restore one. */
export async function saveItemAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  try {
    await mutate(saveItemSpec, values);
  } catch (error) {
    return refusal(error, values);
  }
  revalidatePath(STORES_PATH);
  return { ok: true, status: 200, message: "Saved" };
}

/** "Add the suggested items" for the company's industry. */
export async function seedItemsAction(): Promise<CompanyFormState> {
  let added: number;
  try {
    ({ added } = await mutate(seedItemsSpec, {}));
  } catch (error) {
    return refusal(error);
  }
  revalidatePath(STORES_PATH);
  return { ok: true, status: 200, message: added === 1 ? "1 item added" : `${added} items added` };
}

/** Record a purchase, issue, return, transfer, adjustment or write-off. */
export async function recordMovementAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  let costEntryId: string | null;
  try {
    ({ costEntryId } = await mutate(recordMovementSpec, values));
  } catch (error) {
    return refusal(error, values);
  }
  revalidatePath(STORES_PATH);
  return {
    ok: true,
    status: 200,
    message: costEntryId
      ? "Recorded. The equipment went to costs, spread over 12 months."
      : "Recorded",
  };
}

/** Post a count: each difference becomes an adjustment at the average cost. */
export async function postCountAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  const lines: { itemId: string; expected: string; counted: string }[] = [];
  for (const [key, value] of formData.entries()) {
    const match = /^counted:([0-9a-f-]{36})$/.exec(key);
    if (match && typeof value === "string" && value.trim() !== "") {
      const expected = formData.get(`expected:${match[1]!}`);
      lines.push({
        itemId: match[1]!,
        expected: typeof expected === "string" ? expected : "",
        counted: value,
      });
    }
  }
  let adjusted: number;
  try {
    ({ adjusted } = await mutate(postCountSpec, {
      storeId: values.storeId,
      countedOn: values.countedOn,
      note: values.note,
      lines,
    }));
  } catch (error) {
    return refusal(error, values);
  }
  revalidatePath(STORES_PATH);
  return {
    ok: true,
    status: 200,
    message:
      adjusted === 0
        ? "Count saved. Everything matched."
        : `Count saved. ${adjusted} ${adjusted === 1 ? "item" : "items"} adjusted.`,
  };
}
