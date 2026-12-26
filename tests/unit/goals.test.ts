import { describe, expect, it } from "vitest";

import { GOAL_STATUSES, GOAL_STATUS_WORDS, isLate, isOpenGoal } from "@/lib/goals";
import { NO_STAFF_PARTS, STAFF_PART_IDS } from "@/lib/staff-parts";
import { decideGoalSchema, progressSchema, setGoalSchema } from "@/server/people/goals";

const id = "6f1c6f4e-2d1b-4c59-9a9e-1d1f7f2b9a11";

describe("goals (slice 5.1a)", () => {
  it("is off until a company turns it on", () => {
    expect(STAFF_PART_IDS).toContain("goals");
    expect(NO_STAFF_PARTS.goals).toBe(false);
  });

  it("has words for every status, and only proposed and open goals are open", () => {
    expect(Object.keys(GOAL_STATUS_WORDS).sort()).toEqual([...GOAL_STATUSES].sort());
    expect(GOAL_STATUSES.filter(isOpenGoal)).toEqual(["proposed", "active"]);
  });

  it("calls only an open goal past its date late", () => {
    expect(isLate({ status: "active", dueOn: "2026-01-01" }, "2026-01-02")).toBe(true);
    expect(isLate({ status: "active", dueOn: "2026-01-02" }, "2026-01-02")).toBe(false);
    expect(isLate({ status: "done", dueOn: "2026-01-01" }, "2026-01-02")).toBe(false);
  });

  it("checks what a form sends", () => {
    const goal = { title: " On time ", dueOn: "2026-02-01", description: "" };
    expect(setGoalSchema.parse({ workerIds: [id], ...goal })).toMatchObject({
      title: "On time",
      description: null,
    });
    expect(setGoalSchema.safeParse({ workerIds: [], ...goal }).success).toBe(false);
    expect(progressSchema.parse({ goalId: id, progress: "40" }).progress).toBe(40);
    expect(progressSchema.safeParse({ goalId: id, progress: "101" }).success).toBe(false);
    expect(progressSchema.safeParse({ goalId: id, progress: "" }).success).toBe(false);
    expect(decideGoalSchema.safeParse({ goalId: id, step: "pay", seen: "x" }).success).toBe(false);
  });
});
