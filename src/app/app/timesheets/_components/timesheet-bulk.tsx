"use client";

import { useRouter } from "next/navigation";

import { BulkPreviewSheet } from "@/components/bulk-preview-sheet";
import { ListSelectionBar } from "@/components/list-export";
import { bulkSummary, TIMESHEET_SKIP_TEXT } from "@/lib/bulk-approve";
import { formatShortDay } from "@/lib/roster";
import { exceptionLabels } from "@/lib/timesheets/approval";
import { formatMinutes } from "@/lib/timesheets/minutes";
import type { BulkTimesheetResult } from "@/server/workforce/timesheet-bulk";
import {
  bulkApproveTimesheetAction,
  previewBulkTimesheetAction,
} from "@/server/workforce/timesheet-bulk-actions";

import { BulkAdjustSheet } from "./bulk-adjust-sheet";
import { BulkReopenSheet } from "./bulk-reopen-sheet";

const DAYS = { one: "day", many: "days" };

function plan(value: BulkTimesheetResult) {
  return {
    passing: value.approved.map((a) => ({
      id: a.lineId,
      title: a.workerName ?? "Unnamed",
      detail: `${formatShortDay(a.workDate)} · ${formatMinutes(a.workedMinutes)}${a.otMinutes > 0 ? ` + ${formatMinutes(a.otMinutes)} overtime` : ""}`,
    })),
    skipped: value.refused.map((r) => ({
      id: r.lineId,
      title: r.workerName ?? "A day you can't see",
      detail: r.workDate ? formatShortDay(r.workDate) : undefined,
      reason:
        TIMESHEET_SKIP_TEXT[r.code] +
        (r.code === "flagged" && r.exceptions.length > 0
          ? ` (${exceptionLabels(r.exceptions).join(", ")})`
          : ""),
    })),
    summary: bulkSummary(
      value.approved.length,
      value.refused.map((r) => TIMESHEET_SKIP_TEXT[r.code]),
      { verb: "approved" },
    ),
    digest: value.selection.digest,
    act: value.selection.act,
  };
}

/**
 * The timesheet list's action bar (slice U.2): "Adjust hours" (slice TS.1) and "Approve
 * selected" for the roles that correct and decide days (each day passes the single action's
 * checks; the rest are skipped with the reason), "Reopen selected" (slice TS.3) for the roles
 * that reopen days, and "Export CSV" for those the server makes the file for.
 */
export function TimesheetBulkBar({
  period,
  canDecide,
  canReopen = false,
  canExport,
}: {
  period: string;
  canDecide: boolean;
  canReopen?: boolean;
  canExport: boolean;
}) {
  const router = useRouter();
  return (
    <ListSelectionBar params={canExport ? { list: "timesheets", period } : null} noun={DAYS}>
      {(ids, done) =>
        canDecide || canReopen ? (
          <>
            {canDecide ? (
              <>
                <BulkAdjustSheet
                  period={period}
                  ids={ids}
                  onDone={(message, partly) => {
                    done(message, partly);
                    router.refresh();
                  }}
                />
                <BulkPreviewSheet
                  trigger="Approve selected"
                  title="Approve selected days"
                  description="Each day gets the same checks as approving it on its own. Flagged days, days that need their time checked and days you can't decide are skipped and listed. Up to 500 at a time."
                  confirmLabel={(n) => `Approve ${n} ${n === 1 ? "day" : "days"}`}
                  pendingLabel="Approving…"
                  preview={() => previewBulkTimesheetAction({ period, lineIds: ids })}
                  confirm={(signed) =>
                    bulkApproveTimesheetAction({ period, lineIds: ids, ...signed })
                  }
                  plan={plan}
                  onDone={(message, value) => {
                    done(message, value.notDone.length > 0);
                    router.refresh();
                  }}
                />
              </>
            ) : null}
            {canReopen ? (
              <BulkReopenSheet
                period={period}
                ids={ids}
                onDone={(message, partly) => {
                  done(message, partly);
                  router.refresh();
                }}
              />
            ) : null}
          </>
        ) : null
      }
    </ListSelectionBar>
  );
}
