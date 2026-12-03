import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { addDays, todayIn } from "@/lib/dates";
import { formatShiftHours } from "@/lib/roster";
import { loadRosterSettings } from "@/server/workforce/roster-data";
import type { Database } from "@/types/db";

import { OPEN_SHIFT_DAYS, loadOpenShifts, loadTeamShifts } from "./team-board";
import { loadTeamMembers } from "./team";

/**
 * My team's coming shifts and open shifts, for Lira's line-manager roster cards (slice L2.7,
 * decision 35): the ids the `team.assign_shift` and `team.remove_shift` cards take, with names,
 * read with the person's own client through public.team_shifts, public.team_open_shifts and
 * public.my_reportees, as the My team page reads them. No phone numbers or email addresses.
 */

type Client = SupabaseClient<Database>;

export const teamRosterInput = z
  .object({
    from: z.iso.date("Choose a day").optional(),
    to: z.iso.date("Choose a day").optional(),
  })
  .refine((v) => !v.from || !v.to || v.from <= v.to, {
    message: "Choose an end on or after the start",
    path: ["to"],
  });

export interface TeamRosterRead {
  from: string;
  to: string;
  shifts: {
    assignmentId: string;
    workerId: string;
    worker: string;
    date: string;
    hours: string;
    postName: string;
    siteName: string;
    canRemove: boolean;
  }[];
  openShifts: {
    postId: string;
    postName: string;
    siteName: string;
    date: string;
    hours: string;
    required: number;
    assigned: number;
  }[];
}

export async function loadTeamRosterForLira(
  supabase: Client,
  organisationId: string,
  input: z.output<typeof teamRosterInput>,
): Promise<TeamRosterRead> {
  const settings = await loadRosterSettings(supabase, organisationId);
  const today = todayIn(settings.timeZone);
  const from = input.from && input.from > today ? input.from : today;
  const last = addDays(today, OPEN_SHIFT_DAYS);
  const to = input.to && input.to < last ? (input.to < from ? from : input.to) : last;
  const [shifts, open, members] = await Promise.all([
    loadTeamShifts(supabase, organisationId, from, to),
    loadOpenShifts(supabase, organisationId, from, to),
    loadTeamMembers(supabase, organisationId),
  ]);
  const names = new Map(members.map((m) => [m.id, `${m.firstName} ${m.lastName}`.trim()]));
  return {
    from,
    to,
    shifts: shifts.map((s) => ({
      assignmentId: s.assignmentId,
      workerId: s.workerId,
      worker: names.get(s.workerId) ?? "A team member",
      date: s.shiftDate,
      hours: formatShiftHours(s.startsAt, s.endsAt, settings.timeZone),
      postName: s.postName,
      siteName: s.siteName,
      canRemove: s.canRemove,
    })),
    openShifts: open
      .filter((s) => s.assigned < s.required)
      .map((s) => ({
        postId: s.postId,
        postName: s.postName,
        siteName: s.siteName,
        date: s.shiftDate,
        hours: formatShiftHours(s.startsAt, s.endsAt, settings.timeZone),
        required: s.required,
        assigned: s.assigned,
      })),
  };
}
