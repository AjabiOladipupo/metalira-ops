import "server-only";

import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";

import { parseSoloStatus, type SoloBankStatus } from "@/lib/company-bank";
import { addDays, formatDate, lagosToday } from "@/lib/dates";
import { derivePiiSubkey } from "@/server/crypto/pii";
import { emailAppUrl } from "@/server/email/config";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import { createAdminSupabase } from "@/server/supabase/admin";
import type { Database } from "@/types/db";

import { checkRequestedAccount, type CompanyBankStatus } from "./company-bank";
import { confirmSoloCompanyBankSchema, soloCancelTokenSchema } from "./schemas";

/**
 * The solo path to change the company bank account (Freelancer pack FP.3; docs/FREELANCER_PACK.md
 * section a; owner decisions of 2 Dec 2026). The database decides when it is open and enforces
 * it (migration 20261203130000): owner only, the company's only approver (and none removed or
 * demoted in the last 30 days), a PASSWORD sign-in in the last 5 minutes in a session that still
 * exists, no recovery or emailed sign-in link in the last 14 days, a 7-day hold, and back to
 * normal approval if a second approver joins. This module
 * adds what needs the server: the account-number check before confirming (as on approval), the
 * unpaid-invoices warning, and the cancel link.
 *
 * The cancel link is `<origin>/bank-change/cancel/<id>.<secret>`. The secret is
 * HMAC-SHA256(subkey "solo-bank-cancel", id), so a second email sweep sends the same link; the
 * database stores only sha256(secret). The page compares hashes in constant time before it shows
 * anything, and the database checks again when the link is used (single use, until the hold
 * ends). Tokens and links are never logged.
 */

type Client = SupabaseClient<Database>;
type Admin = ReturnType<typeof createAdminSupabase>;

const HMAC_PURPOSE = "solo-bank-cancel";

/** The secret half of a cancel link, derived from its id. */
function secretFor(tokenId: string): string {
  return createHmac("sha256", derivePiiSubkey(HMAC_PURPOSE)).update(tokenId).digest("base64url");
}

function sha256(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

const byteaHex = (value: Buffer) => `\\x${value.toString("hex")}`;

/** Reads a PostgREST bytea (`\x…` hex) into bytes, or null. */
function fromBytea(value: unknown): Buffer | null {
  if (typeof value !== "string" || !/^\\x([0-9a-f]{2})+$/i.test(value)) return null;
  return Buffer.from(value.slice(2), "hex");
}

/** Splits a token into its id and secret, or null when it isn't one. */
export function parseSoloCancelToken(raw: unknown): { id: string; secret: string } | null {
  const parsed = soloCancelTokenSchema.safeParse(raw);
  if (!parsed.success) return null;
  const [id, secret] = parsed.data.split(".") as [string, string];
  return { id, secret };
}

export function soloCancelPath(token: string): string {
  return `/bank-change/cancel/${token}`;
}

/**
 * The cancel link for one owner of a solo change on hold (server, secret key). Records it, or
 * reuses the one already recorded. Throws when the change is no longer on hold.
 */
export async function issueSoloCancelLink(
  admin: Admin,
  accountId: string,
  userId: string,
): Promise<string> {
  const candidate = randomUUID();
  const { data: storedId, error } = await admin.rpc("issue_solo_bank_cancel_token", {
    p_account_id: accountId,
    p_user_id: userId,
    p_token_id: candidate,
    p_token_hash: byteaHex(sha256(secretFor(candidate))),
  });
  if (error || !storedId)
    throw new Error(`Could not record the cancel link: ${error?.code ?? "none"}`);
  return `${emailAppUrl()}${soloCancelPath(`${storedId}.${secretFor(storedId)}`)}`;
}

export type SoloCancelLookup =
  | { state: "invalid" }
  | { state: "unavailable" }
  | { state: "limited" }
  | {
      state: "used" | "expired" | "not_on_hold" | "ready";
      organisationName: string;
      bankName: string;
      last4: string;
      appliesAfter: string | null;
    };

function limitKey(prefix: "view" | "ip" | "token", value: string): string {
  return `${prefix}:${createHash("sha256").update(`solo-cancel:${prefix}:${value}`).digest("hex")}`;
}

/**
 * The address to count against (slice 9.0, security review L4, as 8.5's accept link). On Vercel
 * x-real-ip is always set, so a missing one is refused. Off Vercel (local and CI runs, where
 * nothing sets it) every visitor is the same machine, so one local bucket is fair.
 */
function limitAddress(ip: string | null): string | null {
  if (ip) return ip;
  return process.env.VERCEL ? null : "local";
}

/**
 * Counts one try against the cancel link's limits (page views 60 an hour an address; cancels 10
 * an hour a link and 30 an hour an address) and says whether it may go ahead. Fails closed.
 */
async function attemptAllowed(keys: string[]): Promise<boolean> {
  try {
    const { data, error } = await createAdminSupabase().rpc("solo_cancel_link_attempt_allowed", {
      p_keys: keys,
    });
    if (error) throw new Error(error.code);
    return data === true;
  } catch (error) {
    console.error(
      "billing.solo_cancel_limit_failed:",
      error instanceof Error ? error.name : "unknown",
    );
    return false;
  }
}

/**
 * What the cancel page shows for a token. Anything that doesn't match, in constant time, is
 * `invalid`, with nothing about the company. `ip` is the platform's address for the visitor
 * (x-real-ip), or null; each view counts against it unless `count` is false.
 */
export async function lookupSoloCancel(
  raw: unknown,
  ip: string | null,
  options: { count?: boolean } = {},
): Promise<SoloCancelLookup> {
  const address = limitAddress(ip);
  if (
    options.count !== false &&
    (!address || !(await attemptAllowed([limitKey("view", address)])))
  ) {
    return { state: "limited" };
  }
  const token = parseSoloCancelToken(raw);
  if (!token) return { state: "invalid" };
  let row;
  try {
    const admin = createAdminSupabase();
    const { data, error } = await admin.rpc("solo_bank_cancel_token_lookup", {
      p_token_id: token.id,
    });
    if (error) throw new Error(error.code);
    row = data?.[0];
  } catch (error) {
    console.error(
      "billing.solo_cancel_lookup_failed:",
      error instanceof Error ? error.name : "unknown",
    );
    return { state: "unavailable" };
  }
  const stored = fromBytea(row?.token_hash);
  const given = sha256(token.secret);
  if (!row || !stored || stored.length !== given.length || !timingSafeEqual(stored, given)) {
    return { state: "invalid" };
  }
  const about = {
    organisationName: row.organisation_name,
    bankName: row.bank_name,
    last4: row.bank_account_last4,
    appliesAfter: row.applies_after,
  };
  if (row.used_at) return { state: "used", ...about };
  // A link belongs to one hold: if the change went back to waiting (and maybe was confirmed
  // again), this link is spent; the database checks this again when a link is used.
  const sameHold =
    row.applies_after !== null && Date.parse(row.applies_after) === Date.parse(row.expires_at);
  if (!sameHold) return { state: "not_on_hold", ...about };
  if (Date.parse(row.expires_at) <= Date.now()) return { state: "expired", ...about };
  if (row.status !== "approved" || !(row.solo_change || row.new_approver_hold)) {
    return { state: "not_on_hold", ...about };
  }
  return { state: "ready", ...about };
}

/** Password re-entries allowed for confirming alone, per user, in REAUTH_WINDOW_MINUTES. */
export const REAUTH_LIMIT = 5;
export const REAUTH_WINDOW_MINUTES = 15;

/**
 * Counts one password re-entry for confirming alone and says whether it may go to Supabase Auth
 * (security review, medium: 5 in 15 minutes per user, counted in the database by a hash of the
 * user id). Fails closed. Signing letters (slice 2.2a) has a count of its own with the same limits, so
 * that neither uses up the other's tries.
 */
export async function soloReauthAllowed(
  userId: string,
  step: "solo-reauth" | "letter-sign" = "solo-reauth",
): Promise<boolean> {
  const key = `${step}:${createHash("sha256").update(`${step}:${userId}`).digest("hex")}`;
  try {
    const { data, error } = await createAdminSupabase().rpc("solo_reauth_allowed", { p_key: key });
    if (error) throw new Error(error.code);
    return data === true;
  } catch (error) {
    console.error(
      "billing.solo_reauth_limit_failed:",
      error instanceof Error ? error.name : "unknown",
    );
    return false;
  }
}

export type SoloCancelResult = { ok: true; last4: string } | { ok: false; message: string };

const CANT_USE = "This link can't be used. It may have been used already or expired.";

/**
 * Uses a cancel link: the limits (10 an hour a link, 30 an hour an address), the constant-time
 * check, then the database checks it again, marks it used, cancels the change and signs that
 * owner out everywhere, in one transaction.
 */
export async function cancelSoloByToken(
  raw: unknown,
  ip: string | null,
): Promise<SoloCancelResult> {
  const parsed = parseSoloCancelToken(raw);
  if (!parsed) return { ok: false, message: CANT_USE };
  const address = limitAddress(ip);
  if (
    !address ||
    !(await attemptAllowed([limitKey("token", parsed.id), limitKey("ip", address)]))
  ) {
    return { ok: false, message: "We couldn't check this link just now. Try again in a minute." };
  }
  const found = await lookupSoloCancel(raw, ip, { count: false });
  if (found.state === "unavailable" || found.state === "limited") {
    return { ok: false, message: "We couldn't check this link just now. Try again in a minute." };
  }
  if (found.state === "not_on_hold") {
    return {
      ok: false,
      message: "This change is no longer on hold, so there is nothing to cancel.",
    };
  }
  if (found.state !== "ready") return { ok: false, message: CANT_USE };
  const token = parseSoloCancelToken(raw)!;
  try {
    const admin = createAdminSupabase();
    const { error } = await admin.rpc("cancel_solo_bank_change_by_token", {
      p_token_id: token.id,
      p_token_hash: byteaHex(sha256(token.secret)),
    });
    if (error) {
      if (error.code === "MLOS6") return { ok: false, message: CANT_USE };
      if (error.code === "MLOS7") {
        return {
          ok: false,
          message: "This change is no longer on hold, so there is nothing to cancel.",
        };
      }
      throw new Error(error.code);
    }
  } catch (error) {
    console.error("billing.solo_cancel_failed:", error instanceof Error ? error.name : "unknown");
    return { ok: false, message: "That didn't work. Try again in a minute." };
  }
  return { ok: true, last4: found.last4 };
}

// ---------------------------------------------------------------------------
// Confirming alone
// ---------------------------------------------------------------------------

/** Posted invoices issued in the last 30 days with money still owed (a warning, never a block). */
export async function countRecentUnpaidInvoices(
  supabase: Client,
  organisationId: string,
  now: Date = new Date(),
): Promise<number> {
  const { count, error } = await supabase
    .from("invoice_balances")
    .select("invoice_id", { count: "exact", head: true })
    .eq("organisation_id", organisationId)
    .gt("outstanding_kobo", 0)
    .gte("issue_date", addDays(lagosToday(now), -30));
  if (error) throw new Error(`Could not read unpaid invoices: ${error.code}`);
  return count ?? 0;
}

/** Whether the signed-in caller may confirm alone now, and if not why (the database decides). */
export async function loadSoloStatus(
  supabase: Client,
  organisationId: string,
): Promise<SoloBankStatus> {
  const { data, error } = await supabase.rpc("solo_bank_change_status", {
    p_organisation_id: organisationId,
  });
  if (error) return "not_owner";
  return parseSoloStatus(data);
}

export interface ConfirmedSolo {
  id: string;
  organisationId: string;
  status: CompanyBankStatus;
  appliesAfter: string | null;
  last4: string;
}

function fromDbError(error: PostgrestError): never {
  switch (error.code) {
    case "42501":
      throw new MutationError("forbidden", error.message || "Your role can't make this change.");
    case "MLOS1":
      throw new MutationError("invalid", error.message, { password: error.message });
    case "P0002":
    case "MLOB1":
    case "MLOB4":
    case "MLOS2":
      throw new MutationError("invalid", error.message);
  }
  throw new Error(`Database refused the change (${error.code})`);
}

/**
 * Money review M2: invoices already sent keep showing the account they were posted with, so the
 * owner keeps that account open until they are paid; new invoices show the new account once the
 * hold ends (`from`, a date). Nothing asks them to contact clients during the hold.
 */
export const UNPAID_WARNING = (n: number, from: string) =>
  `${n} invoice${n === 1 ? "" : "s"} from the last 30 days ${n === 1 ? "is" : "are"} still unpaid. ${n === 1 ? "It keeps" : "They keep"} showing the current account, so keep that account open until ${n === 1 ? "it is" : "they are"} paid. New invoices from ${from} show the new account. Tick the box to go on.`;

/** The day a solo change confirmed now takes effect, as the warning says it. */
export function soloEffectiveDate(now: Date = new Date()): string {
  return formatDate(addDays(lagosToday(now), 7));
}

/**
 * The owner confirms their own pending request alone. Run with the client that has just signed
 * in again (company-bank-actions.ts), so the database sees a fresh session.
 */
export const confirmSoloCompanyBankSpec: MutationSpec<
  typeof confirmSoloCompanyBankSchema,
  ConfirmedSolo
> = {
  area: "settings",
  schema: confirmSoloCompanyBankSchema,
  roles: ["owner"],
  run: async ({ supabase, organisationId, data }) => {
    // What the owner saw is what clients will pay into, as on a second person's approval.
    await checkRequestedAccount(supabase, organisationId, data.accountId);
    const unpaid = await countRecentUnpaidInvoices(supabase, organisationId);
    if (unpaid > 0 && !data.unpaidAcknowledged) {
      const warning = UNPAID_WARNING(unpaid, soloEffectiveDate());
      throw new MutationError("invalid", warning, { unpaidAcknowledged: warning });
    }
    const { data: rows, error } = await supabase.rpc("confirm_solo_org_bank_account", {
      p_organisation_id: organisationId,
      p_id: data.accountId,
    });
    if (error) fromDbError(error);
    const row = rows?.[0];
    if (!row)
      throw new MutationError(
        "invalid",
        "That request wasn't found, or someone has already decided it.",
      );
    return {
      id: row.id,
      organisationId,
      status: row.status,
      appliesAfter: row.applies_after,
      last4: row.bank_account_last4,
    };
  },
};
