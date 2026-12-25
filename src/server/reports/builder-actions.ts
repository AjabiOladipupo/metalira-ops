"use server";

import { revalidatePath } from "next/cache";

import { errorSummary } from "@/lib/observability/scrub";
import { MutationError, mutate } from "@/server/identity/mutate";

import { deleteReportSpec, saveReportSpec } from "./builder";

export type ReportActionResult = { ok: true; id: string } | { ok: false; message: string };

async function run(change: () => Promise<{ id: string }>): Promise<ReportActionResult> {
  try {
    const { id } = await change();
    revalidatePath("/app/reports", "layout");
    return { ok: true, id };
  } catch (error) {
    if (error instanceof MutationError) {
      const field = Object.values(error.fieldErrors ?? {})[0];
      return { ok: false, message: field ?? error.message };
    }
    console.error("reports.save_failed:", errorSummary(error));
    return { ok: false, message: "That wasn't saved. Try again in a minute." };
  }
}

export async function saveReportAction(input: unknown): Promise<ReportActionResult> {
  return run(() => mutate(saveReportSpec, input));
}

export async function deleteReportAction(input: unknown): Promise<ReportActionResult> {
  return run(() => mutate(deleteReportSpec, input));
}
