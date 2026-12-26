import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { GOAL_PAGE_SIZE, type Goal, type GoalStatus, type GoalUpdate } from "@/lib/goals";
import type { Database } from "@/types/db";

type Client = SupabaseClient<Database>;

const GOAL =
  "id, worker_id, title, description, due_on, progress, status, proposed, reason, updated_at" as const;

function goal(row: {
  id: string;
  worker_id: string;
  title: string;
  description: string | null;
  due_on: string;
  progress: number;
  status: string;
  proposed: boolean;
  reason: string | null;
  updated_at: string;
}): Goal {
  return {
    id: row.id,
    workerId: row.worker_id,
    title: row.title,
    description: row.description,
    dueOn: row.due_on,
    progress: row.progress,
    status: row.status as GoalStatus,
    proposed: row.proposed,
    reason: row.reason,
    updatedAt: row.updated_at,
  };
}

function fail(error: { code: string } | null): void {
  if (error) throw new Error(`Could not read goals (${error.code})`);
}

/** One page of goals the viewer may read (RLS), the soonest due first. */
export async function loadGoals(
  supabase: Client,
  organisationId: string,
  filter: {
    status: GoalStatus | null;
    page: number;
    /** A line manager's own record, which is on My goals and not in their team's list. */
    except?: string | null;
    /** One person's goals (the review page). */
    worker?: string;
  },
): Promise<{ rows: Goal[]; total: number }> {
  let query = supabase
    .from("goals")
    .select(GOAL, { count: "exact" })
    .eq("organisation_id", organisationId);
  if (filter.status) query = query.eq("status", filter.status);
  if (filter.except) query = query.neq("worker_id", filter.except);
  if (filter.worker) query = query.eq("worker_id", filter.worker);
  const from = (filter.page - 1) * GOAL_PAGE_SIZE;
  const { data, error, count } = await query
    .order("due_on")
    .order("id")
    .range(from, from + GOAL_PAGE_SIZE - 1);
  // A page past the end is an empty one, not a failure.
  if (error?.code === "PGRST103") return { rows: [], total: 0 };
  fail(error);
  return { rows: (data ?? []).map(goal), total: count ?? 0 };
}

export async function loadGoal(
  supabase: Client,
  organisationId: string,
  id: string,
): Promise<Goal | null> {
  const { data, error } = await supabase
    .from("goals")
    .select(GOAL)
    .eq("organisation_id", organisationId)
    .eq("id", id)
    .maybeSingle();
  fail(error);
  return data ? goal(data) : null;
}

/** The latest progress records of these goals, newest first. */
export async function loadGoalUpdates(
  supabase: Client,
  organisationId: string,
  goalIds: string[],
  limit: number,
): Promise<GoalUpdate[]> {
  if (goalIds.length === 0) return [];
  const { data, error } = await supabase
    .from("goal_updates")
    .select("id, goal_id, progress, note, recorded_at")
    .eq("organisation_id", organisationId)
    .in("goal_id", goalIds)
    .order("recorded_at", { ascending: false })
    .limit(limit);
  fail(error);
  return (data ?? []).map((r) => ({
    id: r.id,
    goalId: r.goal_id,
    progress: r.progress,
    note: r.note,
    recordedAt: r.recorded_at,
  }));
}

export interface MyGoal extends Goal {
  /** The last thing recorded on it, if anything. */
  lastNote: string | null;
}

/** One's own goals, open ones first. Null: the company has Goals off. */
export async function loadMyGoals(
  supabase: Client,
  organisationId: string,
  workerId: string,
): Promise<MyGoal[] | null> {
  const org = await supabase
    .from("organisations")
    .select("people_enabled, goals_enabled")
    .eq("id", organisationId)
    .maybeSingle();
  if (!org.data?.people_enabled || !org.data.goals_enabled) return null;
  const { data, error } = await supabase
    .from("goals")
    .select(GOAL)
    .eq("organisation_id", organisationId)
    .eq("worker_id", workerId)
    .order("created_at", { ascending: false })
    .limit(100);
  fail(error);
  const rows = (data ?? []).map(goal);
  const updates = await loadGoalUpdates(
    supabase,
    organisationId,
    rows.filter((g) => g.status === "active").map((g) => g.id),
    500,
  );
  const closed = (g: Goal) => (g.status === "proposed" || g.status === "active" ? 0 : 1);
  return rows
    .map((g) => ({ ...g, lastNote: updates.find((u) => u.goalId === g.id)?.note ?? null }))
    .sort((a, b) => closed(a) - closed(b) || a.dueOn.localeCompare(b.dueOn));
}
