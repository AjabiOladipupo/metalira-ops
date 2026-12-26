import type { ManagerRole } from "@/lib/roles";

/**
 * Slice 5.1a, goals (docs/PHASE_12_WAVE_5.md). Isomorphic. Goals with a due date and progress, set by a
 * manager or proposed by the person. Owner, super admin and HR see everyone's; a line manager their own
 * team's. Nothing here is scored or reaches pay. The database repeats every rule.
 */
export const GOAL_KEEPERS = [
  "owner",
  "super_admin",
  "hr",
] as const satisfies readonly ManagerRole[];

export const GOAL_PAGE_SIZE = 50;

export const GOAL_STATUSES = ["proposed", "active", "done", "declined", "dropped"] as const;
export type GoalStatus = (typeof GOAL_STATUSES)[number];

export const GOAL_STATUS_WORDS: Record<GoalStatus, string> = {
  proposed: "Waiting for approval",
  active: "Open",
  done: "Done",
  declined: "Turned down",
  dropped: "Dropped",
};

export const GOAL_STEPS = ["approve", "decline", "done", "drop"] as const;
export type GoalStep = (typeof GOAL_STEPS)[number];

export interface Goal {
  id: string;
  workerId: string;
  title: string;
  description: string | null;
  dueOn: string;
  progress: number;
  status: GoalStatus;
  proposed: boolean;
  reason: string | null;
  /** What `decide_goal` compares: the goal as the screen showed it. */
  updatedAt: string;
}

export interface GoalUpdate {
  id: string;
  goalId: string;
  progress: number;
  note: string | null;
  recordedAt: string;
}

export const isOpenGoal = (status: GoalStatus) => status === "proposed" || status === "active";

export const isLate = (goal: Pick<Goal, "status" | "dueOn">, today: string) =>
  goal.status === "active" && goal.dueOn < today;
