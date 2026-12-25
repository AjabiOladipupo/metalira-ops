/** Slice 3.5: a day with its unpaid break taken off isn't "short", so Lira never fills it back up. */
import { describe, expect, it } from "vitest";

import { billingText, classifyFillDay, selectFillDays, type FillDay } from "@/lib/timesheets/fill";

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

describe("filling in auto mode", () => {
  it("fills to the rota hours less the break", () => {
    const missing = day({ workedMinutes: 0, outPunch: null, exceptions: ["no_clock_out"] });
    expect(classifyFillDay(missing)).toEqual({ kind: "fill", afterMinutes: 720 });
    expect(classifyFillDay({ ...missing, autoBreakMinutes: 60 })).toEqual({
      kind: "fill",
      afterMinutes: 660,
    });
  });
});

describe("a fill never lowers a day or replaces a manager's record", () => {
  it("leaves 340 minutes on a 6 h shift, where the net target is 300", () => {
    const d = day({ scheduledMinutes: 360, workedMinutes: 340, autoBreakMinutes: 60 });
    expect(classifyFillDay({ ...d, outPunch: null, exceptions: ["no_clock_out"] })).toEqual({
      kind: "left",
      reason: "other",
    });
  });

  it('leaves a day recorded as "not taken" with 450 of 480 minutes', () => {
    const d = day({
      scheduledMinutes: 480,
      workedMinutes: 450,
      autoBreakMinutes: 60,
      managerBreak: true,
      exceptions: ["early_out"],
    });
    expect(classifyFillDay(d)).toEqual({ kind: "left", reason: "other" });
  });

  it("shows the billed figure with the break under on-site billing", () => {
    const missing = day({
      workedMinutes: 0,
      outPunch: null,
      exceptions: ["no_clock_out"],
      autoBreakMinutes: 60,
      billedBreakMinutes: 60,
      contractType: "manned_post",
    });
    const [row] = selectFillDays([missing]).billing;
    expect(row).toMatchObject({ billedMinutes: 720, addedMinutes: 660, breakMinutes: 60 });
    expect(billingText(row!)).toContain("1 h of it break billed as time on site");
  });
});
