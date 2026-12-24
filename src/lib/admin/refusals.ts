import { REFUSALS, refusalText } from "@/lib/refusals";

/**
 * Slice AP.1: what the admin portal says for each refusal the database gives (MLPA0 to MLPXA,
 * docs/ADMIN_PORTAL.md "Refusals"). Anything else gets one plain line, never the raw error.
 * Slice 11.0: the words are in `src/lib/refusals.ts`.
 */

/** The portal's refusal codes (MLPA* and MLPX*), less the two history guards no form reaches. */
const ADMIN_CODE = /^MLP(?:A[0-9A-Z]|X[0-9A-Z])$/;
const ADMIN_NEVER_SHOWN = new Set(["MLPAD", "MLPAE"]);

/** Slice 11.0: the words live in the central map; this is its admin-portal view. */
export const ADMIN_REFUSALS: Record<string, string> = Object.fromEntries(
  Object.keys(REFUSALS)
    .filter((code) => ADMIN_CODE.test(code) && !ADMIN_NEVER_SHOWN.has(code))
    .sort()
    .map((code) => [code, refusalText(code) ?? ""]),
);

/**
 * Slice AP.3: the database's own sentences, written for people, shown as they are for these codes
 * (9.4's plan checks, Shifts still on the roster, a credit note's invoice, a pending
 * cancel that holds the plan, MLSY4).
 */
const PASS_THROUGH = new Set(["MLSUA", "MLSU4", "MLMO3", "MLSU9", "MLSY4", "MLSW1"]);

/** A company action's refusal: the portal's line, or the database's own sentence for a few codes. */
export function companyActionMessage(error: { code?: string; message?: string } | null): string {
  if (error?.code && PASS_THROUGH.has(error.code) && error.message) return error.message;
  if (error?.code?.startsWith("MLTW")) return refusalText(error.code) ?? ADMIN_SOMETHING_WRONG;
  return adminRefusalMessage(error?.code);
}

export const ADMIN_SOMETHING_WRONG = "Something went wrong on our side. Try again in a minute.";

export function adminRefusalMessage(code: string | null | undefined): string {
  return (code && ADMIN_REFUSALS[code]) || ADMIN_SOMETHING_WRONG;
}
