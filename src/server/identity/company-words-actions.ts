"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { errorSummary } from "@/lib/observability/scrub";

import { setCompanyWordsSpec } from "./company-words-spec";
import { MutationError, mutate } from "./mutate";

/**
 * Server Action for slice 12.5: Settings > App and features > Words. Goes through `mutate()` with the
 * spec's Zod schema, roles (owner, super admin, admin) and Settings area; the database checks again
 * and audits. The log carries an error summary only.
 */

export type CompanyWordsResult = { ok: true } | { ok: false; message: string };

export async function setCompanyWordsAction(input: unknown): Promise<CompanyWordsResult> {
  try {
    await mutate(setCompanyWordsSpec, input);
  } catch (error) {
    if (error instanceof MutationError) {
      if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
      if (error.code === "forbidden") return { ok: false, message: error.message };
      if (error.code === "invalid") {
        const first = Object.values(error.fieldErrors)[0];
        return { ok: false, message: first ?? error.message };
      }
    }
    console.error(
      "company.words_failed:",
      errorSummary(error instanceof MutationError ? error.cause : error),
    );
    return { ok: false, message: "That was not saved. Try again in a minute." };
  }
  // Every screen reads the words: redraw them all, the worker app included.
  revalidatePath("/app", "layout");
  revalidatePath("/m", "layout");
  return { ok: true };
}
