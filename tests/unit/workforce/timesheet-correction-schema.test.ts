/**
 * Slice 6.10: a "set minutes" correction can't make a day longer than 24 hours. Worked and
 * overtime minutes are separate counts (overtime runs past the shift's end), so their sum is
 * capped at 1,440 as well as each one; the database has the same check on new corrections.
 */
import { describe, expect, it } from "vitest";

import { addCorrectionSchema } from "@/server/workforce/timesheets";

const LINE = "00000000-0000-4000-8000-000000000001";

function setMinutes(minutes: number, otMinutes?: number) {
  return addCorrectionSchema.safeParse({
    lineId: LINE,
    kind: "set_minutes",
    minutes: String(minutes),
    ...(otMinutes !== undefined ? { otMinutes: String(otMinutes) } : {}),
    reason: "Clock-out missed, confirmed with the supervisor",
  });
}

describe("set minutes correction", () => {
  it("accepts worked and overtime that add up to 24 hours", () => {
    const ok = setMinutes(1200, 240);
    expect(ok.success).toBe(true);
    expect(ok.success && ok.data.otMinutes).toBe(240);
  });

  it("accepts a full day with no overtime", () => {
    expect(setMinutes(1440).success).toBe(true);
  });

  it("refuses worked and overtime that pass 1,440 together", () => {
    const bad = setMinutes(1200, 241);
    expect(bad.success).toBe(false);
    expect(bad.error?.issues[0]?.path).toEqual(["otMinutes"]);
    expect(bad.error?.issues[0]?.message).toMatch(/1,440/);
  });

  it("still refuses each count above 1,440 on its own", () => {
    expect(setMinutes(1441).success).toBe(false);
    expect(setMinutes(0, 1441).success).toBe(false);
  });
});
