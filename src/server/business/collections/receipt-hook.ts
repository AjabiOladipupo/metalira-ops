import "server-only";

import { after } from "next/server";

import { issueReceiptDocuments } from "./receipts";

/**
 * The receipt hook (slices 6.5 and 6.6): called once payments are confirmed (by the exact-match
 * rule after an import, or by a person's Accept, Change or Keep as credit) or allocated again,
 * with those payments. The database has already numbered each payment's receipt inside the
 * confirming transaction; this makes the receipt's PDF and, when the company emails receipts
 * (`organisations.auto_email_receipts`), emails it to the client's billing contacts (decision 17).
 *
 * Inside a request it runs in `after()`, once the response is sent, so the import or the Accept
 * never waits for the PDF or the email. Outside one (the database test suite, a script) it runs
 * before returning. It never throws: what fails is retried by the daily job (`retryReceipts`).
 */
export async function onPaymentsConfirmed(
  organisationId: string,
  paymentIds: readonly string[],
): Promise<void> {
  if (paymentIds.length === 0) return;
  const ids = [...paymentIds];
  const task = () => issueReceiptDocuments(organisationId, ids);
  try {
    after(task);
  } catch {
    // `after` throws outside a request scope.
    await task();
  }
}
