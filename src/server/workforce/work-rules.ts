import "server-only";

import { z } from "zod";

import { parseMultiplierBps } from "@/lib/payroll/holiday-pay";
import { BREAK_BILLING, BREAK_MODES } from "@/lib/work-rules";
import { TIMESHEET_CORRECTORS } from "@/server/workforce/timesheets";
import type { MutationSpec } from "@/server/identity/mutate";
import type { ManagerRole } from "@/lib/roles";

/**
 * Slice 3.5: the company's break, rest, shift length and overtime rules, and a manager's record of a
 * day's break. Each is one SQL function as the signed-in user, which checks the role again and writes
 * the audit row. Modules: shifts.
 */

export const WORK_RULE_EDITORS = [
  "owner",
  "super_admin",
  "hr",
] as const satisfies readonly ManagerRole[];

const optionalHours = (label: string) =>
  z
    .string()
    .trim()
    .default("")
    .transform((v, ctx): number | null => {
      if (v === "") return null;
      const n = Number(v);
      if (!/^\d{1,2}(\.\d{1,2})?$/.test(v) || n < 1 || n > 24 || !Number.isInteger(n * 60)) {
        ctx.addIssue({
          code: "custom",
          message: `${label}: enter hours from 1 to 24, like 8 or 12`,
        });
        return z.NEVER;
      }
      return n * 60;
    });

const optionalMultiplier = z
  .string()
  .trim()
  .default("")
  .transform((v, ctx): number | null => {
    if (v === "") return null;
    const bps = parseMultiplierBps(v);
    if (bps === null) {
      ctx.addIssue({ code: "custom", message: "Enter a rate from 1.0 to 5.0, like 1.5" });
      return z.NEVER;
    }
    return bps;
  });

const checkbox = z
  .string()
  .optional()
  .transform((v) => v === "on" || v === "true");

const workRulesFields = z.object({
  effectiveFrom: z.iso.date("Choose the first day they apply"),
  breakMode: z.enum(BREAK_MODES),
  breakMinutes: z.coerce.number("Enter the break in minutes").int().min(5).max(240),
  breakAfterHours: optionalHours("Break needed from").transform((v) => v ?? 360),
  breakPaid: checkbox,
  breakBilling: z.enum(BREAK_BILLING),
  warnRestDay: checkbox,
  capDayHours: optionalHours("Longest day shift"),
  capNightHours: optionalHours("Longest night shift"),
  blockOverCap: checkbox,
  otAfterHours: optionalHours("Overtime after"),
  otWeekday: optionalMultiplier,
  otRestDay: optionalMultiplier,
  otHoliday: optionalMultiplier,
});

export const workRulesSchema = workRulesFields.refine((v) => v.breakMinutes < v.breakAfterHours, {
  message: "The break must be shorter than the shift that needs it",
  path: ["breakMinutes"],
});

export const setWorkRulesSpec: MutationSpec<typeof workRulesSchema, { id: string }> = {
  area: "payroll",
  module: "shifts",
  schema: workRulesSchema,
  roles: WORK_RULE_EDITORS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: id, error } = await supabase.rpc("set_work_rules", {
      p_organisation_id: organisationId,
      p_effective_from: data.effectiveFrom,
      p_break_mode: data.breakMode,
      p_break_minutes: data.breakMinutes,
      p_break_after_minutes: data.breakAfterHours,
      p_break_paid: data.breakPaid,
      p_break_billing: data.breakBilling,
      p_warn_rest_day: data.warnRestDay,
      p_cap_day_minutes: data.capDayHours ?? undefined,
      p_cap_night_minutes: data.capNightHours ?? undefined,
      p_block_over_cap: data.blockOverCap,
      p_ot_after_minutes: data.otAfterHours ?? undefined,
      p_ot_weekday_bps: data.otWeekday ?? undefined,
      p_ot_rest_day_bps: data.otRestDay ?? undefined,
      p_ot_holiday_bps: data.otHoliday ?? undefined,
    });
    // mutate() puts a refusal into plain words (src/lib/refusals.ts).
    if (error) throw error;
    return { id: id! };
  },
};

export const lineBreakSchema = z
  .object({
    lineId: z.uuid(),
    took: z.enum(["yes", "no"]),
    minutes: z.coerce.number("Enter the minutes").int().min(0).max(240).default(0),
    reason: z.string().trim().min(1, "Give a reason").max(500),
  })
  .refine((v) => v.took === "no" || v.minutes > 0, {
    message: "Enter the minutes of the break",
    path: ["minutes"],
  });

export const setLineBreakSpec: MutationSpec<typeof lineBreakSchema, { id: string }> = {
  area: "timesheets",
  module: "shifts",
  schema: lineBreakSchema,
  roles: TIMESHEET_CORRECTORS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: result, error } = await supabase.rpc("set_line_break", {
      p_organisation_id: organisationId,
      p_line_id: data.lineId,
      p_took: data.took === "yes",
      p_minutes: data.minutes,
      p_reason: data.reason,
    });
    // mutate() puts a refusal into plain words (src/lib/refusals.ts).
    if (error) throw error;
    return { id: (result as { id: string }).id };
  },
};
