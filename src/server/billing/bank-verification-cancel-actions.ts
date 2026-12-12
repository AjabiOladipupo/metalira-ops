"use server";

import { headers } from "next/headers";

import type { SoloCancelState } from "@/lib/company-bank";
import { clientIp } from "@/server/identity/worker-sign-in";

import { cancelVerificationByToken } from "./bank-verification-cancel";

/**
 * Slice 9.5: "Cancel this verification" on the page the emailed link opens. No sign-in: the link
 * is the proof (single use, until the hold ends, checked in constant time and again by the
 * database). Cancelling also signs that owner out everywhere. The token is never logged.
 */
export async function cancelBankVerificationAction(
  _prev: SoloCancelState,
  formData: FormData,
): Promise<SoloCancelState> {
  const result = await cancelVerificationByToken(formData.get("token"), clientIp(await headers()));
  if (!result.ok) return { ok: false, message: result.message };
  return {
    ok: true,
    message: `Cancelled. The account ending ${result.last4} isn't marked verified. That account was signed out everywhere: sign in again and choose a new password.`,
  };
}
