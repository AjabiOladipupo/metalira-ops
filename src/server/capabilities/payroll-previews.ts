import { previewOfficePay, type officePaySchema } from "@/server/payroll/office-pay";
import "server-only";

import { formatDate } from "@/lib/dates";
import { previewAttendance, type attendanceSchema } from "@/server/people/attendance";
import { TAX_ADVISER_LINE } from "@/lib/payroll/rule-set";
import type { ruleSetVersionSchema } from "@/lib/payroll/rule-set-form";
import { fromPayrollRulesDbError } from "@/server/payroll/rule-sets";
import {
  previewRecordPayment,
  previewVoidPayment,
  type recordPaymentSchema,
  type voidPaymentSchema,
} from "@/server/payroll/remittances";
import { previewRuleSetVersion, type RuleSetVersionPreview } from "@/server/payroll/rule-sets-data";
import { previewMakeBankFile, type makeBankFileSchema } from "@/server/payroll/payouts";
import { previewRelease, type releaseRunSchema } from "@/server/payroll/release";
import {
  previewApproveReversal,
  previewCorrection,
  previewReverse,
  type approveReversalSchema,
  type correctionSchema,
  type reverseRunSchema,
} from "@/server/payroll/reversal";
import {
  previewOffset,
  previewRefund,
  type offsetSchema,
  type recordRefundSchema,
} from "@/server/payroll/remittance-resolutions";
import {
  previewDeclareRelief,
  previewImportOpening,
  previewItfFlag,
  previewNhfNumber,
  previewOpeningBalance,
  previewVerifyRelief,
  type declareReliefSchema,
  type importOpeningSchema,
  type itfFlagSchema,
  type nhfNumberSchema,
  type openingBalanceSchema,
  type verifyReliefSchema,
} from "@/server/payroll/tax-records";
import {
  previewPayExclusion,
  previewPaySettlement,
  type payExclusionSchema,
  paySettlementSchema,
} from "@/server/payroll/pay-exclusions";
import { previewLeaveDays, type leaveDaysSchema } from "@/server/payroll/leave-days";
import { previewRotationClause, type rotationClauseSchema } from "@/server/payroll/rotation-clause";
import {
  previewAnnualWorkingDays,
  type annualWorkingDaysSchema,
} from "@/server/payroll/annual-working-days";
import {
  previewConfirmSupplement,
  previewMakeSupplement,
  type confirmSupplementSchema,
  type makeSupplementSchema,
} from "@/server/payroll/supplements";
import {
  previewAcknowledge,
  previewAddAdjustment,
  previewApprove,
  previewCarryInstalment,
  previewCreateOffCycleRun,
  previewCreateRun,
  previewDiscardOffCycleRun,
  previewDiscardRegularRun,
  previewRecalculate,
  previewRemoveAdjustment,
  previewReturn,
  previewSubmit,
  type acknowledgeSchema,
  type adjustmentSchema,
  type carryInstalmentSchema,
  type createOffCycleRunSchema,
  type createRunSchema,
  type discardOffCycleRunSchema,
  type discardRegularRunSchema,
  type removeAdjustmentSchema,
  type returnRunSchema,
  type runIdSchema,
} from "@/server/payroll/runs";

import {
  previewRotaPayException,
  type rotaPayExceptionSchema,
} from "@/server/payroll/rota-pay-exception";
import type { CapabilityPreview, PreviewFn } from "./types";

/**
 * Previews for payroll's money writes (slice 5.0 onwards). Each runs the SQL function's own dry
 * run, so the confirm step shows exactly what the change does. No personal data is involved.
 */

const figures = (n: number) => `${n} ${n === 1 ? "figure" : "figures"}`;

export function describeRuleSetVersion(result: RuleSetVersionPreview): CapabilityPreview {
  const from = formatDate(result.effectiveFrom);
  if (result.unchanged) {
    return {
      summary: `Nothing changes: these figures equal ${result.beforeName}.`,
      changes: [],
    };
  }
  let summary = `${result.name} changes ${figures(result.changes.length)} from ${from}`;
  summary += result.beforeName ? `, after ${result.beforeName}.` : ".";
  if (result.replaces.length > 0) {
    summary += ` It replaces ${result.replaces.map((r) => `${r.name} (from ${formatDate(r.effectiveFrom)})`).join(", ")}.`;
  }
  summary += ` A run uses the version in force on its pay date, so runs paid before ${from} keep the rules in force then. ${TAX_ADVISER_LINE}`;
  return {
    summary,
    changes: result.changes.map((c) => ({
      label: c.label,
      ...(c.before !== null ? { before: c.before } : {}),
      after: c.after ?? "Removed",
    })),
  };
}

export const previewAddRuleSetVersion: PreviewFn<typeof ruleSetVersionSchema> = async ({
  supabase,
  organisationId,
  data,
}) => {
  const { data: result, error } = await previewRuleSetVersion(supabase, organisationId, data);
  if (error) fromPayrollRulesDbError(error);
  return describeRuleSetVersion(result!);
};

// ---------------------------------------------------------------------------
// The payroll run (slice 5.2): each preview works the change out without writing.
// ---------------------------------------------------------------------------

export const previewCreatePayrollRun: PreviewFn<typeof createRunSchema> = (ctx) =>
  previewCreateRun(ctx, ctx.data);
export const previewCreateOffCyclePayrollRun: PreviewFn<typeof createOffCycleRunSchema> = (ctx) =>
  previewCreateOffCycleRun(ctx, ctx.data);
export const previewDiscardOffCyclePayrollRun: PreviewFn<typeof discardOffCycleRunSchema> = (ctx) =>
  previewDiscardOffCycleRun(ctx, ctx.data);
export const previewDiscardRegularPayrollRun: PreviewFn<typeof discardRegularRunSchema> = (ctx) =>
  previewDiscardRegularRun(ctx, ctx.data);
export const previewRecalculatePayrollRun: PreviewFn<typeof runIdSchema> = (ctx) =>
  previewRecalculate(ctx, ctx.data);
export const previewAddPayrollAdjustment: PreviewFn<typeof adjustmentSchema> = (ctx) =>
  previewAddAdjustment(ctx, ctx.data);
export const previewCarryPayrollInstalment: PreviewFn<typeof carryInstalmentSchema> = (ctx) =>
  previewCarryInstalment(ctx, ctx.data);
export const previewRemovePayrollAdjustment: PreviewFn<typeof removeAdjustmentSchema> = (ctx) =>
  previewRemoveAdjustment(ctx, ctx.data);
export const previewAcknowledgePayrollAnomalies: PreviewFn<typeof acknowledgeSchema> = (ctx) =>
  previewAcknowledge(ctx, ctx.data);
export const previewSubmitPayrollRun: PreviewFn<typeof runIdSchema> = (ctx) =>
  previewSubmit(ctx, ctx.data);
export const previewReturnPayrollRun: PreviewFn<typeof returnRunSchema> = (ctx) =>
  previewReturn(ctx, ctx.data);
export const previewApprovePayrollRun: PreviewFn<typeof runIdSchema> = (ctx) =>
  previewApprove(ctx, ctx.data);

// ---------------------------------------------------------------------------
// The bank file and release (slice 5.4)
// ---------------------------------------------------------------------------

export const previewMakePayrollBankFile: PreviewFn<typeof makeBankFileSchema> = (ctx) =>
  previewMakeBankFile(ctx, ctx.data);
export const previewReleasePayrollRun: PreviewFn<typeof releaseRunSchema> = (ctx) =>
  previewRelease(ctx, ctx.data);

// ---------------------------------------------------------------------------
// Reversal and corrections (slice 5.7a): the negative totals, or the worker's net before and after
// ---------------------------------------------------------------------------

export const previewReversePayrollRun: PreviewFn<typeof reverseRunSchema> = (ctx) =>
  previewReverse(ctx, ctx.data);
export const previewApprovePayrollReversal: PreviewFn<typeof approveReversalSchema> = (ctx) =>
  previewApproveReversal(ctx, ctx.data);
export const previewAddPayrollCorrection: PreviewFn<typeof correctionSchema> = (ctx) =>
  previewCorrection(ctx, ctx.data);

// ---------------------------------------------------------------------------
// Supplementary payout files (slice 5.7c)
// ---------------------------------------------------------------------------

export const previewMakePayrollSupplement: PreviewFn<typeof makeSupplementSchema> = (ctx) =>
  previewMakeSupplement(ctx, ctx.data);
export const previewConfirmPayrollSupplement: PreviewFn<typeof confirmSupplementSchema> = (ctx) =>
  previewConfirmSupplement(ctx, ctx.data);

// ---------------------------------------------------------------------------
// Statutory remittances (slice 5.6)
// ---------------------------------------------------------------------------

export const previewRecordRemittancePayment: PreviewFn<typeof recordPaymentSchema> = (ctx) =>
  previewRecordPayment(ctx, ctx.data);
export const previewVoidRemittancePayment: PreviewFn<typeof voidPaymentSchema> = (ctx) =>
  previewVoidPayment(ctx, ctx.data);

// ---------------------------------------------------------------------------
// Refunds and offsets of payments on voided remittances (slice 5.7c)
// ---------------------------------------------------------------------------

export const previewRemittanceRefund: PreviewFn<typeof recordRefundSchema> = (ctx) =>
  previewRefund(ctx, ctx.data);
export const previewRemittanceOffset: PreviewFn<typeof offsetSchema> = (ctx) =>
  previewOffset(ctx, ctx.data);

// ---------------------------------------------------------------------------
// Payroll tax records (slice 5.9a)
// ---------------------------------------------------------------------------

export const previewRecordOpeningBalance: PreviewFn<typeof openingBalanceSchema> = (ctx) =>
  previewOpeningBalance(ctx, ctx.data);
export const previewImportOpeningBalances: PreviewFn<typeof importOpeningSchema> = (ctx) =>
  previewImportOpening(ctx, ctx.data);
export const previewDeclarePayrollRelief: PreviewFn<typeof declareReliefSchema> = (ctx) =>
  previewDeclareRelief(ctx, ctx.data);
export const previewVerifyPayrollRelief: PreviewFn<typeof verifyReliefSchema> = (ctx) =>
  previewVerifyRelief(ctx, ctx.data);
export const previewSetItfTurnover: PreviewFn<typeof itfFlagSchema> = (ctx) =>
  previewItfFlag(ctx, ctx.data);
/** Slice L2.19 (employment lawyer, 4 Dec 2026): the rotation deduction clause. */
export const previewSetRotationClause: PreviewFn<typeof rotationClauseSchema> = (ctx) =>
  previewRotationClause(ctx, ctx.data);
/** Slice 12.9: who clocks in, by group or person. */
export const previewSetAttendance: PreviewFn<typeof attendanceSchema> = (ctx) =>
  previewAttendance(ctx, ctx.data);
/** Slice 12.4: someone the company pays outside Metalira. */
export const previewSetPayExclusion: PreviewFn<typeof payExclusionSchema> = (ctx) =>
  previewPayExclusion(ctx, ctx.data);
/** Slice 12.7: how working days count at one of the company's own premises. */
export const previewSetOfficePayRule: PreviewFn<typeof officePaySchema> = (ctx) =>
  previewOfficePay(ctx, ctx.data);
/** Slice 12.7: one person on their usual days for one pay cycle. */
export const previewSetRotaPayException: PreviewFn<typeof rotaPayExceptionSchema> = (ctx) =>
  previewRotaPayException(ctx, ctx.data);
/** Slice 12.4 review: pay the company settled outside Metalira. */
export const previewSettleWorkerPay: PreviewFn<typeof paySettlementSchema> = (ctx) =>
  previewPaySettlement(ctx, ctx.data);
/** Slice 12.10: which leave days with no shift were working days. */
export const previewAnswerLeaveDays: PreviewFn<typeof leaveDaysSchema> = (ctx) =>
  previewLeaveDays(ctx, ctx.data);
/** Slice LW.1 (employment lawyer, 4 Dec 2026): the annual working days for leave in lieu. */
export const previewSetAnnualWorkingDays: PreviewFn<typeof annualWorkingDaysSchema> = (ctx) =>
  previewAnnualWorkingDays(ctx, ctx.data);
/** Slice 5.10 (security review round 2, L4): the NHF number is a money write with a preview. */
export const previewSetNhfNumber: PreviewFn<typeof nhfNumberSchema> = (ctx) =>
  previewNhfNumber(ctx, ctx.data);
