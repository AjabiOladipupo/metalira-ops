import "server-only";

import { parseRequiredFrom } from "@/lib/bank-verification";

/**
 * Slice 9.5: `BANK_VERIFICATION_REQUIRED_FROM` (server-only env, a date like 2027-01-15). From
 * that Lagos date, an invoice posted while the company's bank account isn't verified prints
 * "Bank details not yet verified. Contact <company> for the account to pay into." in place of the
 * account, in its PDF, its email and its reminders. Unset (the default): every invoice keeps
 * printing the account with the line "Metalira Ops doesn't check bank details", and the app warns
 * the company to verify (Claude default under the owner's delegation, 12 Dec 2026: warn first,
 * enforce on a date the owner sets).
 */
export function bankVerificationRequiredFrom(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | null {
  return parseRequiredFrom(env.BANK_VERIFICATION_REQUIRED_FROM);
}
