"use server";

import { headers } from "next/headers";

import type { SoloCancelState } from "@/lib/company-bank";
import { clientIp } from "@/server/identity/worker-sign-in";

import { cancelSoloByToken } from "./solo-bank-change";

/**
 * FP.3: the "Cancel this change" button on the page the emailed link opens. No sign-in: the link
 * is the proof (single use, until the hold ends, checked in constant time and again by the
 * database). Cancelling also signs that owner out everywhere. The token is never logged.
 */

export async function cancelSoloBankChangeAction(
  _prev: SoloCancelState,
  formData: FormData,
): Promise<SoloCancelState> {
  const result = await cancelSoloByToken(formData.get("token"), clientIp(await headers()));
  if (!result.ok) return { ok: false, message: result.message };
  return {
    ok: true,
    message: `Cancelled. Clients keep paying into your current account, not the one ending ${result.last4}. Your account was signed out everywhere: sign in again and change your password.`,
  };
}
