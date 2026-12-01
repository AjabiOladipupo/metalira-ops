"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import type { StatementColumnMap } from "@/lib/billing/statement-format";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { MutationError, mutate } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";

import {
  ignoreLineSpec,
  importStatementSpec,
  previewStatementSpec,
  readStatementSpec,
  resolveDuplicateSpec,
  startStatementUploadSpec,
  type ImportedStatement,
  type StartedStatementUpload,
  type StatementFileView,
  type StatementPreview,
} from "./statements";

/**
 * Server Actions for bank statement import (slice 6.4). Each goes through `mutate()` (role, Zod,
 * then the SQL functions, which check the role again). Messages are plain English and never carry
 * a narration, a reference, an account number, a path or file contents; failures are logged by
 * error name only. Registered in src/server/capabilities/registry.ts.
 */

const FAILED = "That didn't work. Try again in a minute.";
const STATEMENTS_PATH = "/app/collections/statements";

type Failure = { ok: false; message: string; fieldErrors?: Partial<Record<string, string>> };

function failure(error: unknown): Failure {
  if (error instanceof MutationError) {
    if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
    if (error.code === "forbidden") return { ok: false, message: error.message };
    if (error.code === "invalid") {
      return { ok: false, message: error.message, fieldErrors: error.fieldErrors };
    }
  }
  const cause = error instanceof MutationError ? error.cause : error;
  console.error("bank_statements.failed:", cause instanceof Error ? cause.name : "unknown error");
  return { ok: false, message: FAILED };
}

export type StartStatementUploadResult = ({ ok: true } & StartedStatementUpload) | Failure;

/** Step 1: where the browser uploads the statement (one path, one token). */
export async function startStatementUploadAction(input: {
  accountId: string;
  fileName: string;
  size: number;
}): Promise<StartStatementUploadResult> {
  try {
    return { ok: true, ...(await mutate(startStatementUploadSpec, input)) };
  } catch (error) {
    return failure(error);
  }
}

type FileRef = { accountId: string; importId: string; fileExt: string };

export type ReadStatementResult = { ok: true; view: StatementFileView } | Failure;

/** Step 2: the uploaded file's top rows and a mapping to start from. */
export async function readStatementAction(input: FileRef): Promise<ReadStatementResult> {
  try {
    return { ok: true, view: await mutate(readStatementSpec, input) };
  } catch (error) {
    return failure(error);
  }
}

export type PreviewStatementResult = { ok: true; preview: StatementPreview } | Failure;

/** Step 3: "Check the lines": what importing the file with this mapping will do. */
export async function previewStatementAction(
  input: FileRef & { columnMap: StatementColumnMap; templateId: string | null },
): Promise<PreviewStatementResult> {
  try {
    return { ok: true, preview: await mutate(previewStatementSpec, input) };
  } catch (error) {
    return failure(error);
  }
}

export type ImportStatementResult = { ok: true; imported: ImportedStatement } | Failure;

/** Step 4: import the lines. */
export async function importStatementAction(
  input: FileRef & {
    columnMap: StatementColumnMap;
    templateId: string | null;
    formatName?: string;
  },
): Promise<ImportStatementResult> {
  let imported: ImportedStatement;
  try {
    imported = await mutate(importStatementSpec, input);
  } catch (error) {
    return failure(error);
  }
  revalidatePath(STATEMENTS_PATH);
  return { ok: true, imported };
}

function formFailure(
  error: unknown,
  values: Record<string, string>,
): NonNullable<CompanyFormState> {
  const failed = failure(error);
  return {
    ok: false,
    status: error instanceof MutationError && error.code === "forbidden" ? 403 : 400,
    formError: failed.message,
    fieldErrors: failed.fieldErrors,
    values,
  };
}

/** A suspected duplicate: keep it as its own line, or ignore it as the earlier one again. */
export async function resolveDuplicateAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  try {
    await mutate(resolveDuplicateSpec, values);
  } catch (error) {
    return formFailure(error, values);
  }
  revalidatePath(STATEMENTS_PATH);
  return {
    ok: true,
    status: 200,
    message: values.decision === "keep" ? "Kept as its own line." : "Ignored as a duplicate.",
  };
}

/** Ignore a line that isn't a client payment or a payout, with a reason. */
export async function ignoreStatementLineAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  const values = formFields(formData);
  try {
    await mutate(ignoreLineSpec, values);
  } catch (error) {
    return formFailure(error, values);
  }
  revalidatePath(STATEMENTS_PATH);
  return { ok: true, status: 200, message: "Line ignored." };
}
