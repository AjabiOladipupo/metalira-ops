/** Stand-ins (slice 4.2b): the shapes the database functions return. */
import { z } from "zod";

export const STAND_IN_KINDS = [
  "leave_line",
  "leave_hr",
  "extra_leave",
  "extra_expense",
  "claim",
  "hours",
  "shift",
] as const;
export type StandInKind = (typeof STAND_IN_KINDS)[number];

export const STAND_IN_KIND_LABEL: Record<StandInKind, string> = {
  leave_line: "Leave, line manager",
  leave_hr: "Leave, HR approval",
  extra_leave: "Leave, extra approval",
  extra_expense: "Expense claim, extra approval",
  claim: "Expense claim",
  hours: "Hours",
  shift: "Shift request",
};

export const STAND_IN_STATE_LABEL: Record<string, string> = {
  coming: "Not started",
  on: "On now",
  over: "Over",
  ended: "Ended early",
  role_changed: "Ended: a role changed",
};

export const standInOverviewSchema = z.object({
  today: z.string(),
  can_name: z.boolean(),
  people: z.array(z.object({ id: z.string(), name: z.string() })),
  records: z.array(
    z.object({
      id: z.string(),
      for: z.string(),
      stand_in: z.string(),
      mine: z.boolean(),
      me: z.boolean(),
      start_date: z.string(),
      end_date: z.string(),
      state: z.string(),
      can_end: z.boolean(),
    }),
  ),
  given: z.array(
    z.object({
      id: z.string(),
      kind: z.enum(STAND_IN_KINDS),
      approved: z.boolean(),
      at: z.string(),
      by: z.string(),
      for: z.string(),
      worker_name: z.string(),
    }),
  ),
});
export type StandInOverview = z.infer<typeof standInOverviewSchema>;

export const standInItemSchema = z.object({
  kind: z.enum(STAND_IN_KINDS),
  id: z.string(),
  stand_in_id: z.string(),
  for: z.string(),
  worker_name: z.string(),
  staff_id: z.string().optional(),
  leave_type: z.string().optional(),
  start_date: z.string().optional(),
  end_date: z.string().optional(),
  days: z.number().optional(),
  certificate: z.boolean().optional(),
  /** Slice 4.6: who must approve before this one can. */
  waiting_for: z.string().optional(),
  category: z.string().optional(),
  amount_kobo: z.string().optional(),
  spent_on: z.string().optional(),
  note: z.string().optional(),
  work_date: z.string().optional(),
  worked_minutes: z.number().optional(),
  ot_minutes: z.number().optional(),
  late_minutes: z.number().optional(),
  exceptions: z.array(z.string()).optional(),
  shift_date: z.string().optional(),
  from_name: z.string().nullish(),
  site_name: z.string().nullish(),
});
export type StandInItem = z.infer<typeof standInItemSchema>;
