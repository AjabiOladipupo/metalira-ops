/**
 * Payment-provider and payment-app names as words, for refusing them in free text that must not
 * route a payment (the Lira payment reminder's opening, slice L2.8). Browser-safe: a list only.
 * Kept here because provider names stay inside src/lib/payments/ (CLAUDE.md stack note).
 */
export const PAYMENT_PROVIDER_WORDS: readonly string[] = [
  "paystack",
  "flutterwave",
  "monnify",
  "remita",
  "interswitch",
  "quickteller",
  "paypal",
  "stripe",
  "chipper",
  "barter",
];
