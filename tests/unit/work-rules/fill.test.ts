/** Slice 3.5: a day with its unpaid break taken off isn't "short", so Lira never fills it back up. */
import { describe, expect, it } from "vitest";

import { classifyFillDay, type FillDay } from "@/lib/timesheets/fill";

const day = (over: Partial<FillDay>): FillDay => ({
  id: "d",
  workerId: "w",
  workerName: "Musa Bello",
  staffId: null,
  workDate: "2027-01-04",
  status: "pending",
  hasShift: true,
  shiftAssignmentId: "a",
  postId: "p",
  siteId: "s",
  siteName: "Gate",
  office: false,
  clientId: null,
  clientName: null,
  contractType: null,
  postUnit: null,
  scheduledMinutes: 720,
  workedMinutes: 660,
  otMinutes: 0,
  exceptions: [],
  needsReview: false,
  running: false,
  canDecide: true,
  inPunch: { id: "i", geofence: "inside", source: "self" },
  outPunch: { id: "o", geofence: "inside", source: "self" },
  own: false,
  posted: false,
  ...over,
});

describe("fill-and-approve with breaks", () => {
  it("counts the break as time on site", () => {
    expect(classifyFillDay(day({ breakMinutes: 60 }))).toEqual({ kind: "clean" });
    expect(classifyFillDay(day({}))).not.toEqual({ kind: "clean" });
  });
});
