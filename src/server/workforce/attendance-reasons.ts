import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { canSeeArea, hasAnyPack, type Access } from "@/lib/access";
import { errorSummary } from "@/lib/observability/scrub";
import { hasNoClockIn, type NotMissed, type Span } from "@/lib/timesheets/dashboard";
import { loadAttendanceOff } from "@/server/people/attendance";
import type { Database } from "@/types/db";

import type { ReviewDay } from "./timesheet-review-data";

/**
 * Why a shift with no clock-in isn't missed (slice 13.10): approved leave, a public holiday, or
 * someone who doesn't clock in that day (slice 12.9). Each is read under the reader's own access,
 * and only when a day in front of them has no clock-in. What they can't read, or what failed, comes
 * back in `unknown` so the page says so instead of guessing.
 */

type Client = SupabaseClient<Database>;

export type UnknownReason = "leave" | "holiday" | "off";

/**
 * Refreshing the page takes shifts on approved leave off the list, except a day that was ever
 * decided, disputed, reopened or corrected: only those need the leave itself. The exact opposite of
 * what private.timesheet_refresh deletes (pending, never corrected, never decided).
 */
export function mayHideLeave(day: ReviewDay, refreshed: boolean): boolean {
  return !refreshed || day.status !== "pending" || day.corrections > 0 || day.lastDecision !== null;
}

/** Whether leave_requests' own policy shows this reader the leave of everyone whose days they see. */
export function readsLeave(access: Access): boolean {
  return (
    hasAnyPack(access, ["owner", "super_admin", "admin", "hr"]) ||
    !hasAnyPack(access, ["ops_manager"])
  );
}

async function leaveOf(
  supabase: Client,
  organisationId: string,
  days: readonly ReviewDay[],
): Promise<Span[]> {
  const dates = days.map((d) => d.workDate).sort();
  const workers = [...new Set(days.map((d) => d.workerId))];
  const spans: Span[] = [];
  for (let i = 0; i < workers.length; i += 100) {
    const { data, error } = await supabase
      .from("leave_requests")
      .select("worker_id, start_date, end_date")
      .eq("organisation_id", organisationId)
      .eq("status", "approved")
      .in("worker_id", workers.slice(i, i + 100))
      .lte("start_date", dates.at(-1)!)
      .gte("end_date", dates[0]!)
      .order("id");
    if (error) throw new Error(`Could not read leave (${error.code})`);
    for (const r of data) spans.push({ workerId: r.worker_id, from: r.start_date, to: r.end_date });
  }
  return spans;
}

async function holidaysIn(
  supabase: Client,
  organisationId: string,
  from: string,
  to: string,
): Promise<ReadonlySet<string>> {
  const { data, error } = await supabase
    .from("public_holidays")
    .select("holiday_date")
    .eq("organisation_id", organisationId)
    .is("removed_at", null)
    .gte("holiday_date", from)
    .lte("holiday_date", to);
  if (error) throw new Error(`Could not read public holidays (${error.code})`);
  return new Set(data.map((r) => r.holiday_date));
}

export async function loadNotMissed(
  supabase: Client,
  organisationId: string,
  access: Access,
  review: { days: readonly ReviewDay[]; refreshed: boolean },
): Promise<{ why: NotMissed; unknown: UnknownReason[] }> {
  const candidates = review.days.filter(hasNoClockIn);
  const dates = candidates.map((d) => d.workDate).sort();
  const from = dates[0];
  const to = dates.at(-1);
  if (!from || !to) return { why: { leave: [], holidays: new Set(), off: [] }, unknown: [] };
  const unknown: UnknownReason[] = [];
  const orUnknown = <T>(reason: UnknownReason, read: Promise<T>, none: T): Promise<T> =>
    read.catch((error: unknown) => {
      console.error(`timesheets.not_missed_${reason}_failed:`, errorSummary(error));
      unknown.push(reason);
      return none;
    });

  const maybeLeave = candidates.filter((d) => mayHideLeave(d, review.refreshed));
  const leaveShown = readsLeave(access);
  if (maybeLeave.length > 0 && !leaveShown) unknown.push("leave");
  const offShown = (["people", "roster", "payroll"] as const).some((a) => canSeeArea(access, a));
  if (!offShown) unknown.push("off");
  const [leave, holidays, off] = await Promise.all([
    maybeLeave.length > 0
      ? orUnknown("leave", leaveOf(supabase, organisationId, maybeLeave), [])
      : [],
    orUnknown<ReadonlySet<string>>(
      "holiday",
      holidaysIn(supabase, organisationId, from, to),
      new Set(),
    ),
    offShown ? orUnknown("off", loadAttendanceOff(supabase, organisationId, from, to), []) : [],
  ]);
  return { why: { leave, holidays, off }, unknown };
}

/** The clients of these sites, to tell apart two sites with one name; nothing when not readable. */
export async function loadSiteClients(
  supabase: Client,
  organisationId: string,
  siteIds: readonly string[],
): Promise<Map<string, string>> {
  if (siteIds.length === 0) return new Map();
  const { data, error } = await supabase
    .from("sites")
    .select("id, clients(name)")
    .eq("organisation_id", organisationId)
    .in("id", siteIds.slice(0, 200));
  if (error) {
    console.error("timesheets.site_clients_failed:", error.code);
    return new Map();
  }
  return new Map(
    data.flatMap((s) => {
      const client = s.clients as { name: string } | null;
      return client ? [[s.id, client.name] as const] : [];
    }),
  );
}
