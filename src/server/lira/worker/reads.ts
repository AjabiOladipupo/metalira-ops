import "server-only";

import { z } from "zod";

import { addDays, formatDate } from "@/lib/dates";
import { formatDayCount } from "@/lib/leave/days";
import { formatNaira, toKobo } from "@/lib/money";
import { exceptionLabels } from "@/lib/timesheets/approval";
import type { ReadContext } from "@/server/capabilities/types";
import { MutationError } from "@/server/identity/mutate";
import { loadMyLeave } from "@/server/people/leave-data";
import { loadMyPayEstimate, payEstimateForRead } from "@/server/payroll/pay-estimate";
import { loadMyPayslips } from "@/server/payroll/payslip-reads";
import { loadCompanyClock, loadMyPublishedShifts } from "@/server/workforce/roster-publish-data";
import { loadMyHours } from "@/server/workforce/timesheet-review-data";

/**
 * Worker Lira's own-record reads (slice 9.7, docs/PHASE_9.md "What 9.7 built"), each with the
 * worker's own client: the database narrows every one to the session's own record (my_* functions
 * and row-level security), and the worker id comes from the session through worker Lira's
 * dispatcher, never from input. What they return is shaped for the model:
 * - the worker's own days, shifts, leave and pay only; never another worker's;
 * - no personal numbers, contact details or exact locations: a shift's site by name, never its
 *   address or landmark; a payslip without bank or pension numbers;
 * - no free text a manager wrote (decision notes, correction reasons): only that there is one, to
 *   read on the screen, so no colleague's words or name reach the model;
 * - pay figures from what is stored (the payslip and its calculation trace) or the payroll engine's
 *   estimate: kobo as strings beside formatted naira, so the model explains and never works pay out.
 */

const isoDate = z.iso.date("Use a date like 2026-12-14.");

function requireWorker(ctx: ReadContext): string {
  if (!ctx.workerId) throw new MutationError("forbidden", "Only your own record can be read here.");
  return ctx.workerId;
}

/** "Mon 14 Dec 2026". */
export function dayLabel(iso: string): string {
  const weekday = new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", {
    weekday: "short",
    timeZone: "UTC",
  });
  return `${weekday} ${formatDate(iso)}`;
}

/** "06:00" in the company's time zone. */
export function clock(at: string | null, timeZone: string): string | null {
  if (!at) return null;
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone,
  });
}

/** "11h 40m", "12h", "35m", "0m". */
export function minutesText(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (h === 0) return `${r}m`;
  return r === 0 ? `${h}h` : `${h}h ${r}m`;
}

const money = (kobo: bigint) => ({ kobo: kobo.toString(), naira: formatNaira(kobo) });

// ---------------------------------------------------------------------------
// me.shifts
// ---------------------------------------------------------------------------

export const myShiftsLiraInput = z
  .object({
    from: isoDate.optional().describe("First day, YYYY-MM-DD. Default today."),
    to: isoDate.optional().describe("Last day, YYYY-MM-DD. Default 13 days after the first."),
  })
  .strict();

const MAX_SHIFT_DAYS = 31;

export async function readMyShifts(
  ctx: ReadContext,
  input: z.output<typeof myShiftsLiraInput>,
): Promise<Record<string, unknown>> {
  requireWorker(ctx);
  const { timeZone, today } = await loadCompanyClock(ctx.supabase, ctx.organisationId);
  const from = input.from ?? today;
  const to = input.to ?? addDays(from, 13);
  if (to < from) throw new MutationError("invalid", "The last day is before the first.");
  if (addDays(from, MAX_SHIFT_DAYS - 1) < to) {
    throw new MutationError("invalid", "Ask about 31 days or fewer at a time.");
  }
  const shifts = await loadMyPublishedShifts(ctx.supabase, from, to);
  return {
    today: dayLabel(today),
    from: dayLabel(from),
    to: dayLabel(to),
    count: shifts.length,
    // Published shifts only; the site by name, never its address or landmark.
    shifts: shifts.slice(0, 40).map((s) => ({
      date: dayLabel(s.date),
      hours: `${clock(s.startsAt, timeZone) ?? "?"}–${clock(s.endsAt, timeZone) ?? "?"}`,
      post: s.postName,
      site: s.siteName,
    })),
  };
}

// ---------------------------------------------------------------------------
// me.hours
// ---------------------------------------------------------------------------

export const myHoursLiraInput = z
  .object({
    date: isoDate
      .optional()
      .describe("Any day in the pay period to read, YYYY-MM-DD. Default the current period."),
  })
  .strict();

const STATUS: Record<string, string> = {
  pending: "Waiting for approval",
  approved: "Approved",
  rejected: "Rejected",
  disputed: "You said this day is wrong",
};

export async function readMyHours(
  ctx: ReadContext,
  input: z.output<typeof myHoursLiraInput>,
): Promise<Record<string, unknown>> {
  const workerId = requireWorker(ctx);
  const hours = await loadMyHours(ctx.supabase, ctx.organisationId, input.date, [workerId]);
  const approved = hours.days.filter((d) => d.status === "approved");
  return {
    period: { from: dayLabel(hours.period.start), to: dayLabel(hours.period.end) },
    approvedTime: minutesText(approved.reduce((n, d) => n + d.workedMinutes, 0)),
    approvedOvertime: minutesText(approved.reduce((n, d) => n + d.otMinutes, 0)),
    waiting: hours.days.filter((d) => d.status === "pending").length,
    days: hours.days.slice(0, 40).map((d) => ({
      date: dayLabel(d.workDate),
      status: STATUS[d.status] ?? d.status,
      site: d.siteName,
      post: d.postName,
      shift:
        d.startsAt && d.endsAt
          ? `${clock(d.startsAt, hours.timeZone)}–${clock(d.endsAt, hours.timeZone)}`
          : null,
      clockedIn: clock(d.inAt, hours.timeZone),
      clockedOut: clock(d.outAt, hours.timeZone),
      worked: minutesText(d.workedMinutes),
      overtime: d.otMinutes > 0 ? minutesText(d.otMinutes) : null,
      late: d.lateMinutes > 0 ? minutesText(d.lateMinutes) : null,
      flags: exceptionLabels(d.exceptions.filter((e) => e !== "supervisor")),
      clockedInBySupervisor: d.exceptions.includes("supervisor"),
      // A manager's note is read on My hours, never sent to the model.
      hasManagerNote: Boolean(d.lastDecisionReason || d.lastCorrectionReason),
      canSayItIsWrong: d.canDispute,
    })),
  };
}

// ---------------------------------------------------------------------------
// me.leave_balance
// ---------------------------------------------------------------------------

const LEAVE_STATUS: Record<string, string> = {
  pending: "Waiting for your line manager",
  pending_hr: "Waiting for HR",
  approved: "Approved",
  declined: "Declined",
  cancelled: "Cancelled",
};

export async function readMyLeaveBalance(ctx: ReadContext): Promise<Record<string, unknown>> {
  const workerId = requireWorker(ctx);
  const { today } = await loadCompanyClock(ctx.supabase, ctx.organisationId);
  const leave = await loadMyLeave(ctx.supabase, ctx.organisationId, workerId, today);
  return {
    year: leave.year,
    balances: leave.balances.map((b) => ({
      type: b.name,
      counting: b.counting === "calendar_days" ? "calendar days" : "working days",
      entitled: b.limited ? b.entitled : null,
      available: b.limited ? b.available : null,
      waitingForDecision: b.pending,
      limited: b.limited,
    })),
    typesYouCanAskFor: leave.types.map((t) => ({
      type: t.name,
      counting: t.counting === "calendar_days" ? "calendar days" : "working days",
      needsCertificate: t.needsCertificate,
    })),
    // The last 10 requests; a decision note is read on My leave, never sent to the model.
    requests: leave.requests.slice(0, 10).map((r) => ({
      type: r.leaveTypeName,
      from: dayLabel(r.startDate),
      to: dayLabel(r.endDate),
      days: formatDayCount(r.days, r.counting),
      ...(r.half ? { half: `${r.half} only` } : {}),
      status: LEAVE_STATUS[r.status] ?? r.status,
      hasNote: Boolean(r.note || r.cancelReason),
    })),
  };
}

// ---------------------------------------------------------------------------
// me.payslip_explain
// ---------------------------------------------------------------------------

export const myPayslipLiraInput = z
  .object({
    month: z
      .string()
      .regex(/^\d{4}-\d{2}$/, "Use a month like 2026-11.")
      .optional()
      .describe(
        "The payslip's month, YYYY-MM (the month its pay period ends). Default the latest.",
      ),
  })
  .strict();

const traceStep = z.object({
  label: z.string().nullable().optional(),
  formula: z.string().nullable().optional(),
  inputs: z.record(z.string(), z.unknown()).nullable().optional(),
  value_kobo: z
    .string()
    .regex(/^-?\d{1,18}$/)
    .nullable()
    .optional(),
});
const traceSchema = z.object({ steps: z.array(traceStep).max(400) });

export async function readMyPayslipExplain(
  ctx: ReadContext,
  input: z.output<typeof myPayslipLiraInput>,
): Promise<Record<string, unknown>> {
  requireWorker(ctx);
  const payslips = await loadMyPayslips(ctx.supabase, ctx.organisationId);
  const months = payslips.map((p) => p.periodEnd.slice(0, 7));
  if (payslips.length === 0) return { found: false, note: "You have no released payslips yet." };
  const slip = input.month
    ? payslips.find((p) => p.periodEnd.startsWith(input.month!))
    : payslips[0];
  if (!slip) {
    return {
      found: false,
      note: "No released payslip for that month.",
      monthsWithPayslips: [...new Set(months)].slice(0, 12),
    };
  }
  const { data, error } = await ctx.supabase.rpc("my_payslip_explain", {
    p_organisation_id: ctx.organisationId,
    p_payslip_id: slip.payslipId,
  });
  if (error) throw new Error(`Could not read the payslip's calculation (${error.code})`);
  const trace = traceSchema.safeParse(data);
  const generic = genericWording([...slip.earned, ...slip.takenOut]);
  return {
    found: true,
    note: "From your payslip and its stored calculation. Lira explains it; it never works pay out again.",
    month: slip.month,
    period: { from: dayLabel(slip.periodStart), to: dayLabel(slip.periodEnd) },
    payDate: dayLabel(slip.payDate),
    gross: money(slip.grossKobo),
    incomeTax: money(slip.payeKobo),
    pension: money(slip.pensionEmployeeKobo),
    nhf: money(slip.nhfKobo),
    otherDeductions: money(slip.otherDeductionsKobo),
    takeHome: money(slip.netKobo),
    carriedForward: slip.carriedForwardKobo !== 0n ? money(slip.carriedForwardKobo) : null,
    earned: slip.earned.map((l) => ({ label: generic.line(l), ...money(l.amountKobo) })),
    takenOut: slip.takenOut.map((l) => ({ label: generic.line(l), ...money(l.amountKobo) })),
    // Slice 3.2: in take-home, not in what was earned.
    ...(slip.repaid.length > 0
      ? {
          expensesRepaid: slip.repaid.map((l) => ({
            label: generic.line(l),
            ...money(l.amountKobo),
          })),
        }
      : {}),
    calculation: trace.success
      ? trace.data.steps.slice(0, 60).map((s) => ({
          step: s.label != null ? generic.text(s.label) : null,
          how: s.formula != null ? generic.text(s.formula) : null,
          figures: s.inputs != null ? generic.figures(s.inputs) : null,
          value: s.value_kobo != null ? money(toKobo(s.value_kobo)) : null,
        }))
      : [],
    ...(generic.replaced()
      ? { wording: "Some lines are shown here in general words. Their own wording is on My pay." }
      : {}),
    monthsWithPayslips: [...new Set(months)].slice(0, 12),
  };
}

/**
 * Review M3: the words HR typed for an adjustment, a deduction or a loan ("Bonus for covering
 * Amaka's shift") can name people, so they never reach the model. The payroll engine's own lines
 * (pay, allowances, overtime, leave, tax, pension, NHF…) keep their labels; any other line becomes
 * its code's general wording ("Adjustment", "Deduction, 2 of 6", "Loan repayment"), and so does each
 * place those words appear in the stored calculation and every `label` among its figures. The
 * worker reads the own wording on My pay.
 */
export const ENGINE_LINE_CODES: ReadonlySet<string> = new Set([
  "basic",
  "housing",
  "transport",
  "other_allowances",
  "overtime",
  "public_holiday",
  "off_day",
  "daily_pay",
  "hourly_pay",
  "arrears",
  "leave_refund",
  "leave_deduction",
  "leave_arrears",
  "paye",
  "pension_employee",
  "pension_employer",
  "nhf",
  "nsitf",
  "itf",
  "carried_deduction",
  "expense_repaid",
]);

const INSTALMENT = /,\s*(\d{1,3}) of (\d{1,3})\b/;

/** The general wording of a line whose label isn't the engine's own. */
export function genericLineLabel(line: {
  code: string;
  label: string;
  amountKobo?: bigint;
}): string {
  const raw = line.label.trim();
  const instalment = INSTALMENT.exec(raw);
  const suffix = instalment ? `, ${instalment[1]} of ${instalment[2]}` : "";
  const lower = raw.toLowerCase();
  let base: string;
  // Slice 3.6: first, so an allowance called "Advance party" is never read as an advance.
  if (line.code === "named_allowance") base = "Allowance";
  else if (/^loan\b/.test(lower)) base = "Loan repayment";
  else if (/^advance\b/.test(lower)) base = "Advance repayment";
  else if (line.code === "clawback") base = "Deduction, recovered before tax";
  else if (line.code === "adjustment_earning") base = "Adjustment";
  else if (line.code === "custom" && (line.amountKobo ?? 0n) >= 0n) base = "Adjustment";
  else base = "Deduction";
  return `${base}${suffix}`;
}

/**
 * Slice 3.6: unpaid leave taken off a named allowance, and its refund, end "), <name>". The name is
 * the company's own words, so it reads "allowance" to the model. The engine's own endings stay.
 */
const ENGINE_TAILS = new Set([
  "basic",
  "housing",
  "transport",
  "other allowances",
  "taken after tax",
]);

function maskAllowanceTail(label: string): string {
  const match = /\), ([^,()][^,]*)$/.exec(label);
  if (!match || ENGINE_TAILS.has(match[1]!.toLowerCase())) return label;
  return `${label.slice(0, match.index)}), allowance`;
}

const LEAVE_CODES = new Set(["leave_deduction", "leave_refund"]);

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function genericWording(
  lines: readonly { code: string; label: string; amountKobo: bigint }[],
) {
  // Each free-text label (and its words before ", 2 of 6" or ", recovered …") and its general words.
  const swaps: { from: RegExp; to: string }[] = [];
  for (const l of lines) {
    if (ENGINE_LINE_CODES.has(l.code)) continue;
    const to = genericLineLabel(l);
    const full = l.label.trim();
    const base = full.split(/,\s*(?:\d{1,3} of \d{1,3}|recovered\b)/i)[0]!.trim();
    for (const text of new Set([full, base])) {
      if (text.length < 2) continue;
      swaps.push({
        from: new RegExp(escapeRegExp(text), "gi"),
        to: text === full ? to : to.replace(/, \d+ of \d+$/, ""),
      });
    }
  }
  swaps.sort((a, b) => b.from.source.length - a.from.source.length);
  let count = 0;
  const text = (value: string): string => {
    let out = maskAllowanceTail(value);
    if (out !== value) count += 1;
    for (const { from, to } of swaps) {
      out = out.replace(from, () => {
        count += 1;
        return to;
      });
    }
    return out;
  };
  // A `label` among the figures names a line: kept only when it is one of the engine's own lines
  // on this payslip, else its general words (a carried line from an earlier payslip included).
  const engineLabels = new Set(
    lines.filter((l) => ENGINE_LINE_CODES.has(l.code)).map((l) => l.label.trim().toLowerCase()),
  );
  const figures = (inputs: Record<string, unknown>): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(inputs)) {
      if (k === "label") {
        if (typeof v === "string" && engineLabels.has(v.trim().toLowerCase())) {
          out[k] = maskAllowanceTail(v);
          if (out[k] !== v) count += 1;
        } else {
          count += 1;
          const swapped = typeof v === "string" ? text(v) : "";
          out[k] = swapped !== v && swapped !== "" ? swapped : "A line on your payslip";
        }
        continue;
      }
      out[k] = typeof v === "string" ? text(v) : v;
    }
    return out;
  };
  return {
    line: (l: { code: string; label: string; amountKobo: bigint }) => {
      if (ENGINE_LINE_CODES.has(l.code)) {
        const shown = LEAVE_CODES.has(l.code) ? maskAllowanceTail(l.label) : l.label;
        if (shown !== l.label) count += 1;
        return shown;
      }
      count += 1;
      return genericLineLabel(l);
    },
    text,
    figures,
    replaced: () => count > 0,
  };
}

function withoutAllowanceNames<T extends { code: string; label: string; amountKobo: bigint }>(
  lines: readonly T[],
): T[] {
  return lines.map((l) => {
    if (l.code === "named_allowance") return { ...l, label: genericLineLabel(l) };
    return LEAVE_CODES.has(l.code) ? { ...l, label: maskAllowanceTail(l.label) } : l;
  });
}

// ---------------------------------------------------------------------------
// me.pay_estimate
// ---------------------------------------------------------------------------

export async function readMyPayEstimate(ctx: ReadContext): Promise<Record<string, unknown>> {
  requireWorker(ctx);
  const estimate = await loadMyPayEstimate(ctx.supabase, ctx.organisationId);
  // Slice 3.6: allowance names are the company's words here too.
  const shown =
    estimate.kind === "estimate"
      ? { ...estimate, earned: withoutAllowanceNames(estimate.earned) }
      : estimate;
  return {
    ...payEstimateForRead(shown),
    // The owner's wording, said with every figure (docs/LIRA.md "Worker pay estimate").
    label: "Estimate. Your payslip is final.",
  };
}

// ---------------------------------------------------------------------------
// me.inbox_count
// ---------------------------------------------------------------------------

export async function readMyInboxCount(ctx: ReadContext): Promise<Record<string, unknown>> {
  const workerId = requireWorker(ctx);
  const { count, error } = await ctx.supabase
    .from("inbox_items")
    .select("id", { count: "exact", head: true })
    .eq("organisation_id", ctx.organisationId)
    .eq("worker_id", workerId)
    .is("read_at", null);
  if (error) throw new Error(`Could not count your messages (${error.code})`);
  return { unread: count ?? 0 };
}
