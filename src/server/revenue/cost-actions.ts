"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { MutationError, mutate } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";
import { errorTag } from "@/server/payroll/error-tag";

import {
  costEvidenceLinkSpec,
  logCostSpec,
  reverseCostSpec,
  saveCostCategorySpec,
  seedCostCategoriesSpec,
  signCostEvidence,
  startCostEvidenceSpec,
  type StartedCostEvidence,
} from "./costs";

/**
 * Server Actions for the Costs page (slice 7.1): log a cost (with its evidence), reverse one,
 * keep the categories and open a file. Each goes through `mutate()`; registered in
 * src/server/capabilities/registry.ts (`agent: false` until 7.6). Logs carry error tags only,
 * never an amount, a description or a file.
 */

const COSTS_PATH = "/app/costs";
const FAILED = "That was not saved. Try again in a minute.";

type Failure = { ok: false; message: string; fieldErrors?: Partial<Record<string, string>> };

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
  console.error("costs.save_failed:", errorTag(cause));
  return { ok: false, status: 500, formError: FAILED, values };
}

function failure(error: unknown): Failure {
  const r = refusal(error);
  const field = Object.values(r.fieldErrors ?? {}).find(Boolean);
  return {
    ok: false,
    message: r.formError ?? field ?? "Check the details.",
    fieldErrors: r.fieldErrors,
  };
}

/** Step 1 of logging a cost with evidence: where the browser uploads the file. */
export async function startCostEvidenceAction(input: {
  fileName: string;
  size: number;
}): Promise<({ ok: true } & StartedCostEvidence) | Failure> {
  try {
    return { ok: true, ...(await mutate(startCostEvidenceSpec, input)) };
  } catch (error) {
    return failure(error);
  }
}

/** Step 2: check the evidence (if any) and log the cost. */
export async function logCostAction(
  input: Record<string, unknown>,
): Promise<{ ok: true; id: string } | Failure> {
  let id: string;
  try {
    ({ id } = await mutate(logCostSpec, input));
  } catch (error) {
    return failure(error);
  }
  revalidatePath(COSTS_PATH);
  return { ok: true, id };
}

/** "Reverse": a new row with the amount negated and the reason. */
export async function reverseCostAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  try {
    await mutate(reverseCostSpec, values);
  } catch (error) {
    return refusal(error, values);
  }
  revalidatePath(COSTS_PATH);
  return { ok: true, status: 200, message: "Reversed" };
}

/** Add a category, or rename, archive or restore one. */
export async function saveCostCategoryAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  try {
    await mutate(saveCostCategorySpec, values);
  } catch (error) {
    return refusal(error, values);
  }
  revalidatePath(COSTS_PATH);
  return { ok: true, status: 200, message: "Saved" };
}

/** "Add the suggested categories" for the company's industry. */
export async function seedCostCategoriesAction(): Promise<CompanyFormState> {
  let added: number;
  try {
    ({ added } = await mutate(seedCostCategoriesSpec, {}));
  } catch (error) {
    return refusal(error);
  }
  revalidatePath(COSTS_PATH);
  return {
    ok: true,
    status: 200,
    message: added === 1 ? "1 category added" : `${added} categories added`,
  };
}

/**
 * "View file": the entry read under the person's own RLS and the audit row written by `mutate()`,
 * then a 60-second link signed with the secret key.
 */
export async function costEvidenceLinkAction(input: {
  entryId: string;
}): Promise<{ ok: true; url: string } | Failure> {
  let file: { path: string; fileName: string };
  try {
    file = await mutate(costEvidenceLinkSpec, input);
  } catch (error) {
    return failure(error);
  }
  const url = await signCostEvidence(file);
  if (!url) return { ok: false, message: "The file couldn't be opened. Try again in a minute." };
  return { ok: true, url };
}
