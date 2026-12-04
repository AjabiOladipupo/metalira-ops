import "server-only";

import { createHash } from "node:crypto";

import { z } from "zod";

import type { Access } from "@/lib/access";
import { addDays, formatDate } from "@/lib/dates";
import { isAllowedChangeDate, versionOn } from "@/lib/leave/entitlements";
import { correctionReasonOk } from "@/lib/timesheets/minutes";
import {
  loadOwnWorkerIds,
  loadPostedDays,
  loadWorkerDays,
} from "@/server/capabilities/hr-card-data";
import {
  loadCalendarState,
  loadHoliday,
  loadLeaveSetupState,
  loadPayState,
  loadRunsWaiting,
  loadStaffIdCorrection,
  loadStaffIdState,
  loadYearHolidays,
  type CalendarState,
  type LeaveSetupState,
} from "@/server/capabilities/hr2-card-data";
import { MutationError, type MutationContext, type MutationSpec } from "@/server/identity/mutate";
import {
  addHolidaySpec,
  applyPresetSpec,
  addEntitlementVersionSpec,
  copyHolidaysSpec,
  createLeaveTypeSpec,
  fromLeaveDbError,
  removeHolidaySpec,
  saveLeaveTypeSpec,
  setWorkWeekSpec,
} from "@/server/people/leave-setup";
import {
  toEntitlementChangeResult,
  toPresetResult,
  type EntitlementChangeResult,
  type LeaveTypeRow,
  type PresetResult,
} from "@/server/people/leave-setup-data";
import type { Json } from "@/types/db";
import {
  requestStaffIdCorrectionSpec,
  withdrawStaffIdCorrectionSpec,
  type StaffIdCorrectionResult,
} from "@/server/people/staff-id-corrections";
import { notifyApproversOfStaffIdCorrection } from "@/server/people/staff-id-notices";
import { addCorrectionSpec, type CorrectionResult } from "@/server/workforce/timesheets";

import type { CardConfig, PinnedContext } from "./cards";
import { dayPin } from "./hr-cards";
import { findWorker, isNone, key, loadIndex, text } from "./onboarding-cards";

/**
 * Role parity RP.HR-2 (owner's role-parity decisions, 3 Dec 2026; docs/LIRA.md "What RP.HR-2
 * built"): the HR screen actions the HR slice left on the screen, as cards the person confirms.
 * Owners, super admins and admins get them too, within the screen's own roles. Each runs the
 * screen's own `mutate()` spec as the person (cards.ts), so the roles, the area (People,
 * Settings or Timesheets), Zod, the database's own checks and the `lira` audit channel apply.
 *
 * - **Staff ID corrections**: raise one (a second person approves it on the employee's page,
 *   never Lira) and withdraw one's own. The decision stays on the screen.
 * - **The calendar**: add, remove and copy public holidays, set the working week. Each shows what
 *   it does to pay (the pay periods, days worked on the dates, working-day leave) and is refused
 *   on a date in a paid pay period or while a run for the period is in review or approved, and
 *   for a person who can't see pay runs.
 * - **Leave setup**: add a leave type, change one, add a dated entitlement version, apply a
 *   preset. Balances and leave pay are on the card. Versions are dated and never edit the past.
 * - **Timesheet corrections**: one day, any times, never one's own, never in a paid pay period.
 *
 * The model names people, dates, holidays and leave types as the person did; the prepare step
 * finds the ids as the person. Ids never come from the model. Whole-form saves (the working week,
 * a leave type's details) are conditional writes at Confirm (migration 20261205193000).
 */

type Raw = Record<string, unknown>;
type Ctx = Parameters<NonNullable<CardConfig["prepare"]>>[0];
type ReadCtx = Pick<MutationContext, "supabase" | "organisationId"> & { access?: Access };

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const sha = (value: unknown) =>
  createHash("sha256")
    .update(JSON.stringify(value ?? null), "utf8")
    .digest("hex");

const PEOPLE_PAGES = [{ path: "/app/people", type: "layout" }] as const;
const HOLIDAY_PAGES = [{ path: "/app/settings/holidays" }] as const;
const LEAVE_SETUP_PAGES = [{ path: "/app/settings/leave" }] as const;
const HOLIDAYS_LINK = { href: "/app/settings/holidays", label: "Open holidays" };
const LEAVE_LINK = { href: "/app/settings/leave", label: "Open leave settings" };

const yes = (v: string) => ["on", "yes", "true", "y", "paid"].includes(key(v));
const no = (v: string) => ["", "no", "false", "n", "off", "unpaid"].includes(key(v));

/** "yes" or "no" as the person said it; null when it is neither. */
function yesNo(raw: Raw, field: string): boolean | null | undefined {
  const value = text(raw, field);
  if (!value) return undefined;
  if (yes(value)) return true;
  if (no(value)) return false;
  return null;
}

/** A whole number of days, months or a percentage: "15", "15 days", "50%". */
export function wholeOf(value: string): number | null {
  const m = /^(\d{1,3})\s*(%|days?|months?|percent)?$/.exec(key(value));
  return m ? Number(m[1]) : null;
}

// ---------------------------------------------------------------------------------------------
// Staff ID corrections
// ---------------------------------------------------------------------------------------------

const STAFF_ID_CHANGED =
  "That employee's staff ID changed since the card was made. Ask Lira again.";

async function staffIdPin(ctx: ReadCtx, data: { workerId: string }): Promise<string> {
  const state = await loadStaffIdState(ctx, data.workerId);
  return sha(state && { staffId: state.staffId, status: state.status, pending: state.pending });
}

async function prepareStaffIdRequest(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const who = text(raw, "worker");
  const newStaffId = text(raw, "newStaffId", 40);
  const reason = text(raw, "reason", 500);
  if (!who) return "Say whose staff ID it is.";
  if (!newStaffId) return "Say the staff ID it should be.";
  if (!reason) return "Say why the staff ID is wrong, for example a typo at import.";
  const worker = findWorker(await loadIndex(ctx), who);
  if (typeof worker === "string") return worker;
  // The database refuses one's own record too; say so before a card is made.
  if ((await loadOwnWorkerIds(ctx)).has(worker.id)) {
    return "You can't correct your own staff ID. Someone else raises it.";
  }
  return { workerId: worker.id, newStaffId, reason };
}

async function prepareStaffIdWithdraw(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const who = text(raw, "worker");
  if (!who) return "Say whose staff ID correction to withdraw.";
  const worker = findWorker(await loadIndex(ctx), who);
  if (typeof worker === "string") return worker;
  const state = await loadStaffIdState(ctx, worker.id);
  if (!state?.pending) return `No staff ID correction is waiting for ${worker.name}.`;
  if (state.pending.requestedBy !== ctx.userId) {
    return "Only the person who raised a staff ID correction can withdraw it. Someone else decides it on the employee's page.";
  }
  return { correctionId: state.pending.id };
}

async function withdrawPin(ctx: ReadCtx, data: { correctionId: string }): Promise<string> {
  const row = await loadStaffIdCorrection(ctx, data.correctionId);
  return sha(
    row && { status: row.status, old: row.oldStaffId, new: row.newStaffId, by: row.requestedBy },
  );
}

// ---------------------------------------------------------------------------------------------
// The calendar
// ---------------------------------------------------------------------------------------------

const CALENDAR_CHANGED =
  "The holidays or the pay runs changed since the card was made. Ask Lira again.";

/** What a calendar change on these dates depends on: paid periods and runs in review. */
async function payPinPart(ctx: ReadCtx, dates: readonly string[], calendar: CalendarState) {
  const pay = await loadPayState(ctx, dates, calendar.payCycleStartDay);
  return typeof pay === "string"
    ? { cant: true }
    : { periods: pay.periods, posted: pay.posted, locked: pay.locked };
}

function holidayDate(raw: Raw): string | null {
  const date = text(raw, "date");
  return ISO_DATE.test(date) ? date : null;
}

async function addHolidayPin(ctx: ReadCtx, data: { date: string }): Promise<string> {
  const calendar = await loadCalendarState(ctx);
  const year = await loadYearHolidays(ctx, Number(data.date.slice(0, 4)));
  return sha({
    on: year.filter((h) => h.date === data.date),
    pay: await payPinPart(ctx, [data.date], calendar),
  });
}

async function prepareRemoveHoliday(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const date = text(raw, "date");
  const name = text(raw, "name", 80);
  const yearText = text(raw, "year");
  if (date && !ISO_DATE.test(date)) return "Say the holiday's date as YYYY-MM-DD.";
  if (!date && !name) return "Say the holiday's date, or its name and year.";
  const calendar = await loadCalendarState(ctx);
  const year = date
    ? Number(date.slice(0, 4))
    : yearText
      ? Number(yearText)
      : Number(calendar.today.slice(0, 4));
  if (!Number.isInteger(year) || year < 2000 || year > 2100) return "Say the year as four digits.";
  const live = await loadYearHolidays(ctx, year);
  const found = date
    ? live.filter((h) => h.date === date)
    : live.filter((h) => key(h.name) === key(name));
  if (found.length === 0) {
    return date
      ? `${formatDate(date)} isn't a holiday.`
      : `No holiday called ${name} is on the ${year} list.`;
  }
  if (found.length > 1)
    return `${found.length} holidays in ${year} are called ${name}. Say the date.`;
  return { holidayId: found[0]!.id };
}

async function removeHolidayPin(ctx: ReadCtx, data: { holidayId: string }): Promise<string> {
  const holiday = await loadHoliday(ctx, data.holidayId);
  if (!holiday) return sha(null);
  const calendar = await loadCalendarState(ctx);
  return sha({ holiday, pay: await payPinPart(ctx, [holiday.date], calendar) });
}

async function copyPin(ctx: ReadCtx, data: { fromYear: number; toYear: number }): Promise<string> {
  const [from, to, calendar] = await Promise.all([
    loadYearHolidays(ctx, data.fromYear),
    loadYearHolidays(ctx, data.toYear),
    loadCalendarState(ctx),
  ]);
  // The dates that would be copied: the source year's days, in the target year.
  const dates = from
    .map((h) => `${data.toYear}${h.date.slice(4)}`)
    .filter(
      (d) =>
        !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) &&
        d.slice(5) === new Date(`${d}T00:00:00Z`).toISOString().slice(5, 10),
    );
  return sha({ from, to, pay: await payPinPart(ctx, dates, calendar) });
}

const DAY_NAMES: Record<string, number> = {
  mon: 1,
  monday: 1,
  tue: 2,
  tues: 2,
  tuesday: 2,
  wed: 3,
  wednesday: 3,
  thu: 4,
  thur: 4,
  thurs: 4,
  thursday: 4,
  fri: 5,
  friday: 5,
  sat: 6,
  saturday: 6,
  sun: 7,
  sunday: 7,
};

/**
 * The working days as the person said them: "Mon-Fri", "Monday to Saturday", "weekdays",
 * "every day", "Mon, Wed, Fri". Null when a part isn't a day.
 */
export function workDaysOf(value: string): number[] | null {
  const k = key(value).replace(/\s*(–|—)\s*/g, "-");
  if (["weekdays", "week days", "mon-fri"].includes(k)) return [1, 2, 3, 4, 5];
  if (["every day", "everyday", "all week", "7 days", "seven days"].includes(k)) {
    return [1, 2, 3, 4, 5, 6, 7];
  }
  const days = new Set<number>();
  for (const part of k.split(/\s*(?:,|;|\band\b|&)\s*/).filter(Boolean)) {
    const span = /^([a-z]+)\s*(?:-|to|through|thru)\s*([a-z]+)$/.exec(part);
    if (span) {
      const a = DAY_NAMES[span[1]!];
      const b = DAY_NAMES[span[2]!];
      if (!a || !b) return null;
      for (let d = a; ; d = (d % 7) + 1) {
        days.add(d);
        if (d === b) break;
      }
      continue;
    }
    const one = DAY_NAMES[part];
    if (!one) return null;
    days.add(one);
  }
  return days.size > 0 ? [...days].sort((a, b) => a - b) : null;
}

/** The working week and what the change depends on: the week itself and the current period. */
async function workWeekPinOf(ctx: ReadCtx, calendar: CalendarState): Promise<string> {
  // Every regular run not yet released, of any period (money review M1), and today's period.
  const waiting = await loadRunsWaiting(ctx);
  return sha({
    week: calendar.workDays,
    pay: await payPinPart(ctx, [calendar.today], calendar),
    runs: typeof waiting === "string" ? { cant: true } : waiting,
  });
}

async function workWeekPin(ctx: ReadCtx): Promise<string> {
  return workWeekPinOf(ctx, await loadCalendarState(ctx));
}

const WEEK_CHANGED =
  "The working week or the pay runs changed since the card was made. Ask Lira again.";

/**
 * The working week's card spec: the screen's spec, saved only while the week is still the one
 * the card showed (lira_set_work_week, under the company row's lock). The screen's own spec is
 * unchanged.
 */
export const workWeekCardSpec = {
  ...setWorkWeekSpec,
  run: async (ctx: MutationContext & PinnedContext & { data: { days: number[] } }) => {
    const calendar = await loadCalendarState(ctx);
    if (typeof ctx.pinned !== "string" || (await workWeekPinOf(ctx, calendar)) !== ctx.pinned) {
      throw new MutationError("invalid", WEEK_CHANGED);
    }
    const { data: days, error } = await ctx.supabase.rpc("lira_set_work_week", {
      p_organisation_id: ctx.organisationId,
      p_expected: calendar.workDays,
      p_days: ctx.data.days,
    });
    if (error) {
      if (error.code === "MLLV8") throw new MutationError("invalid", WEEK_CHANGED);
      if (error.code === "MLLV6") throw new MutationError("invalid", error.message);
      fromLeaveDbError(error);
    }
    return { days: days ?? ctx.data.days };
  },
} satisfies MutationSpec<(typeof setWorkWeekSpec)["schema"], { days: number[] }>;

// ---------------------------------------------------------------------------------------------
// Leave types, entitlements and presets
// ---------------------------------------------------------------------------------------------

const TYPE_CHANGED = "That leave type changed since the card was made. Ask Lira again.";

/** One leave type by its name (or code), as the Leave settings list it. */
export function findLeaveType(setup: LeaveSetupState, value: string): LeaveTypeRow | string {
  const k = key(value);
  const exact = setup.types.filter((t) => key(t.name) === k || key(t.code) === k);
  if (exact.length === 1) return exact[0]!;
  const partial = setup.types.filter((t) => key(t.name).includes(k));
  if (exact.length === 0 && k.length >= 3 && partial.length === 1) return partial[0]!;
  if (exact.length > 1 || partial.length > 1) {
    return `More than one leave type fits ${value}. Say its full name.`;
  }
  return `No leave type called ${value}. The types are: ${setup.types.map((t) => t.name).join(", ") || "none yet"}.`;
}

function countingOf(value: string): "working_days" | "calendar_days" | null {
  const k = key(value);
  if (k.startsWith("working") || k === "work days" || k === "workdays") return "working_days";
  if (k.startsWith("calendar")) return "calendar_days";
  return null;
}

async function prepareCreateType(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const name = text(raw, "name", 60);
  if (!name) return "Say the leave type's name.";
  const days = wholeOf(text(raw, "daysPerYear"));
  if (days === null) return "Say how many days a year, from 0 to 366.";
  const paid = yesNo(raw, "paid");
  if (paid === undefined || paid === null) return "Say whether the leave is paid or unpaid.";
  const countingText = text(raw, "counting");
  const counting = countingText ? countingOf(countingText) : "working_days";
  if (!counting) return "Say working days or calendar days.";
  const percentText = text(raw, "payPercent");
  const percent = percentText ? wholeOf(percentText) : paid ? 100 : 0;
  if (percent === null) return "Say the pay as a percentage from 0 to 100.";
  if (!paid && percent > 0) return "Unpaid leave pays 0%. Say paid, with its percentage.";
  const cert = yesNo(raw, "needsCertificate");
  if (cert === null) return "Say whether a certificate is needed: yes or no.";
  const serviceText = text(raw, "minServiceMonths");
  const service = serviceText ? wholeOf(serviceText) : 0;
  if (service === null) return "Say the minimum service in whole months, 0 to 120.";
  const capText = text(raw, "carryOverCapDays");
  const cap = !capText || isNone(capText) ? "" : wholeOf(capText);
  if (cap === null) return 'Say how many days carry over, or "none".';
  return {
    name,
    counting,
    paid: paid ? "on" : "",
    payPercent: String(percent),
    needsCertificate: cert ? "on" : "",
    minServiceMonths: String(service),
    daysPerYear: String(days),
    carryOverCapDays: cap === "" ? "" : String(cap),
  };
}

/** A type's latest entitlement version (by start), or null: what the conditional writes compare. */
export function latestVersion(t: LeaveTypeRow): LeaveTypeRow["versions"][number] | null {
  let latest: LeaveTypeRow["versions"][number] | null = null;
  for (const v of t.versions) if (!latest || v.effectiveFrom > latest.effectiveFrom) latest = v;
  return latest;
}

/**
 * A type's details as the form saves them, and its latest version's id (security review L3,
 * re-review L-2):
 * lira_save_leave_type compares exactly these.
 */
export function typeDetails(t: LeaveTypeRow) {
  return {
    name: t.name,
    counting: t.counting,
    paid: t.paid,
    needs_certificate: t.needsCertificate,
    min_service_months: t.minServiceMonths,
    status: t.status,
    latest_version_id: latestVersion(t)?.id ?? null,
  };
}

/**
 * Every leave type with its code, details, preset, source label and latest version, keyed by id:
 * what lira_apply_leave_preset compares (private.lira_leave_types_snapshot), the same fields as
 * presetPinOf.
 */
export function typesSnapshot(types: readonly LeaveTypeRow[]): Record<string, unknown> {
  return Object.fromEntries(
    types.map((t) => [
      t.id,
      {
        code: t.code,
        name: t.name,
        counting: t.counting,
        paid: t.paid,
        needs_certificate: t.needsCertificate,
        min_service_months: t.minServiceMonths,
        preset: t.preset,
        source_label: t.sourceLabel,
        status: t.status,
        latest: latestVersion(t)?.id ?? "none",
      },
    ]),
  );
}

async function prepareSaveType(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const which = text(raw, "leaveType");
  if (!which) return "Say which leave type to change.";
  const setup = await loadLeaveSetupState(ctx);
  const type = findLeaveType(setup, which);
  if (typeof type === "string") return type;
  const out = {
    leaveTypeId: type.id,
    name: type.name,
    counting: type.counting as string,
    paid: type.paid ? "on" : "",
    needsCertificate: type.needsCertificate ? "on" : "",
    minServiceMonths: String(type.minServiceMonths),
    status: type.status as string,
  };
  let changes = 0;
  const name = text(raw, "name", 60);
  if (name) {
    out.name = name;
    changes += 1;
  }
  const counting = text(raw, "counting");
  if (counting) {
    const c = countingOf(counting);
    if (!c) return "Say working days or calendar days.";
    out.counting = c;
    changes += 1;
  }
  for (const field of ["paid", "needsCertificate"] as const) {
    const v = yesNo(raw, field);
    if (v === null)
      return `Say yes or no for ${field === "paid" ? "paid" : "needs a certificate"}.`;
    if (v === undefined) continue;
    out[field] = v ? "on" : "";
    changes += 1;
  }
  const service = text(raw, "minServiceMonths");
  if (service) {
    const n = wholeOf(service);
    if (n === null) return "Say the minimum service in whole months, 0 to 120.";
    out.minServiceMonths = String(n);
    changes += 1;
  }
  const status = text(raw, "status");
  if (status) {
    const s = key(status);
    if (!["active", "retired", "retire", "restore"].includes(s)) return "Say active or retired.";
    out.status = s === "retire" || s === "retired" ? "retired" : "active";
    changes += 1;
  }
  if (changes === 0) {
    return "Say what to change: the name, counting, paid, certificate, minimum service or status. Days a year change with a new entitlement version.";
  }
  return out;
}

const typePinOf = (t: LeaveTypeRow | undefined) =>
  sha(t ? { ...typeDetails(t), versions: t.versions } : null);

async function typePin(ctx: ReadCtx, data: { leaveTypeId: string }): Promise<string> {
  const setup = await loadLeaveSetupState(ctx);
  return typePinOf(setup.types.find((t) => t.id === data.leaveTypeId));
}

/**
 * A leave type's card spec: the screen's spec, saved only while the type's details are still the
 * ones the card showed (lira_save_leave_type, under the type's row lock). The screen's own spec
 * is unchanged.
 */
export const saveTypeCardSpec = {
  ...saveLeaveTypeSpec,
  run: async (
    ctx: MutationContext &
      PinnedContext & {
        data: {
          leaveTypeId: string;
          name: string;
          counting: string;
          paid: boolean;
          needsCertificate: boolean;
          minServiceMonths: number;
          status: string;
        };
      },
  ) => {
    const setup = await loadLeaveSetupState(ctx);
    const type = setup.types.find((t) => t.id === ctx.data.leaveTypeId);
    if (!type || typeof ctx.pinned !== "string" || typePinOf(type) !== ctx.pinned) {
      throw new MutationError("invalid", TYPE_CHANGED);
    }
    const d = ctx.data;
    const { data: id, error } = await ctx.supabase.rpc("lira_save_leave_type", {
      p_organisation_id: ctx.organisationId,
      p_leave_type_id: d.leaveTypeId,
      p_expected: typeDetails(type),
      p_name: d.name,
      p_counting: d.counting,
      p_paid: d.paid,
      p_needs_certificate: d.needsCertificate,
      p_min_service_months: d.minServiceMonths,
      p_status: d.status,
    });
    if (error) {
      if (error.code === "MLLV9") throw new MutationError("invalid", TYPE_CHANGED);
      fromLeaveDbError(error);
    }
    return { id: id! };
  },
} satisfies MutationSpec<(typeof saveLeaveTypeSpec)["schema"], { id: string }>;

/** "tomorrow", "next year", "1 January 2027" or a date: when a version starts. */
export function versionFrom(value: string, today: string): string | null {
  const k = key(value);
  if (k === "tomorrow") return addDays(today, 1);
  const year = Number(today.slice(0, 4));
  if (["next year", "1 january", "january", "new year", "next january"].includes(k)) {
    return `${year + 1}-01-01`;
  }
  const jan = /^(?:1(?:st)? jan(?:uary)?|jan(?:uary)? 1(?:st)?) (\d{4})$/.exec(k);
  if (jan) return `${jan[1]}-01-01`;
  return ISO_DATE.test(value.trim()) ? value.trim() : null;
}

async function prepareEntitlement(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const which = text(raw, "leaveType");
  if (!which) return "Say which leave type.";
  const setup = await loadLeaveSetupState(ctx);
  const type = findLeaveType(setup, which);
  if (typeof type === "string") return type;
  const fromText = text(raw, "from");
  if (!fromText) return 'Say when it starts: "tomorrow" or a 1 January ahead.';
  const from = versionFrom(fromText, setup.today);
  if (!from) return 'Say when it starts: "tomorrow" or a 1 January ahead.';
  if (!isAllowedChangeDate(from, setup.today)) {
    return `A change starts tomorrow (${formatDate(addDays(setup.today, 1))}) or on a 1 January ahead; earlier days never change.`;
  }
  // The values in force on the day before it starts, so unsaid values carry over.
  const now = versionOn(type.versions, addDays(from, -1)) ?? versionOn(type.versions, setup.today);
  const out: Raw = {
    leaveTypeId: type.id,
    effectiveFrom: from,
    daysPerYear: String(now?.daysPerYear ?? 0),
    carryOverCapDays: now?.carryOverCapDays == null ? "" : String(now.carryOverCapDays),
    payPercent: String(now?.payPercent ?? (type.paid ? 100 : 0)),
    payMinServiceMonths: now?.payMinServiceMonths == null ? "" : String(now.payMinServiceMonths),
  };
  let changes = 0;
  for (const field of [
    "daysPerYear",
    "payPercent",
    "carryOverCapDays",
    "payMinServiceMonths",
  ] as const) {
    const value = text(raw, field);
    if (!value) continue;
    if ((field === "carryOverCapDays" || field === "payMinServiceMonths") && isNone(value)) {
      out[field] = "";
      changes += 1;
      continue;
    }
    const n = wholeOf(value);
    if (n === null)
      return "Say whole numbers: days a year, carry-over days, pay percent or months.";
    out[field] = String(n);
    changes += 1;
  }
  if (changes === 0) {
    return "Say what changes: days a year, carry-over, pay percent or the service the pay needs.";
  }
  if (!type.paid && Number(out.payPercent) > 0) {
    return `${type.name} is unpaid. Make it paid first (a change to the type), then set its pay.`;
  }
  return out;
}

const entitlementPinOf = (t: LeaveTypeRow | undefined) =>
  sha(t ? { versions: t.versions, paid: t.paid, status: t.status } : null);

async function entitlementPin(ctx: ReadCtx, data: { leaveTypeId: string }): Promise<string> {
  const setup = await loadLeaveSetupState(ctx);
  return entitlementPinOf(setup.types.find((x) => x.id === data.leaveTypeId));
}

const presetPinOf = (types: readonly LeaveTypeRow[]) =>
  sha(
    types.map((t) => ({
      ...typeDetails(t),
      code: t.code,
      preset: t.preset,
      source_label: t.sourceLabel,
      versions: t.versions,
    })),
  );

async function presetPin(ctx: ReadCtx): Promise<string> {
  return presetPinOf((await loadLeaveSetupState(ctx)).types);
}

const VERSIONS_CHANGED = "That leave type's days changed since the card was made. Ask Lira again.";
const TYPES_CHANGED = "The leave types changed since the card was made. Ask Lira again.";

/**
 * The entitlement card's spec (security review L2): the screen's spec, saved only while the type's
 * latest version is still the one the card showed (lira_add_leave_entitlement_version, under the
 * type's row lock). The screen's own spec is unchanged.
 */
export const entitlementCardSpec = {
  ...addEntitlementVersionSpec,
  run: async (
    ctx: MutationContext &
      PinnedContext & {
        data: {
          leaveTypeId: string;
          effectiveFrom: string;
          daysPerYear: number;
          carryOverCapDays: number | null;
          payPercent: number;
          payMinServiceMonths: number | null;
        };
      },
  ) => {
    const setup = await loadLeaveSetupState(ctx);
    const type = setup.types.find((t) => t.id === ctx.data.leaveTypeId);
    if (!type || typeof ctx.pinned !== "string" || entitlementPinOf(type) !== ctx.pinned) {
      throw new MutationError("invalid", VERSIONS_CHANGED);
    }
    const d = ctx.data;
    const { data: result, error } = await ctx.supabase.rpc("lira_add_leave_entitlement_version", {
      p_organisation_id: ctx.organisationId,
      p_leave_type_id: d.leaveTypeId,
      // Left out (SQL null) when the type has no version yet.
      p_expected_version: latestVersion(type)?.id ?? undefined,
      p_from: d.effectiveFrom,
      p_days_per_year: d.daysPerYear,
      p_pay_percent: d.payPercent,
      p_carry_over_cap_days: d.carryOverCapDays ?? undefined,
      p_pay_min_service_months: d.payMinServiceMonths ?? undefined,
    });
    if (error) {
      if (error.code === "MLLV7") throw new MutationError("invalid", VERSIONS_CHANGED);
      fromLeaveDbError(error);
    }
    return toEntitlementChangeResult(result);
  },
} satisfies MutationSpec<(typeof addEntitlementVersionSpec)["schema"], EntitlementChangeResult>;

/**
 * The preset card's spec (security review L2): applied only while every leave type and its latest
 * version are still as the card showed (lira_apply_leave_preset, under the leave-types lock).
 */
export const presetCardSpec = {
  ...applyPresetSpec,
  run: async (
    ctx: MutationContext &
      PinnedContext & { data: { preset: "A" | "B"; effectiveFrom?: string | null } },
  ) => {
    const setup = await loadLeaveSetupState(ctx);
    if (typeof ctx.pinned !== "string" || presetPinOf(setup.types) !== ctx.pinned) {
      throw new MutationError("invalid", TYPES_CHANGED);
    }
    const { data: result, error } = await ctx.supabase.rpc("lira_apply_leave_preset", {
      p_organisation_id: ctx.organisationId,
      p_preset: ctx.data.preset,
      // Left out (SQL null): the preset's own default date.
      p_from: ctx.data.effectiveFrom || undefined,
      p_expected: typesSnapshot(setup.types) as Json,
    });
    if (error) {
      if (error.code === "MLLV7") throw new MutationError("invalid", TYPES_CHANGED);
      fromLeaveDbError(error);
    }
    return toPresetResult(result);
  },
} satisfies MutationSpec<(typeof applyPresetSpec)["schema"], PresetResult>;

// ---------------------------------------------------------------------------------------------
// Timesheet corrections
// ---------------------------------------------------------------------------------------------

const CHANGES = {
  clock_in: "set_clock_in",
  clock_out: "set_clock_out",
  minutes: "set_minutes",
  set_aside_clock_in: "void_punch",
  set_aside_clock_out: "void_punch",
} as const;

/** "8h", "8 hours", "7h30", "7:30", "450", "450 minutes": whole minutes. Null otherwise. */
export function minutesOf(value: string): number | null {
  const k = key(value).replace(/\s+/g, "");
  let m = /^(\d{1,4})(m|min|mins|minutes?)?$/.exec(k);
  if (m) return Number(m[1]);
  m = /^(\d{1,2})(?:h|hr|hrs|hours?)(?:(\d{1,2})(?:m|min|mins|minutes?)?)?$/.exec(k);
  if (m) return Number(m[1]) * 60 + Number(m[2] ?? 0);
  m = /^(\d{1,2}):(\d{2})$/.exec(k);
  if (m && Number(m[2]) < 60) return Number(m[1]) * 60 + Number(m[2]);
  return null;
}

/** "07:00", "7am", "6:30 pm": hours and minutes. Null otherwise. */
export function clockOf(value: string): { h: number; m: number } | null {
  const k = key(value).replace(/\s+/g, "").replace(/\./g, ":");
  const m = /^(\d{1,2})(?::(\d{2}))?(am|pm)?$/.exec(k);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] ?? 0);
  if (min > 59) return null;
  if (m[3]) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (m[3] === "pm" ? 12 : 0);
  } else if (!m[2]) {
    return null;
  }
  return h > 23 ? null : { h, m: min };
}

/** The UTC offset of a time zone at a local date and time, as "+01:00" (Lagos when unknown). */
export function zoneOffset(timeZone: string, local: string): string {
  try {
    const name = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" })
      .formatToParts(new Date(`${local}:00Z`))
      .find((p) => p.type === "timeZoneName")?.value;
    if (name === "GMT") return "+00:00";
    return /GMT([+-]\d{2}:\d{2})/.exec(name ?? "")?.[1] ?? "+01:00";
  } catch {
    return "+01:00";
  }
}

const localDate = (at: string, timeZone: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date(at));

const pad = (n: number) => String(n).padStart(2, "0");

async function prepareCorrection(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const who = text(raw, "worker");
  const date = text(raw, "date");
  const change = text(raw, "change") as keyof typeof CHANGES;
  const reasonText = text(raw, "reason", 400).replace(/\s+/g, " ");
  if (!who) return "Say whose day it is.";
  if (!ISO_DATE.test(date)) return "Say which day, as a date.";
  if (!Object.hasOwn(CHANGES, change)) {
    return "Say what to correct: the clock-in, the clock-out, the minutes worked, or a clock-in or clock-out to set aside.";
  }
  if (!reasonText) return "Say why, in your own words; the worker sees it.";
  const reason = `${reasonText} (via Lira)`;
  if (!correctionReasonOk(reason)) {
    return "Give a reason in plain text, without web addresses or long numbers.";
  }
  const worker = findWorker(await loadIndex(ctx), who);
  if (typeof worker === "string") return worker;
  if ((await loadOwnWorkerIds(ctx)).has(worker.id)) {
    return "You can't correct your own timesheet. Ask your manager.";
  }
  const days = await loadWorkerDays(ctx, worker.id, date, { refresh: true });
  if (days.length === 0) return `${worker.name} has no timesheet day on ${formatDate(date)}.`;
  if (days.length > 1) {
    return `${worker.name} has more than one day on ${formatDate(date)}. Correct it on the Timesheets screen.`;
  }
  const day = days[0]!;
  if (day.status === "disputed") {
    return "The worker disputes that day. Correct it on the Timesheets screen, where their note is.";
  }
  if (day.status !== "pending") {
    return "That day is already decided. Reopen it on the Timesheets screen to correct it.";
  }
  if (day.running) return "That shift hasn't finished yet. Correct it once it ends.";
  if (day.needsReview) {
    return "That day needs a look first (the phone's time). Correct it on the Timesheets screen.";
  }
  const posted = await loadPostedDays(ctx, date, date);
  if (posted === null) {
    return "Lira couldn't check whether that day is in a paid pay period. Correct it on the Timesheets screen.";
  }
  if (posted.has(date))
    return "That day is in a paid pay period. Correct it on the Timesheets screen.";

  const out: Raw = { lineId: day.id, kind: CHANGES[change], reason };
  if (change === "clock_in" || change === "clock_out") {
    const clock = clockOf(text(raw, "time"));
    if (!clock) return 'Say the time on the company\'s clock, like "07:00" or "6:30 pm".';
    const { timeZone } = await loadCalendarState(ctx);
    let on = date;
    const next = yesNo(raw, "nextDay");
    if (next === null) return 'Say "yes" if the time is on the next day.';
    if (change === "clock_out") {
      const startH = day.startsAt ? Number(clockTimeOf(day.startsAt, timeZone).slice(0, 2)) : null;
      const endsNextDay = day.endsAt ? localDate(day.endsAt, timeZone) > date : false;
      if (
        next === true ||
        (next === undefined && endsNextDay && startH !== null && clock.h < startH)
      ) {
        on = addDays(date, 1);
      }
    } else if (next === true) {
      return "A clock-in is on the day itself.";
    }
    const local = `${on}T${pad(clock.h)}:${pad(clock.m)}`;
    out.correctedAt = `${local}:00${zoneOffset(timeZone, local)}`;
  } else if (change === "minutes") {
    const worked = minutesOf(text(raw, "minutes"));
    if (worked === null) return 'Say the time worked, like "8h", "7h30" or "450 minutes".';
    const otText = text(raw, "overtime");
    // Not said: the day's overtime stays as it is (money review L3); "none" or "0" clears it.
    const ot = !otText ? day.otMinutes : isNone(otText) ? 0 : minutesOf(otText);
    if (ot === null) return 'Say the overtime, like "1h" or "30 minutes".';
    out.minutes = String(worked);
    out.otMinutes = String(ot);
  } else {
    const punch = change === "set_aside_clock_in" ? day.inPunch : day.outPunch;
    if (!punch)
      return `That day has no ${change === "set_aside_clock_in" ? "clock-in" : "clock-out"} to set aside.`;
    out.punchId = punch.id;
  }
  return out;
}

function clockTimeOf(at: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(at));
}

// ---------------------------------------------------------------------------------------------
// The cards
// ---------------------------------------------------------------------------------------------

const YES_NO = z.string().optional().describe("yes or no.");

export const HR2_CARDS: Readonly<Record<string, CardConfig>> = {
  // Staff ID corrections: the request only. A second person decides it on the employee's page.
  "staff_ids.request_correction": {
    spec: requestStaffIdCorrectionSpec,
    title: "Correct a staff ID",
    toolInput: z.object({
      worker: z.string().describe("The employee, by full name or their staff ID now."),
      newStaffId: z.string().describe("The staff ID it should be."),
      reason: z.string().describe("Why it is wrong, in the person's own words."),
    }),
    fields: { worker: null, newStaffId: null, reason: null },
    refuse: { workerId: "Name the employee; Lira finds them." },
    prepare: prepareStaffIdRequest,
    pin: staffIdPin,
    pinMessage: STAFF_ID_CHANGED,
    // As requestStaffIdCorrectionAction: the approvers are emailed after it is saved.
    follow: async (result, session) => {
      const r = result as StaffIdCorrectionResult;
      await notifyApproversOfStaffIdCorrection(session.organisationId, r.id);
      return null;
    },
    done: (result) => {
      const r = result as Partial<StaffIdCorrectionResult> | null;
      return {
        message: `Sent for approval. ${r?.oldStaffId ?? "The staff ID"} becomes ${r?.newStaffId ?? "the new one"} once someone other than you approves it.`,
        link: r?.workerId ? { href: `/app/people/${r.workerId}`, label: "Open their page" } : null,
      };
    },
    revalidate: PEOPLE_PAGES,
  },
  "staff_ids.withdraw_correction": {
    spec: withdrawStaffIdCorrectionSpec,
    title: "Withdraw a staff ID correction",
    toolInput: z.object({
      worker: z.string().describe("The employee whose correction you raised, by name or staff ID."),
    }),
    fields: { worker: null },
    refuse: { correctionId: "Name the employee; Lira finds the correction." },
    prepare: prepareStaffIdWithdraw,
    pin: withdrawPin,
    pinMessage: "That correction changed since the card was made. Ask Lira again.",
    done: (result) => {
      const r = result as Partial<StaffIdCorrectionResult> | null;
      return {
        message: "Withdrawn. Nothing changed.",
        link: r?.workerId ? { href: `/app/people/${r.workerId}`, label: "Open their page" } : null,
      };
    },
    revalidate: PEOPLE_PAGES,
  },

  // The calendar: pay effects on the card; refused in paid periods and while a run is in review.
  "calendar.add_holiday": {
    spec: addHolidaySpec,
    title: "Add a public holiday",
    toolInput: z.object({
      date: z.string().describe("The holiday's date, YYYY-MM-DD."),
      name: z.string().describe("Its name, like Eid-el-Kabir."),
    }),
    fields: { date: null, name: null },
    prepare: async (_ctx, raw) => {
      const date = holidayDate(raw);
      const name = text(raw, "name", 80);
      if (!date) return "Say the holiday's date as YYYY-MM-DD.";
      if (!name) return "Say the holiday's name.";
      return { date, name };
    },
    pin: addHolidayPin,
    pinMessage: CALENDAR_CHANGED,
    done: () => ({ message: "Holiday added.", link: HOLIDAYS_LINK }),
    revalidate: HOLIDAY_PAGES,
  },
  "calendar.remove_holiday": {
    spec: removeHolidaySpec,
    title: "Remove a public holiday",
    toolInput: z.object({
      date: z.string().optional().describe("The holiday's date, YYYY-MM-DD."),
      name: z.string().optional().describe("Its name, when the date isn't said."),
      year: z.string().optional().describe("Its year, with the name; this year when not said."),
    }),
    fields: { date: null, name: null, year: null },
    refuse: { holidayId: "Say the holiday's date; Lira finds it." },
    prepare: prepareRemoveHoliday,
    pin: removeHolidayPin,
    pinMessage: CALENDAR_CHANGED,
    done: () => ({
      message: "Holiday removed. It stays on the list as removed.",
      link: HOLIDAYS_LINK,
    }),
    revalidate: HOLIDAY_PAGES,
  },
  "calendar.copy_holidays": {
    spec: copyHolidaysSpec,
    title: "Copy holidays into another year",
    toolInput: z.object({
      fromYear: z.string().describe("The year to copy from."),
      toYear: z.string().describe("The year to copy into."),
    }),
    fields: { fromYear: null, toYear: null },
    pin: copyPin,
    pinMessage: CALENDAR_CHANGED,
    done: (result) => {
      const n = (result as { copied?: unknown[] } | null)?.copied?.length ?? 0;
      return {
        message: `${n} ${n === 1 ? "holiday" : "holidays"} copied. Check the dates of moveable holidays.`,
        link: HOLIDAYS_LINK,
      };
    },
    revalidate: HOLIDAY_PAGES,
  },
  "calendar.set_work_week": {
    spec: workWeekCardSpec,
    title: "Change the working week",
    toolInput: z.object({
      days: z
        .string()
        .describe('The working days, like "Mon-Fri", "Monday to Saturday" or "Mon, Wed, Fri".'),
    }),
    fields: { days: null },
    refuse: {
      day_1: "Say the working days.",
      day_2: "Say the working days.",
      day_3: "Say the working days.",
      day_4: "Say the working days.",
      day_5: "Say the working days.",
      day_6: "Say the working days.",
      day_7: "Say the working days.",
    },
    prepare: async (_ctx, raw) => {
      const days = workDaysOf(text(raw, "days", 120));
      if (!days) return 'Say the working days, like "Mon-Fri" or "Monday to Saturday".';
      return { days };
    },
    pin: workWeekPin,
    pinMessage: WEEK_CHANGED,
    done: () => ({ message: "Working week saved.", link: HOLIDAYS_LINK }),
    revalidate: HOLIDAY_PAGES,
  },

  // Leave setup: balances and leave pay on the card; versions dated, the past never edited.
  "leave.create_type": {
    spec: createLeaveTypeSpec,
    title: "Add a leave type",
    toolInput: z.object({
      name: z.string().describe("The leave type's name."),
      daysPerYear: z.string().describe("Days a year, 0 to 366."),
      paid: z.string().describe("paid or unpaid."),
      payPercent: z
        .string()
        .optional()
        .describe("For paid leave, the pay percentage; 100 when not said."),
      counting: z.string().optional().describe("working days (default) or calendar days."),
      needsCertificate: YES_NO,
      minServiceMonths: z
        .string()
        .optional()
        .describe("Months of service before it can be taken; 0 when not said."),
      carryOverCapDays: z
        .string()
        .optional()
        .describe('Days that carry over to next year, or "none" (default).'),
    }),
    fields: {
      name: null,
      daysPerYear: null,
      paid: null,
      payPercent: null,
      counting: null,
      needsCertificate: null,
      minServiceMonths: null,
      carryOverCapDays: null,
    },
    prepare: prepareCreateType,
    done: () => ({ message: "Leave type added.", link: LEAVE_LINK }),
    revalidate: LEAVE_SETUP_PAGES,
  },
  "leave.save_type": {
    spec: saveTypeCardSpec,
    title: "Change a leave type",
    toolInput: z.object({
      leaveType: z.string().describe("The leave type, by its name now."),
      name: z.string().optional().describe("Its new name."),
      counting: z.string().optional().describe("working days or calendar days."),
      paid: z.string().optional().describe("paid or unpaid."),
      needsCertificate: YES_NO,
      minServiceMonths: z.string().optional().describe("Months of service before it can be taken."),
      status: z.string().optional().describe("active or retired."),
    }),
    fields: {
      leaveType: null,
      name: null,
      counting: null,
      paid: null,
      needsCertificate: null,
      minServiceMonths: null,
      status: null,
    },
    refuse: {
      leaveTypeId: "Name the leave type; Lira finds it.",
      daysPerYear: "Days a year change with a new dated entitlement version.",
      payPercent: "Pay changes with a new dated entitlement version.",
    },
    prepare: prepareSaveType,
    pin: typePin,
    pinMessage: TYPE_CHANGED,
    done: () => ({ message: "Leave type saved.", link: LEAVE_LINK }),
    revalidate: LEAVE_SETUP_PAGES,
  },
  "leave.add_entitlement_version": {
    spec: entitlementCardSpec,
    title: "Change a leave type's days or pay",
    toolInput: z.object({
      leaveType: z.string().describe("The leave type, by name."),
      from: z.string().describe('When it starts: "tomorrow" or a 1 January ahead (YYYY-01-01).'),
      daysPerYear: z.string().optional().describe("Days a year, 0 to 366."),
      payPercent: z.string().optional().describe("Pay percentage, 0 to 100."),
      carryOverCapDays: z.string().optional().describe('Days that carry over, or "none".'),
      payMinServiceMonths: z
        .string()
        .optional()
        .describe('Months of service the pay needs, or "none".'),
    }),
    fields: {
      leaveType: null,
      from: null,
      daysPerYear: null,
      payPercent: null,
      carryOverCapDays: null,
      payMinServiceMonths: null,
    },
    refuse: { leaveTypeId: "Name the leave type; Lira finds it." },
    prepare: prepareEntitlement,
    pin: entitlementPin,
    pinMessage: TYPE_CHANGED,
    done: () => ({
      message: "Saved as a new dated version. Earlier days stay as they were.",
      link: LEAVE_LINK,
    }),
    revalidate: LEAVE_SETUP_PAGES,
  },
  "leave.apply_preset": {
    spec: presetCardSpec,
    title: "Apply a leave preset",
    toolInput: z.object({
      preset: z.enum(["A", "B"]).describe("Preset A or B, as Settings > Leave lists them."),
      from: z
        .string()
        .optional()
        .describe(
          "When changes to existing types start (YYYY-01-01); the next 1 January when not said.",
        ),
    }),
    fields: { preset: null, from: null },
    refuse: { effectiveFrom: 'Say "from" as a 1 January ahead.' },
    prepare: async (ctx, raw) => {
      const preset = text(raw, "preset").toUpperCase();
      if (preset !== "A" && preset !== "B") return "Say preset A or B.";
      const fromText = text(raw, "from");
      if (!fromText) return { preset, effectiveFrom: "" };
      const setup = await loadLeaveSetupState(ctx);
      const from = versionFrom(fromText, setup.today);
      if (!from) return "Say when changes start as a 1 January ahead, like 2027-01-01.";
      return { preset, effectiveFrom: from };
    },
    pin: presetPin,
    pinMessage: TYPES_CHANGED,
    done: () => ({
      message: "Preset applied. Confirm the values with an adviser.",
      link: LEAVE_LINK,
    }),
    revalidate: LEAVE_SETUP_PAGES,
  },

  // One timesheet day, any times (timesheets.adjust_day sets a day to its rostered hours).
  "timesheets.correct": {
    spec: addCorrectionSpec,
    title: "Correct a timesheet day",
    toolInput: z.object({
      worker: z.string().describe("The employee, by full name or staff ID."),
      date: z.string().describe("The day, YYYY-MM-DD."),
      change: z
        .enum(["clock_in", "clock_out", "minutes", "set_aside_clock_in", "set_aside_clock_out"])
        .describe("What to correct."),
      time: z
        .string()
        .optional()
        .describe('For clock_in or clock_out: the time on the company clock, like "07:00".'),
      nextDay: z
        .string()
        .optional()
        .describe('For clock_out: "yes" when the time is on the next day.'),
      minutes: z.string().optional().describe('For minutes: the time worked, like "8h" or "7h30".'),
      overtime: z
        .string()
        .optional()
        .describe(
          'For minutes: overtime, like "1h", or "none" to clear it; kept as the day has it when not said.',
        ),
      reason: z.string().describe("Why, in the person's own words; the worker sees it."),
    }),
    // The preview shows the day, what changes (date and time, or minutes) and the reason; the
    // person's own words for the time are on the card as well.
    fields: {
      worker: null,
      date: null,
      change: null,
      time: "Time you gave",
      nextDay: "On the next day",
      minutes: "Time worked you gave",
      overtime: "Overtime you gave",
      reason: null,
    },
    refuse: {
      lineId: "Name the employee and the day; Lira finds it.",
      punchId: "Say set_aside_clock_in or set_aside_clock_out; Lira finds the punch.",
      correctedAt: "Say the time; Lira works out the date and time zone.",
      kind: "Say what to correct with change.",
      otMinutes: "Say the overtime with overtime.",
    },
    prepare: prepareCorrection,
    pin: dayPin,
    pinMessage: "That timesheet day changed since the card was made. Ask Lira again.",
    // The minutes change, never the reason (the person's own words stay on the card).
    forModel: (_data: unknown, shown) =>
      `${shown.summary} The person sees the day, what changes and the reason on the card.`,
    done: (result) => {
      const r = result as Partial<CorrectionResult> | null;
      return {
        message: `Corrected${typeof r?.workedMinutes === "number" ? `: ${Math.floor(r.workedMinutes / 60)}h ${r.workedMinutes % 60}m worked` : ""}. The worker is told. Approve the day separately.`,
        link: { href: "/app/timesheets", label: "Open timesheets" },
      };
    },
    revalidate: [{ path: "/app/timesheets" }, { path: "/app/unbilled" }],
  },
};
