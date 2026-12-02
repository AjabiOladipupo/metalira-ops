import "server-only";

/**
 * Slice 6.5's receipt hook: called once a payment is confirmed (by the exact-match rule or by a
 * person), with the payments confirmed. A no-op until slice 6.6 numbers the receipt inside
 * `confirm_payment`'s transaction and emails it (decision 17, `auto_email_receipts`) in `after()`.
 * It must never throw: a receipt that fails is retried by the daily job (6.6).
 */
export async function onPaymentsConfirmed(
  organisationId: string,
  paymentIds: readonly string[],
): Promise<void> {
  void organisationId;
  void paymentIds;
}
