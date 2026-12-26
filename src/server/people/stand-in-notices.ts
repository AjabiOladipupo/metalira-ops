import "server-only";

import { z } from "zod";

import type { StandInKind } from "@/lib/stand-ins";
import { rejectedNotice, tellWorker } from "@/server/workforce/timesheet-approval";
import { notifyShiftSwap } from "@/server/workforce/shift-swap-notify";

import { notifyOpsOfOpenedShifts } from "./leave-cover-notice";
import { toHrDecisionResult } from "./leave-data";
import { notifyLeaveDeciders, notifyWorkerOfLeave } from "./leave-notices";

export interface StandInDecided {
  organisationId: string;
  kind: StandInKind;
  id: string;
  approve: boolean;
  reason: string | undefined;
  /** The decision function's own answer, passed back by stand_in_decide. */
  result: unknown;
}

const daySchema = z.object({ worker_id: z.string(), work_date: z.string() });
const statusSchema = z.object({ status: z.string() });
const publicationsSchema = z.object({ publications: z.record(z.string(), z.string()) });

/**
 * The notices the normal action sends after each decision (leave, extra approval, Timesheets and
 * shift requests). Expense claims and approved hours tell nobody from the app. Run after the
 * response; the notice functions never undo the decision.
 */
export async function sendStandInNotices(decided: StandInDecided): Promise<void> {
  const { organisationId, kind, id, approve, reason, result } = decided;
  switch (kind) {
    case "leave_line": {
      if (statusSchema.parse(result).status === "pending_hr") {
        await notifyWorkerOfLeave(organisationId, id, "line_manager_approved");
        await notifyLeaveDeciders(organisationId, id, "hr");
      } else {
        await notifyWorkerOfLeave(organisationId, id, "line_manager_declined");
      }
      return;
    }
    case "leave_hr": {
      const hr = toHrDecisionResult(result as Parameters<typeof toHrDecisionResult>[0]);
      const approved = hr.status === "approved";
      await notifyWorkerOfLeave(organisationId, id, approved ? "hr_approved" : "hr_declined", {
        balanceAfter: hr.balanceAfter,
      });
      if (approved && hr.openShifts.length > 0) await notifyOpsOfOpenedShifts(organisationId, id);
      return;
    }
    case "extra_leave":
      if (statusSchema.parse(result).status === "declined") {
        await notifyWorkerOfLeave(organisationId, id, "extra_declined");
      }
      return;
    case "hours": {
      if (approve) return;
      const day = daySchema.safeParse(result);
      if (day.success) {
        await tellWorker(
          organisationId,
          day.data.worker_id,
          rejectedNotice(day.data.work_date, reason ?? ""),
        );
      }
      return;
    }
    case "shift": {
      const parsed = publicationsSchema.safeParse(result);
      await notifyShiftSwap(
        organisationId,
        approve ? "approved" : "declined",
        { claimId: id },
        parsed.success ? parsed.data.publications : {},
      );
      if (approve) await notifyShiftSwap(organisationId, "closed", { claimId: id });
      return;
    }
    case "claim":
    case "extra_expense":
      return;
  }
}
