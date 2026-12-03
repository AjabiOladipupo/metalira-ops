import "server-only";

import { addDays, todayIn } from "@/lib/dates";
import { formatShortDay, timeIn } from "@/lib/roster";
import { loadRequiredShifts } from "@/server/business/activation-data";
import { loadOpenShifts, loadTeamShifts, TEAM_SHIFT_DAYS } from "@/server/people/team-board";
import { loadTeamMembers } from "@/server/people/team";
import type { assignShiftSchema, removeAssignmentSchema } from "@/server/workforce/roster";
import { loadRosterSettings } from "@/server/workforce/roster-data";

import type { MutationContext } from "@/server/identity/mutate";

import type { CapabilityPreview, PreviewFn } from "./types";

type ReadCtx = Pick<MutationContext, "supabase" | "organisationId">;

/**
 * One-row previews for the roster writes Lira offers as cards (slice L2.7, docs/LIRA.md
 * decisions 29 and 35): assign one person to a post on a day, and take one person off a shift.
 * Each reads with the person's own client, so a line manager's card sees only their reportees
 * and their team's sites (public.my_reportees, team_shifts, team_open_shifts), as My team does.
 * The database checks everything again at Confirm (leave, overlaps, full shifts, closed posts,
 * a day that has passed, a line manager's reach). Names, never ids, on the card.
 */

const NOTHING = (summary: string): CapabilityPreview => ({ summary, changes: [] });

/** "07:00 to 19:00": a wall-clock `YYYY-MM-DDTHH:MM` as it is, a timestamp in the company's zone. */
function hours(startsAt: string, endsAt: string, timeZone: string): string {
  const at = (v: string) =>
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v) ? v.slice(11, 16) : timeIn(v, timeZone);
  return `${at(startsAt)} to ${at(endsAt)}`;
}

function personName(first: string | null, last: string | null, staffId: string | null): string {
  const name = [first, last].filter(Boolean).join(" ").trim() || "This person";
  return staffId ? `${name} (${staffId})` : name;
}

function assignPreview(p: {
  worker: string;
  postName: string;
  siteName: string;
  date: string;
  shiftHours: string;
  covered: string;
}): CapabilityPreview {
  const day = formatShortDay(p.date);
  return {
    summary: `Assigns ${p.worker} to ${p.postName} at ${p.siteName} on ${day}, ${p.shiftHours}.`,
    changes: [
      { label: "Person", after: p.worker },
      { label: "Shift", after: `${p.postName}, ${p.siteName}, ${day}, ${p.shiftHours}` },
      { label: "People on this shift", before: p.covered, after: "One more" },
    ],
  };
}

function removePreview(p: {
  worker: string;
  postName: string;
  siteName: string;
  date: string;
  shiftHours: string;
  reason: string;
}): CapabilityPreview {
  const day = formatShortDay(p.date);
  return {
    summary: `Takes ${p.worker} off ${p.postName} at ${p.siteName} on ${day}, ${p.shiftHours}. The shift goes back to uncovered; the assignment is kept, marked removed.`,
    changes: [
      { label: "Person", after: p.worker },
      {
        label: "Shift",
        before: `${p.postName}, ${p.siteName}, ${day}, ${p.shiftHours}`,
        after: "Taken off",
      },
      { label: "Reason", after: p.reason || "No reason given" },
    ],
  };
}

async function siteName(ctx: ReadCtx, siteId: string): Promise<string> {
  const { data } = await ctx.supabase
    .from("sites")
    .select("name")
    .eq("organisation_id", ctx.organisationId)
    .eq("id", siteId)
    .maybeSingle();
  return data?.name ?? "the site";
}

async function workerLabel(ctx: ReadCtx, workerId: string): Promise<string | null> {
  const { data } = await ctx.supabase
    .from("workers")
    .select("first_name, last_name, staff_id")
    .eq("organisation_id", ctx.organisationId)
    .eq("id", workerId)
    .maybeSingle();
  return data ? personName(data.first_name, data.last_name, data.staff_id) : null;
}

/** roster.assign (owner, admin, ops_manager): the post's shift that day, from required_shifts. */
export const previewRosterAssign: PreviewFn<typeof assignShiftSchema> = async (ctx) => {
  const { postId, date, workerId } = ctx.data;
  const [shifts, worker, settings] = await Promise.all([
    loadRequiredShifts(ctx.supabase, ctx.organisationId, date, date),
    workerLabel(ctx, workerId),
    loadRosterSettings(ctx.supabase, ctx.organisationId),
  ]);
  const shift = shifts.find((s) => s.postId === postId && s.date === date);
  if (!shift) return NOTHING("That post has no shift that day, so there is no one to assign.");
  if (!worker) return NOTHING("That person wasn't found.");
  // The people already on the post that day (a shift row exists once someone was assigned).
  const { data: shiftRows } = await ctx.supabase
    .from("shifts")
    .select("id")
    .eq("organisation_id", ctx.organisationId)
    .eq("post_id", postId)
    .eq("shift_date", date);
  const shiftIds = (shiftRows ?? []).map((s) => s.id);
  let count = 0;
  if (shiftIds.length > 0) {
    const assigned = await ctx.supabase
      .from("shift_assignments")
      .select("id", { count: "exact", head: true })
      .eq("organisation_id", ctx.organisationId)
      .eq("status", "assigned")
      .in("shift_id", shiftIds);
    count = assigned.count ?? 0;
  }
  return assignPreview({
    worker,
    postName: shift.postName,
    siteName: await siteName(ctx, shift.siteId),
    date,
    shiftHours: hours(shift.startsAt, shift.endsAt, settings.timeZone),
    covered: `${count} of ${shift.requiredCount}`,
  });
};

/** roster.remove_assignment (owner, admin, ops_manager). */
export const previewRosterRemove: PreviewFn<typeof removeAssignmentSchema> = async (ctx) => {
  const { assignmentId, reason } = ctx.data;
  const { data: a } = await ctx.supabase
    .from("shift_assignments")
    .select("worker_id, shift_id, site_id, shift_date, starts_at, ends_at, status")
    .eq("organisation_id", ctx.organisationId)
    .eq("id", assignmentId)
    .maybeSingle();
  if (!a) return NOTHING("That shift assignment wasn't found.");
  if (a.status !== "assigned") return NOTHING("That person is already off that shift.");
  const [worker, shift, site, settings] = await Promise.all([
    workerLabel(ctx, a.worker_id),
    ctx.supabase
      .from("shifts")
      .select("post_id")
      .eq("organisation_id", ctx.organisationId)
      .eq("id", a.shift_id)
      .maybeSingle(),
    siteName(ctx, a.site_id),
    loadRosterSettings(ctx.supabase, ctx.organisationId),
  ]);
  const postId = shift.data?.post_id ?? null;
  const post = postId
    ? (
        await ctx.supabase
          .from("posts")
          .select("name")
          .eq("organisation_id", ctx.organisationId)
          .eq("id", postId)
          .maybeSingle()
      ).data
    : null;
  return removePreview({
    worker: worker ?? "This person",
    postName: post?.name ?? "the post",
    siteName: site,
    date: a.shift_date,
    shiftHours: hours(a.starts_at, a.ends_at, settings.timeZone),
    reason,
  });
};

/** team.assign_shift (a line manager's reportee, an open shift at their team's site). */
export const previewTeamAssign: PreviewFn<typeof assignShiftSchema> = async (ctx) => {
  const { postId, date, workerId } = ctx.data;
  const [open, members, settings] = await Promise.all([
    loadOpenShifts(ctx.supabase, ctx.organisationId, date, date),
    loadTeamMembers(ctx.supabase, ctx.organisationId),
    loadRosterSettings(ctx.supabase, ctx.organisationId),
  ]);
  const member = members.find((m) => m.id === workerId);
  if (!member) return NOTHING("That person doesn't report to you, so Lira can't assign them.");
  const shift = open.find((s) => s.postId === postId && s.shiftDate === date);
  if (!shift) return NOTHING("That post has no open shift at your team's sites that day.");
  return assignPreview({
    worker: personName(member.firstName, member.lastName, member.staffId),
    postName: shift.postName,
    siteName: shift.siteName,
    date,
    shiftHours: hours(shift.startsAt, shift.endsAt, settings.timeZone),
    covered: `${shift.assigned} of ${shift.required}`,
  });
};

/** team.remove_shift (a reportee's shift at the line manager's site that hasn't started). */
export const previewTeamRemove: PreviewFn<typeof removeAssignmentSchema> = async (ctx) => {
  const { assignmentId, reason } = ctx.data;
  const settings = await loadRosterSettings(ctx.supabase, ctx.organisationId);
  const today = todayIn(settings.timeZone);
  const [shifts, members] = await Promise.all([
    loadTeamShifts(ctx.supabase, ctx.organisationId, today, addDays(today, TEAM_SHIFT_DAYS)),
    loadTeamMembers(ctx.supabase, ctx.organisationId),
  ]);
  const shift = shifts.find((s) => s.assignmentId === assignmentId);
  if (!shift) return NOTHING("That shift isn't one of your team's coming shifts.");
  if (!shift.canRemove) {
    return NOTHING(
      "That shift has started or isn't at your team's sites, so it can't be changed here.",
    );
  }
  const member = members.find((m) => m.id === shift.workerId);
  return removePreview({
    worker: member ? personName(member.firstName, member.lastName, member.staffId) : "This person",
    postName: shift.postName,
    siteName: shift.siteName,
    date: shift.shiftDate,
    shiftHours: hours(shift.startsAt, shift.endsAt, settings.timeZone),
    reason,
  });
};
