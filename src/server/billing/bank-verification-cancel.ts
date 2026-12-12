import "server-only";

import { createHash } from "node:crypto";

import { z } from "zod";

import { createAdminSupabase } from "@/server/supabase/admin";

import { byteaHex, fromBytea, hashesEqual, sha256Bytes } from "./bank-verification-notices";

/**
 * Slice 9.5: the cancel link emailed to every owner when an owner confirms their own bank account
 * documents alone (FP.3's rules). `<origin>/bank-verification/cancel/<id>.<secret>`: the secret is
 * HMAC-SHA256 of the id (its own purpose), the database keeps only its sha256 in FP.3's table.
 * The page compares hashes in constant time before it shows anything, and the database checks again
 * when the link is used (once, until the hold ends). Using it cancels the verification, signs that
 * owner out everywhere, makes them choose a new password, and closes every solo path for 30 days.
 * The limits are FP.3's (page views 60 an hour an address; cancels 10 an hour a link and 30 an hour
 * an address). Tokens and links are never logged.
 */

export const verificationCancelTokenSchema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[A-Za-z0-9_-]{43}$/);

export function parseVerificationCancelToken(raw: unknown): { id: string; secret: string } | null {
  const parsed = verificationCancelTokenSchema.safeParse(raw);
  if (!parsed.success) return null;
  const [id, secret] = parsed.data.split(".") as [string, string];
  return { id, secret };
}

function limitKey(prefix: "view" | "ip" | "token", value: string): string {
  return `${prefix}:${createHash("sha256").update(`verification-cancel:${prefix}:${value}`).digest("hex")}`;
}

function limitAddress(ip: string | null): string | null {
  if (ip) return ip;
  return process.env.VERCEL ? null : "local";
}

async function attemptAllowed(keys: string[]): Promise<boolean> {
  try {
    const { data, error } = await createAdminSupabase().rpc("solo_cancel_link_attempt_allowed", {
      p_keys: keys,
    });
    if (error) throw new Error(error.code);
    return data === true;
  } catch (error) {
    console.error(
      "billing.verification_cancel_limit_failed:",
      error instanceof Error ? error.name : "unknown",
    );
    return false;
  }
}

export type VerificationCancelLookup =
  | { state: "invalid" | "unavailable" | "limited" }
  | {
      state: "used" | "expired" | "not_on_hold" | "ready";
      organisationName: string;
      bankName: string;
      last4: string;
      countsAt: string;
    };

export async function lookupVerificationCancel(
  raw: unknown,
  ip: string | null,
  options: { count?: boolean } = {},
): Promise<VerificationCancelLookup> {
  const address = limitAddress(ip);
  if (
    options.count !== false &&
    (!address || !(await attemptAllowed([limitKey("view", address)])))
  ) {
    return { state: "limited" };
  }
  const token = parseVerificationCancelToken(raw);
  if (!token) return { state: "invalid" };
  let row;
  try {
    const { data, error } = await createAdminSupabase().rpc(
      "bank_verification_cancel_token_lookup",
      {
        p_token_id: token.id,
      },
    );
    if (error) throw new Error(error.code);
    row = data?.[0];
  } catch (error) {
    console.error(
      "billing.verification_cancel_lookup_failed:",
      error instanceof Error ? error.name : "unknown",
    );
    return { state: "unavailable" };
  }
  if (!row || !hashesEqual(fromBytea(row.token_hash), sha256Bytes(token.secret))) {
    return { state: "invalid" };
  }
  const about = {
    organisationName: row.organisation_name,
    bankName: row.bank_name,
    last4: row.account_last4,
    countsAt: row.hold_ends_at,
  };
  if (row.used_at) return { state: "used", ...about };
  if (Date.parse(row.expires_at) <= Date.now()) return { state: "expired", ...about };
  if (!row.on_hold) return { state: "not_on_hold", ...about };
  return { state: "ready", ...about };
}

const CANT_USE = "This link can't be used. It may have been used already or expired.";
const NOT_ON_HOLD = "This verification is no longer on hold, so there is nothing to cancel.";
const TRY_AGAIN = "We couldn't check this link just now. Try again in a minute.";

export type VerificationCancelResult = { ok: true; last4: string } | { ok: false; message: string };

export async function cancelVerificationByToken(
  raw: unknown,
  ip: string | null,
): Promise<VerificationCancelResult> {
  const parsed = parseVerificationCancelToken(raw);
  if (!parsed) return { ok: false, message: CANT_USE };
  const address = limitAddress(ip);
  if (
    !address ||
    !(await attemptAllowed([limitKey("token", parsed.id), limitKey("ip", address)]))
  ) {
    return { ok: false, message: TRY_AGAIN };
  }
  const found = await lookupVerificationCancel(raw, ip, { count: false });
  if (found.state === "unavailable" || found.state === "limited") {
    return { ok: false, message: TRY_AGAIN };
  }
  if (found.state === "not_on_hold") return { ok: false, message: NOT_ON_HOLD };
  if (found.state !== "ready") return { ok: false, message: CANT_USE };
  try {
    const { error } = await createAdminSupabase().rpc("cancel_bank_verification_by_token", {
      p_token_id: parsed.id,
      p_token_hash: byteaHex(sha256Bytes(parsed.secret)),
    });
    if (error) {
      if (error.code === "MLOS6") return { ok: false, message: CANT_USE };
      if (error.code === "MLOS7") return { ok: false, message: NOT_ON_HOLD };
      throw new Error(error.code);
    }
  } catch (error) {
    console.error(
      "billing.verification_cancel_failed:",
      error instanceof Error ? error.name : "unknown",
    );
    return { ok: false, message: "That didn't work. Try again in a minute." };
  }
  return { ok: true, last4: found.last4 };
}
