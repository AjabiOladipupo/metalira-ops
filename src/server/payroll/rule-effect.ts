import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { accessFromRole, canSeeArea, type Access } from "@/lib/access";
import {
  attendanceEffect,
  flagSentence,
  NO_PAY_EFFECT,
  NO_SHOW_NOTE,
  type AttendanceDay,
  type AttendanceEffectView,
} from "@/lib/attendance-effect";
import { addDays, lagosToday } from "@/lib/dates";
import { toKobo, type Kobo } from "@/lib/money";
import { canReadPay } from "@/lib/pay-access";
import {
  NO_PAY_ACCESS,
  NO_RELEASED_RUN,
  EFFECT_ROW_CAP,
  compareCosts,
  driftNote,
  effectView,
  periodText,
  type CostByWorker,
  type PayRuleEffectView,
} from "@/lib/payroll/rule-effect";
import type { PayWhatIf } from "@/lib/payroll/what-if";
import type { Role } from "@/lib/roles";
import type { Database } from "@/types/db";

import { errorTag } from "./error-tag";
import { calculateRun, type RunCalculation } from "./run";

/**
 * "What would this rule have cost?" (slice 11.12, Phase 11 R17; docs/PHASE_11.md "11.12").
 *
 * Before an overtime, holiday or off-day pay rule, or the attendance minutes, are saved, the
 * company's last RELEASED regular payroll is worked out twice by the payroll engine
 * (`calculateRun`, the code the run itself uses), in memory: once under today's rules and once
 * with the proposal. The difference in the cost to the company (pay plus employer pension, NSITF
 * and ITF, integer kobo) is the rule's effect; the engine's own drift cancels because both sides
 * use today's records. Nothing is written, nothing is read with the secret key (the bank checks
 * are skipped), and every read is the signed-in person's own, under row-level security.
 *
 * Who sees what: pay readers with Payroll shown (owner, super admin, HR, Finance) get the total,
 * the count and per-person rows. Anyone else gets only the sentence "Ask an owner, HR or Finance
 * for the cost" (payroll reads need the pay role in the database, so no figure is worked out for
 * them at all).
 */

type Client = SupabaseClient<Database>;

export interface EffectContext {
  supabase: Client;
  organisationId: string;
  role: Role;
  access?: Access;
}

export interface ReleasedRun {
  id: string;
  periodStart: string;
  periodEnd: string;
  payDate: string;
  ruleSetId: string;
  /** What the run cost the company when it was released (its stored total). */
  employerCostKobo: Kobo;
}

/** Whether the person sees pay on screen: a pay-reading pack and, for a custom role, Payroll. */
export function seesPay(ctx: Pick<EffectContext, "role" | "access">): boolean {
  const access = ctx.access ?? accessFromRole(ctx.role);
  return canReadPay(access) && canSeeArea(access, "payroll");
}

/** The company's latest regular run that was released and not reversed, or null. */
export async function lastReleasedRegularRun(
  supabase: Client,
  organisationId: string,
): Promise<ReleasedRun | null> {
  const { data, error } = await supabase
    .from("payroll_runs")
    .select("id, period_start, period_end, pay_date, rule_set_id, employer_cost_kobo::text")
    .eq("organisation_id", organisationId)
    .eq("kind", "regular")
    .eq("status", "released")
    .is("discarded_at", null)
    .order("period_start", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Could not read the last released run (${error.code})`);
  if (!data) return null;
  return {
    id: data.id,
    periodStart: data.period_start,
    periodEnd: data.period_end,
    payDate: data.pay_date,
    ruleSetId: data.rule_set_id,
    employerCostKobo: toKobo(String(data.employer_cost_kobo)),
  };
}

const FAILED_VIEW: PayRuleEffectView = {
  kind: "failed",
  message:
    "The cost couldn't be worked out just now. You can still save the rule; try the preview again in a minute.",
};

function costs(calc: RunCalculation, skip: ReadonlySet<string>): CostByWorker {
  return new Map(
    calc.workers
      .filter((w) => !skip.has(w.workerId))
      .map((w) => [w.workerId, w.payslip.employerCostKobo]),
  );
}

async function workerNames(
  supabase: Client,
  organisationId: string,
  ids: readonly string[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await supabase
      .from("workers")
      .select("id, first_name, last_name")
      .eq("organisation_id", organisationId)
      .in("id", ids.slice(i, i + 200));
    if (error) throw new Error(`Could not read workers (${error.code})`);
    for (const w of data ?? []) out.set(w.id, `${w.first_name} ${w.last_name}`.trim());
  }
  return out;
}

export interface EffectChange {
  /** Applied on top of today's records for the "before" side (the attendance rule's today). */
  current?: PayWhatIf;
  /** The proposal. */
  proposed: PayWhatIf;
}

/**
 * The cost effect of a proposed change on the last released regular run, as the screens show it.
 * Never throws for a failed engine run: the preview then says so and saving stays possible.
 */
export async function previewPayRuleEffect(
  ctx: EffectContext,
  change: EffectChange,
): Promise<PayRuleEffectView> {
  if (!seesPay(ctx)) return { kind: "no_pay_access", message: NO_PAY_ACCESS };
  try {
    const run = await lastReleasedRegularRun(ctx.supabase, ctx.organisationId);
    if (!run) return { kind: "no_run", message: NO_RELEASED_RUN };
    const target = {
      runId: run.id,
      periodStart: run.periodStart,
      payDate: run.payDate,
      ruleSetId: run.ruleSetId,
    };
    // The same engine twice (an empty what-if still skips the secret-key bank checks).
    const [current, proposed] = await Promise.all([
      calculateRun(ctx.supabase, ctx.organisationId, target, { whatIf: change.current ?? {} }),
      calculateRun(ctx.supabase, ctx.organisationId, target, { whatIf: change.proposed }),
    ]);
    // A worker the engine refused on either side is left out of both, never counted as ₦0.
    const skip = new Set([...current.failed, ...proposed.failed]);
    const comparison = compareCosts(costs(current, skip), costs(proposed, skip));
    const notes: string[] = [];
    if (skip.size > 0) {
      notes.push(
        `${skip.size} ${skip.size === 1 ? "person" : "people"} couldn't be worked out by the payroll engine and ${skip.size === 1 ? "is" : "are"} left out.`,
      );
    }
    if (skip.size === 0 && !change.current?.workedMinutes?.size) {
      const drift = driftNote(run.employerCostKobo, current.totals.employerCostKobo);
      if (drift) notes.push(drift);
    }
    const names = await workerNames(
      ctx.supabase,
      ctx.organisationId,
      comparison.changed.slice(0, EFFECT_ROW_CAP).map((c) => c.workerId),
    );
    return effectView({
      comparison,
      period: { start: run.periodStart, end: run.periodEnd },
      names,
      notes,
    });
  } catch (error) {
    console.error("payroll.rule_effect_failed:", errorTag(error));
    return FAILED_VIEW;
  }
}

// ---------------------------------------------------------------------------
// The attendance minutes
// ---------------------------------------------------------------------------

const CHUNK = 50;
const MAX_PAGES = 30;

interface LineRow {
  id: string;
  worker_id: string;
  status: string;
  shift_assignment_id: string | null;
  in_punch_id: string | null;
  worked_minutes: number;
  exceptions: string[];
}

const minute = (iso: string) => Math.floor(new Date(iso).getTime() / 60_000);

/**
 * The days of the last released period as the attendance rule sees them: each day's clock-in
 * minus its rostered start, read as the signed-in person (punches, shifts and corrections under
 * RLS). A day with no clock-in, no shift, minutes set by a correction or a voided punch can't be
 * judged and is left out (`delayMinutes` null is never produced here: those rows are dropped).
 */
export async function loadAttendanceDays(
  supabase: Client,
  organisationId: string,
  period: { start: string; end: string },
): Promise<AttendanceDay[]> {
  const lines: LineRow[] = [];
  for (let page = 0, after = ""; page < MAX_PAGES; page++) {
    let q = supabase
      .from("timesheet_lines")
      .select("id, worker_id, status, shift_assignment_id, in_punch_id, worked_minutes, exceptions")
      .eq("organisation_id", organisationId)
      .gte("work_date", period.start)
      .lte("work_date", period.end)
      .not("shift_assignment_id", "is", null)
      .order("id")
      .limit(1000);
    if (after) q = q.gt("id", after);
    const { data, error } = await q;
    if (error) throw new Error(`Could not read timesheet days (${error.code})`);
    lines.push(...(data ?? []));
    if ((data ?? []).length < 1000) break;
    after = data![data!.length - 1]!.id;
  }
  if (lines.length === 0) return [];

  const corrections = new Map<
    string,
    { inAt: string | null; setMinutes: boolean; voided: boolean }
  >();
  const byLine = new Map<string, { seq: number; kind: string; at: string | null }[]>();
  for (let i = 0; i < lines.length; i += CHUNK) {
    const { data, error } = await supabase
      .from("timesheet_corrections")
      .select("line_id, kind, corrected_at, seq")
      .eq("organisation_id", organisationId)
      .in(
        "line_id",
        lines.slice(i, i + CHUNK).map((l) => l.id),
      )
      .limit(5000);
    if (error) throw new Error(`Could not read corrections (${error.code})`);
    // A page that may have been cut short would hide a correction: say nothing rather than guess.
    if ((data ?? []).length >= 1000) throw new Error("Too many corrections to read");
    for (const c of data ?? []) {
      const list = byLine.get(c.line_id) ?? [];
      list.push({ seq: Number(c.seq), kind: c.kind, at: c.corrected_at });
      byLine.set(c.line_id, list);
    }
  }
  for (const [lineId, list] of byLine) {
    const latestIn = list.filter((c) => c.kind === "set_clock_in").sort((a, b) => b.seq - a.seq)[0];
    corrections.set(lineId, {
      inAt: latestIn?.at ?? null,
      setMinutes: list.some((c) => c.kind === "set_minutes"),
      voided: list.some((c) => c.kind === "void_punch"),
    });
  }

  const punchIds = [...new Set(lines.flatMap((l) => (l.in_punch_id ? [l.in_punch_id] : [])))];
  const punchAt = new Map<string, string>();
  for (let i = 0; i < punchIds.length; i += 200) {
    const { data, error } = await supabase
      .from("punches")
      .select("id, recorded_at")
      .eq("organisation_id", organisationId)
      .in("id", punchIds.slice(i, i + 200));
    if (error) throw new Error(`Could not read clock-ins (${error.code})`);
    for (const p of data ?? []) punchAt.set(p.id, p.recorded_at);
  }
  const assignmentIds = [
    ...new Set(lines.flatMap((l) => (l.shift_assignment_id ? [l.shift_assignment_id] : []))),
  ];
  const startsAt = new Map<string, string>();
  for (let i = 0; i < assignmentIds.length; i += 200) {
    const { data, error } = await supabase
      .from("shift_assignments")
      .select("id, starts_at")
      .eq("organisation_id", organisationId)
      .in("id", assignmentIds.slice(i, i + 200));
    if (error) throw new Error(`Could not read shifts (${error.code})`);
    for (const a of data ?? []) startsAt.set(a.id, a.starts_at);
  }

  const days: AttendanceDay[] = [];
  for (const l of lines) {
    const c = corrections.get(l.id);
    if (c?.setMinutes || c?.voided) continue;
    const start = l.shift_assignment_id ? startsAt.get(l.shift_assignment_id) : undefined;
    const inAt = c?.inAt ?? (l.in_punch_id ? punchAt.get(l.in_punch_id) : undefined);
    if (!start || !inAt) continue;
    days.push({
      id: l.id,
      workerId: l.worker_id,
      status: l.status,
      wasLate: l.exceptions.includes("late"),
      workedMinutes: l.worked_minutes,
      delayMinutes: minute(inAt) - minute(start),
    });
  }
  return days;
}

export interface AttendanceProposal {
  lateGraceMinutes: number;
  noShowAfterMinutes: number;
}

/**
 * The attendance preview: which days of the last released period would change between late and
 * on time, and (for pay readers) what that does to the cost, by the engine. The no-show time is
 * explained, never counted (it never changes a past day).
 */
export async function previewAttendanceEffect(
  ctx: EffectContext,
  current: AttendanceProposal,
  proposed: AttendanceProposal,
): Promise<AttendanceEffectView> {
  const graceChanged = current.lateGraceMinutes !== proposed.lateGraceMinutes;
  const noShowChanged = current.noShowAfterMinutes !== proposed.noShowAfterMinutes;
  const sentences: string[] = [];
  if (noShowChanged) sentences.push(NO_SHOW_NOTE);
  if (!graceChanged) {
    return {
      sentences: noShowChanged
        ? sentences
        : ["Nothing changed: these are the minutes already saved."],
      pay: null,
    };
  }
  try {
    const pays = seesPay(ctx);
    // Pay readers compare the last released period. Anyone else can't read payroll runs, so
    // their days are the last 31 days and they see no figure at all.
    let period: { start: string; end: string };
    let label: string;
    if (pays) {
      const run = await lastReleasedRegularRun(ctx.supabase, ctx.organisationId);
      if (!run) {
        return { sentences, pay: { kind: "no_run", message: NO_RELEASED_RUN } };
      }
      period = { start: run.periodStart, end: run.periodEnd };
      label = periodText(period);
    } else {
      const today = lagosToday();
      period = { start: addDays(today, -31), end: today };
      label = "the last 31 days";
    }
    const days = await loadAttendanceDays(ctx.supabase, ctx.organisationId, period);
    const effect = attendanceEffect(days, current.lateGraceMinutes, proposed.lateGraceMinutes);
    sentences.unshift(flagSentence(effect, label));
    const minutesMove = effect.nowMinutes.size > 0 || effect.proposedMinutes.size > 0;
    const flagsMove = effect.noLongerLate + effect.newlyLate > 0;
    if (!pays) {
      return { sentences, pay: { kind: "no_pay_access", message: NO_PAY_ACCESS } };
    }
    if (!minutesMove) {
      return {
        sentences: flagsMove ? [...sentences, NO_PAY_EFFECT] : sentences,
        pay: null,
      };
    }
    const pay = await previewPayRuleEffect(ctx, {
      current: { workedMinutes: effect.nowMinutes },
      proposed: { workedMinutes: effect.proposedMinutes },
    });
    if (pay.kind === "effect" && pay.peopleAffected === 0) {
      return { sentences: flagsMove ? [...sentences, NO_PAY_EFFECT] : sentences, pay: null };
    }
    return { sentences, pay };
  } catch (error) {
    console.error("payroll.attendance_effect_failed:", errorTag(error));
    return {
      sentences,
      pay: {
        kind: "failed",
        message:
          "The effect couldn't be worked out just now. You can still save the minutes; try the preview again in a minute.",
      },
    };
  }
}
