import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { BRIEF_SHIFT_DAYS, workerBrief, type Brief, type BriefOn } from "@/lib/brief";
import { addDays } from "@/lib/dates";
import { isOpenTask, isTaskOverdue } from "@/lib/project-tasks";
import { periodFor } from "@/lib/timesheets/minutes";
import type { WorkerSession } from "@/server/identity/worker-session";
import type { MyAttendance } from "@/server/people/attendance";
import { loadMyTasks } from "@/server/projects/tasks";
import { loadCrewSummary } from "@/server/workforce/crew-team";
import { countMyUnread } from "@/server/workforce/inbox";
import { loadCompanyClock, loadMyPublishedShifts } from "@/server/workforce/roster-publish-data";
import { loadTimesheetSettings } from "@/server/workforce/timesheets-data";
import type { Database } from "@/types/db";

import { part } from "./within";

type Client = SupabaseClient<Database>;

/**
 * The morning brief of someone on the phone app (slice ML.1): their own record only, read with their
 * own session by the functions their own screens use. No pay, no address, and no words a manager
 * wrote: a rejected day or a declined request says so, and why is on its own screen.
 */
export async function loadWorkerBrief(input: {
  supabase: Client;
  worker: Pick<WorkerSession, "organisationId" | "workerId" | "shiftsEnabled">;
  attendance: MyAttendance;
  state: BriefOn;
}): Promise<Brief> {
  const { supabase, worker, state, attendance } = input;
  const { organisationId: org, workerId } = worker;
  const { today } = state;

  const [shifts, days, leave, crew, tasks, payDay, unread] = await Promise.all([
    part(worker.shiftsEnabled && attendance.clock, "my_shifts", async () => {
      const [{ timeZone }, mine] = await Promise.all([
        loadCompanyClock(supabase, org),
        loadMyPublishedShifts(supabase, today, addDays(today, BRIEF_SHIFT_DAYS)),
      ]);
      return { timeZone, shifts: mine.filter((s) => s.organisationId === org) };
    }),
    part(worker.shiftsEnabled && attendance.hours, "my_days", async () => {
      // This pay period and the last, up to yesterday, as they stand: a brief writes nothing.
      const { payCycleStartDay } = await loadTimesheetSettings(supabase, org);
      const current = periodFor(today, payCycleStartDay);
      const previous = periodFor(addDays(current.start, -1), payCycleStartDay);
      const { data, error } = await supabase.rpc("my_timesheet_days", {
        p_organisation_id: org,
        p_from: previous.start,
        p_to: addDays(today, -1),
      });
      if (error) throw new Error(`Could not read your days (${error.code})`);
      const read = data ?? [];
      return {
        // A day they said is wrong waits for the same person.
        waiting: read.filter((d) => d.status === "pending" || d.status === "disputed").length,
        rejected: read.filter((d) => d.status === "rejected" && d.work_date >= current.start)
          .length,
      };
    }),
    part(true, "my_leave", async () => {
      const { data, error } = await supabase
        .from("leave_requests")
        .select("start_date, end_date, status")
        .eq("organisation_id", org)
        .eq("worker_id", workerId)
        .in("status", ["approved", "declined"])
        .gte("decided_at", state.since)
        .order("start_date")
        .limit(20);
      if (error) throw new Error(`Could not read your leave (${error.code})`);
      return (data ?? []).map((r) => ({
        startDate: r.start_date,
        endDate: r.end_date,
        approved: r.status === "approved",
      }));
    }),
    part(true, "crew", async () => {
      const size = await supabase.rpc("crew_team_size", { p_organisation_id: org });
      if (size.error) throw new Error(`Could not read your crew (${size.error.code})`);
      if (!size.data) return 0;
      const waits = await loadCrewSummary(supabase, org);
      return waits.daysToDecide + waits.leaveToDecide;
    }),
    part(true, "my_tasks", async () => {
      const mine = (await loadMyTasks(supabase, org)).filter((t) => t.asWorker);
      return {
        overdue: mine.filter((t) => isTaskOverdue(t, today)).length,
        dueToday: mine.filter((t) => t.dueDate === today && isOpenTask(t.status)).length,
      };
    }),
    part(true, "pay_day", async () => {
      const { data, error } = await supabase.rpc("my_brief_pay_day", { p_organisation_id: org });
      if (error) throw new Error(`Could not read your pay day (${error.code})`);
      return { on: data as string | null };
    }),
    part(true, "unread", () => countMyUnread(supabase, workerId)),
  ]);

  return workerBrief({
    today,
    shifts,
    days,
    leave,
    crew,
    tasks,
    payDay: payDay === null ? "failed" : payDay?.on,
    unread,
  });
}
