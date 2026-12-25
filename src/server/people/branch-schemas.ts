import { z } from "zod";

import { rejectLineSchema } from "@/server/workforce/timesheet-approval";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const note = z.preprocess(
  (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
  z.string().trim().max(500).optional(),
);
const decision = z.enum(["approved", "rejected", "declined"]);

export const assignBranchSchema = z.object({ postId: z.uuid(), date, workerId: z.uuid() });
export const removeBranchSchema = z.object({ assignmentId: z.uuid() });
export const publishBranchSchema = z.object({ siteId: z.uuid(), weekStart: date });
// A rejection's reason is read and checked as on the Timesheets screen; the worker is sent it.
export const decideBranchHoursSchema = z.discriminatedUnion("decision", [
  z.object({ lineId: z.uuid(), decision: z.literal("approved"), reason: note }),
  z.object({
    lineId: z.uuid(),
    decision: z.literal("rejected"),
    reason: rejectLineSchema.shape.reason,
  }),
]);
export const decideBranchLeaveSchema = z.object({
  requestId: z.uuid(),
  decision: decision.extract(["approved", "declined"]),
  note,
});
