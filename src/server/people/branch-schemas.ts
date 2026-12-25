import { z } from "zod";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const note = z.preprocess(
  (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
  z.string().trim().max(500).optional(),
);
const decision = z.enum(["approved", "rejected", "declined"]);

export const assignBranchSchema = z.object({ postId: z.uuid(), date, workerId: z.uuid() });
export const removeBranchSchema = z.object({ assignmentId: z.uuid() });
export const publishBranchSchema = z.object({ siteId: z.uuid(), weekStart: date });
export const decideBranchHoursSchema = z.object({
  lineId: z.uuid(),
  decision: decision.extract(["approved", "rejected"]),
  reason: note,
});
export const decideBranchLeaveSchema = z.object({
  requestId: z.uuid(),
  decision: decision.extract(["approved", "declined"]),
  note,
});
