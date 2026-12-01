import { formatDate } from "@/lib/dates";
import { ACCOUNTANT_LINE, formatVatRate } from "@/lib/billing/vat";
import type { VatVersionPreview } from "@/server/business/invoicing/billing-settings-data";
import {
  previewVatVersionSpec,
  type vatVersionSchema,
} from "@/server/business/invoicing/billing-settings";

import type { CapabilityPreview, PreviewFn } from "./types";

/**
 * Previews for Settings > Billing (slice 6.0): what "Add a version" of the VAT rate will change,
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
