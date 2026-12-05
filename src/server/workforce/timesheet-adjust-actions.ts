"use server";

import { revalidatePath } from "next/cache";

import { bulkSummary, NOT_IN_PREVIEW } from "@/lib/bulk-approve";
import { ADJUST_SKIP_TEXT } from "@/lib/timesheets/adjust";
import { listBulkRefusal, type ListBulkResult } from "@/server/identity/bulk-action-result";
import { mutate } from "@/server/identity/mutate";

import { bulkAdjustSpec, previewBulkAdjustSpec, type BulkAdjustResult } from "./timesheet-adjust";

/**
 * Server Actions for "Adjust hours" on many days on /app/timesheets (slice TS.1). Each goes
 * through `mutate()` (role, area, Zod, the caller's own client); the database checks every day
 * again. Registered in src/server/capabilities/registry.ts (never a Lira card).
 */

export async function previewBulkAdjustTimesheetAction(
  input: unknown,
): Promise<ListBulkResult<BulkAdjustResult>> {
  try {
    return { ok: true, value: await mutate(previewBulkAdjustSpec, input) };
  } catch (error) {
    return listBulkRefusal(error, "timesheets.bulk_adjust_preview_failed");
  }
}

export async function bulkAdjustTimesheetAction(
  input: unknown,
): Promise<ListBulkResult<BulkAdjustResult>> {
  try {
    const result = await mutate(bulkAdjustSpec, input);
    revalidatePath("/app/timesheets");
    const approved = result.done.filter((d) => d.approved).length;
    const summary = bulkSummary(
      result.done.length,
      [
        ...result.skipped.map((s) => ADJUST_SKIP_TEXT[s.code]),
        ...result.notInPreview.map(() => NOT_IN_PREVIEW),
      ],
      { verb: "adjusted", done: true },
    );
    const notApproved = result.done.length - approved;
    if (result.notDone.length > 0) {
      const total = result.selection.act.length;
      const saved = total - result.notDone.length;
      return {
        ok: true,
        value: result,
        message: `Saved ${saved.toLocaleString("en-NG")} of ${total.toLocaleString("en-NG")} days. Try the rest again.`,
      };
    }
    return {
      ok: true,
      value: result,
      message: result.done.some((d) => d.approved || d.approveCode)
        ? `${summary} ${approved.toLocaleString("en-NG")} approved${notApproved > 0 ? `, ${notApproved.toLocaleString("en-NG")} left to decide` : ""}.`
        : summary,
    };
  } catch (error) {
    return listBulkRefusal(error, "timesheets.bulk_adjust_failed");
  }
}
