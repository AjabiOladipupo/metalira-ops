import "server-only";

import type { PostgrestError } from "@supabase/supabase-js";
import { z } from "zod";

import type { SupabaseClient } from "@supabase/supabase-js";

import { addDays } from "@/lib/dates";
import type { ManagerRole } from "@/lib/roles";
import { TIME_OF_DAY, clockTimesFor, wallTimeToIso } from "@/lib/timesheets/adjust";
import { correctionReasonOk, type TimesheetException } from "@/lib/timesheets/minutes";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import type { Database } from "@/types/db";

import {
  adjustedNotice,
  runCorrectionPreview,
  tellWorker,
  type CorrectionPreview,
} from "./timesheet-approval";
import { loadTimesheetSettings } from "./timesheets-data";

/**
 * Timesheet writes (slice 4.2), as `mutate()` specs. A correction is one SQL function run with the
 * signed-in user's own client: `add_timesheet_correction` checks the caller in the database (the
 * worker's line manager, ops_manager, admin or owner; never their own line; trusted sessions
 * only), inserts the insert-only correction and refreshes the line. Lines and corrections have no
 * write grants; the audit triggers record every row change. No money.
 */

/** Who reads timesheets (PHASE_4 Roles); a line manager reads only their reportees'. */
export const TIMESHEET_READERS: readonly ManagerRole[] = [
  "owner",
  "super_admin",
  "admin",
  "hr",
  "ops_manager",
  "line_manager",
];

/** Who corrects a day (a line manager only for their reportees, never their own). */
export const TIMESHEET_CORRECTORS: readonly ManagerRole[] = [
  "owner",
  "super_admin",
  "admin",
  // Slice U.5: hr and finance correct their reportees' days only.
  "hr",
  "finance",
  "ops_manager",
  "line_manager",
];

export const CORRECTION_KINDS = [
  "set_clock_in",
  "set_clock_out",
  "set_minutes",
  "void_punch",
] as const;
export type CorrectionKind = (typeof CORRECTION_KINDS)[number];

const blank = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);

const minutesField = z.preprocess(
  blank,
  z.coerce
    .number("Give the minutes as a number")
    .int("Whole minutes only")
    .min(0, "0 or more")
    .max(1440, "1,440 minutes at most")
    .optional(),
);

/** A correction's reason, as the database checks it (private.timesheet_reason_ok). */
export const correctionReasonField = z
  .string("Give a reason")
  .max(2000, "500 characters or fewer")
  .transform((v) => v.replace(/\s+/g, " ").trim())
  .refine((v) => v.length > 0, "Give a reason")
  .refine((v) => v.length <= 500, "500 characters or fewer")
  .refine((v) => correctionReasonOk(v), "Plain text only, without web addresses or long numbers");

export const addCorrectionSchema = z
  .object({
    lineId: z.uuid("Choose a day"),
    kind: z.enum(CORRECTION_KINDS, "Choose what to correct"),
    correctedAt: z.preprocess(
      blank,
      z.iso.datetime({ offset: true, message: "Give a date and time" }).optional(),
    ),
    minutes: minutesField,
    otMinutes: minutesField,
    punchId: z.preprocess(blank, z.uuid("Choose a clock-in or clock-out").optional()),
    reason: correctionReasonField,
  })
  .superRefine((value, ctx) => {
    const need = (field: "correctedAt" | "minutes" | "punchId", message: string) => {
      if (value[field] === undefined) ctx.addIssue({ code: "custom", path: [field], message });
    };
    if (value.kind === "set_clock_in" || value.kind === "set_clock_out") {
      need("correctedAt", "Give the time");
    } else if (value.kind === "set_minutes") {
      need("minutes", "Give the minutes worked");
      // A day is at most 24 hours: worked and overtime minutes together (6.10).
      if (value.minutes !== undefined && value.minutes + (value.otMinutes ?? 0) > 1440) {
        ctx.addIssue({
          code: "custom",
          path: ["otMinutes"],
          message: "Worked and overtime minutes together can't pass 1,440 (24 hours)",
        });
      }
    } else {
      need("punchId", "Choose the clock-in or clock-out to set aside");
    }
  })
  .transform((value) => ({
    lineId: value.lineId,
    kind: value.kind,
    correctedAt:
      value.kind === "set_clock_in" || value.kind === "set_clock_out"
        ? (value.correctedAt ?? null)
        : null,
    minutes: value.kind === "set_minutes" ? (value.minutes ?? null) : null,
    otMinutes: value.kind === "set_minutes" ? (value.otMinutes ?? 0) : null,
    punchId: value.kind === "void_punch" ? (value.punchId ?? null) : null,
    reason: value.reason,
  }));

/** Database refusals in plain English. */
export function fromTimesheetDbError(error: PostgrestError): never {
  if (error.code === "42501") {
    throw new MutationError("forbidden", error.message || "Your role can't correct timesheets.");
  }
  if (error.code === "P0002") {
    throw new MutationError("invalid", `${error.message} Reload the page.`);
  }
  if (error.code === "23514") {
    // A value outside its range check (security review M1): never the database's own message.
    throw new MutationError(
      "invalid",
      "Those times would make a day longer than 24 hours. Check the clock-in and clock-out.",
    );
  }
  if (error.code === "MLAR1") {
    throw new MutationError("forbidden", "Timesheets are hidden for your role.");
  }
  // MLTS5 (slice TS.1): a clock-out at or before the clock-in.
  if (/^MLTS[1-5]$/.test(error.code) || error.code === "22023") {
    throw new MutationError("invalid", error.message);
  }
  throw new Error(`Database refused the change (${error.code}): ${error.message}`);
}

export interface CorrectionResult {
  correctionId: string;
  lineId: string;
  workedMinutes: number;
  otMinutes: number;
  exceptions: TimesheetException[];
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

export const addCorrectionSpec: MutationSpec<typeof addCorrectionSchema, CorrectionResult> = {
  area: "timesheets",
  module: "shifts",
  schema: addCorrectionSchema,
  roles: TIMESHEET_CORRECTORS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: result, error } = await supabase.rpc("add_timesheet_correction", {
      p_organisation_id: organisationId,
      p_line_id: data.lineId,
      p_kind: data.kind,
      p_reason: data.reason,
      ...(data.correctedAt ? { p_corrected_at: data.correctedAt } : {}),
      ...(data.minutes !== null ? { p_minutes: data.minutes } : {}),
      ...(data.otMinutes !== null ? { p_ot_minutes: data.otMinutes } : {}),
      ...(data.punchId ? { p_punch_id: data.punchId } : {}),
    });
    if (error) fromTimesheetDbError(error);
    const r = record(result);
    const out = {
      correctionId: String(r.correction_id ?? ""),
      lineId: String(r.line_id ?? data.lineId),
      workedMinutes: Number(r.worked_minutes ?? 0),
      otMinutes: Number(r.ot_minutes ?? 0),
      exceptions: Array.isArray(r.exceptions) ? (r.exceptions as TimesheetException[]) : [],
    };
    // Slice 4.3: the worker is told their hours were adjusted (inbox, email inside the caps). The
    // worker and day come from the database (read as the corrector, under RLS), never the form.
    const { data: line } = await supabase
      .from("timesheet_lines")
      .select("worker_id, work_date")
      .eq("organisation_id", organisationId)
      .eq("id", out.lineId)
      .maybeSingle();
    if (line) {
      await tellWorker(
        organisationId,
        line.worker_id,
        adjustedNotice(line.work_date, out.workedMinutes, out.otMinutes, data.reason),
      );
    }
    return out;
  },
};

/**
 * "Adjust hours" preview (slice 4.3, must-do 4): the same checks as the correction, through
 * `mutate()`, and the minutes now and after it. Nothing is saved.
 */
export const previewCorrectionSpec: MutationSpec<typeof addCorrectionSchema, CorrectionPreview> = {
  area: "timesheets",
  module: "shifts",
  schema: addCorrectionSchema,
  roles: TIMESHEET_CORRECTORS,
  run: ({ supabase, organisationId, data }) => runCorrectionPreview(supabase, organisationId, data),
};

// ---------------------------------------------------------------------------------------------
// The "Adjust hours" form (slice TS.1): 24-hour times of day on the day's own date
// ---------------------------------------------------------------------------------------------

/**
 * What the form corrects: both clock times in one go (a no-show is fixed at once), one of them,
 * the minutes, or a punch set aside. Times are typed as HH:MM on the company's clock (never a
 * date-time picker, whose AM and PM let a 06:00 clock-out slip onto an 11:04 clock-in); the
 * server puts them on the day's own work date, the clock-out on the next day when asked (or, for
 * both together, when it is earlier than the clock-in). The database refuses a clock-out at or
 * before the clock-in (MLTS5).
 */
export const ADJUST_KINDS = [
  "set_clock_times",
  "set_clock_in",
  "set_clock_out",
  "set_minutes",
  "void_punch",
] as const;
export type AdjustKind = (typeof ADJUST_KINDS)[number];

const timeField = (message: string) =>
  z.preprocess(blank, z.string().regex(TIME_OF_DAY, message).optional());

export const adjustHoursSchema = z
  .object({
    lineId: z.uuid("Choose a day"),
    kind: z.enum(ADJUST_KINDS, "Choose what to correct"),
    clockIn: timeField("Give the clock-in as a 24-hour time, such as 07:00"),
    clockOut: timeField("Give the clock-out as a 24-hour time, such as 19:00"),
    /** The clock-out alone: on the work date, or the next day (a night shift). */
    outDay: z.preprocess(blank, z.enum(["same", "next"]).optional()),
    minutes: minutesField,
    otMinutes: minutesField,
    punchId: z.preprocess(blank, z.uuid("Choose a clock-in or clock-out").optional()),
    reason: correctionReasonField,
  })
  .superRefine((value, ctx) => {
    const need = (field: "clockIn" | "clockOut" | "minutes" | "punchId", message: string) => {
      if (value[field] === undefined) ctx.addIssue({ code: "custom", path: [field], message });
    };
    if (value.kind === "set_clock_times" || value.kind === "set_clock_in") {
      need("clockIn", "Give the clock-in");
    }
    if (value.kind === "set_clock_times" || value.kind === "set_clock_out") {
      need("clockOut", "Give the clock-out");
    }
    if (
      value.kind === "set_clock_times" &&
      value.clockIn !== undefined &&
      value.clockIn === value.clockOut
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["clockOut"],
        message: "The clock-out must be after the clock-in",
      });
    }
    if (value.kind === "set_minutes") {
      need("minutes", "Give the minutes worked");
      if (value.minutes !== undefined && value.minutes + (value.otMinutes ?? 0) > 1440) {
        ctx.addIssue({
          code: "custom",
          path: ["otMinutes"],
          message: "Worked and overtime minutes together can't pass 1,440 (24 hours)",
        });
      }
    }
    if (value.kind === "void_punch")
      need("punchId", "Choose the clock-in or clock-out to set aside");
  });

export type AdjustHoursInput = z.output<typeof adjustHoursSchema>;

type Client = SupabaseClient<Database>;

/** The day's work date and worker, read as the corrector (RLS), never from the form. */
async function dayOf(supabase: Client, organisationId: string, lineId: string) {
  const { data, error } = await supabase
    .from("timesheet_lines")
    .select("worker_id, work_date")
    .eq("organisation_id", organisationId)
    .eq("id", lineId)
    .maybeSingle();
  if (error) throw new Error(`Could not read the day (${error.code})`);
  if (!data) {
    throw new MutationError("invalid", "That timesheet day wasn't found. Reload the page.");
  }
  return data;
}

/** The form's input as the database takes it: timestamps on the day's own date and zone. */
export type ResolvedAdjust =
  | { kind: "set_clock_times"; lineId: string; inAt: string; outAt: string; reason: string }
  | {
      kind: CorrectionKind;
      lineId: string;
      correctedAt: string | null;
      minutes: number | null;
      otMinutes: number | null;
      punchId: string | null;
      reason: string;
    };

/** Puts typed times of day on the work date (pure; exported for the unit tests). */
export function resolveAdjust(
  data: AdjustHoursInput,
  workDate: string,
  timeZone: string,
): ResolvedAdjust {
  const base = { lineId: data.lineId, reason: data.reason };
  switch (data.kind) {
    case "set_clock_times": {
      const times = clockTimesFor(workDate, data.clockIn ?? "", data.clockOut ?? "", timeZone);
      if (!times) {
        throw new MutationError("invalid", "The clock-out must be after the clock-in.", {
          clockOut: "The clock-out must be after the clock-in",
        });
      }
      return { ...base, kind: "set_clock_times", inAt: times.inAt, outAt: times.outAt };
    }
    case "set_clock_in":
    case "set_clock_out": {
      const time = (data.kind === "set_clock_in" ? data.clockIn : data.clockOut) ?? "";
      const date =
        data.kind === "set_clock_out" && data.outDay === "next" ? addDays(workDate, 1) : workDate;
      return {
        ...base,
        kind: data.kind,
        correctedAt: wallTimeToIso(date, time, timeZone),
        minutes: null,
        otMinutes: null,
        punchId: null,
      };
    }
    case "set_minutes":
      return {
        ...base,
        kind: "set_minutes",
        correctedAt: null,
        minutes: data.minutes ?? 0,
        otMinutes: data.otMinutes ?? 0,
        punchId: null,
      };
    case "void_punch":
      return {
        ...base,
        kind: "void_punch",
        correctedAt: null,
        minutes: null,
        otMinutes: null,
        punchId: data.punchId ?? null,
      };
  }
}

async function resolveFor(supabase: Client, organisationId: string, data: AdjustHoursInput) {
  const [day, settings] = await Promise.all([
    dayOf(supabase, organisationId, data.lineId),
    loadTimesheetSettings(supabase, organisationId),
  ]);
  return { day, resolved: resolveAdjust(data, day.work_date, settings.timeZone) };
}

function minutesPart(value: unknown) {
  const r = record(value);
  return {
    workedMinutes: Number(r.worked_minutes ?? 0),
    otMinutes: Number(r.ot_minutes ?? 0),
    exceptions: Array.isArray(r.exceptions) ? r.exceptions.map(String) : [],
  };
}

/** Saves the form's correction (one or two insert-only rows) and tells the worker. */
export const adjustHoursSpec: MutationSpec<typeof adjustHoursSchema, CorrectionResult> = {
  area: "timesheets",
  module: "shifts",
  schema: adjustHoursSchema,
  roles: TIMESHEET_CORRECTORS,
  run: async (ctx) => {
    const { supabase, organisationId, data } = ctx;
    const { day, resolved } = await resolveFor(supabase, organisationId, data);
    if (resolved.kind !== "set_clock_times") {
      return addCorrectionSpec.run({ ...ctx, data: resolved });
    }
    const { data: result, error } = await supabase.rpc("add_timesheet_clock_times", {
      p_organisation_id: organisationId,
      p_line_id: resolved.lineId,
      p_in_at: resolved.inAt,
      p_out_at: resolved.outAt,
      p_reason: resolved.reason,
    });
    if (error) fromTimesheetDbError(error);
    const r = record(result);
    const out = {
      correctionId: String(r.correction_id ?? ""),
      lineId: String(r.line_id ?? resolved.lineId),
      workedMinutes: Number(r.worked_minutes ?? 0),
      otMinutes: Number(r.ot_minutes ?? 0),
      exceptions: Array.isArray(r.exceptions) ? (r.exceptions as TimesheetException[]) : [],
    };
    // The worker and day come from the database (read as the corrector), never the form.
    await tellWorker(
      organisationId,
      day.worker_id,
      adjustedNotice(day.work_date, out.workedMinutes, out.otMinutes, resolved.reason),
    );
    return out;
  },
};

/** The form's preview: the same checks, the minutes now and after, nothing saved. */
export const previewAdjustHoursSpec: MutationSpec<typeof adjustHoursSchema, CorrectionPreview> = {
  area: "timesheets",
  module: "shifts",
  schema: adjustHoursSchema,
  roles: TIMESHEET_CORRECTORS,
  run: async ({ supabase, organisationId, data }) => {
    const { resolved } = await resolveFor(supabase, organisationId, data);
    if (resolved.kind !== "set_clock_times") {
      return runCorrectionPreview(supabase, organisationId, resolved);
    }
    const { data: result, error } = await supabase.rpc("preview_timesheet_clock_times", {
      p_organisation_id: organisationId,
      p_line_id: resolved.lineId,
      p_in_at: resolved.inAt,
      p_out_at: resolved.outAt,
      p_reason: resolved.reason,
    });
    if (error) fromTimesheetDbError(error);
    const r = record(result);
    return {
      lineId: String(r.line_id ?? resolved.lineId),
      current: minutesPart(r.current),
      next: minutesPart(r.next),
    };
  },
};
