import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { addDays } from "@/lib/dates";
import {
  breakWarningText,
  lengthWarning,
  restWarnings,
  type WarnShift,
  type WorkWarning,
} from "@/lib/work-warnings";
import type { WorkRuleVersion } from "@/lib/work-rules";
import type { Database } from "@/types/db";

/**
 * Slice 3.5: what the rota and Timesheets warn about, read with the caller's own session (they see
 * only the shifts and days they may). Nothing is read for a company with no rules.
 */

type Client = SupabaseClient<Database>;

const CHUNK = 100;
const PAGE = 1000;

/** The workers' assigned shifts from two weeks before `from` (a run without rest starts earlier). */
async function shiftsOf(
  supabase: Client,
  organisationId: string,
  workerIds: readonly string[],
  from: string,
  to: string,
): Promise<WarnShift[]> {
  const out: WarnShift[] = [];
  for (let i = 0; i < workerIds.length; i += CHUNK) {
    const ids = workerIds.slice(i, i + CHUNK);
    for (let start = 0; ; start += PAGE) {
      const { data, error } = await supabase
        .from("shift_assignments")
        .select("worker_id, shift_date, starts_at, ends_at")
        .eq("organisation_id", organisationId)
        .eq("status", "assigned")
        .in("worker_id", ids)
        .gte("shift_date", addDays(from, -14))
        .lte("shift_date", to)
        .order("id")
        .range(start, start + PAGE - 1);
      if (error) throw new Error(`Could not read shifts for the warnings (${error.code})`);
      for (const r of data ?? []) {
        out.push({
          workerId: r.worker_id,
          date: r.shift_date,
          startsAt: r.starts_at,
          endsAt: r.ends_at,
        });
      }
      if ((data ?? []).length < PAGE) break;
    }
  }
  return out;
}

/** Rest and shift length warnings for the week's rota of the given people. */
export async function rotaWarnings(
  supabase: Client,
  organisationId: string,
  versions: readonly WorkRuleVersion[],
  workerIds: readonly string[],
  from: string,
  to: string,
): Promise<WorkWarning[]> {
  if (versions.length === 0 || workerIds.length === 0) return [];
  const shifts = await shiftsOf(supabase, organisationId, workerIds, from, to);
  const long = shifts
    .filter((s) => s.date >= from && s.date <= to)
    .map((s) => lengthWarning(versions, s))
    .filter((w) => w !== null);
  return [...long, ...restWarnings(versions, shifts, from, to)];
}

export interface WarnDay {
  id: string;
  workerId: string;
  workDate: string;
  startsAt: string | null;
  endsAt: string | null;
  workedMinutes: number;
  otMinutes: number;
}

export interface TimesheetWarnings {
  /** Break, length and rest warnings; a break warning names its day's line. */
  warnings: (WorkWarning & { lineId: string | null })[];
  /** Unpaid break minutes taken off the days shown. */
  breakMinutes: number;
}

export async function timesheetWarnings(
  supabase: Client,
  organisationId: string,
  versions: readonly WorkRuleVersion[],
  days: readonly WarnDay[],
  from: string,
  to: string,
): Promise<TimesheetWarnings> {
  const none: TimesheetWarnings = { warnings: [], breakMinutes: 0 };
  if (versions.length === 0 || days.length === 0) return none;
  const breaks = new Map<string, { minutes: number; state: string | null }>();
  for (let i = 0; i < days.length; i += CHUNK) {
    const { data, error } = await supabase
      .from("timesheet_lines")
      .select("id, break_minutes, break_state")
      .eq("organisation_id", organisationId)
      .in(
        "id",
        days.slice(i, i + CHUNK).map((d) => d.id),
      );
    if (error) throw new Error(`Could not read the breaks (${error.code})`);
    for (const r of data ?? []) {
      breaks.set(r.id, { minutes: r.break_minutes, state: r.break_state });
    }
  }
  const out: TimesheetWarnings = { warnings: [], breakMinutes: 0 };
  for (const day of days) {
    const b = breaks.get(day.id);
    out.breakMinutes += b?.minutes ?? 0;
    const text = breakWarningText(b?.state ?? null);
    if (text) {
      out.warnings.push({
        workerId: day.workerId,
        date: day.workDate,
        kind: "break",
        text,
        lineId: day.id,
      });
    }
    if (day.startsAt && day.endsAt) {
      // The time on site: what was paid, plus any break taken off.
      const long = lengthWarning(
        versions,
        { workerId: day.workerId, date: day.workDate, startsAt: day.startsAt, endsAt: day.endsAt },
        day.workedMinutes + day.otMinutes + (b?.minutes ?? 0),
      );
      if (long) out.warnings.push({ ...long, lineId: null });
    }
  }
  const workers = [...new Set(days.map((d) => d.workerId))];
  const shifts = await shiftsOf(supabase, organisationId, workers, from, to);
  for (const w of restWarnings(versions, shifts, from, to)) {
    out.warnings.push({ ...w, lineId: null });
  }
  out.warnings.sort((a, b) => a.date.localeCompare(b.date) || a.kind.localeCompare(b.kind));
  return out;
}
