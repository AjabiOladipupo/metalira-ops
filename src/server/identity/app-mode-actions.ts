"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { errorSummary } from "@/lib/observability/scrub";

import { setAppModeSpec } from "./app-mode";
import { MutationError, mutate } from "./mutate";

/**
 * Server Action for slice 11.8: Settings > App and features > Simple or Full. Goes through `mutate()` with
 * the spec's Zod schema, roles (owner, super admin) and Settings area; the database checks again
 * and audits. Returns a plain result so the switch can roll back quietly when refused. The log
 * carries an error summary only.
 */

export type AppModeResult = { ok: true } | { ok: false; message: string };

export async function setAppModeAction(input: unknown): Promise<AppModeResult> {
  try {
    await mutate(setAppModeSpec, input);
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
      "company.app_mode_failed:",
      errorSummary(error instanceof MutationError ? error.cause : error),
    );
    return { ok: false, message: "That was not saved. Try again in a minute." };
  }
  // The menu, Home and Settings all read the company: redraw every page.
  revalidatePath("/app", "layout");
  return { ok: true };
}
