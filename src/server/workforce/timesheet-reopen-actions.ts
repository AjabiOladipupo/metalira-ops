"use server";

import { revalidatePath } from "next/cache";

import { bulkSummary, NOT_IN_PREVIEW } from "@/lib/bulk-approve";
import { REOPEN_SKIP_TEXT } from "@/lib/timesheets/reopen";
import { listBulkRefusal, type ListBulkResult } from "@/server/identity/bulk-action-result";
import { mutate } from "@/server/identity/mutate";

import { bulkReopenSpec, previewBulkReopenSpec, type BulkReopenResult } from "./timesheet-reopen";

/**
 * Server Actions for "Reopen selected" on /app/timesheets (slice TS.3). Each goes through
 * `mutate()` (role, area, Zod, the caller's own client); the database checks every day again.
 * Registered in src/server/capabilities/registry.ts (never a Lira card).
 */

export async function previewBulkReopenTimesheetAction(
  input: unknown,
): Promise<ListBulkResult<BulkReopenResult>> {
  try {
    return { ok: true, value: await mutate(previewBulkReopenSpec, input) };
  } catch (error) {
    return listBulkRefusal(error, "timesheets.bulk_reopen_preview_failed");
  }
}

export async function bulkReopenTimesheetAction(
  input: unknown,
): Promise<ListBulkResult<BulkReopenResult>> {
  try {
    const result = await mutate(bulkReopenSpec, input);
    revalidatePath("/app/timesheets");
    if (result.notDone.length > 0) {
      const total = result.selection.act.length;
      const saved = total - result.notDone.length;
      return {
        ok: true,
        value: result,
        message: `Reopened ${saved.toLocaleString("en-NG")} of ${total.toLocaleString("en-NG")} days. Try the rest again.`,
      };
    }
    return {
      ok: true,
      value: result,
      message: bulkSummary(
        result.done.length,
        [
          ...result.skipped.map((s) => REOPEN_SKIP_TEXT[s.code]),
          ...result.notInPreview.map(() => NOT_IN_PREVIEW),
        ],
        { verb: "reopened", done: true },
      ),
    };
  } catch (error) {
    return listBulkRefusal(error, "timesheets.bulk_reopen_failed");
  }
}
