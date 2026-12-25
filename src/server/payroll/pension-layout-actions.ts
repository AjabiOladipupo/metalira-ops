"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { errorSummary } from "@/lib/observability/scrub";
import { MutationError, mutate } from "@/server/identity/mutate";

import { savePensionLayoutSpec } from "./pension-layouts";

export type PensionLayoutActionState = { ok: boolean; message: string } | null;

const FAILED = "That was not saved. Try again in a minute.";

export async function savePensionLayoutAction(
  _prev: PensionLayoutActionState,
  formData: FormData,
): Promise<PensionLayoutActionState> {
  const standard = formData.get("intent") === "standard";
  try {
    await mutate(savePensionLayoutSpec, {
      pfaName: String(formData.get("pfaName") ?? ""),
      columns: standard ? null : formData.getAll("column").map(String),
      totalsRow: formData.get("totalsRow") === "on",
    });
  } catch (error) {
    if (error instanceof MutationError) {
      if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
      if (error.code !== "failed") {
        return { ok: false, message: Object.values(error.fieldErrors)[0] ?? error.message };
      }
    }
    console.error(
      "pension_layout.failed:",
      errorSummary(error instanceof MutationError ? error.cause : error),
    );
    return { ok: false, message: FAILED };
  }
  revalidatePath("/app/payroll/pension-files");
  return {
    ok: true,
    message: standard
      ? "Back to the standard file."
      : "Saved. The next download uses these columns.",
  };
}
