/**
 * Slice AP.2: why an owner closed the company's account, chosen from this list when closing
 * (Settings > Data and export) and counted on the admin portal's overview as customers lost.
 * The same codes as the check on public.company_closures.reason (migration
 * 20261213110000_admin_overview). No free text: the reason never holds personal data.
 */

export const CLOSURE_REASONS = [
  "too_expensive",
  "missing_features",
  "not_using",
  "moved_elsewhere",
  "business_closed",
  "support_or_reliability",
  "other",
] as const;

export type ClosureReason = (typeof CLOSURE_REASONS)[number];

export const CLOSURE_REASON_LABELS: Record<ClosureReason, string> = {
  too_expensive: "It costs too much",
  missing_features: "It's missing something we need",
  not_using: "We aren't using it enough",
  moved_elsewhere: "We moved to another product",
  business_closed: "The business closed or paused",
  support_or_reliability: "Problems with support or reliability",
  other: "Another reason",
};

/** A reason code in words; closures from before AP.2 have none ("not_given"). */
export function closureReasonLabel(code: string | null | undefined): string {
  if (!code || code === "not_given") return "Not given";
  return (CLOSURE_REASON_LABELS as Record<string, string>)[code] ?? code;
}

export function isClosureReason(value: unknown): value is ClosureReason {
  return typeof value === "string" && (CLOSURE_REASONS as readonly string[]).includes(value);
}
