import "server-only";

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { canSeeArea } from "@/lib/access";
import { formatDate } from "@/lib/dates";
import { formatNaira, toKobo, type Kobo } from "@/lib/money";
import {
  DEFAULT_PROBATION_NOTICE_DAYS,
  LEAVER_CATEGORIES,
  MAX_NOTICE_DAYS,
  MAX_PROBATION_NOTICE_DAYS,
  defaultNoticeOn,
  inLieuByDefault,
  noticeEndsOn,
  noticeOutcome,
  noticePrefill,
  unworkedNoticeDays,
  type LeaverCategory,
  type NoticeOutcome,
} from "@/lib/offboarding/presets";
import { endedInProbation, type ProbationDecisionFact } from "@/lib/offboarding/probation-ending";
import { canReadPay } from "@/lib/pay-access";
import {
  DEFAULT_ANNUAL_WORKING_DAYS,
  FINAL_PAY_ITEM_TYPES,
  finalPayDaysAmount,
  finalPayDue,
  planFinalPayItem,
  type FinalPayItemType,
  type FinalPayPrefill,
} from "@/lib/payroll/final-pay";
import { hasPersonalNumber, PERSONAL_NUMBER_MESSAGE } from "@/lib/personal-number";
import type { RunAdjustment } from "@/lib/payroll/run";
import { organisationToday } from "@/server/business/contracts-data";
import {
  MutationError,
  accessOf,
  type MutationContext,
  type MutationSpec,
} from "@/server/identity/mutate";
import { calculateRun } from "@/server/payroll/run";
import type { Database } from "@/types/db";

import { BulkRefusal } from "./bulk";
import { isoDateSchema } from "./schemas";
import { PEOPLE_EDITORS } from "./workers";

/**
 * Ending employment with offboarding preset A (slice L2.14; docs/LIRA.md "What L2.14 built";
 * docs/RULES_NIGERIA.md "Leavers and offboarding presets", confirm with an adviser).
 *
 * - The employee page's End employment and Lira's `people.end_employment` card run this one spec
 *   (`endEmploymentWithNoticeSpec`) through `mutate()`: owner, super admin, admin and HR, the
 *   People module and area, Zod, and the database's own checks (public.end_employment_with_notice,
 *   all or nothing, never one's own record).
 * - Each leaver gets a reason (category and text) and the notice preset A gives them on the day the
 *   notice is given (today by default, or the day the person says, never before the start or after
 *   the last day): the Labour Act s.11 band of their service, 1 day (or the contracts' longer
 *   probation notice) in the first 3 months. HR may change the days with a reason. Only the
 *   notice days not worked by the last working day are paid in lieu (money review H1), and by
 *   default not at all when the employee resigned or a fixed-term or seasonal contract ended
 *   (money review M1; HR changes it with a reason; confirm with an adviser). Final pay is due on
 *   the last working day either way (LW.1's `finalPayDue`).
 * - Someone on a probation with no decision yet is refused (MLOB7): that ending is the probation's
 *   own decision, on the employee's page (security review M1).
 * - The preview (`planOffboard`) shows, per person, the shifts and leave left, the notice and the
 *   final-pay due date; for the roles that see pay, an estimate from the payroll engine of the
 *   final pay: the prorated last pay plus pay in lieu of leave and, when notice isn't worked, of
 *   notice. Nothing is saved; the final-pay run works it out again.
 * - Nothing here deducts anything: unreturned property or a loan comes off final pay only through
 *   LW.1's set-off agreements on the final-pay run.
 */

type Client = SupabaseClient<Database>;
type ReadCtx = Pick<MutationContext, "supabase" | "organisationId" | "role" | "access">;
/** Without a role (a card's pin), the plan leaves the pay estimate out. */
type PlanCtx = Pick<MutationContext, "supabase" | "organisationId"> &
  Partial<Pick<MutationContext, "role" | "access">>;

/** Who ends employment: the screen's own roles (owner, super admin, admin and HR). */
export const OFFBOARDERS = PEOPLE_EDITORS;

/** At most this many people end in one go (the bulk end's limit). */
export const OFFBOARD_LIMIT = 200;

// ---------------------------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------------------------

const plainReason = (label: string) =>
  z
    .string(`Give ${label}`)
    .trim()
    .min(3, `Give ${label}`)
    .max(500, "Keep it to 500 characters")
    .refine((v) => !/[\u0001-\u001f\u007f-\u009f<>]/.test(v), "Use plain text")
    .refine((v) => !/(:\/\/|www\.)/i.test(v), "Leave web addresses out")
    .refine((v) => !hasPersonalNumber(v), PERSONAL_NUMBER_MESSAGE);

const idList = z.preprocess(
  (v) =>
    typeof v === "string"
      ? v
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : v,
  z
    .array(z.uuid("Choose an employee"), "Choose an employee")
    .min(1, "Choose an employee")
    .max(OFFBOARD_LIMIT, `Choose ${OFFBOARD_LIMIT} people or fewer`)
    .transform((ids) => [...new Set(ids)].sort()),
);

const noticeDaysMessage = `Enter the notice days, 0 to ${MAX_NOTICE_DAYS}`;

export const endEmploymentWithNoticeSchema = z
  .object({
    workerIds: idList,
    endDate: isoDateSchema,
    category: z.enum(LEAVER_CATEGORIES, "Choose why they are leaving"),
    reason: plainReason("the reason they are leaving"),
    /** HR's change to preset A's notice, for everyone on this ending; blank keeps the preset. */
    noticeDays: z
      .union([z.string(), z.number()])
      .optional()
      .transform((v, ctx): number | null => {
        if (v === undefined || v === "") return null;
        const n = typeof v === "number" ? v : Number(v.trim());
        if (!Number.isInteger(n) || n < 0 || n > MAX_NOTICE_DAYS) {
          ctx.addIssue({ code: "custom", message: noticeDaysMessage });
          return z.NEVER;
        }
        return n;
      }),
    noticeReason: z
      .union([plainReason("the reason the notice differs"), z.literal("")])
      .optional()
      .transform((v) => (v ? v : null)),
    /** The day notice is given; blank is today (or the last day once it has passed). */
    noticeOn: z
      .union([isoDateSchema, z.literal("")])
      .optional()
      .transform((v) => (v ? v : null)),
    /**
     * Whether unworked notice is paid in lieu; blank follows the leaving reason (not for a
     * resignation or a fixed-term or seasonal contract ending). A different choice needs the
     * notice reason.
     */
    noticeInLieu: z
      .union([z.enum(["yes", "no", ""]), z.boolean()])
      .optional()
      .transform((v): boolean | null =>
        v === true || v === "yes" ? true : v === false || v === "no" ? false : null,
      ),
    /** A redundancy's Labour Act s.20 points, confirmed by the person (never judged). */
    redundancyConfirmed: z
      .union([z.string(), z.boolean()])
      .optional()
      .transform((v) => v === true || v === "on" || v === "true"),
  })
  .superRefine((v, ctx) => {
    const changed = noticeChanged(v);
    if (changed && !v.noticeReason) {
      ctx.addIssue({
        code: "custom",
        message: "Say why the notice differs from the preset",
        path: ["noticeReason"],
      });
    }
    if (!changed && v.noticeReason) {
      ctx.addIssue({
        code: "custom",
        message: "Enter the notice days or the pay in lieu this reason is for",
        path: ["noticeDays"],
      });
    }
    if (v.noticeOn !== null && v.noticeOn > v.endDate) {
      ctx.addIssue({
        code: "custom",
        message: "Notice is given on or before the last working day",
        path: ["noticeOn"],
      });
    }
    if (v.category === "redundancy" && !v.redundancyConfirmed) {
      ctx.addIssue({
        code: "custom",
        message: "Confirm the three Labour Act s.20 points for a redundancy",
        path: ["redundancyConfirmed"],
      });
    }
    if (v.category !== "redundancy" && v.redundancyConfirmed) {
      ctx.addIssue({
        code: "custom",
        message: "The s.20 points are only for a redundancy",
        path: ["redundancyConfirmed"],
      });
    }
  });

export type EndEmploymentWithNoticeInput = z.output<typeof endEmploymentWithNoticeSchema>;

/** HR changed preset A's days, or pay in lieu from the leaving reason's default: a reason is due. */
export function noticeChanged(
  v: Pick<EndEmploymentWithNoticeInput, "noticeDays" | "noticeInLieu" | "category">,
): boolean {
  return (
    v.noticeDays !== null ||
    (v.noticeInLieu !== null && v.noticeInLieu !== inLieuByDefault(v.category))
  );
}

export const offboardingPolicySchema = z.object({
  probationNoticeDays: z
    .string("Enter the notice days during probation")
    .trim()
    .transform((v, ctx) => {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1 || n > MAX_PROBATION_NOTICE_DAYS) {
        ctx.addIssue({
          code: "custom",
          message: `Enter 1 to ${MAX_PROBATION_NOTICE_DAYS} working days`,
        });
        return z.NEVER;
      }
      return n;
    }),
  effectiveFrom: isoDateSchema,
});

// ---------------------------------------------------------------------------------------------
// Database refusals
// ---------------------------------------------------------------------------------------------

const problemSchema = z.object({
  worker_id: z.string(),
  name: z.string().nullable(),
  staff_id: z.string().nullable(),
  reason: z.string(),
});

function safeJson(text: string | null | undefined): unknown {
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

export function fromOffboardDbError(
  error: Pick<PostgrestError, "code" | "message" | "details">,
): never {
  switch (error.code) {
    case "42501":
      throw new MutationError("forbidden", "Your role can't make this change.");
    case "MLBU2": {
      const parsed = z.array(problemSchema).safeParse(safeJson(error.details));
      const problems = parsed.success
        ? parsed.data.map((p) => ({
            workerId: p.worker_id,
            name: p.name,
            staffId: p.staff_id,
            reason: p.reason,
          }))
        : [];
      throw new BulkRefusal(error.message, problems);
    }
    case "MLBU1":
    case "MLOB5":
    case "MLOB7":
      throw new MutationError("invalid", error.message, { workerIds: error.message });
    case "MLOB8":
      throw new MutationError("invalid", error.message, { noticeOn: error.message });
    case "MLBU3":
      throw new MutationError("invalid", error.message, { reason: error.message });
    case "MLBU4":
      throw new MutationError("invalid", error.message, { endDate: error.message });
    case "MLOB2":
      throw new MutationError("invalid", error.message, { category: error.message });
    case "MLOB3":
      throw new MutationError("invalid", error.message, { redundancyConfirmed: error.message });
    case "MLOB4":
      throw new MutationError("invalid", error.message, { noticeReason: error.message });
    case "MLOB6":
      throw new MutationError("invalid", error.message, {
        probationNoticeDays: error.message,
        effectiveFrom: error.message,
      });
    case "MLOB1":
    case "P0002":
      throw new MutationError("invalid", error.message);
  }
  throw new Error(`Database refused the change (${error.code})`);
}

// ---------------------------------------------------------------------------------------------
// The spec
// ---------------------------------------------------------------------------------------------

export interface EndedPerson {
  workerId: string;
  noticeDays: number;
  presetNoticeDays: number;
  noticeEndsOn: string;
  unworkedNoticeDays: number;
  noticeOutcome: NoticeOutcome;
  finalPayDueOn: string;
}

export interface EmploymentEnded {
  ended: number;
  endDate: string;
  noticeOn: string;
  people: EndedPerson[];
}

const endedSchema = z.object({
  ended: z.number(),
  end_date: z.string(),
  notice_on: z.string(),
  people: z.array(
    z.object({
      worker_id: z.string(),
      notice_days: z.number(),
      preset_notice_days: z.number(),
      notice_ends_on: z.string(),
      unworked_notice_days: z.number(),
      notice_outcome: z.enum(["worked", "in_lieu", "not_owed"]),
      final_pay_due_on: z.string(),
    }),
  ),
});

export const endEmploymentWithNoticeSpec: MutationSpec<
  typeof endEmploymentWithNoticeSchema,
  EmploymentEnded
> = {
  area: "people",
  module: "people",
  schema: endEmploymentWithNoticeSchema,
  roles: OFFBOARDERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: out, error } = await supabase.rpc("end_employment_with_notice", {
      p_organisation_id: organisationId,
      p_worker_ids: data.workerIds,
      p_end_date: data.endDate,
      p_category: data.category,
      p_reason: data.reason,
      // Null keeps preset A's days (the generated types don't mark the arguments nullable).
      p_notice_days: data.noticeDays as number,
      p_notice_reason: data.noticeReason as string,
      p_redundancy_confirmed: data.redundancyConfirmed,
      p_notice_on: data.noticeOn as string,
      p_notice_in_lieu: data.noticeInLieu as boolean,
    });
    if (error) fromOffboardDbError(error);
    const r = endedSchema.parse(out);
    return {
      ended: r.ended,
      endDate: r.end_date,
      noticeOn: r.notice_on,
      people: r.people.map((p) => ({
        workerId: p.worker_id,
        noticeDays: p.notice_days,
        presetNoticeDays: p.preset_notice_days,
        noticeEndsOn: p.notice_ends_on,
        unworkedNoticeDays: p.unworked_notice_days,
        noticeOutcome: p.notice_outcome,
        finalPayDueOn: p.final_pay_due_on,
      })),
    };
  },
  // The database writes `people.employment_ended` per person and `people.bulk_employment_ended`
  // for the batch, with the reason, in the same transaction; the row triggers audit the rest.
};

/**
 * Sets the probation notice of preset A from a date, tomorrow at the earliest (owner and HR packs,
 * Settings > Leavers; the table is written only through set_offboarding_policy).
 */
export const setOffboardingPolicySpec: MutationSpec<
  typeof offboardingPolicySchema,
  { id: string }
> = {
  area: "settings",
  module: "people",
  schema: offboardingPolicySchema,
  roles: ["owner", "super_admin", "hr"],
  run: async ({ supabase, organisationId, data }) => {
    const { data: id, error } = await supabase.rpc("set_offboarding_policy", {
      p_organisation_id: organisationId,
      p_probation_notice_days: data.probationNoticeDays,
      p_effective_from: data.effectiveFrom,
    });
    if (error) fromOffboardDbError(error);
    return { id: id! };
  },
};

// ---------------------------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------------------------

export interface OffboardingPolicy {
  id: string;
  probationNoticeDays: number;
  effectiveFrom: string;
  effectiveTo: string | null;
}

export async function loadOffboardingPolicies(
  supabase: Client,
  organisationId: string,
): Promise<OffboardingPolicy[]> {
  const { data, error } = await supabase
    .from("offboarding_policies")
    .select("id, probation_notice_days, effective_from, effective_to")
    .eq("organisation_id", organisationId)
    .order("effective_from", { ascending: false })
    .limit(100);
  if (error) throw new Error(`Could not read the offboarding preset (${error.code})`);
  return (data ?? []).map((r) => ({
    id: r.id,
    probationNoticeDays: r.probation_notice_days,
    effectiveFrom: r.effective_from,
    effectiveTo: r.effective_to,
  }));
}

/** The version in force on `day`, or null (preset A with 1 day's probation notice). */
export function offboardingPolicyOn(
  versions: readonly OffboardingPolicy[],
  day: string,
): OffboardingPolicy | null {
  return (
    versions.find(
      (v) => v.effectiveFrom <= day && (v.effectiveTo === null || v.effectiveTo >= day),
    ) ?? null
  );
}

/** The probation notice in force today: the company's, or 1 day. */
export async function probationNoticeDaysOn(
  supabase: Client,
  organisationId: string,
  day: string,
): Promise<{ policyId: string | null; days: number }> {
  const versions = await loadOffboardingPolicies(supabase, organisationId);
  const v = offboardingPolicyOn(versions, day);
  return { policyId: v?.id ?? null, days: v?.probationNoticeDays ?? DEFAULT_PROBATION_NOTICE_DAYS };
}

export interface WorkerNotice {
  noticeDays: number;
  /** The notice days not worked by the last day: what pay in lieu of notice covers. */
  unworkedDays: number;
  outcome: NoticeOutcome;
}

/**
 * The notice recorded when each worker's employment ended, for final pay: the latest ending whose
 * last day is the worker's last day now (money review M2: an ending later moved or undone on the
 * employee's page doesn't count). `endDates` is each worker's current last day.
 */
export async function loadOffboardingNotices(
  supabase: Client,
  organisationId: string,
  endDates: ReadonlyMap<string, string | null>,
): Promise<Map<string, WorkerNotice>> {
  const out = new Map<string, WorkerNotice>();
  const ids = [...endDates.entries()].filter(([, end]) => end !== null).map(([id]) => id);
  if (ids.length === 0) return out;
  // Only the columns members read (security review L1: never the reasons).
  const { data, error } = await supabase
    .from("worker_offboardings")
    .select("worker_id, end_date, notice_days, unworked_notice_days, notice_outcome, created_at")
    .eq("organisation_id", organisationId)
    .in("worker_id", ids.slice(0, 500))
    .order("created_at", { ascending: false })
    .limit(1000);
  // The final-pay form works without it (the days are typed): never block payroll on this read.
  if (error) return out;
  for (const r of data ?? []) {
    if (out.has(r.worker_id) || r.end_date !== endDates.get(r.worker_id)) continue;
    const outcome: NoticeOutcome =
      r.notice_outcome === "worked" || r.notice_outcome === "in_lieu"
        ? r.notice_outcome
        : "not_owed";
    out.set(r.worker_id, {
      noticeDays: r.notice_days,
      unworkedDays: r.unworked_notice_days,
      outcome,
    });
  }
  return out;
}

/**
 * Who among the leavers ended their current employment through the probation decision (slice
 * L2.18's end_probation_employment, which records no offboarding row), as the person reads them
 * (owner, admin and HR read decisions; People shown). Slice L2.20, money review L1: final pay
 * warns that notice in lieu was not pre-filled. Like the notices, it never blocks payroll: a read
 * that fails gives no one.
 */
export async function loadProbationEndedIds(
  supabase: Client,
  organisationId: string,
  startDates: ReadonlyMap<string, string | null>,
): Promise<Set<string>> {
  const out = new Set<string>();
  const ids = [...startDates.keys()].slice(0, 500);
  if (ids.length === 0) return out;
  const { data, error } = await supabase
    .from("probation_decisions")
    .select("worker_id, decision, decided_on")
    .eq("organisation_id", organisationId)
    .eq("decision", "ended")
    .in("worker_id", ids)
    .limit(1000);
  if (error) return out;
  const byWorker = new Map<string, ProbationDecisionFact[]>();
  for (const d of data ?? []) {
    const list = byWorker.get(d.worker_id) ?? [];
    list.push({ decision: d.decision, decidedOn: d.decided_on });
    byWorker.set(d.worker_id, list);
  }
  for (const [workerId, decisions] of byWorker) {
    if (endedInProbation(startDates.get(workerId) ?? null, decisions)) out.add(workerId);
  }
  return out;
}

/**
 * Who among `ids` is on a probation with no decision yet (slice L2.18: no confirmed or ended
 * decision), as the person reads them. Ending their employment is the probation's own decision,
 * made on the employee's page (security review M1; the database refuses it with MLOB7).
 */
export async function loadUndecidedProbationIds(
  ctx: Pick<MutationContext, "supabase" | "organisationId">,
  ids: readonly string[],
): Promise<Set<string>> {
  const out = new Set<string>();
  if (ids.length === 0) return out;
  const { data: probations, error } = await ctx.supabase
    .from("worker_probations")
    .select("id, worker_id")
    .eq("organisation_id", ctx.organisationId)
    .in("worker_id", [...ids]);
  if (error) throw new Error(`Could not read the probations (${error.code})`);
  if (!probations || probations.length === 0) return out;
  const { data: decided, error: decidedError } = await ctx.supabase
    .from("probation_decisions")
    .select("probation_id, decision")
    .eq("organisation_id", ctx.organisationId)
    .in(
      "probation_id",
      probations.map((p) => p.id),
    );
  if (decidedError) {
    throw new Error(`Could not read the probation decisions (${decidedError.code})`);
  }
  const done = new Set(
    (decided ?? [])
      .filter((d) => d.decision === "confirmed" || d.decision === "ended")
      .map((d) => d.probation_id),
  );
  for (const p of probations) if (!done.has(p.id)) out.add(p.worker_id);
  return out;
}

/** The message for people on an undecided probation (the database's MLOB7 says the same). */
export function probationRefusal(n: number): string {
  return `${n} of these people ${n === 1 ? "is" : "are"} on probation with no decision yet. End their employment on their page, under Probation.`;
}

// ---------------------------------------------------------------------------------------------
// The preview: notice, due dates and the final-pay estimate
// ---------------------------------------------------------------------------------------------

export interface OffboardPay {
  /** Net and gross of the estimated final payslip (prorated last pay plus the items below). */
  netKobo: Kobo;
  grossKobo: Kobo;
  leaveInLieuDays: number;
  leaveInLieuKobo: Kobo;
  noticeInLieuDays: number;
  noticeInLieuKobo: Kobo;
}

export interface OffboardPerson {
  workerId: string;
  name: string | null;
  staffId: string | null;
  startDate: string | null;
  refusal: string | null;
  futureShifts: number;
  leavePending: number;
  leaveApproved: number;
  serviceMonths: number;
  presetDays: number;
  noticeDays: number;
  noticeLabel: string;
  noticeEndsOn: string;
  /** The notice days not worked by the last day (paid in lieu when `outcome` is in_lieu). */
  unworkedDays: number;
  outcome: NoticeOutcome;
  /** On a probation with no decision yet: refused, ended on the employee's page instead. */
  probationUndecided: boolean;
  finalPayDueOn: string;
  /** For the roles that see pay, when the estimate could be worked out. */
  pay: OffboardPay | null;
}

export interface OffboardPlan {
  endDate: string;
  noticeOn: string;
  category: LeaverCategory;
  probationNoticeDays: number;
  policyId: string | null;
  people: OffboardPerson[];
  /** Whether the person sees pay (canReadPay and the Payroll area, with Payroll on). */
  showPay: boolean;
  /** The estimate couldn't be worked out (a refusal or a gap in the pay inputs). */
  payUnavailable: boolean;
  totals: { netKobo: Kobo; grossKobo: Kobo } | null;
  /** The pay date of the regular run of the last day's period, when Payroll is on. */
  regularPayDate: string | null;
}

const previewRow = z.object({
  worker_id: z.string(),
  name: z.string().nullable(),
  staff_id: z.string().nullable(),
  start_date: z.string().nullable(),
  future_shifts: z.number(),
  leave_pending: z.number(),
  leave_approved: z.number(),
  refusal: z.string().nullable(),
});

const payPrefillRow = z.object({
  worker_id: z.string(),
  basic_monthly_kobo: z.string().regex(/^\d+$/).nullable(),
  divisor_days: z.number().int().min(1),
  annual_working_days: z.number().int().min(200).max(366).optional(),
  leave: z
    .object({
      entitlement_days: z.number().int(),
      months_in_year: z.number().int(),
      taken_days: z.number().multipleOf(0.5),
      service_months: z.number().int(),
      paid_elsewhere_days: z.number().multipleOf(0.5).min(0).optional(),
      days: z.number().multipleOf(0.5),
      year: z.number().int(),
    })
    .nullable(),
  exempt_cap_kobo: z.string().regex(/^\d+$/),
  exempt_used_kobo: z.string().regex(/^\d+$/),
  other_run_item_types: z.array(z.enum(FINAL_PAY_ITEM_TYPES)).optional(),
});

async function payrollOn(supabase: Client, organisationId: string): Promise<boolean> {
  const { data } = await supabase
    .from("organisations")
    .select("payroll_enabled")
    .eq("id", organisationId)
    .maybeSingle();
  return data?.payroll_enabled === true;
}

const ESTIMATE_ID = (i: number) => `00000000-0000-4000-9000-${String(i + 1).padStart(12, "0")}`;

/** The final pay the engine works out for each person, as if they left on the last day. */
async function estimateFinalPay(
  ctx: ReadCtx,
  people: readonly OffboardPerson[],
  endDate: string,
): Promise<{
  byWorker: Map<string, OffboardPay>;
  totals: { netKobo: Kobo; grossKobo: Kobo };
  regularPayDate: string;
}> {
  const ids = people.map((p) => p.workerId);
  const [{ data: period, error: periodError }, { data: prefill, error: prefillError }] =
    await Promise.all([
      ctx.supabase.rpc("payroll_period", {
        p_organisation_id: ctx.organisationId,
        p_date: endDate,
      }),
      ctx.supabase.rpc("offboarding_pay_prefill", {
        p_organisation_id: ctx.organisationId,
        p_worker_ids: ids,
        p_end_date: endDate,
      }),
    ]);
  if (periodError || prefillError) throw new Error("The final-pay figures couldn't be read");
  const p = period?.[0];
  if (!p) throw new Error("No pay period for that day");
  const rows = z.array(payPrefillRow).parse(prefill ?? []);
  const personOf = new Map(people.map((x) => [x.workerId, x]));
  const items: RunAdjustment[] = [];
  const parts = new Map<string, Omit<OffboardPay, "netKobo" | "grossKobo">>();
  for (const r of rows) {
    const person = personOf.get(r.worker_id);
    if (!person) continue;
    // The final-pay run's own pre-fill and item rules (money review L2): LW.1's planFinalPayItem
    // with the cap and the cap already used, skipping an item type the worker already has on
    // another standing run (that run pays it).
    const pre: FinalPayPrefill = {
      workerId: r.worker_id,
      startDate: person.startDate ?? endDate,
      endDate,
      basicMonthlyKobo: r.basic_monthly_kobo === null ? null : toKobo(r.basic_monthly_kobo),
      divisorDays: r.divisor_days,
      annualWorkingDays: r.annual_working_days ?? DEFAULT_ANNUAL_WORKING_DAYS,
      leave: r.leave
        ? {
            entitlementDays: r.leave.entitlement_days,
            monthsInYear: r.leave.months_in_year,
            takenDays: r.leave.taken_days,
            serviceMonths: r.leave.service_months,
            paidElsewhereDays: r.leave.paid_elsewhere_days ?? 0,
            days: r.leave.days,
            year: r.leave.year,
          }
        : null,
      exemptCapKobo: toKobo(r.exempt_cap_kobo),
      exemptUsedKobo: toKobo(r.exempt_used_kobo),
      otherRunItemTypes: r.other_run_item_types ?? [],
    };
    const elsewhere = new Set<FinalPayItemType>(pre.otherRunItemTypes ?? []);
    const plan = (type: FinalPayItemType, days: number): Kobo => {
      if (pre.basicMonthlyKobo === null || days < 1 || elsewhere.has(type)) return 0n;
      const amount = finalPayDaysAmount(type, days, pre);
      if (amount === null || amount <= 0n) return 0n;
      const planned = planFinalPayItem(pre, {
        type,
        days,
        amountKobo: amount,
        partOfSettlement: false,
      });
      planned.lines.forEach((line) =>
        items.push({
          id: ESTIMATE_ID(items.length),
          workerId: r.worker_id,
          kind: "earning",
          label: line.label,
          amountKobo: line.amountKobo,
          pensionable: false,
          taxable: line.taxable,
          instalmentNumber: 1,
          instalmentCount: 1,
        }),
      );
      return amount;
    };
    const leaveDays = pre.leave?.days ?? 0;
    const leaveKobo = plan("leave_in_lieu", leaveDays);
    // Only the notice days not worked by the last day (money review H1).
    const noticeKobo =
      person.outcome === "in_lieu" ? plan("notice_in_lieu", person.unworkedDays) : 0n;
    parts.set(r.worker_id, {
      leaveInLieuDays: leaveKobo > 0n ? leaveDays : 0,
      leaveInLieuKobo: leaveKobo,
      noticeInLieuDays: noticeKobo > 0n ? person.unworkedDays : 0,
      noticeInLieuKobo: noticeKobo,
    });
  }
  const calc = await calculateRun(
    ctx.supabase,
    ctx.organisationId,
    {
      runId: null,
      periodStart: p.period_start,
      payDate: p.pay_date,
      ruleSetId: null,
      offCycle: { reason: "final_pay", workerIds: ids },
    },
    { endDates: new Map(ids.map((id) => [id, endDate])), extraAdjustments: items },
  );
  const byWorker = new Map<string, OffboardPay>();
  for (const w of calc.workers) {
    const part = parts.get(w.workerId) ?? {
      leaveInLieuDays: 0,
      leaveInLieuKobo: 0n,
      noticeInLieuDays: 0,
      noticeInLieuKobo: 0n,
    };
    byWorker.set(w.workerId, {
      ...part,
      netKobo: w.payslip.netKobo,
      grossKobo: w.payslip.grossKobo,
    });
  }
  return {
    byWorker,
    totals: { netKobo: calc.totals.netKobo, grossKobo: calc.totals.grossKobo },
    regularPayDate: p.pay_date,
  };
}

/**
 * Everything the card and the screen show before an ending: per person, what is left after the
 * last day, preset A's notice and the final-pay due date, and for the roles that see pay the
 * engine's estimate. Read as the person (the bulk end preview's own checks); nothing is saved.
 */
export async function planOffboard(
  ctx: PlanCtx,
  data: EndEmploymentWithNoticeInput,
  /** `pay: false` leaves the estimate out (the card's pin). */
  options: { pay?: boolean } = {},
): Promise<OffboardPlan> {
  const { data: raw, error } = await ctx.supabase.rpc("bulk_end_employment_preview", {
    p_organisation_id: ctx.organisationId,
    p_worker_ids: data.workerIds,
    p_end_date: data.endDate,
  });
  if (error) fromOffboardDbError(error);
  const rows = z.object({ end_date: z.string(), people: z.array(previewRow) }).parse(raw).people;
  const today = await organisationToday(ctx.supabase, ctx.organisationId);
  const noticeOn = data.noticeOn ?? defaultNoticeOn(today, data.endDate);
  const policy = await probationNoticeDaysOn(ctx.supabase, ctx.organisationId, noticeOn);
  const inLieu = data.noticeInLieu ?? inLieuByDefault(data.category);
  const undecided = await loadUndecidedProbationIds(
    ctx,
    rows.map((r) => r.worker_id),
  );
  const planned = rows.map((r) => {
    const prefill = noticePrefill(r.start_date ?? noticeOn, noticeOn, policy.days);
    const days = data.noticeDays ?? prefill.days;
    return { r, prefill, days, ends: noticeEndsOn(noticeOn, days) };
  });
  const due = finalPayDue(data.endDate, data.endDate);
  const people: OffboardPerson[] = planned
    .map(({ r, prefill, days, ends }) => {
      const unworked = unworkedNoticeDays(noticeOn, data.endDate, days);
      const onProbation = undecided.has(r.worker_id);
      const beforeStart = r.start_date !== null && r.start_date > noticeOn;
      return {
        workerId: r.worker_id,
        name: r.name,
        staffId: r.staff_id,
        startDate: r.start_date,
        refusal:
          r.refusal ??
          (onProbation
            ? "On probation with no decision yet: end their employment on their page, under Probation"
            : beforeStart
              ? "Notice can't be given before their start date"
              : null),
        futureShifts: r.future_shifts,
        leavePending: r.leave_pending,
        leaveApproved: r.leave_approved,
        serviceMonths: prefill.months,
        presetDays: prefill.days,
        noticeDays: days,
        noticeLabel: prefill.band.fromMonths === 0 ? "probation notice" : prefill.band.notice,
        noticeEndsOn: ends,
        unworkedDays: unworked,
        outcome: noticeOutcome(days, unworked, inLieu),
        probationUndecided: onProbation,
        finalPayDueOn: due?.dueOn ?? data.endDate,
        pay: null,
      };
    })
    .sort((a, b) => (a.name ?? "~").localeCompare(b.name ?? "~", "en", { sensitivity: "base" }));

  const access = options.pay !== false && ctx.role ? accessOf({ ...ctx, role: ctx.role }) : null;
  const showPay =
    access !== null &&
    canReadPay(access) &&
    canSeeArea(access, "payroll") &&
    (await payrollOn(ctx.supabase, ctx.organisationId));
  let payUnavailable = false;
  let totals: OffboardPlan["totals"] = null;
  let regularPayDate: string | null = null;
  const leaving = people.filter((p) => !p.refusal);
  if (showPay && ctx.role && leaving.length > 0) {
    try {
      const estimate = await estimateFinalPay({ ...ctx, role: ctx.role }, leaving, data.endDate);
      for (const p of people) p.pay = estimate.byWorker.get(p.workerId) ?? null;
      totals = estimate.totals;
      regularPayDate = estimate.regularPayDate;
    } catch (e) {
      // The ending can still be made; the final-pay run works it out. The name only.
      console.error("offboarding.estimate_failed:", e instanceof Error ? e.name : "unknown");
      payUnavailable = true;
    }
  }
  return {
    endDate: data.endDate,
    noticeOn,
    category: data.category,
    probationNoticeDays: policy.days,
    policyId: policy.policyId,
    people,
    showPay,
    payUnavailable,
    totals,
    regularPayDate,
  };
}

export const money = (k: Kobo) => formatNaira(k, { whole: k % 100n === 0n });

const dayCount = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;

/** "notice 1 week (5 days), 3 days paid in lieu" for a person on the card or the screen. */
export function noticeText(
  p: Pick<
    OffboardPerson,
    "noticeDays" | "presetDays" | "noticeLabel" | "outcome" | "noticeEndsOn" | "unworkedDays"
  >,
): string {
  if (p.noticeDays === 0) return "no notice";
  const preset =
    p.noticeDays === p.presetDays
      ? `notice ${p.noticeLabel === "probation notice" ? "during probation" : p.noticeLabel} (${dayCount(p.noticeDays)})`
      : `notice ${p.noticeDays} days (preset ${p.presetDays})`;
  if (p.outcome === "worked") return `${preset}, worked to ${formatDate(p.noticeEndsOn)}`;
  return p.outcome === "in_lieu"
    ? `${preset} to ${formatDate(p.noticeEndsOn)}, ${dayCount(p.unworkedDays)} not worked, paid in lieu`
    : `${preset} to ${formatDate(p.noticeEndsOn)}, ${dayCount(p.unworkedDays)} not worked, not paid in lieu`;
}
