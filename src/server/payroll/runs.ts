import "server-only";

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { addDays, formatDate } from "@/lib/dates";
import { DEDUCTION_BASIS_IDS, DEDUCTION_BASIS_REFUSED } from "@/lib/payroll/deduction-basis";
import { OWN_PAY_MESSAGE } from "@/lib/payroll/own-pay";
import { formatLeaveRange } from "@/lib/leave/requests";
import { formatNaira, parseNairaToKobo, toKobo, type Kobo } from "@/lib/money";
import { PAYROLL_CONFIRMATION_MESSAGE, PAYROLL_READERS } from "@/lib/pay-access";
import { hasPersonalNumber, PERSONAL_NUMBER_MESSAGE } from "@/lib/personal-number";
import type { RunAdjustment, RunTotals } from "@/lib/payroll/run";
import { OFF_CYCLE_REASONS, runTitle, type OffCycleReason } from "@/lib/payroll/run-format";
import { chunkIds } from "@/lib/payroll/anomaly-filters";
import { problemWords } from "@/lib/payroll/problem-words";
import {
  broughtBackRows,
  broughtBackSentence,
  leftOutRows,
  leftOutSentence,
  runPeopleCardRows,
  type BroughtBackPerson,
  type LeftOutPerson,
} from "@/lib/payroll/left-out";
import {
  addAgainRows,
  notBackRows,
  summariseDiscard,
  type DiscardedAdjustment,
} from "@/lib/payroll/discard";
import { subscriptionReadOnly } from "@/server/billing/subscription-status";
import { areaHiddenMessage, hasAnyPack, type Access } from "@/lib/access";
import {
  nothingDueRows,
  nothingDueSentence,
  type NothingDuePerson,
} from "@/lib/payroll/nothing-due";
import type { ManagerRole, Role } from "@/lib/roles";
import type { CapabilityPreview } from "@/server/capabilities/types";
import { MutationError, type MutationContext, type MutationSpec } from "@/server/identity/mutate";
import { byCreatedAt, idParts, readAllById, readParts } from "@/server/supabase/read-all";
import type { Database } from "@/types/db";

import { loadNothingDue } from "./nothing-due";
import {
  loadBroughtBack,
  loadExcludedWorkerIds,
  loadLeftOut,
  loadPaidOutside,
  refuseSettledCycle,
} from "./pay-exclusions";
import { rotaChangedMessage } from "./office-pay";
import { calculateRun, checkInputsForApproval, saveCalculation, type RunCalculation } from "./run";
import { loadLastPostedRun, loadRun, type PayrollRunRow } from "./run-data";
import { refuseBarred } from "./run-deciders";

/**
 * The payroll run's writes (slices 5.2 and 5.3; docs/PHASE_5.md "Roles and access"): owner and hr
 * prepare, recalculate, adjust, acknowledge and submit; owner and finance return or approve a
 * submitted run, never someone who prepared or changed it (rule 10, checked in SQL against
 * private.payroll_run_touchers). Admins, ops managers and line managers see nothing. Every write
 * is one SQL function called as the user, which checks the role again; the calculation runs here
 * on the server and is saved with `save_payroll_results` (the secret key), never sent by the
 * client. Approval first re-gathers the inputs on the server and records their hash
 * (`checkInputsForApproval`); the database refuses an approval whose inputs changed. Every money
 * write has a preview (src/server/capabilities/payroll-previews.ts). Module: payroll.
 */

type Client = SupabaseClient<Database>;

export { PAYROLL_READERS };
export const PAYROLL_PREPARERS = [
  "owner",
  "super_admin",
  "hr",
] as const satisfies readonly ManagerRole[];
export const PAYROLL_APPROVERS = [
  "owner",
  "super_admin",
  "finance",
] as const satisfies readonly ManagerRole[];

export function canPreparePayroll(who: Access | Role): boolean {
  return hasAnyPack(who, PAYROLL_PREPARERS);
}

export function canDecidePayroll(who: Access | Role): boolean {
  return hasAnyPack(who, PAYROLL_APPROVERS);
}

const reload = "Reload the page and try again";
const isoDate = z.iso.date("Choose a date");
const text = (max: number, what: string) => {
  const message = `${what} in up to ${max} characters, with no web addresses`;
  return (
    z
      .string(message)
      .trim()
      .min(1, message)
      .max(max, message)
      .refine((v) => !/[\u0001-\u001f\u007f-\u009f<>]/.test(v), message)
      .refine((v) => !/(:\/\/|www\.)/i.test(v), message)
      // Rule 9, as the database's private.has_personal_number (slice 5.7b, security review M1).
      .refine((v) => !hasPersonalNumber(v), PERSONAL_NUMBER_MESSAGE)
  );
};
const checkbox = z
  .string()
  .optional()
  .transform((v) => v === "on" || v === "true");

export const runIdSchema = z.object({ runId: z.uuid(reload) });

export const createRunSchema = z.object({
  periodStart: isoDate,
  payDate: z
    .union([isoDate, z.literal("")])
    .optional()
    .transform((v) => (v ? v : null)),
});

const amountMessage = "Enter an amount above ₦0, like 15000 or 15,000.50";

export const adjustmentSchema = z
  .object({
    runId: z.uuid(reload),
    workerId: z.uuid("Choose a worker"),
    kind: z.enum(["earning", "deduction"], "Choose an earning or a deduction"),
    label: text(80, "Name the item"),
    amount: z
      .string(amountMessage)
      .trim()
      .transform((v, ctx): Kobo => {
        try {
          const kobo = parseNairaToKobo(v);
          if (kobo <= 0n || kobo > 100_000_000_000n) throw new RangeError("out of range");
          return kobo;
        } catch {
          ctx.addIssue({ code: "custom", message: amountMessage });
          return z.NEVER;
        }
      }),
    pensionable: checkbox,
    instalments: z.coerce
      .number("Instalments are 1 to 60")
      .int("Instalments are 1 to 60")
      .min(1, "Instalments are 1 to 60")
      .max(60, "Instalments are 1 to 60")
      .default(1),
    /**
     * Slice 5.10 (money review round 2, L4): a recurring allowance, regular monthly pay in NSITF's
     * base. Only an earning over 2 or more instalments; a bonus or arrears in instalments isn't.
     */
    regular: checkbox,
    /** Deductions only: what it repays (owner answer 2). */
    deductionBasis: z.preprocess(
      (v) => (typeof v === "string" && v.trim() === "" ? null : v),
      z.enum(DEDUCTION_BASIS_IDS, "Say what the deduction is for").nullable().default(null),
    ),
    reason: text(500, "Give a reason"),
  })
  .superRefine((v, ctx) => {
    if (v.kind === "deduction" && v.deductionBasis === null) {
      ctx.addIssue({
        code: "custom",
        path: ["deductionBasis"],
        message: "Say what the deduction is for",
      });
    }
    if (v.kind === "deduction" && v.deductionBasis === "loss_damage_discipline") {
      ctx.addIssue({ code: "custom", path: ["deductionBasis"], message: DEDUCTION_BASIS_REFUSED });
    }
    if (v.regular && (v.kind !== "earning" || v.instalments < 2)) {
      ctx.addIssue({
        code: "custom",
        path: ["regular"],
        message: "Only an earning over 2 or more instalments is a recurring allowance",
      });
    }
  });

const OFF_CYCLE_REASON_IDS = Object.keys(OFF_CYCLE_REASONS).filter((r) => r !== "weekly") as [
  OffCycleReason,
  ...OffCycleReason[],
];

/** "New off-cycle run" (slice 5.7b): chosen workers, a reason, a period and a pay date. */
export const createOffCycleRunSchema = z.object({
  periodStart: isoDate,
  payDate: isoDate,
  reason: z.enum(OFF_CYCLE_REASON_IDS, "Choose why this run is off-cycle"),
  note: text(500, "Give a reason"),
  workerIds: z
    .array(z.uuid("Choose workers from the list"), "Choose at least one worker")
    .min(1, "Choose at least one worker")
    .max(200, "Choose 200 workers or fewer")
    .transform((ids) => [...new Set(ids)].sort()),
});

export const discardOffCycleRunSchema = z.object({
  runId: z.uuid(reload),
  reason: text(500, "Give a reason"),
});

export const carryInstalmentSchema = z.object({
  runId: z.uuid(reload),
  seriesId: z.uuid(reload),
});

export const removeAdjustmentSchema = z.object({
  adjustmentId: z.uuid(reload),
  reason: text(500, "Give a reason"),
});

export const acknowledgeSchema = z.object({
  runId: z.uuid(reload),
  anomalyIds: z
    .array(z.uuid(reload), "Choose at least one")
    .min(1, "Choose at least one")
    .max(5000)
    .transform((ids) => [...new Set(ids)]),
  /** Slice PR.1: one optional note for everything acknowledged together (kept on the audit row). */
  note: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    text(500, "Keep the note").optional(),
  ),
});

/** Review M1: the refusal while the company is read-only, on screen and in the database (MLSU1). */
export const DISCARD_READ_ONLY_MESSAGE =
  "Keep this draft: a new run can't be prepared until the subscription is paid.";

/** Slice PR.1 (owner, 13 Dec 2026): discard a regular run's draft, with a reason. */
export const discardRegularRunSchema = z.object({
  runId: z.uuid(reload),
  reason: text(500, "Give a reason"),
});

export const returnRunSchema = z.object({
  runId: z.uuid(reload),
  reason: text(500, "Say why"),
});

/** Rule 10's refusal, as the approver reads it. */
export const TWO_PERSON_MESSAGE =
  "You prepared or changed this run, so a different person must approve it. Entering a worker's rent or tax records counts as changing it. Ask Finance or another owner.";

/** The refusal when the inputs changed after the run was worked out (decision 7). */
export const INPUTS_CHANGED_MESSAGE =
  "Something this run was worked out from has changed since (a timesheet day, a pay rate, leave or bank details). Return it to HR to recalculate.";

/** Database refusals in plain English. */
export function fromPayrollRunDbError(error: Pick<PostgrestError, "code" | "message">): never {
  if (error.code === "MLPRE") throw new MutationError("invalid", TWO_PERSON_MESSAGE);
  // CR.2 (owner, 3 Dec 2026): Finance a super admin gave waits for an owner's confirmation.
  if (error.code === "MLCR6") throw new MutationError("forbidden", PAYROLL_CONFIRMATION_MESSAGE);
  if (error.code === "MLAR1") throw new MutationError("forbidden", areaHiddenMessage("payroll"));
  // Slice MC.1 (owner decision, 5 Dec 2026): never one's own pay items or off-cycle run.
  if (error.code === "MLPOW") {
    throw new MutationError("forbidden", "This is your own pay, so someone else must change it.");
  }
  if (error.code === "MLPOA") throw new MutationError("invalid", OWN_PAY_MESSAGE);
  // CR.4 (money review M2): roles that hide Payroll leave nobody else to approve the run. The
  // database names the owners who can fix it.
  if (error.code === "MLAR2") throw new MutationError("invalid", error.message);
  if (error.code === "42501") {
    throw new MutationError(
      "forbidden",
      "Your role can't do this in payroll. HR or the owner prepares; Finance or the owner decides.",
    );
  }
  // A column check refused the text: the only one a form can reach is the personal-number rule.
  if (error.code === "23514") throw new MutationError("invalid", `${PERSONAL_NUMBER_MESSAGE}.`);
  if (error.code === "P0002")
    throw new MutationError("invalid", problemWords(`${error.message} Reload the page.`));
  if (
    /^MLPR[46ABCDF]$/.test(error.code) ||
    /^MLOC[1-9A]$/.test(error.code) ||
    // Slice 5.9c: final-pay items (MLTB8 a final pay waits for the adviser engine; MLTB9 an
    // earning is taxed unless it is a final-pay item's exempt row).
    /^MLTB[1-9]$/.test(error.code) ||
    // Slice LW.1: set-off on a final payslip (MLSX6 and MLSX7 at approval), a deduction's basis
    // (MLSX9). MLSO1 to MLSO7 are self-onboarding's.
    /^MLSX[1-9F]$/.test(error.code) ||
    // Slice PR.1: discarding a regular draft (MLRG1 to MLRG5; MLSU1 while read-only, review M1).
    /^MLRG[1-5]$/.test(error.code) ||
    // Slice 12.4: someone not paid through Metalira in this pay cycle.
    // Or whose cycle was settled outside.
    error.code === "MLNP7" ||
    error.code === "MLNP9" ||
    error.code === "MLSU1" ||
    error.code === "22023"
  ) {
    throw new MutationError("invalid", problemWords(error.message));
  }
  throw new Error(`Database refused the change (${error.code})`);
}

export async function draftRun(
  supabase: Client,
  organisationId: string,
  runId: string,
): Promise<PayrollRunRow> {
  const run = await loadRun(supabase, organisationId, runId);
  if (!run) throw new MutationError("invalid", "That payroll run wasn't found. Reload the page.");
  if (run.status !== "draft") {
    throw new MutationError("invalid", "This run isn't a draft, so it can't change.");
  }
  if (run.discardedAt) {
    throw new MutationError("invalid", "This run was discarded, so it can't change.");
  }
  return run;
}

export const targetOf = (run: PayrollRunRow) => ({
  runId: run.id,
  periodStart: run.periodStart,
  payDate: run.payDate,
  ruleSetId: run.ruleSetId,
});

/**
 * Recalculates a draft and saves it over the old results. `planned` is a calculation already made
 * for this run (Lira's recalculate card, role parity Finance): the figures the card showed and
 * pinned are the figures saved. Without it, the run is worked out here.
 */
export async function recalculateAndSave(
  ctx: Pick<MutationContext, "supabase" | "organisationId" | "userId">,
  run: PayrollRunRow,
  planned?: RunCalculation,
): Promise<RunCalculation> {
  const calc = planned ?? (await calculateRun(ctx.supabase, ctx.organisationId, targetOf(run)));
  if (
    run.kind === "regular" ||
    (run.offCycleReason !== null && OFF_CYCLE_REASONS[run.offCycleReason].fullPay)
  ) {
    await refuseSettledCycle(
      ctx.supabase,
      ctx.organisationId,
      { start: run.periodStart, end: run.periodEnd },
      calc.workers.map((w) => w.workerId),
      run.kind === "regular" ? "regular" : "off_cycle",
    );
  }
  try {
    await saveCalculation(ctx.organisationId, run.id, ctx.userId, calc);
  } catch (error) {
    const e = error as { code?: string; detail?: string };
    if (e.code === "MLPRC" && run.kind === "off_cycle") {
      // Slice 5.7b: the regular draft of the period still holds the worker's days.
      throw new MutationError(
        "invalid",
        "Another payslip already pays some of these days. If the worker is on this period's regular run, recalculate that run first (it then leaves them out), then recalculate this one.",
      );
    }
    if (
      e.code &&
      (/^MLPR[CD]$/.test(e.code) || /^MLOC[5-9]$/.test(e.code) || /^MLNP[79]$/.test(e.code))
    ) {
      throw new MutationError("invalid", e.detail ?? "The run changed. Reload the page.");
    }
    if (e.code === "MLPR6") {
      // The database refused figures the engine produced: nothing was saved.
      throw new MutationError(
        "invalid",
        `The new figures didn't pass the database's payroll checks, so nothing was saved (${e.detail ?? "invariant"}). Reload and recalculate; if it happens again, tell Metalira support.`,
      );
    }
    throw error;
  }
  return calc;
}

// ---------------------------------------------------------------------------
// Previews (the confirm step; the registry's preview)
// ---------------------------------------------------------------------------

const money = (k: Kobo) => formatNaira(k, { whole: k % 100n === 0n });

function totalsChanges(before: RunTotals | null, after: RunTotals): CapabilityPreview["changes"] {
  const row = (label: string, pick: (t: RunTotals) => Kobo) => ({
    label,
    ...(before ? { before: money(pick(before)) } : {}),
    after: money(pick(after)),
  });
  return [
    {
      label: "Workers",
      ...(before ? { before: String(before.workerCount) } : {}),
      after: String(after.workerCount),
    },
    row("Gross pay", (t) => t.grossKobo),
    row("PAYE", (t) => t.payeKobo),
    row("Employee pension", (t) => t.pensionEmployeeKobo),
    row("Net pay", (t) => t.netKobo),
    row("Employer cost", (t) => t.employerCostKobo),
  ];
}

/** "2 to fix and 5 to check", or "nothing to fix or check". */
const problemsText = (calc: RunCalculation) => {
  const fix = calc.anomalies.filter((a) => a.severity === "blocking").length;
  const check = calc.anomalies.length - fix;
  return fix + check === 0 ? "nothing to fix or check" : `${fix} to fix and ${check} to check`;
};

export async function previewCreateRun(
  ctx: Pick<MutationContext, "supabase" | "organisationId">,
  data: z.output<typeof createRunSchema>,
): Promise<CapabilityPreview> {
  return (await planCreateRun(ctx, data)).preview;
}

/**
 * "Prepare the run" worked out once, nothing saved: the preview and the hash of the inputs it was
 * worked out from. Lira's prepare card (docs/LIRA.md, slice L2.6) pins both, so Confirm refuses
 * when anything the figures depend on moved after the card was shown.
 */
export async function planCreateRun(
  ctx: Pick<MutationContext, "supabase" | "organisationId">,
  data: z.output<typeof createRunSchema>,
): Promise<{ preview: CapabilityPreview; inputsSha256: string; totals: RunTotals }> {
  const { data: period, error } = await ctx.supabase.rpc("payroll_period", {
    p_organisation_id: ctx.organisationId,
    p_date: data.periodStart,
  });
  if (error) fromPayrollRunDbError(error);
  const p = period?.[0];
  if (!p || p.period_start !== data.periodStart) {
    throw new MutationError("invalid", "Choose a pay period by its first day.");
  }
  const payDate = data.payDate ?? p.pay_date;
  // Slice 5.7a (money review H1): a period whose regular run was reversed carries that run's
  // adjustments into the new run, so the preview works them in too.
  // Slice 12.4: never those of someone paid outside Metalira in this cycle (as create_payroll_run).
  const [reversed, notPaidHere] = await Promise.all([
    reversedRunAdjustments(ctx.supabase, ctx.organisationId, p.period_start),
    loadExcludedWorkerIds(ctx.supabase, ctx.organisationId, p.period_start),
  ]);
  const carried = reversed.filter((a) => !notPaidHere.has(a.workerId));
  const calc = await calculateRun(
    ctx.supabase,
    ctx.organisationId,
    {
      runId: null,
      periodStart: p.period_start,
      payDate,
      ruleSetId: null,
    },
    carried.length > 0 ? { extraAdjustments: carried } : {},
  );
  await refuseSettledCycle(
    ctx.supabase,
    ctx.organisationId,
    { start: p.period_start, end: p.period_end },
    calc.workers.map((w) => w.workerId),
    "regular",
  );
  const last = await loadLastPostedRun(ctx.supabase, ctx.organisationId, p.period_start);
  const range = formatLeaveRange(p.period_start, p.period_end);
  const preview: CapabilityPreview = {
    summary: `Prepares ${range} for ${calc.totals.workerCount} ${calc.totals.workerCount === 1 ? "worker" : "workers"}, paid ${formatDate(payDate)}, with ${calc.ruleSet.name}: net pay ${money(calc.totals.netKobo)}, ${problemsText(calc)}.${carried.length > 0 ? ` ${carried.length} ${carried.length === 1 ? "adjustment comes" : "adjustments come"} across from the reversed run of this period.` : ""} ${last ? `Compared with ${formatLeaveRange(last.periodStart, last.periodEnd)}.` : "No earlier posted run to compare with."}${peopleSentence(calc)}`,
    ...withPeople(totalsChanges(last?.totals ?? null, calc.totals), calc),
  };
  return { preview, inputsSha256: calc.inputsSha256, totals: calc.totals };
}

/** "New off-cycle run": the run worked out for the chosen workers, nothing saved. */
export async function previewCreateOffCycleRun(
  ctx: Pick<MutationContext, "supabase" | "organisationId">,
  data: z.output<typeof createOffCycleRunSchema>,
): Promise<CapabilityPreview> {
  const { data: period, error } = await ctx.supabase.rpc("payroll_period", {
    p_organisation_id: ctx.organisationId,
    p_date: data.periodStart,
  });
  if (error) fromPayrollRunDbError(error);
  const p = period?.[0];
  if (!p || p.period_start !== data.periodStart) {
    throw new MutationError("invalid", "Choose a pay period by its first day.");
  }
  // The checks create_off_cycle_run makes (MLOC1, MLOC2 and the pay date), so the preview never
  // shows a run the database would refuse (security review L2).
  const later = data.reason === "correction" || data.reason === "one_off";
  if (data.payDate < p.period_start || (!later && data.payDate > addDays(p.period_end, 45))) {
    throw new MutationError(
      "invalid",
      "The pay date falls in the period or up to 45 days after it (any later date for a correction or one-off payment). For an older pay period, use a one-off payment.",
    );
  }
  const rows = await readParts(idParts(data.workerIds), async (some) => {
    const { data: picked, error: workerError } = await ctx.supabase
      .from("workers")
      .select("id, start_date, end_date")
      .eq("organisation_id", ctx.organisationId)
      .in("id", some);
    if (workerError) fromPayrollRunDbError(workerError);
    return picked ?? [];
  });
  if (rows.length !== data.workerIds.length) {
    throw new MutationError("invalid", "Some of those workers aren't in this company.");
  }
  if (
    rows.some(
      (w) =>
        !(w.start_date <= p.period_end && (w.end_date === null || w.end_date >= p.period_start)),
    )
  ) {
    throw new MutationError(
      "invalid",
      "Every worker on the run must be employed on some day of the period.",
    );
  }
  if (
    data.reason === "final_pay" &&
    rows.some((w) => !w.end_date || w.end_date < p.period_start || w.end_date > p.period_end)
  ) {
    throw new MutationError(
      "invalid",
      "A final pay needs each worker's last day inside the period. Set the end date on their page first.",
    );
  }
  // Slice 12.4: refused here as create_off_cycle_run's guard refuses it (MLNP7).
  const notPaidHere = await loadExcludedWorkerIds(ctx.supabase, ctx.organisationId, p.period_start);
  if (data.workerIds.some((id) => notPaidHere.has(id))) {
    throw new MutationError(
      "invalid",
      "Someone you chose isn't paid through Metalira in this pay period. Leave them out, or say on their page that they're paid here again.",
    );
  }
  if (OFF_CYCLE_REASONS[data.reason].fullPay) {
    await refuseSettledCycle(
      ctx.supabase,
      ctx.organisationId,
      { start: p.period_start, end: p.period_end },
      data.workerIds,
      "off_cycle",
    );
  }
  const calc = await calculateRun(ctx.supabase, ctx.organisationId, {
    runId: null,
    periodStart: p.period_start,
    payDate: data.payDate,
    ruleSetId: null,
    offCycle: { reason: data.reason, workerIds: data.workerIds },
  });
  const what = OFF_CYCLE_REASONS[data.reason];
  const chosen = data.workerIds.length;
  const range = formatLeaveRange(p.period_start, p.period_end);
  const body = what.fullPay
    ? `net pay ${money(calc.totals.netKobo)} for ${calc.totals.workerCount} of ${chosen} ${chosen === 1 ? "worker" : "workers"}, ${problemsText(calc)}`
    : `nothing is paid until you add the one-off earnings, each with a reason, on the Earnings step`;
  return {
    summary: `Prepares an off-cycle run (${what.label.toLowerCase()}) for ${range}, paid ${formatDate(data.payDate)}, with ${calc.ruleSet.name}: ${body}. It has its own payslips and bank file, and a different person in Finance must approve it.${peopleSentence(calc)}`,
    ...withPeople(totalsChanges(null, calc.totals), calc),
  };
}

/** "Discard": what the draft would have paid, which nobody is paid. */
export async function previewDiscardOffCycleRun(
  ctx: Pick<MutationContext, "supabase" | "organisationId">,
  data: z.output<typeof discardOffCycleRunSchema>,
): Promise<CapabilityPreview> {
  const run = await draftRun(ctx.supabase, ctx.organisationId, data.runId);
  if (run.kind !== "off_cycle") {
    throw new MutationError("invalid", "Only an off-cycle run is discarded.");
  }
  const t = run.totals;
  return {
    summary: `Discards ${runTitle(run)}: its draft payslips (net pay ${money(t.netKobo)} to ${t.workerCount} ${t.workerCount === 1 ? "worker" : "workers"}) and one-off items are removed and nobody is paid by it. The run stays listed as discarded, with your reason.`,
    changes: [
      { label: "Net pay", before: money(t.netKobo), after: money(0n) },
      { label: "Status", before: "Draft", after: "Discarded" },
    ],
  };
}

/**
 * The adjustments of the period's latest reversed regular run (slice 5.7a), which
 * create_payroll_run carries into the period's new run (workers employed in the period; the
 * database filters again).
 */
async function reversedRunAdjustments(
  supabase: Client,
  organisationId: string,
  periodStart: string,
): Promise<RunAdjustment[]> {
  const { data: runs, error } = await supabase
    .from("payroll_runs")
    .select("id")
    .eq("organisation_id", organisationId)
    .eq("kind", "regular")
    .eq("status", "reversed")
    .eq("period_start", periodStart)
    .order("created_at", { ascending: false })
    .limit(1);
  if (error) fromPayrollRunDbError(error);
  const runId = runs?.[0]?.id;
  if (!runId) return [];
  const { data: rows, error: adjError } = await readAllById(() =>
    supabase
      .from("payroll_adjustments")
      .select(
        "id, worker_id, kind, label, amount_kobo::text, pensionable, taxable, instalment_number, instalment_count, corrects_payslip_id, regular",
      )
      .eq("organisation_id", organisationId)
      .eq("run_id", runId),
  );
  if (adjError) fromPayrollRunDbError(adjError);
  return (
    (rows ?? []) as unknown as {
      id: string;
      worker_id: string;
      kind: string;
      label: string;
      amount_kobo: string;
      pensionable: boolean;
      taxable: boolean;
      instalment_number: number;
      instalment_count: number;
      corrects_payslip_id: string | null;
      regular: boolean;
    }[]
  ).map((a) => ({
    correctsPayslipId: a.corrects_payslip_id,
    id: a.id,
    workerId: a.worker_id,
    kind: a.kind === "deduction" ? "deduction" : "earning",
    label: a.label,
    amountKobo: toKobo(a.amount_kobo),
    pensionable: a.pensionable,
    taxable: a.taxable,
    instalmentNumber: a.instalment_number,
    instalmentCount: a.instalment_count,
    ...(a.regular ? { regular: true } : {}),
  }));
}

interface RunPeople {
  /** Slice PS.2: left before the cycle with nothing due, so not on the run. */
  nothingDue: readonly NothingDuePerson[];
  leftOut: readonly LeftOutPerson[];
  broughtBack: readonly BroughtBackPerson[];
}

/** Slice 12.4: who a run leaves out and who is back on it, in a preview's sentence. */
function peopleSentence(p: RunPeople): string {
  return (
    leftOutSentence(p.leftOut) +
    nothingDueSentence(p.nothingDue) +
    broughtBackSentence(p.broughtBack)
  );
}

/** And in its rows: by name with the reasons on screen, one short row each on a Lira card. */
function withPeople(
  changes: CapabilityPreview["changes"],
  p: RunPeople,
): Pick<CapabilityPreview, "changes" | "cardChanges"> {
  const left = nothingDueRows(p.nothingDue);
  const short = [...runPeopleCardRows(p.leftOut, p.broughtBack), ...left];
  return short.length === 0
    ? { changes }
    : {
        changes: [
          ...changes,
          ...leftOutRows(p.leftOut),
          ...left,
          ...broughtBackRows(p.broughtBack),
        ],
        cardChanges: [...changes, ...short],
      };
}

export async function previewRecalculate(
  ctx: Pick<MutationContext, "supabase" | "organisationId">,
  data: z.output<typeof runIdSchema>,
): Promise<CapabilityPreview> {
  const run = await draftRun(ctx.supabase, ctx.organisationId, data.runId);
  const calc = await calculateRun(ctx.supabase, ctx.organisationId, targetOf(run));
  const same = calc.inputsSha256 === run.inputsSha256;
  return {
    summary: `${same ? "Nothing in the inputs changed since the last calculation." : "The inputs changed since the last calculation."} Net pay ${money(run.totals.netKobo)} becomes ${money(calc.totals.netKobo)} for ${calc.totals.workerCount} workers; ${problemsText(calc)}.${peopleSentence(calc)}`,
    ...withPeople(totalsChanges(run.calculatedAt ? run.totals : null, calc.totals), calc),
  };
}

function workerNet(calc: RunCalculation, workerId: string): Kobo | null {
  return calc.workers.find((w) => w.workerId === workerId)?.payslip.netKobo ?? null;
}

export async function previewAddAdjustment(
  ctx: Pick<MutationContext, "supabase" | "organisationId">,
  data: z.output<typeof adjustmentSchema>,
): Promise<CapabilityPreview> {
  const run = await draftRun(ctx.supabase, ctx.organisationId, data.runId);
  const options = { workerIds: [data.workerId], itfApplies: run.itfApplies };
  const extra = {
    id: "00000000-0000-4000-8000-000000000000",
    workerId: data.workerId,
    kind: data.kind,
    label: data.label,
    amountKobo: data.amount,
    pensionable: data.kind === "earning" && data.pensionable,
    taxable: data.kind === "earning",
    instalmentNumber: 1,
    instalmentCount: data.instalments,
    ...(data.regular ? { regular: true } : {}),
  } as const;
  const [before, after] = await Promise.all([
    calculateRun(ctx.supabase, ctx.organisationId, targetOf(run), options),
    calculateRun(ctx.supabase, ctx.organisationId, targetOf(run), {
      ...options,
      extraAdjustments: [extra],
    }),
  ]);
  const b = workerNet(before, data.workerId);
  const a = workerNet(after, data.workerId);
  const what = data.kind === "earning" ? "an earning" : "a deduction";
  return {
    summary: `Adds ${what} of ${money(data.amount)} (${data.label}${data.instalments > 1 ? `, 1 of ${data.instalments}` : ""}): this worker's net pay ${b === null ? "can't be worked out yet" : money(b)} becomes ${a === null ? "something that can't be worked out" : money(a)}. The run is recalculated.`,
    changes: [
      {
        label: "Net pay",
        ...(b !== null ? { before: money(b) } : {}),
        after: a === null ? "Can't be worked out" : money(a),
      },
    ],
  };
}

export async function previewRemoveAdjustment(
  ctx: Pick<MutationContext, "supabase" | "organisationId">,
  data: z.output<typeof removeAdjustmentSchema>,
): Promise<CapabilityPreview> {
  const { data: adj, error } = await ctx.supabase
    .from("payroll_adjustments")
    .select("id, run_id, worker_id, label, final_pay_item_id")
    .eq("organisation_id", ctx.organisationId)
    .eq("id", data.adjustmentId)
    .maybeSingle();
  if (error) fromPayrollRunDbError(error);
  if (!adj) throw new MutationError("invalid", "That adjustment wasn't found. Reload the page.");
  const run = await draftRun(ctx.supabase, ctx.organisationId, adj.run_id);
  // Slice 5.9c: removing a final-pay item's row removes the whole item (both parts of a split).
  let without = [adj.id];
  if (adj.final_pay_item_id) {
    const { data: rows, error: rowsError } = await ctx.supabase
      .from("payroll_adjustments")
      .select("id")
      .eq("organisation_id", ctx.organisationId)
      .eq("final_pay_item_id", adj.final_pay_item_id);
    if (rowsError) fromPayrollRunDbError(rowsError);
    without = [...new Set([adj.id, ...(rows ?? []).map((r) => r.id)])];
  }
  const options = { workerIds: [adj.worker_id], itfApplies: run.itfApplies };
  const [before, after] = await Promise.all([
    calculateRun(ctx.supabase, ctx.organisationId, targetOf(run), options),
    calculateRun(ctx.supabase, ctx.organisationId, targetOf(run), {
      ...options,
      withoutAdjustmentIds: without,
    }),
  ]);
  const b = workerNet(before, adj.worker_id);
  const a = workerNet(after, adj.worker_id);
  return {
    summary: `Removes ${adj.final_pay_item_id && without.length > 1 ? `the whole final-pay item (${without.length} lines)` : adj.label}: this worker's net pay ${b === null ? "can't be worked out" : money(b)} becomes ${a === null ? "something that can't be worked out" : money(a)}. The run is recalculated.`,
    changes: [
      {
        label: "Net pay",
        ...(b !== null ? { before: money(b) } : {}),
        after: a === null ? "Can't be worked out" : money(a),
      },
    ],
  };
}

/** The series' latest instalment in an earlier run (what "Carry next instalment" continues). */
async function lastInstalment(
  supabase: Client,
  organisationId: string,
  run: PayrollRunRow,
  seriesId: string,
) {
  const { data, error } = await supabase
    .from("payroll_adjustments")
    .select(
      "worker_id, kind, label, amount_kobo::text, instalment_number, instalment_count, payroll_runs!payroll_adjustments_run_fkey ( period_start )",
    )
    .eq("organisation_id", organisationId)
    .eq("series_id", seriesId)
    .order("instalment_number", { ascending: false });
  if (error) fromPayrollRunDbError(error);
  return (
    (data ?? []).find(
      (a) => a.payroll_runs !== null && a.payroll_runs.period_start < run.periodStart,
    ) ?? null
  );
}

export async function previewCarryInstalment(
  ctx: Pick<MutationContext, "supabase" | "organisationId">,
  data: z.output<typeof carryInstalmentSchema>,
): Promise<CapabilityPreview> {
  const run = await draftRun(ctx.supabase, ctx.organisationId, data.runId);
  const last = await lastInstalment(ctx.supabase, ctx.organisationId, run, data.seriesId);
  if (!last)
    throw new MutationError("invalid", "That recurring item wasn't found. Reload the page.");
  if (last.instalment_number >= last.instalment_count) {
    throw new MutationError("invalid", "Every instalment of that item is already paid.");
  }
  const amount = money(toKobo(last.amount_kobo));
  const next = last.instalment_number + 1;
  return {
    summary: `Carries instalment ${next} of ${last.instalment_count} of ${last.label} (${last.kind === "deduction" ? "a deduction" : "an earning"} of ${amount}) onto this run, in the same series, so it is never deducted twice. The run is recalculated.`,
    changes: [{ label: last.label, after: `${amount} · ${next} of ${last.instalment_count}` }],
  };
}

export async function previewSubmit(
  ctx: Pick<MutationContext, "supabase" | "organisationId">,
  data: z.output<typeof runIdSchema>,
): Promise<CapabilityPreview> {
  const run = await draftRun(ctx.supabase, ctx.organisationId, data.runId);
  const { data: anomalies, error } = await readAllById(() =>
    ctx.supabase
      .from("payroll_anomalies")
      .select("id, severity, acknowledged_at")
      .eq("organisation_id", ctx.organisationId)
      .eq("run_id", run.id),
  );
  if (error) fromPayrollRunDbError(error);
  // Slice 12.4: the person submitting sees who is left out, and who is back, by name with why.
  const [leftOut, broughtBack] =
    run.kind === "regular"
      ? await Promise.all([
          loadLeftOut(ctx.supabase, ctx.organisationId, run.periodStart, run.id),
          loadBroughtBack(ctx.supabase, ctx.organisationId, run.periodStart, run.id),
        ])
      : [[], await loadPaidOutside(ctx.supabase, ctx.organisationId, run.periodStart, run.id)];
  const nothingDue = await loadNothingDue(ctx.supabase, ctx.organisationId, run.nothingDue);
  const who = { leftOut, broughtBack, nothingDue };
  const all = anomalies ?? [];
  const blocking = all.filter((a) => a.severity === "blocking").length;
  const acked = all.filter((a) => a.acknowledged_at !== null).length;
  const t = run.totals;
  return {
    summary: `Submits ${run.kind === "off_cycle" ? `${runTitle(run)}, ` : ""}${formatLeaveRange(run.periodStart, run.periodEnd)} to Finance: net pay ${money(t.netKobo)} to ${t.workerCount} workers; ${acked} of ${all.length} things checked${blocking > 0 ? `, ${blocking} still to fix` : ""}. A different person in Finance must approve before any payment file is released.${peopleSentence(who)}`,
    ...withPeople(
      [
        { label: "Net pay", after: money(t.netKobo) },
        { label: "PAYE", after: money(t.payeKobo) },
        {
          label: "Pension (8% + 10%)",
          after: money(t.pensionEmployeeKobo + t.pensionEmployerKobo),
        },
        { label: "NSITF and ITF", after: money(t.nsitfKobo + t.itfKobo) },
        { label: "Checked", after: `${acked} of ${all.length}` },
      ],
      who,
    ),
  };
}

export async function previewReturn(
  ctx: Pick<MutationContext, "supabase" | "organisationId">,
  data: z.output<typeof returnRunSchema>,
): Promise<CapabilityPreview> {
  const run = await loadRun(ctx.supabase, ctx.organisationId, data.runId);
  if (!run) throw new MutationError("invalid", "That payroll run wasn't found. Reload the page.");
  if (run.kind === "reversal") {
    return {
      summary: `Declines the reversal of ${formatLeaveRange(run.periodStart, run.periodEnd)}: "${data.reason}". The run stays approved; a new reversal can be asked for.`,
      changes: [{ label: "Reversal", before: "Waiting for approval", after: "Declined" }],
    };
  }
  return {
    summary: `Returns ${formatLeaveRange(run.periodStart, run.periodEnd)} to HR as a draft: "${data.reason}". Nothing is paid.`,
    changes: [{ label: "Status", before: "Waiting for approval", after: "Draft" }],
  };
}

async function runInReview(
  supabase: Client,
  organisationId: string,
  runId: string,
): Promise<PayrollRunRow> {
  const run = await loadRun(supabase, organisationId, runId);
  if (!run) throw new MutationError("invalid", "That payroll run wasn't found. Reload the page.");
  if (run.status !== "review") {
    throw new MutationError("invalid", "This run isn't waiting for approval. Reload the page.");
  }
  return run;
}

/** Re-gathers the run's inputs as this approver and records whether they still match. */
async function recordCheck(
  ctx: Pick<MutationContext, "supabase" | "organisationId" | "userId">,
  run: PayrollRunRow,
) {
  try {
    return await checkInputsForApproval(ctx.supabase, ctx.organisationId, run, ctx.userId);
  } catch (error) {
    const e = error as { code?: string };
    if (e.code === "MLPRD" || e.code === "P0002") {
      throw new MutationError("invalid", "This run isn't waiting for approval. Reload the page.");
    }
    if (e.code === "42501") {
      throw new MutationError("forbidden", "Only Finance or an owner approves payroll.");
    }
    throw error;
  }
}

/**
 * "Approve": the control totals and every acknowledged anomaly, after re-gathering the inputs (as
 * approval does). Refused up front to someone who prepared or changed the run, and when the inputs
 * changed since it was worked out: that check is recorded, so the run shows it is out of date.
 */
export async function previewApprove(
  ctx: Pick<MutationContext, "supabase" | "organisationId" | "userId">,
  data: z.output<typeof runIdSchema>,
): Promise<CapabilityPreview> {
  const run = await runInReview(ctx.supabase, ctx.organisationId, data.runId);
  await refuseBarred(ctx, run.id, TWO_PERSON_MESSAGE);
  const [calc, anomalies] = await Promise.all([
    calculateRun(ctx.supabase, ctx.organisationId, targetOf(run)),
    readAllById(() =>
      ctx.supabase
        .from("payroll_anomalies")
        .select("id, code, acknowledged_at")
        .eq("organisation_id", ctx.organisationId)
        .eq("run_id", run.id),
    ),
  ]);
  if (anomalies.error) fromPayrollRunDbError(anomalies.error);
  if (calc.inputsSha256 !== run.inputsSha256) {
    // Recorded, so the run says it needs returning. Only a check that found a change: approving
    // always makes its own.
    const { matches } = await recordCheck(ctx, run);
    throw new MutationError(
      "invalid",
      matches
        ? "Something changed while this was checked. Try again."
        : ((await rotaChangedMessage(ctx.supabase, ctx.organisationId, run.id)) ??
            INPUTS_CHANGED_MESSAGE),
    );
  }
  const acked = (anomalies.data ?? []).filter((a) => a.acknowledged_at !== null);
  const byCode = new Map<string, number>();
  for (const a of acked) byCode.set(a.code, (byCode.get(a.code) ?? 0) + 1);
  const t = run.totals;
  const workers = `${t.workerCount} ${t.workerCount === 1 ? "worker" : "workers"}`;
  const ackText = `HR marked ${acked.length} ${acked.length === 1 ? "thing" : "things"} as checked`;
  return {
    summary: `Approves ${run.kind === "off_cycle" ? `${runTitle(run)}, ` : ""}${formatLeaveRange(run.periodStart, run.periodEnd)}: net pay ${money(t.netKobo)} to ${workers}, paid ${formatDate(run.payDate)}. Nothing it was worked out from has changed. ${ackText}. ${run.kind === "off_cycle" ? "Approving posts these payslips (they never change after) and holds the timesheet days they pay; the period stays open for the regular run." : "Approving posts the payslips (they never change after) and locks the period's timesheets."}${peopleSentence(calc)}`,
    ...withPeople(
      [
        { label: "Workers", after: String(t.workerCount) },
        { label: "Gross pay", after: money(t.grossKobo) },
        { label: "PAYE", after: money(t.payeKobo) },
        {
          label: "Pension (8% + 10%)",
          after: money(t.pensionEmployeeKobo + t.pensionEmployerKobo),
        },
        { label: "NHF", after: money(t.nhfKobo) },
        { label: "NSITF and ITF", after: money(t.nsitfKobo + t.itfKobo) },
        { label: "Net pay", after: money(t.netKobo) },
        { label: "Employer cost", after: money(t.employerCostKobo) },
        { label: "Checked", after: String(acked.length) },
        ...[...byCode].map(([code, n]) => ({
          label: `Checked: ${code.replace(/_/g, " ")}`,
          after: String(n),
        })),
      ],
      calc,
    ),
  };
}

export function previewAcknowledge(
  _ctx: unknown,
  data: z.output<typeof acknowledgeSchema>,
): CapabilityPreview {
  const n = data.anomalyIds.length;
  return {
    summary: `Marks ${n} ${n === 1 ? "thing" : "things"} as checked${data.note ? ", with your note" : ""}. Open timesheet days are paid next run; Finance sees everything you checked when approving.`,
    changes: [
      { label: "Checked", after: String(n) },
      ...(data.note ? [{ label: "Note", after: data.note }] : []),
    ],
  };
}

interface DiscardAdjustmentRecord {
  id: string;
  worker_id: string;
  kind: string;
  label: string;
  amount_kobo: string;
  series_id: string;
  instalment_number: number;
  instalment_count: number;
}

/**
 * "Discard this draft" (slice PR.1): what the draft would have paid, which nobody is paid, and
 * each adjustment on it: those the period's next run brings back from standing records, and
 * those the preparer adds again (owner, 13 Dec 2026: "Discard them too").
 */
export async function previewDiscardRegularRun(
  ctx: Pick<MutationContext, "supabase" | "organisationId">,
  data: z.output<typeof discardRegularRunSchema>,
): Promise<CapabilityPreview> {
  const { supabase, organisationId } = ctx;
  const run = await draftRun(supabase, organisationId, data.runId);
  if (run.kind !== "regular") {
    throw new MutationError(
      "invalid",
      "Only a regular run's draft is discarded here. An off-cycle draft has its own Discard.",
    );
  }
  // Review M1: while read-only (or paused by Metalira support) the period can't be prepared again.
  if (await subscriptionReadOnly(supabase, organisationId)) {
    throw new MutationError("invalid", DISCARD_READ_ONLY_MESSAGE);
  }
  const decisions = await supabase
    .from("payroll_run_decisions")
    .select("id", { count: "exact", head: true })
    .eq("organisation_id", organisationId)
    .eq("run_id", run.id);
  if (decisions.error) fromPayrollRunDbError(decisions.error);
  if ((decisions.count ?? 0) > 0) {
    throw new MutationError(
      "invalid",
      "This run was submitted before, so it isn't discarded. Recalculate it instead.",
    );
  }
  const adjustments = await readAllById(() =>
    supabase
      .from("payroll_adjustments")
      .select(
        "id, worker_id, kind, label, amount_kobo::text, series_id, instalment_number, instalment_count, created_at",
      )
      .eq("organisation_id", organisationId)
      .eq("run_id", run.id),
  );
  if (adjustments.error) fromPayrollRunDbError(adjustments.error);
  const rows = byCreatedAt(adjustments.data) as unknown as DiscardAdjustmentRecord[];
  const list = await describeDiscardedAdjustments(supabase, organisationId, run, rows);
  const { comesBack, addAgain, notBack } = summariseDiscard(list);
  const t = run.totals;
  const range = formatLeaveRange(run.periodStart, run.periodEnd);
  const shown = addAgain.slice(0, 10);
  return {
    summary: `Discards the regular draft for ${range}: its draft payslips (net pay ${money(t.netKobo)} to ${t.workerCount} ${t.workerCount === 1 ? "worker" : "workers"}), its problems list and ${rows.length} ${rows.length === 1 ? "adjustment" : "adjustments"} are removed, and nobody is paid by it. ${comesBack.length} ${comesBack.length === 1 ? "comes" : "come"} back when you prepare the period again (loan and recurring instalments already started, and a reversed run's items); ${addAgain.length} you add again by hand${notBack.length > 0 ? `; ${notBack.length} won't come back (paid on the final pay or the worker left)` : ""}. Timesheet days, leave, pay rates and loans stay as they are. The run stays listed as discarded, with your reason.`,
    changes: [
      { label: "Net pay", before: money(t.netKobo), after: money(0n) },
      { label: "Status", before: "Draft", after: "Discarded" },
      { label: "Adjustments removed", after: String(rows.length) },
      { label: "Come back on the next run", after: String(comesBack.length) },
      ...notBackRows(notBack.slice(0, 10), (a) => money(a.amountKobo)),
      ...addAgainRows(shown, (a) => money(a.amountKobo)),
      ...(addAgain.length > shown.length
        ? [{ label: "More to add again", after: String(addAgain.length - shown.length) }]
        : []),
    ],
  };
}

/** Each adjustment with its worker's name and whether the next run brings it back. */
async function describeDiscardedAdjustments(
  supabase: Client,
  organisationId: string,
  run: PayrollRunRow,
  rows: readonly DiscardAdjustmentRecord[],
): Promise<DiscardedAdjustment[]> {
  if (rows.length === 0) return [];
  const workerIds = [...new Set(rows.map((r) => r.worker_id))];
  const names = new Map<string, string>();
  // Review L1: create_payroll_run copies only for workers employed in the period.
  const employed = new Set<string>();
  for (let i = 0; i < workerIds.length; i += 100) {
    const { data, error } = await supabase
      .from("workers")
      .select("id, first_name, last_name, start_date, end_date")
      .eq("organisation_id", organisationId)
      .in("id", workerIds.slice(i, i + 100));
    if (error) fromPayrollRunDbError(error);
    for (const w of data ?? []) {
      names.set(w.id, `${w.first_name} ${w.last_name}`.trim());
      if (w.start_date <= run.periodEnd && (w.end_date === null || w.end_date >= run.periodStart)) {
        employed.add(w.id);
      }
    }
  }
  // Review L1: the workers' final-pay and missed-worker runs of the period (latest first), which
  // take or already paid a copied item (private.payroll_adjustments_to_off_cycle).
  const offCycle = new Map<string, DiscardedAdjustment["offCycle"]>();
  for (let i = 0; i < workerIds.length; i += 100) {
    const { data, error } = await readAllById(() =>
      supabase
        .from("payroll_run_workers")
        .select(
          "id, worker_id, payroll_runs!payroll_run_workers_run_fkey ( kind, off_cycle_reason, period_start, status, discarded_at, created_at )",
        )
        .eq("organisation_id", organisationId)
        .in("worker_id", workerIds.slice(i, i + 100)),
    );
    if (error) fromPayrollRunDbError(error);
    const latest = new Map<string, string>();
    for (const x of (data ?? []) as unknown as {
      worker_id: string;
      payroll_runs: {
        kind: string;
        off_cycle_reason: string | null;
        period_start: string;
        status: string;
        discarded_at: string | null;
        created_at: string;
      } | null;
    }[]) {
      const r = x.payroll_runs;
      if (
        !r ||
        r.kind !== "off_cycle" ||
        (r.off_cycle_reason !== "final_pay" && r.off_cycle_reason !== "missed_worker") ||
        r.period_start !== run.periodStart ||
        r.discarded_at !== null ||
        r.status === "reversed"
      ) {
        continue;
      }
      if ((latest.get(x.worker_id) ?? "") >= r.created_at) continue;
      latest.set(x.worker_id, r.created_at);
      offCycle.set(x.worker_id, { reason: r.off_cycle_reason, status: r.status });
    }
  }
  // The period's latest reversed regular run: create_payroll_run copies its items again.
  const reversed = await supabase
    .from("payroll_runs")
    .select("id")
    .eq("organisation_id", organisationId)
    .eq("kind", "regular")
    .eq("status", "reversed")
    .eq("period_start", run.periodStart)
    .order("created_at", { ascending: false })
    .limit(1);
  if (reversed.error) fromPayrollRunDbError(reversed.error);
  const fromReversed = new Set<string>();
  const reversedId = reversed.data?.[0]?.id;
  if (reversedId) {
    const { data, error } = await readAllById(() =>
      supabase
        .from("payroll_adjustments")
        .select("id, series_id, instalment_number")
        .eq("organisation_id", organisationId)
        .eq("run_id", reversedId),
    );
    if (error) fromPayrollRunDbError(error);
    for (const a of data ?? []) fromReversed.add(`${a.series_id}:${a.instalment_number}`);
  }
  // Review L1: a series with a set-off on a standing run is never copied (the rest is on the
  // final pay).
  const allSeries = [...new Set(rows.map((r) => r.series_id))];
  const setOff = new Set<string>();
  for (let i = 0; i < allSeries.length; i += 100) {
    const { data, error } = await readAllById(() =>
      supabase
        .from("payroll_adjustments")
        .select(
          "id, set_off_series_id, payroll_runs!payroll_adjustments_run_fkey ( status, kind, discarded_at )",
        )
        .eq("organisation_id", organisationId)
        .in("set_off_series_id", allSeries.slice(i, i + 100)),
    );
    if (error) fromPayrollRunDbError(error);
    for (const a of (data ?? []) as unknown as {
      set_off_series_id: string | null;
      payroll_runs: { status: string; kind: string; discarded_at: string | null } | null;
    }[]) {
      const r = a.payroll_runs;
      if (
        a.set_off_series_id &&
        r &&
        r.status !== "reversed" &&
        r.kind !== "reversal" &&
        r.discarded_at === null
      ) {
        setOff.add(a.set_off_series_id);
      }
    }
  }
  // Earlier instalments of the draft's series on posted runs of earlier periods.
  const seriesIds = [
    ...new Set(rows.filter((r) => r.instalment_number > 1).map((r) => r.series_id)),
  ];
  const posted = new Set<string>();
  for (let i = 0; i < seriesIds.length; i += 100) {
    const { data, error } = await readAllById(() =>
      supabase
        .from("payroll_adjustments")
        .select(
          "id, series_id, instalment_number, payroll_runs!payroll_adjustments_run_fkey ( status, period_start )",
        )
        .eq("organisation_id", organisationId)
        .in("series_id", seriesIds.slice(i, i + 100)),
    );
    if (error) fromPayrollRunDbError(error);
    for (const a of (data ?? []) as unknown as {
      series_id: string;
      instalment_number: number;
      payroll_runs: { status: string; period_start: string } | null;
    }[]) {
      const r = a.payroll_runs;
      if (
        r &&
        (r.status === "approved" || r.status === "released") &&
        r.period_start < run.periodStart
      ) {
        posted.add(`${a.series_id}:${a.instalment_number}`);
      }
    }
  }
  return rows.map((r) => ({
    id: r.id,
    workerName: names.get(r.worker_id) ?? "A worker",
    kind: r.kind === "deduction" ? "deduction" : "earning",
    label: r.label,
    amountKobo: toKobo(r.amount_kobo),
    instalmentNumber: r.instalment_number,
    instalmentCount: r.instalment_count,
    fromReversedRun: fromReversed.has(`${r.series_id}:${r.instalment_number}`),
    previousInstalmentPosted: posted.has(`${r.series_id}:${r.instalment_number - 1}`),
    employedInPeriod: employed.has(r.worker_id),
    seriesSetOff: setOff.has(r.series_id),
    offCycle: offCycle.get(r.worker_id) ?? null,
  }));
}

// ---------------------------------------------------------------------------
// Specs
// ---------------------------------------------------------------------------

export interface CreatedRun {
  runId: string;
  calculated: boolean;
}

/** Creates the period's run and calculates it. */
export const createRunSpec: MutationSpec<typeof createRunSchema, CreatedRun> = {
  area: "payroll",
  module: "payroll",
  schema: createRunSchema,
  roles: PAYROLL_PREPARERS,
  run: async (ctx) => {
    // 12.4 review: said before the run is made, by name; the database refuses it unnamed (MLNP9).
    const { data: period } = await ctx.supabase.rpc("payroll_period", {
      p_organisation_id: ctx.organisationId,
      p_date: ctx.data.periodStart,
    });
    if (period?.[0]) {
      await refuseSettledCycle(
        ctx.supabase,
        ctx.organisationId,
        { start: period[0].period_start, end: period[0].period_end },
        null,
        "regular",
      );
    }
    const { data: runId, error } = await ctx.supabase.rpc("create_payroll_run", {
      p_organisation_id: ctx.organisationId,
      p_period_start: ctx.data.periodStart,
      ...(ctx.data.payDate ? { p_pay_date: ctx.data.payDate } : {}),
    });
    if (error) fromPayrollRunDbError(error);
    const run = await loadRun(ctx.supabase, ctx.organisationId, runId!);
    if (!run) return { runId: runId!, calculated: false };
    try {
      await recalculateAndSave(ctx, run);
      return { runId: run.id, calculated: true };
    } catch (e) {
      // The run exists, empty and marked for recalculation; the screen offers Recalculate.
      // The name and the database code only (a message can name a person or the period).
      console.error(
        "payroll.first_calculation_failed:",
        e instanceof Error ? e.name : "unknown",
        (e as { code?: unknown }).code ?? "",
      );
      return { runId: run.id, calculated: false };
    }
  },
};

/** Creates an off-cycle run for chosen workers and calculates it (slice 5.7b). */
export const createOffCycleRunSpec: MutationSpec<typeof createOffCycleRunSchema, CreatedRun> = {
  area: "payroll",
  module: "payroll",
  schema: createOffCycleRunSchema,
  roles: PAYROLL_PREPARERS,
  run: async (ctx) => {
    const d = ctx.data;
    const { data: runId, error } = await ctx.supabase.rpc("create_off_cycle_run", {
      p_organisation_id: ctx.organisationId,
      p_period_start: d.periodStart,
      p_pay_date: d.payDate,
      p_reason: d.reason,
      p_note: d.note,
      p_worker_ids: d.workerIds,
    });
    if (error) fromPayrollRunDbError(error);
    const run = await loadRun(ctx.supabase, ctx.organisationId, runId!);
    if (!run) return { runId: runId!, calculated: false };
    try {
      await recalculateAndSave(ctx, run);
      return { runId: run.id, calculated: true };
    } catch (e) {
      // The run exists, empty and marked for recalculation; the screen offers Recalculate.
      // The name and the database code only (a message can name a person or the period).
      console.error(
        "payroll.first_calculation_failed:",
        e instanceof Error ? e.name : "unknown",
        (e as { code?: unknown }).code ?? "",
      );
      return { runId: run.id, calculated: false };
    }
  },
};

/** Discards an off-cycle draft with a reason (slice 5.7b): nothing of it is paid. */
export const discardOffCycleRunSpec: MutationSpec<
  typeof discardOffCycleRunSchema,
  { runId: string }
> = {
  area: "payroll",
  module: "payroll",
  schema: discardOffCycleRunSchema,
  roles: PAYROLL_PREPARERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("discard_off_cycle_run", {
      p_organisation_id: organisationId,
      p_run_id: data.runId,
      p_reason: data.reason,
    });
    if (error) fromPayrollRunDbError(error);
    return { runId: data.runId };
  },
};

export const recalculateRunSpec: MutationSpec<typeof runIdSchema, { runId: string }> = {
  area: "payroll",
  module: "payroll",
  schema: runIdSchema,
  roles: PAYROLL_PREPARERS,
  run: async (ctx) => {
    const run = await draftRun(ctx.supabase, ctx.organisationId, ctx.data.runId);
    await recalculateAndSave(ctx, run);
    return { runId: run.id };
  },
};

export const addAdjustmentSpec: MutationSpec<typeof adjustmentSchema, { runId: string }> = {
  area: "payroll",
  module: "payroll",
  schema: adjustmentSchema,
  roles: PAYROLL_PREPARERS,
  run: async (ctx) => {
    const d = ctx.data;
    const { error } = await ctx.supabase.rpc("add_payroll_adjustment", {
      p_organisation_id: ctx.organisationId,
      p_run_id: d.runId,
      p_worker_id: d.workerId,
      p_kind: d.kind,
      p_label: d.label,
      // Whole kobo as text: no number ever holds kobo.
      p_amount_kobo: d.amount.toString(),
      p_pensionable: d.kind === "earning" && d.pensionable,
      p_taxable: d.kind === "earning",
      p_instalments: d.instalments,
      p_reason: d.reason,
      p_regular: d.regular,
      ...(d.kind === "deduction" && d.deductionBasis !== null
        ? { p_deduction_basis: d.deductionBasis }
        : {}),
    });
    if (error) fromPayrollRunDbError(error);
    const run = await draftRun(ctx.supabase, ctx.organisationId, d.runId);
    await recalculateAndSave(ctx, run);
    return { runId: d.runId };
  },
};

export const carryInstalmentSpec: MutationSpec<typeof carryInstalmentSchema, { runId: string }> = {
  area: "payroll",
  module: "payroll",
  schema: carryInstalmentSchema,
  roles: PAYROLL_PREPARERS,
  run: async (ctx) => {
    const { error } = await ctx.supabase.rpc("carry_payroll_instalment", {
      p_organisation_id: ctx.organisationId,
      p_run_id: ctx.data.runId,
      p_series_id: ctx.data.seriesId,
    });
    if (error) fromPayrollRunDbError(error);
    const run = await draftRun(ctx.supabase, ctx.organisationId, ctx.data.runId);
    await recalculateAndSave(ctx, run);
    return { runId: run.id };
  },
};

export const removeAdjustmentSpec: MutationSpec<typeof removeAdjustmentSchema, { runId: string }> =
  {
    area: "payroll",
    module: "payroll",
    schema: removeAdjustmentSchema,
    roles: PAYROLL_PREPARERS,
    run: async (ctx) => {
      const { data: adj, error: readError } = await ctx.supabase
        .from("payroll_adjustments")
        .select("run_id")
        .eq("organisation_id", ctx.organisationId)
        .eq("id", ctx.data.adjustmentId)
        .maybeSingle();
      if (readError) fromPayrollRunDbError(readError);
      if (!adj)
        throw new MutationError("invalid", "That adjustment wasn't found. Reload the page.");
      const { error } = await ctx.supabase.rpc("remove_payroll_adjustment", {
        p_organisation_id: ctx.organisationId,
        p_adjustment_id: ctx.data.adjustmentId,
        p_reason: ctx.data.reason,
      });
      if (error) fromPayrollRunDbError(error);
      const run = await draftRun(ctx.supabase, ctx.organisationId, adj.run_id);
      await recalculateAndSave(ctx, run);
      return { runId: adj.run_id };
    },
  };

/**
 * Review L3: a later chunk refused after earlier ones were saved. The earlier acknowledgements
 * stand (each records who and when); the message says how many, then why the rest stopped.
 */
export function partialAcknowledgementMessage(
  done: number,
  error: Pick<PostgrestError, "code" | "message">,
): string {
  let why = "The rest weren't saved. Reload the page and try again.";
  try {
    fromPayrollRunDbError(error);
  } catch (e) {
    if (e instanceof MutationError) why = `The rest weren't saved: ${e.message}`;
  }
  return `${done} ${done === 1 ? "was" : "were"} marked as checked before this stopped. ${why}`;
}

/**
 * Acknowledges the chosen warnings with one optional note (slice PR.1): in chunks of 500, each
 * through `acknowledge_payroll_anomaly_batch` (the same checks as 5.2's function: a draft, the
 * run's own anomalies, never a blocking one). A refused chunk stops the rest; what earlier chunks
 * acknowledged stands (each row records who and when).
 */
export const acknowledgeSpec: MutationSpec<typeof acknowledgeSchema, number> = {
  area: "payroll",
  module: "payroll",
  schema: acknowledgeSchema,
  roles: PAYROLL_PREPARERS,
  run: async ({ supabase, organisationId, data }) => {
    let total = 0;
    for (const ids of chunkIds(data.anomalyIds)) {
      const { data: count, error } = await supabase.rpc("acknowledge_payroll_anomaly_batch", {
        p_organisation_id: organisationId,
        p_run_id: data.runId,
        p_anomaly_ids: ids,
        ...(data.note ? { p_note: data.note } : {}),
      });
      if (error) {
        if (total === 0) fromPayrollRunDbError(error);
        // Review L3: earlier chunks stand; say how many before the refusal.
        throw new MutationError("invalid", partialAcknowledgementMessage(total, error));
      }
      total += count ?? 0;
    }
    return total;
  },
};

/** Discards a regular run's draft with a reason (slice PR.1): nothing of it is paid. */
export const discardRegularRunSpec: MutationSpec<
  typeof discardRegularRunSchema,
  { runId: string; adjustments: number }
> = {
  area: "payroll",
  module: "payroll",
  schema: discardRegularRunSchema,
  roles: PAYROLL_PREPARERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: result, error } = await supabase.rpc("discard_regular_run", {
      p_organisation_id: organisationId,
      p_run_id: data.runId,
      p_reason: data.reason,
    });
    if (error) fromPayrollRunDbError(error);
    const counts = (result ?? {}) as { adjustments?: unknown };
    return {
      runId: data.runId,
      adjustments: typeof counts.adjustments === "number" ? counts.adjustments : 0,
    };
  },
};

export const submitRunSpec: MutationSpec<
  typeof runIdSchema,
  { runId: string; decisionId: string }
> = {
  area: "payroll",
  module: "payroll",
  schema: runIdSchema,
  roles: PAYROLL_PREPARERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: decisionId, error } = await supabase.rpc("submit_payroll_run", {
      p_organisation_id: organisationId,
      p_run_id: data.runId,
    });
    if (error) fromPayrollRunDbError(error);
    return { runId: data.runId, decisionId: decisionId! };
  },
};

export const returnRunSpec: MutationSpec<
  typeof returnRunSchema,
  { runId: string; decisionId: string }
> = {
  area: "payroll",
  module: "payroll",
  schema: returnRunSchema,
  roles: PAYROLL_APPROVERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: decisionId, error } = await supabase.rpc("return_payroll_run", {
      p_organisation_id: organisationId,
      p_run_id: data.runId,
      p_reason: data.reason,
    });
    if (error) fromPayrollRunDbError(error);
    return { runId: data.runId, decisionId: decisionId! };
  },
};

/**
 * Approves a submitted run (owner or finance; never someone who prepared or changed it): the
 * server re-gathers the inputs as the approver and records their hash, then the database approves
 * only when that hash is the one the run was worked out with (decision 7). Posting: the payslips
 * never change after, and the period's timesheets lock.
 */
/** A ticked box ("on"), or a boolean from the registry. */
const tickBox = z
  .union([z.boolean(), z.string().max(5)])
  .optional()
  .transform((v) => v === true || v === "on" || v === "true");

export const approveRunSchema = runIdSchema.extend({
  /** "This run includes my own pay", ticked (slice MC.1). */
  ownPayAcknowledged: tickBox,
});

export const approveRunSpec: MutationSpec<
  typeof approveRunSchema,
  { runId: string; decisionId: string }
> = {
  area: "payroll",
  module: "payroll",
  schema: approveRunSchema,
  roles: PAYROLL_APPROVERS,
  run: async (ctx) => {
    const run = await runInReview(ctx.supabase, ctx.organisationId, ctx.data.runId);
    await refuseBarred(ctx, run.id, TWO_PERSON_MESSAGE);
    await recordCheck(ctx, run);
    const { data: decisionId, error } = await ctx.supabase.rpc(
      ctx.data.ownPayAcknowledged ? "approve_payroll_run_own_pay" : "approve_payroll_run",
      { p_organisation_id: ctx.organisationId, p_run_id: run.id },
    );
    if (error) {
      if (error.code === "MLPOA") {
        throw new MutationError("invalid", OWN_PAY_MESSAGE, {
          ownPayAcknowledged: OWN_PAY_MESSAGE,
        });
      }
      // MLPRF says which: the inputs changed since HR worked the run out ("return it to HR"), or
      // something changed while this approval ran ("try again").
      if (error.code === "MLPRF") {
        const rota = error.message.includes("Return it to HR")
          ? await rotaChangedMessage(ctx.supabase, ctx.organisationId, run.id)
          : null;
        throw new MutationError("invalid", rota ?? error.message);
      }
      fromPayrollRunDbError(error);
    }
    return { runId: run.id, decisionId: decisionId! };
  },
};
