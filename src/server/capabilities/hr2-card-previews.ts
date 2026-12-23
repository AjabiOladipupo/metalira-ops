import "server-only";

import type { z } from "zod";

import { addDays, formatDate } from "@/lib/dates";
import { formatLeaveDays, formatLeavePay, formatWorkDays } from "@/lib/leave/entitlements";
import { prorateSigned } from "@/lib/leave/requests";
import { exceptionLabels } from "@/lib/timesheets/approval";
import { formatMinutes, periodFor } from "@/lib/timesheets/minutes";
import { MutationError } from "@/server/identity/mutate";
import type {
  addHolidaySchema,
  applyPresetSchema,
  copyHolidaysSchema,
  createLeaveTypeSchema,
  entitlementVersionSchema,
  removeHolidaySchema,
  saveLeaveTypeSchema,
  workWeekSchema,
} from "@/server/people/leave-setup-schemas";
import type {
  requestStaffIdCorrectionSchema,
  withdrawStaffIdCorrectionSchema,
} from "@/server/people/staff-id-corrections";
import type { addCorrectionSchema } from "@/server/workforce/timesheets";
import type { ReviewDay } from "@/server/workforce/timesheet-review-data";

import { loadDecisionDay, loadPostedDays } from "./hr-card-data";
import {
  loadCalendarState,
  loadCorrectionDryRun,
  loadDateEffects,
  loadEntitlementDryRun,
  loadHoliday,
  loadHolidayCopy,
  loadHolidayOn,
  loadLeaveSetupState,
  loadLeaveTypeEffects,
  loadPayState,
  loadPresetDryRun,
  loadRunsWaiting,
  loadStaffIdCorrection,
  loadStaffIdState,
  loadWorkWeekEffects,
  type CalendarState,
  type DateEffects,
  type PayState,
  type RunsWaiting,
  type WorkWeekEffects,
} from "./hr2-card-data";
import {
  describeEntitlementChange,
  describeHolidayCopy,
  describePresetResult,
} from "./leave-previews";
import type { CapabilityPreview, PreviewFn } from "./types";

/**
 * Previews for the RP.HR-2 cards (docs/LIRA.md "What RP.HR-2 built"): staff ID corrections, the
 * company calendar, leave setup and timesheet corrections. Each reads as the person
 * (./hr2-card-data.ts) and says what the change does, money effects included: a holiday or the
 * working week changes paid working days and proration, a leave type or entitlement changes
 * balances and leave pay, a correction changes paid and billed minutes. A calendar change is
 * refused while a pay run for the affected period is in review or approved, and on a date in a
 * paid pay period. The `describe…` functions are pure, for the unit tests. No names of anyone's
 * contact details or personal numbers.
 */

type Row = CapabilityPreview["changes"][number];

const plural = (n: number, one: string, many: string) =>
  `${n.toLocaleString("en-NG")} ${n === 1 ? one : many}`;

function refuse(message: string): never {
  throw new MutationError("invalid", message);
}

const range = (p: { start: string; end: string }) =>
  `${formatDate(p.start)} to ${formatDate(p.end)}`;

const ON_SCREEN = "Make this change on Settings > Leave.";

// ---------------------------------------------------------------------------------------------
// Staff ID corrections (the request goes to a second person; Lira never decides it)
// ---------------------------------------------------------------------------------------------

export const SECOND_PERSON =
  "An owner, super admin, admin or HR other than you, on the employee's page. Lira never approves it.";

export const previewStaffIdRequest: PreviewFn<typeof requestStaffIdCorrectionSchema> = async (
  ctx,
) => {
  const state = await loadStaffIdState(ctx, ctx.data.workerId);
  if (!state || state.status !== "active")
    refuse("That employee wasn't found among active employees.");
  if (state.pending) {
    refuse(
      `A staff ID correction for ${state.name} (${state.pending.oldStaffId} to ${state.pending.newStaffId}) is already waiting. It is approved, rejected or withdrawn first.`,
    );
  }
  if (state.staffId.toLowerCase() === ctx.data.newStaffId.toLowerCase()) {
    refuse(`${state.name}'s staff ID is already ${state.staffId}.`);
  }
  return {
    summary: `Asks to change ${state.name}'s staff ID from ${state.staffId} to ${ctx.data.newStaffId}. Nothing changes until someone other than you approves it.`,
    changes: [
      { label: "Employee", after: state.name },
      {
        label: "Staff ID",
        before: state.staffId,
        after: `${ctx.data.newStaffId}, once a second person approves`,
      },
      { label: "Reason", after: ctx.data.reason },
      { label: "Who approves", after: SECOND_PERSON },
      { label: "Approvers told", after: "By email, as from the screen" },
      {
        label: "Until it is decided",
        after: `${state.staffId} stays in use; ${ctx.data.newStaffId} is held for this correction`,
      },
    ],
  };
};

export const previewStaffIdWithdraw: PreviewFn<typeof withdrawStaffIdCorrectionSchema> = async (
  ctx,
) => {
  const row = await loadStaffIdCorrection(ctx, ctx.data.correctionId);
  if (!row || row.status !== "pending")
    refuse("That correction wasn't found, or it is already decided.");
  if (row.requestedBy !== ctx.userId) {
    refuse("Only the person who raised a staff ID correction can withdraw it.");
  }
  return {
    summary: `Withdraws the staff ID correction for ${row.name}. ${row.oldStaffId} stays their staff ID.`,
    changes: [
      { label: "Employee", after: row.name },
      {
        label: "Staff ID correction",
        before: `${row.oldStaffId} to ${row.newStaffId}, waiting`,
        after: "Withdrawn",
      },
      { label: "Staff ID", after: `Stays ${row.oldStaffId}` },
    ],
  };
};

// ---------------------------------------------------------------------------------------------
// The calendar: what a change does to pay
// ---------------------------------------------------------------------------------------------

/**
 * Why a calendar change on these dates is refused, or null: a date in a paid pay period, or a
 * run for one of their periods in review or approved (it was worked out on the calendar as it is).
 */
export function payProblem(pay: PayState): string | null {
  if (pay.posted.length > 0) {
    return `${formatDate(pay.posted[0]!)} is in a paid pay period. ${ON_SCREEN}`;
  }
  const locked = pay.locked[0];
  if (locked) {
    return `The pay run for ${range(locked)} is ${locked.status === "review" ? "in review" : "approved"}. Change the calendar after it is released or returned to draft.`;
  }
  return null;
}

/** The "Pay period" rows: each period touched, open, with its draft runs. */
export function periodRows(pay: PayState): Row[] {
  return pay.periods.map((p) => ({
    label: `Pay period ${range(p)}`,
    after:
      pay.drafts > 0
        ? `Not paid yet. A draft run uses the new calendar when it is worked out again (${plural(pay.drafts, "draft run", "draft runs")}).`
        : "Not paid yet. Pay is worked out on the new calendar.",
  }));
}

/** In place of a count of leave requests, for a role that hides Leave. */
export const LEAVE_HIDDEN = "Your role doesn't show Leave, so its requests aren't counted here";

/** What a holiday added on (or removed from) these dates does to days worked and leave. */
export function holidayEffectRows(effects: DateEffects | null, change: "added" | "removed"): Row[] {
  if (!effects) {
    return [{ label: "Days worked and leave", after: "Lira couldn't count them just now" }];
  }
  const added = change === "added";
  return [
    {
      label: "Days worked on it",
      after:
        effects.workedDays === 0
          ? added
            ? "None yet. Anyone who works it gets the public-holiday extra on top of normal pay."
            : "None. Nobody loses a public-holiday extra."
          : `${plural(effects.workedDays, "day", "days")} not yet paid (${effects.approvedDays} approved): ${added ? "each gets the public-holiday extra on top of normal pay" : "each loses the public-holiday extra"} when pay is worked out`,
    },
    {
      label: "Working-day leave",
      after:
        effects.leaveRequests === null
          ? LEAVE_HIDDEN
          : effects.leaveRequests === 0
            ? "No leave request includes it"
            : `${plural(effects.leaveRequests, "request includes", "requests include")} it: ${added ? "no longer a leave day" : "a leave day again"}. Waiting ones are counted when decided; approved unpaid leave is deducted ${added ? "a day less" : "a day more"} at the next pay calculation.`,
    },
    {
      label: "Monthly pay",
      after: added
        ? "A holiday on the rota not worked keeps full pay"
        : "A day on the rota not worked is an absence again",
    },
  ];
}

/** The pay state for some dates, refused when Lira can't tell or the change is locked. */
async function payFor(
  ctx: Parameters<typeof loadPayState>[0],
  dates: readonly string[],
  calendar: CalendarState,
): Promise<PayState> {
  const pay = await loadPayState(ctx, dates, calendar.payCycleStartDay);
  if (typeof pay === "string") refuse(pay);
  const problem = payProblem(pay);
  if (problem) refuse(problem);
  return pay;
}

export const previewAddHolidayCard: PreviewFn<typeof addHolidaySchema> = async (ctx) => {
  const { date, name } = ctx.data;
  const calendar = await loadCalendarState(ctx);
  const existing = await loadHolidayOn(ctx, date);
  if (existing) refuse(`${formatDate(date)} is already a holiday: ${existing.name}.`);
  const pay = await payFor(ctx, [date], calendar);
  const effects = await loadDateEffects(ctx, [date]);
  return {
    summary:
      `Adds ${name} on ${formatDate(date)} as a public holiday. ${effects ? `${plural(effects.workedDays, "day", "days")} worked on it${effects.leaveRequests === null ? "" : ` and ${plural(effects.leaveRequests, "leave request", "leave requests")}`} are affected.` : ""}`.trim(),
    changes: [
      { label: "Public holiday", after: `${formatDate(date)}: ${name}` },
      ...periodRows(pay),
      ...holidayEffectRows(effects, "added"),
    ],
  };
};

export const previewRemoveHolidayCard: PreviewFn<typeof removeHolidaySchema> = async (ctx) => {
  const holiday = await loadHoliday(ctx, ctx.data.holidayId);
  if (!holiday || holiday.removed) refuse("That holiday wasn't found, or it was already removed.");
  const calendar = await loadCalendarState(ctx);
  const pay = await payFor(ctx, [holiday.date], calendar);
  const effects = await loadDateEffects(ctx, [holiday.date]);
  return {
    summary: `Removes ${holiday.name} on ${formatDate(holiday.date)} from the holidays. It is kept on the list as removed, with who and when.`,
    changes: [
      {
        label: "Public holiday",
        before: `${formatDate(holiday.date)}: ${holiday.name}`,
        after: "Removed: an ordinary day",
      },
      ...periodRows(pay),
      ...holidayEffectRows(effects, "removed"),
    ],
  };
};

export const previewCopyHolidaysCard: PreviewFn<typeof copyHolidaysSchema> = async (ctx) => {
  const copy = await loadHolidayCopy(ctx, ctx.data.fromYear, ctx.data.toYear);
  const base = describeHolidayCopy(copy);
  if (copy.copied.length === 0) return { summary: base.summary, changes: [] };
  const dates = copy.copied.map((c) => c.date);
  const calendar = await loadCalendarState(ctx);
  const pay = await payFor(ctx, dates, calendar);
  const effects = await loadDateEffects(ctx, dates);
  // Copying ahead touches future periods only: list each period once it is this year's or past.
  const soon = pay.periods.filter((p) => p.start <= addDays(calendar.today, 62));
  return {
    summary: base.summary,
    changes: [
      ...base.changes,
      ...periodRows({ ...pay, periods: soon }),
      ...(effects && (effects.workedDays > 0 || effects.leaveRequests !== 0)
        ? holidayEffectRows(effects, "added")
        : [{ label: "Days worked and leave", after: "None on those dates yet" }]),
    ],
  };
};

/** The weekdays a working-week change moves: working before and not after, or the reverse. */
export function movedWeekdays(before: readonly number[], after: readonly number[]): number[] {
  const a = new Set(before);
  const b = new Set(after);
  return [1, 2, 3, 4, 5, 6, 7].filter((d) => a.has(d) !== b.has(d));
}

export function describeWorkWeek(
  calendar: CalendarState,
  days: readonly number[],
  pay: PayState,
  effects: WorkWeekEffects | null,
): CapabilityPreview {
  const moved = movedWeekdays(calendar.workDays, days);
  if (moved.length === 0) {
    return {
      summary: `The working week is already ${formatWorkDays(days)}. Nothing changes.`,
      changes: [],
    };
  }
  const rows: Row[] = [
    {
      label: "Working week",
      before: formatWorkDays(calendar.workDays),
      after: formatWorkDays(days),
    },
    {
      label: "Who follows it",
      after: effects
        ? `${plural(effects.followers, "active employee", "active employees")} with no usual days of their own, on days they have no shift`
        : "Employees with no usual days of their own, on days they have no shift",
    },
    {
      label: "Rota days",
      after: "Unchanged: a day with a shift is always a working day",
    },
    ...periodRows(pay).map((r) => ({
      ...r,
      after: `${r.after} A joiner's or leaver's monthly pay and unpaid leave are worked out on the new week.`,
    })),
  ];
  if (effects) {
    rows.push({
      label: "Days worked with no shift",
      after:
        effects.unrosteredDays === 0
          ? "None this period on the days that move"
          : `${plural(effects.unrosteredDays, "day", "days")} this period on a day that moves: monthly pay works ${effects.unrosteredDays === 1 ? "it" : "them"} out on the new week (a day that becomes off is paid as off-day work)`,
    });
    rows.push({
      label: "Working-day leave",
      after:
        effects.leaveRequests === null
          ? LEAVE_HIDDEN
          : effects.leaveRequests === 0
            ? "No request this period is counted on the company's week"
            : `${plural(effects.leaveRequests, "request", "requests")} this period: waiting ones are counted on the new week when decided; unpaid leave already approved is deducted on it when pay is next worked out`,
    });
  } else {
    rows.push({ label: "Days worked and leave", after: "Lira couldn't count them just now" });
  }
  return {
    summary: `Changes the company's working week from ${formatWorkDays(calendar.workDays)} to ${formatWorkDays(days)}, from the next time pay or leave is worked out.`,
    changes: rows,
  };
}

/**
 * Why a working-week change is refused, or null (money review M1): the week isn't versioned and
 * payroll reads it each time a run is worked out, so any regular run in review or approved, of
 * any period, would change under its approver.
 */
export function workWeekProblem(waiting: RunsWaiting): string | null {
  const locked = waiting.locked[0];
  if (!locked) return null;
  return `The pay run for ${range(locked)} is ${locked.status === "review" ? "in review" : "approved"}, and it would be worked out on the new week. Change the working week after it is released or returned to draft.`;
}

/** Draft runs of earlier periods than the current one: each is worked out again on the new week. */
export function earlierDraftRows(waiting: RunsWaiting, current: { start: string }): Row[] {
  return waiting.drafts
    .filter((d) => d.start < current.start)
    .map((d) => ({
      label: `Pay period ${range(d)}`,
      after: `${d.offCycle ? "Off-cycle draft run" : "Draft run"}, not paid yet: worked out on the new week when it is recalculated.`,
    }));
}

export const previewSetWorkWeekCard: PreviewFn<typeof workWeekSchema> = async (ctx) => {
  const calendar = await loadCalendarState(ctx);
  const days = ctx.data.days;
  const waiting = await loadRunsWaiting(ctx);
  if (typeof waiting === "string") refuse(waiting);
  const problem = workWeekProblem(waiting);
  if (problem) refuse(problem);
  const pay = await payFor(ctx, [calendar.today], calendar);
  const current = periodFor(calendar.today, calendar.payCycleStartDay);
  const effects = await loadWorkWeekEffects(ctx, current, movedWeekdays(calendar.workDays, days));
  const shown = describeWorkWeek(calendar, days, pay, effects);
  if (shown.changes.length === 0) return shown;
  return { ...shown, changes: [...earlierDraftRows(waiting, current), ...shown.changes] };
};

// ---------------------------------------------------------------------------------------------
// Leave types, entitlements and presets
// ---------------------------------------------------------------------------------------------

const countingLabel = (c: string) => (c === "calendar_days" ? "Calendar days" : "Working days");
const yesNo = (v: boolean) => (v ? "Yes" : "No");
const months = (n: number) => (n === 0 ? "None" : plural(n, "month", "months"));

export const previewCreateLeaveTypeCard: PreviewFn<typeof createLeaveTypeSchema> = async (ctx) => {
  const d = ctx.data;
  const setup = await loadLeaveSetupState(ctx);
  if (setup.types.some((t) => t.name.toLowerCase() === d.name.toLowerCase())) {
    refuse(`A leave type called ${d.name} already exists.`);
  }
  const year = Number(setup.today.slice(0, 4));
  const effects = await loadLeaveTypeEffects(ctx, null, setup.today);
  return {
    summary: `Adds ${d.name}: ${formatLeaveDays(d.daysPerYear, d.counting)} a year, ${formatLeavePay(d.paid, d.payPercent, null).toLowerCase()}, from 1 January ${year}.`,
    changes: [
      { label: "Leave type", after: `${d.name}, new` },
      { label: "Counts", after: countingLabel(d.counting) },
      { label: "Days a year", after: formatLeaveDays(d.daysPerYear, d.counting) },
      {
        label: "Carry-over",
        after:
          d.carryOverCapDays === null
            ? "None"
            : `Up to ${plural(d.carryOverCapDays, "day", "days")}`,
      },
      { label: "Pay", after: formatLeavePay(d.paid, d.payPercent, null) },
      { label: "Needs a certificate", after: yesNo(d.needsCertificate) },
      { label: "Minimum service", after: months(d.minServiceMonths) },
      {
        label: "Balances",
        after: effects
          ? `Each of ${plural(effects.activeWorkers, "active employee", "active employees")} gets ${plural(d.daysPerYear, "day", "days")} for ${year} (a joiner this year, part of it)`
          : `Each active employee gets ${plural(d.daysPerYear, "day", "days")} for ${year} (a joiner this year, part of it)`,
      },
      {
        label: "Leave pay",
        after: d.paid
          ? d.payPercent === 100
            ? "Paid in full: monthly pay doesn't change for these days"
            : `Paid at ${d.payPercent}%: monthly pay is reduced for the rest of each approved day`
          : "Unpaid: approved days are deducted from monthly pay",
      },
    ],
  };
};

export const previewSaveLeaveTypeCard: PreviewFn<typeof saveLeaveTypeSchema> = async (ctx) => {
  const d = ctx.data;
  const setup = await loadLeaveSetupState(ctx);
  const type = setup.types.find((t) => t.id === d.leaveTypeId);
  if (!type) refuse("That leave type wasn't found.");
  if (setup.types.some((t) => t.id !== type.id && t.name.toLowerCase() === d.name.toLowerCase())) {
    refuse(`A leave type called ${d.name} already exists.`);
  }
  const tomorrow = addDays(setup.today, 1);
  const effects = await loadLeaveTypeEffects(ctx, type.id, setup.today);
  const rows: Row[] = [];
  const add = (label: string, before: string, after: string) => {
    if (before !== after) rows.push({ label, before, after });
  };
  add("Name", type.name, d.name);
  add("Counts", countingLabel(type.counting), countingLabel(d.counting));
  add("Paid", yesNo(type.paid), yesNo(d.paid));
  add("Needs a certificate", yesNo(type.needsCertificate), yesNo(d.needsCertificate));
  add("Minimum service", months(type.minServiceMonths), months(d.minServiceMonths));
  add(
    "Status",
    type.status === "active" ? "Active" : "Retired",
    d.status === "active" ? "Active" : "Retired",
  );
  if (rows.length === 0)
    return { summary: `${type.name} already has those details. Nothing changes.`, changes: [] };
  const counted = effects && effects.waiting !== null && effects.approvedFrom !== null;
  const waiting = counted
    ? plural(effects.waiting!, "waiting request", "waiting requests")
    : "Waiting requests";
  if (type.paid !== d.paid) {
    rows.push({
      label: "Leave pay",
      after: `${d.paid ? "Paid" : "Unpaid"} from ${formatDate(tomorrow)} as a new dated version; earlier days unchanged. Leave approved from then is ${d.paid ? "paid" : "deducted from monthly pay"}; approved leave keeps its pay.`,
    });
  }
  if (type.counting !== d.counting) {
    rows.push({
      label: "Leave days",
      after: `${waiting} are counted in ${countingLabel(d.counting).toLowerCase()} when decided; approved unpaid leave${counted ? ` (${plural(effects.approvedFrom!, "request", "requests")})` : ""} is deducted on it at the next pay calculation. Days taken stay.`,
    });
  }
  if (effects?.waiting === null) rows.push({ label: "Leave requests", after: LEAVE_HIDDEN });
  if (type.status !== d.status) {
    rows.push({
      label: "Balances",
      after:
        d.status === "retired"
          ? "No new balances from next year. Days granted and requests made stay as they are."
          : "Balances are granted again from the next leave year.",
    });
  }
  if (
    type.minServiceMonths !== d.minServiceMonths ||
    type.needsCertificate !== d.needsCertificate
  ) {
    rows.push({
      label: "Who can ask",
      after: `Applies to new requests; ${waiting.toLowerCase()} are decided as they are`,
    });
  }
  return {
    summary: `Changes the leave type ${type.name}: ${plural(rows.length, "row", "rows")} to check. The days a year stay as they are.`,
    changes: rows,
  };
};

export const previewEntitlementCard: PreviewFn<typeof entitlementVersionSchema> = async (ctx) => {
  const result = await loadEntitlementDryRun(ctx, ctx.data);
  const base = describeEntitlementChange(result);
  if (result.unchanged) return base;
  const setup = await loadLeaveSetupState(ctx);
  const effects = await loadLeaveTypeEffects(ctx, ctx.data.leaveTypeId, ctx.data.effectiveFrom);
  const from = result.effectiveFrom;
  const year = Number(from.slice(0, 4));
  const thisYear = Number(setup.today.slice(0, 4));
  const before = result.before;
  const after = result.after;
  const delta = after.daysPerYear - (before?.daysPerYear ?? 0);
  const who = effects
    ? plural(effects.activeWorkers, "active employee", "active employees")
    : "active employees";
  const rows: Row[] = [...base.changes];
  if (delta !== 0) {
    if (year > thisYear || from.endsWith("-01-01")) {
      rows.push({
        label: "Balances",
        after: `From ${year}, each of ${who} is granted ${plural(after.daysPerYear, "day", "days")}. Balances for ${thisYear} stay as they are.`,
      });
    } else {
      const share = prorateSigned(delta, from, year);
      rows.push({
        label: "Balances",
        after: `${year} balances of ${who} change by ${share > 0 ? "+" : ""}${share} ${Math.abs(share) === 1 ? "day" : "days"} each (the change prorated from ${formatDate(from)}; a later joiner, less)`,
      });
    }
  }
  if ((before?.carryOverCapDays ?? null) !== after.carryOverCapDays) {
    rows.push({
      label: "Carry-over",
      before:
        before?.carryOverCapDays == null ? "None" : plural(before.carryOverCapDays, "day", "days"),
      after:
        after.carryOverCapDays == null
          ? "None"
          : `Up to ${plural(after.carryOverCapDays, "day", "days")}`,
    });
  }
  if (
    (before?.payPercent ?? null) !== after.payPercent ||
    (before?.payMinServiceMonths ?? null) !== after.payMinServiceMonths
  ) {
    rows.push({
      label: "Leave pay",
      before: before
        ? formatLeavePay(before.payPercent > 0, before.payPercent, before.payMinServiceMonths)
        : undefined,
      after: `${formatLeavePay(after.payPercent > 0, after.payPercent, after.payMinServiceMonths)} for leave starting on or after ${formatDate(from)}, approved from now. ${effects?.approvedFrom != null ? `${plural(effects.approvedFrom, "approved request keeps", "approved requests keep")}` : "Approved requests keep"} the pay recorded when ${effects?.approvedFrom === 1 ? "it was" : "they were"} approved.`,
    });
  }
  if (effects?.approvedFrom === null) rows.push({ label: "Leave requests", after: LEAVE_HIDDEN });
  return { summary: base.summary, changes: rows };
};

export const previewPresetCard: PreviewFn<typeof applyPresetSchema> = async (ctx) => {
  const result = await loadPresetDryRun(ctx, ctx.data.preset, ctx.data.effectiveFrom);
  const base = describePresetResult(result);
  const changed = result.types.filter((t) => t.action !== "unchanged");
  if (changed.length === 0) return { summary: base.summary, changes: [] };
  const setup = await loadLeaveSetupState(ctx);
  const effects = await loadLeaveTypeEffects(ctx, null, setup.today);
  const year = Number(setup.today.slice(0, 4));
  const created = result.types.filter((t) => t.action === "create").length;
  const versioned = result.types.filter((t) => t.action === "version").length;
  const who = effects
    ? plural(effects.activeWorkers, "active employee", "active employees")
    : "active employees";
  return {
    summary: base.summary,
    changes: [
      ...base.changes,
      ...(created > 0
        ? [
            {
              label: "Balances: new types",
              after: `Each of ${who} is granted the new types' days for ${year} (a joiner this year, part of them)`,
            },
          ]
        : []),
      ...(versioned > 0
        ? [
            {
              label: "Balances: changed types",
              after: `The new days apply from ${formatDate(result.effectiveFrom)}; earlier days stay as they were`,
            },
          ]
        : []),
      {
        label: "Leave pay",
        after:
          "The preset's pay applies to leave approved from then; approved requests keep the pay recorded when they were approved",
      },
      { label: "Source", after: "docs/RULES_NIGERIA.md presets, to confirm with an adviser" },
    ],
  };
};

// ---------------------------------------------------------------------------------------------
// Timesheet corrections (any times; never one's own day, never a paid pay period)
// ---------------------------------------------------------------------------------------------

export const CORRECTION_KIND_LABELS: Record<string, string> = {
  set_clock_in: "Clock-in",
  set_clock_out: "Clock-out",
  set_minutes: "Minutes worked",
  void_punch: "Clock-in or clock-out set aside",
};

const minutes = (worked: number, ot: number) =>
  ot > 0
    ? `${formatMinutes(worked)} worked, ${formatMinutes(ot)} overtime`
    : `${formatMinutes(worked)} worked`;

/** "07:05" in the company's time zone. */
export function clockTime(at: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(at));
}

/** "4 Dec 2026, 07:05" in the company's time zone. */
export function clockDateTime(at: string, timeZone: string): string {
  const date = new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date(at));
  return `${formatDate(date)}, ${clockTime(at, timeZone)}`;
}

export function correctionWhat(
  day: ReviewDay,
  data: z.output<typeof addCorrectionSchema>,
  timeZone: string,
): Row {
  const shown = (at: string | null | undefined) => (at ? clockTime(at, timeZone) : "None");
  switch (data.kind) {
    case "set_clock_in":
      return {
        label: "Clock-in",
        before: shown(day.inPunch?.recordedAt),
        after: clockDateTime(data.correctedAt!, timeZone),
      };
    case "set_clock_out":
      return {
        label: "Clock-out",
        before: shown(day.outPunch?.recordedAt),
        after: clockDateTime(data.correctedAt!, timeZone),
      };
    case "set_minutes":
      return {
        label: "Minutes",
        before: minutes(day.workedMinutes, day.otMinutes),
        after: minutes(data.minutes ?? 0, data.otMinutes ?? 0),
      };
    default: {
      const side = data.punchId === day.inPunch?.id ? "Clock-in" : "Clock-out";
      const punch = data.punchId === day.inPunch?.id ? day.inPunch : day.outPunch;
      return {
        label: `${side} set aside`,
        before: shown(punch?.recordedAt),
        after: "Not counted; it stays on record",
      };
    }
  }
}

export function dayTitle(day: ReviewDay): string {
  const who = day.staffId ? `${day.workerName} (${day.staffId})` : day.workerName;
  return [who, formatDate(day.workDate), day.siteName].filter(Boolean).join(", ");
}

export const previewCorrectionCard: PreviewFn<typeof addCorrectionSchema> = async (ctx) => {
  const day = await loadDecisionDay(ctx, ctx.data.lineId);
  if (!day) refuse("That timesheet day wasn't found.");
  const posted = await loadPostedDays(ctx, day.workDate, day.workDate);
  if (posted === null) {
    refuse(
      "Lira couldn't check whether that day is in a paid pay period. Correct it on the Timesheets screen.",
    );
  }
  if (posted.has(day.workDate))
    refuse("That day is in a paid pay period. Correct it on the Timesheets screen.");
  const calendar = await loadCalendarState(ctx);
  const dry = await loadCorrectionDryRun(ctx, ctx.data);
  const now = minutes(dry.current.workedMinutes, dry.current.otMinutes);
  const next = minutes(dry.next.workedMinutes, dry.next.otMinutes);
  return {
    summary: `Corrects one timesheet day: ${now} to ${next}. The day stays ${day.status} until it is approved.`,
    changes: [
      { label: dayTitle(day), before: now, after: next },
      correctionWhat(day, ctx.data, calendar.timeZone),
      {
        label: "Flags",
        before: exceptionLabels(dry.current.exceptions).join(", ") || "None",
        after: exceptionLabels(dry.next.exceptions).join(", ") || "None",
      },
      { label: "Reason on the correction", after: ctx.data.reason },
      {
        label: "Pay and billing",
        after: day.office
          ? `Paid on ${next} once approved; an office day is never billed`
          : `Paid on ${next} once approved, and billed to the client where the contract bills by time worked`,
      },
      { label: "Worker told", after: "The usual hours-corrected message, as from the screen" },
      { label: "Approval", after: "Not approved by this card: approve the day separately" },
    ],
  };
};
