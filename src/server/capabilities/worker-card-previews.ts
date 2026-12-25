import "server-only";

import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { z } from "zod";

import { formatDate } from "@/lib/dates";
import { countLeaveDays, formatDayCount, formatShiftCover } from "@/lib/leave/days";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import { loadMyLeave, type MyLeave } from "@/server/people/leave-data";
import { requestLeaveSchema } from "@/server/people/leave-request-schemas";
import { runRequestLeave, type RequestLeaveResult } from "@/server/people/leave-requests";
import { loadCompanyClock } from "@/server/workforce/roster-publish-data";
import { disputeLineSchema, runDisputeLine } from "@/server/workforce/timesheet-approval";
import { loadMyHours, type MyDay } from "@/server/workforce/timesheet-review-data";
import type { Database } from "@/types/db";

import type { CapabilityPreview, PreviewFn } from "./types";

/**
 * Worker Lira's two cards (slice 9.7): asking for leave (`me.request_leave`) and saying a day is
 * wrong (`timesheets.dispute`), each on the worker app's own server code, run as the worker under
 * their own row-level security when they press Confirm. The worker's own record comes from their
 * own membership (read under RLS with their own user id), never from input; the database checks it
 * again (request_leave and dispute_timesheet_line take the worker from the session).
 *
 * Previews and pins read with the worker's own client. Nothing here uses the secret key.
 */

type Client = SupabaseClient<Database>;
type Ctx = { supabase: Client; organisationId: string; userId: string };

/** The signed-in worker login's own record in the company (their membership, under RLS). */
export async function ownWorkerId(ctx: Ctx): Promise<string> {
  const { data, error } = await ctx.supabase
    .from("memberships")
    .select("worker_id")
    .eq("organisation_id", ctx.organisationId)
    .eq("user_id", ctx.userId)
    .eq("role", "worker")
    .not("worker_id", "is", null)
    .maybeSingle();
  if (error) throw new Error(`Could not read your record (${error.code})`);
  if (!data?.worker_id) throw new MutationError("forbidden", "Sign in to the worker app first.");
  return data.worker_id;
}

const sha = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");

const day = (iso: string) => formatDate(iso);

// ---------------------------------------------------------------------------
// me.request_leave
// ---------------------------------------------------------------------------

type LeaveData = z.output<typeof requestLeaveSchema>;

async function leaveFor(ctx: Ctx): Promise<MyLeave> {
  const workerId = await ownWorkerId(ctx);
  const { today } = await loadCompanyClock(ctx.supabase, ctx.organisationId);
  return loadMyLeave(ctx.supabase, ctx.organisationId, workerId, today);
}

/** A leave type the worker can ask for, by its name (case and spacing ignored). */
export function findLeaveType(
  leave: Pick<MyLeave, "types">,
  name: string,
): MyLeave["types"][number] | string {
  const want = name.trim().toLowerCase().replace(/\s+/g, " ");
  const exact = leave.types.filter((t) => t.name.toLowerCase() === want);
  const loose =
    exact.length > 0
      ? exact
      : leave.types.filter(
          (t) => t.name.toLowerCase().replace(/\s+leave$/, "") === want.replace(/\s+leave$/, ""),
        );
  if (loose.length === 1) return loose[0]!;
  const names = leave.types.map((t) => t.name).join(", ");
  return loose.length > 1
    ? `Say which leave type: ${names}.`
    : `That isn't a leave type you can ask for. You can ask for: ${names || "none yet"}.`;
}

export const previewMyLeaveRequest: PreviewFn<typeof requestLeaveSchema> = async (ctx) => {
  const leave = await leaveFor(ctx);
  const type = leave.types.find((t) => t.id === ctx.data.leaveTypeId);
  if (!type) return { summary: "That isn't a leave type you can ask for.", changes: [] };
  if (ctx.data.startDate < leave.today) {
    return { summary: "Choose a first day from today on.", changes: [] };
  }
  const count = countLeaveDays(ctx.data.startDate, ctx.data.endDate, type.counting, leave.calendar);
  const balance = leave.balances.find((b) => b.leaveTypeId === type.id);
  const asked = ctx.data.half ? count.days * 0.5 : count.days;
  const changes: CapabilityPreview["changes"] = [
    { label: "Leave type", after: type.name },
    { label: "From", after: day(ctx.data.startDate) },
    { label: "To", after: day(ctx.data.endDate) },
    ...(ctx.data.half ? [{ label: "Half", after: `${ctx.data.half} only` }] : []),
    { label: "Days", after: formatDayCount(asked, type.counting) },
    { label: "Shifts", after: formatShiftCover(count) },
  ];
  if (balance?.limited) {
    changes.push({
      label: "Available now",
      after: formatDayCount(balance.available, type.counting),
    });
  }
  if (type.needsCertificate) {
    changes.push({ label: "Certificate", after: "Give HR the certificate as usual" });
  }
  changes.push({
    label: "Who decides",
    after: leave.lineManagerName
      ? `${leave.lineManagerName}, then HR`
      : "Your line manager, then HR",
  });
  return {
    summary: `Asks for ${formatDayCount(asked, type.counting)} of ${type.name}, ${day(ctx.data.startDate)} to ${day(ctx.data.endDate)}. Nothing is sent until you press Confirm.`,
    changes,
  };
};

/** What the request depends on: the type, its balance and the worker's requests over those dates. */
export async function leaveRequestPin(ctx: Ctx, data: LeaveData): Promise<string> {
  const leave = await leaveFor(ctx);
  const type = leave.types.find((t) => t.id === data.leaveTypeId) ?? null;
  const balance = leave.balances.find((b) => b.leaveTypeId === data.leaveTypeId) ?? null;
  const overlapping = leave.requests
    .filter((r) => r.startDate <= data.endDate && r.endDate >= data.startDate)
    .map((r) => [r.id, r.status, r.startDate, r.endDate]);
  return sha({
    type: type && [type.id, type.counting, type.needsCertificate],
    balance: balance && [balance.available, balance.pending],
    overlapping,
    count: type
      ? countLeaveDays(data.startDate, data.endDate, type.counting, leave.calendar)
      : null,
  });
}

/** "Send" on the worker's leave card: the worker app's own request, as the worker. */
export const liraRequestLeaveSpec: MutationSpec<typeof requestLeaveSchema, RequestLeaveResult> = {
  schema: requestLeaveSchema,
  roles: ["worker"],
  channel: "worker_app",
  area: null,
  run: async ({ supabase, organisationId, data }) =>
    runRequestLeave({ supabase, organisationId }, data),
};

// ---------------------------------------------------------------------------
// timesheets.dispute
// ---------------------------------------------------------------------------

type DisputeData = z.output<typeof disputeLineSchema>;

async function ownDays(ctx: Ctx, date?: string): Promise<MyDay[]> {
  const workerId = await ownWorkerId(ctx);
  const hours = await loadMyHours(ctx.supabase, ctx.organisationId, date, [workerId]);
  return hours.days;
}

/** The worker's one day on a date, or why not. */
export async function findOwnDay(ctx: Ctx, date: string): Promise<MyDay | string> {
  const days = (await ownDays(ctx, date)).filter((d) => d.workDate === date);
  if (days.length === 0) return `You have no day on ${day(date)} in your hours.`;
  if (days.length > 1)
    return `You have ${days.length} shifts on ${day(date)}. Mark the right one on My hours.`;
  const found = days[0]!;
  if (!found.canDispute) {
    return found.status === "disputed"
      ? `You already said ${day(date)} is wrong. Your manager decides next.`
      : `${day(date)} can't be marked wrong any more. Ask your line manager.`;
  }
  return found;
}

async function dayById(ctx: Ctx, lineId: string): Promise<MyDay | null> {
  const { data, error } = await ctx.supabase
    .from("timesheet_lines")
    .select("work_date")
    .eq("organisation_id", ctx.organisationId)
    .eq("id", lineId)
    .maybeSingle();
  if (error) throw new Error(`Could not read the day (${error.code})`);
  if (!data) return null;
  return (await ownDays(ctx, data.work_date)).find((d) => d.id === lineId) ?? null;
}

export const previewMyDispute: PreviewFn<typeof disputeLineSchema> = async (ctx) => {
  const found = await dayById(ctx, ctx.data.lineId);
  if (!found) return { summary: "That day wasn't found in your hours.", changes: [] };
  if (!found.canDispute)
    return { summary: "That day can't be marked wrong any more.", changes: [] };
  const hours = (m: number) => `${Math.floor(m / 60)}h ${m % 60}m`;
  return {
    summary: `Tells your manager ${day(found.workDate)} is wrong, with your reason. Your manager decides; nothing changes until then.`,
    changes: [
      { label: "Day", after: day(found.workDate) },
      ...(found.siteName ? [{ label: "Site", after: found.siteName }] : []),
      { label: "Worked", after: hours(found.workedMinutes) },
      { label: "Status", after: found.status === "approved" ? "Approved" : "Waiting for approval" },
    ],
  };
};

export async function disputePin(ctx: Ctx, data: DisputeData): Promise<string> {
  const found = await dayById(ctx, data.lineId);
  return sha(
    found && [found.id, found.status, found.workedMinutes, found.otMinutes, found.canDispute],
  );
}

/** "Send" on the worker's "this day is wrong" card, as the worker; the day must be their own. */
export const liraDisputeDaySpec: MutationSpec<typeof disputeLineSchema, { lineId: string }> = {
  schema: disputeLineSchema,
  roles: ["worker"],
  channel: "worker_app",
  module: "shifts",
  area: null,
  run: async (ctx) => {
    const found = await dayById(ctx, ctx.data.lineId);
    if (!found) throw new MutationError("invalid", "That day wasn't found in your hours.");
    return runDisputeLine({ supabase: ctx.supabase }, ctx.data);
  },
};
