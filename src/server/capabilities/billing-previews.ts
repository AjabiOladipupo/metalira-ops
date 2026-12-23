import {
  previewApartHand,
  previewCheckCash,
  previewLinkHand,
  previewRecordHand,
  previewReplaceHand,
  previewReverseHand,
  previewUnlinkHand,
  type apartHandSchema,
  type checkCashSchema,
  type linkHandSchema,
  type recordHandSchema,
  type replaceHandSchema,
  type reverseHandSchema,
  type unlinkHandSchema,
} from "@/server/business/collections/hand-payments";
import { formatDate } from "@/lib/dates";
import { ACCOUNTANT_LINE, formatVatRate } from "@/lib/billing/vat";
import {
  previewConfirmPayoutMatch,
  previewMarkPaidOutside,
  previewReversePayoutMatch,
  type confirmPayoutMatchSchema,
  type markPaidOutsideSchema,
  type reversePayoutMatchSchema,
} from "@/server/business/collections/payout-matches";
import {
  previewAllocatePayment,
  previewApplyCredit,
  previewConfirmPayment,
  previewKeepAsCredit,
  previewReverseAllocation,
  type allocatePaymentSchema,
  type applyCreditSchema,
  type confirmPaymentSchema,
  type keepAsCreditSchema,
  type reverseAllocationSchema,
} from "@/server/business/collections/payments";
import type { VatVersionPreview } from "@/server/business/invoicing/billing-settings-data";
import {
  previewVatVersionSpec,
  type vatVersionSchema,
} from "@/server/business/invoicing/billing-settings";

import type { CapabilityPreview, PreviewFn } from "./types";

/**
 * Previews for Settings > Invoice settings (slice 6.0): what "Add a version" of the VAT rate will change,
 * worked out by the same SQL function as the write with its dry run. No personal data.
 */

export function describeVatVersion(result: VatVersionPreview): CapabilityPreview {
  const from = formatDate(result.effectiveFrom);
  const rate = formatVatRate(result.rateBps);
  if (result.unchanged) {
    return { summary: `Nothing changes: VAT is already ${rate}.`, changes: [] };
  }
  let summary = `VAT becomes ${rate} for invoices issued from ${from}`;
  summary += result.before ? `, after ${formatVatRate(result.before.rateBps)}.` : ".";
  if (result.replaces.length > 0) {
    summary += ` It replaces ${result.replaces
      .map((r) => `${formatVatRate(r.rateBps)} from ${formatDate(r.effectiveFrom)}`)
      .join(", ")}.`;
  }
  summary += ` Invoices issued before ${from} keep the rate in force on their issue date. ${ACCOUNTANT_LINE}`;
  return {
    summary,
    changes: [
      {
        label: "VAT rate",
        ...(result.before ? { before: formatVatRate(result.before.rateBps) } : {}),
        after: `${rate} from ${from}`,
      },
    ],
  };
}

export const previewAddVatVersion: PreviewFn<typeof vatVersionSchema> = async (ctx) =>
  describeVatVersion(await previewVatVersionSpec.run(ctx));

// ---------------------------------------------------------------------------
// Payroll payout debits (slice 6.9): the debit, what it pays, the workers marked paid
// ---------------------------------------------------------------------------

export const previewConfirmPayoutMatchCapability: PreviewFn<typeof confirmPayoutMatchSchema> = (
  ctx,
) => previewConfirmPayoutMatch(ctx, ctx.data);
export const previewReversePayoutMatchCapability: PreviewFn<typeof reversePayoutMatchSchema> = (
  ctx,
) => previewReversePayoutMatch(ctx, ctx.data);
export const previewMarkPaidOutsideCapability: PreviewFn<typeof markPaidOutsideSchema> = (ctx) =>
  previewMarkPaidOutside(ctx, ctx.data);

// ---------------------------------------------------------------------------
// Matching and payments (slice 6.5): the invoice balances before and after
// ---------------------------------------------------------------------------

export const previewConfirmPaymentCapability: PreviewFn<typeof confirmPaymentSchema> = (ctx) =>
  previewConfirmPayment(ctx, ctx.data);
export const previewKeepAsCreditCapability: PreviewFn<typeof keepAsCreditSchema> = (ctx) =>
  previewKeepAsCredit(ctx, ctx.data);
export const previewAllocatePaymentCapability: PreviewFn<typeof allocatePaymentSchema> = (ctx) =>
  previewAllocatePayment(ctx, ctx.data);
export const previewReverseAllocationCapability: PreviewFn<typeof reverseAllocationSchema> = (
  ctx,
) => previewReverseAllocation(ctx, ctx.data);
export const previewApplyCreditCapability: PreviewFn<typeof applyCreditSchema> = (ctx) =>
  previewApplyCredit(ctx, ctx.data);

// Payments entered by hand (slice 13.8).
export const previewApartHandCapability: PreviewFn<typeof apartHandSchema> = (ctx) =>
  previewApartHand(ctx, ctx.data);
export const previewCheckCashCapability: PreviewFn<typeof checkCashSchema> = (ctx) =>
  previewCheckCash(ctx, ctx.data);
export const previewLinkHandCapability: PreviewFn<typeof linkHandSchema> = (ctx) =>
  previewLinkHand(ctx, ctx.data);
export const previewRecordHandCapability: PreviewFn<typeof recordHandSchema> = (ctx) =>
  previewRecordHand(ctx, ctx.data);
export const previewReplaceHandCapability: PreviewFn<typeof replaceHandSchema> = (ctx) =>
  previewReplaceHand(ctx, ctx.data);
export const previewReverseHandCapability: PreviewFn<typeof reverseHandSchema> = (ctx) =>
  previewReverseHand(ctx, ctx.data);
export const previewUnlinkHandCapability: PreviewFn<typeof unlinkHandSchema> = (ctx) =>
  previewUnlinkHand(ctx, ctx.data);
