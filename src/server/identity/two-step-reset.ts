import "server-only";

import { createHash, randomBytes } from "node:crypto";

import { formatDateTime } from "@/lib/dates";
import { TWO_STEP_RESET_PATH } from "@/lib/auth/two-step";
import { errorSummary } from "@/lib/observability/scrub";
import { emailAppUrl } from "@/server/email/config";
import { createAdminSupabase } from "@/server/supabase/admin";

import { notifyTwoStep } from "./two-step-notices";

/**
 * Slice 2.6a, decision 8: a reset Metalira support started for someone nobody in their company can help. The
 * person confirms it from their own email, it takes effect 3 days later, and a second link stops it.
 * A link is `<reset id>.<43 random characters>`; the secret is made here, only its sha256 reaches the
 * database, and neither is ever logged. No link signs anybody in.
 */

const hash = (secret: string) => `\\x${createHash("sha256").update(secret).digest("hex")}`;
const newSecret = () => randomBytes(32).toString("base64url");

export function parseResetToken(raw: unknown): { id: string; secret: string } | null {
  if (typeof raw !== "string") return null;
  const m = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.([A-Za-z0-9_-]{43})$/.exec(raw);
  return m ? { id: m[1]!, secret: m[2]! } : null;
}

const link = (id: string, secret: string) =>
  `${emailAppUrl()}${TWO_STEP_RESET_PATH}/${id}.${secret}`;

/** Emails the confirm link of a reset support just started. False: nothing went. */
export async function sendResetConfirm(resetId: string, userId: string): Promise<boolean> {
  const secret = newSecret();
  const { data, error } = await createAdminSupabase().rpc("two_step_support_reset_issue", {
    p_reset_id: resetId,
    p_confirm_hash: hash(secret),
  });
  if (error || !data?.[0]) {
    console.error("identity.two_step_reset_issue_failed:", errorSummary(error));
    return false;
  }
  return notifyTwoStep("support_confirm", userId, resetId, { link: link(resetId, secret) });
}

export type ResetLink =
  | { state: "confirm" | "cancel"; dueAt: string | null }
  | { state: "invalid" | "limited" | "unavailable" };

/** FP.3's counter for emailed links, under this link's own keys: 60 views an hour an address. */
async function viewAllowed(ip: string | null): Promise<boolean> {
  if (!ip && process.env.VERCEL) return false;
  const key = createHash("sha256")
    .update(`two-step-reset:${ip ?? "local"}`)
    .digest("hex");
  const { data, error } = await createAdminSupabase().rpc("solo_cancel_link_attempt_allowed", {
    p_keys: [`view:${key}`],
  });
  return !error && data === true;
}

/** What a link opens. Reading it changes nothing: mail scanners follow links. */
export async function lookupReset(raw: unknown, ip: string | null): Promise<ResetLink> {
  if (!(await viewAllowed(ip))) return { state: "limited" };
  const token = parseResetToken(raw);
  if (!token) return { state: "invalid" };
  const { data, error } = await createAdminSupabase().rpc("two_step_support_reset_lookup", {
    p_reset_id: token.id,
    p_hash: hash(token.secret),
  });
  if (error) return { state: "unavailable" };
  const row = data?.[0];
  return row
    ? { state: row.step === "cancel" ? "cancel" : "confirm", dueAt: row.due_at }
    : { state: "invalid" };
}

const SPENT = "This link can't be used. It may have been used already or expired.";
const LATER = "That didn't go through. Try again in a minute.";

/** The button on that page: confirms or stops, whichever the link is for now. */
export async function answerResetLink(
  raw: unknown,
  ip: string | null,
): Promise<{ ok: boolean; message: string }> {
  const found = await lookupReset(raw, ip);
  const token = parseResetToken(raw);
  if (found.state === "limited" || found.state === "unavailable")
    return { ok: false, message: LATER };
  if (found.state === "invalid" || !token) return { ok: false, message: SPENT };
  const admin = createAdminSupabase();
  if (found.state === "cancel") {
    const { error } = await admin.rpc("two_step_support_reset_cancel", {
      p_reset_id: token.id,
      p_cancel_hash: hash(token.secret),
    });
    if (error) return { ok: false, message: error.code === "MLTWC" ? SPENT : LATER };
    return { ok: true, message: "Stopped. Two-step sign-in stays on, and nothing has changed." };
  }
  const cancel = newSecret();
  const { data, error } = await admin.rpc("two_step_support_reset_confirm", {
    p_reset_id: token.id,
    p_confirm_hash: hash(token.secret),
    p_cancel_hash: hash(cancel),
  });
  const row = data?.[0];
  if (error || !row) return { ok: false, message: error?.code === "MLTWC" ? SPENT : LATER };
  const at = formatDateTime(row.due_at);
  // The other owners hear now, not when it is over; without the link (review N2).
  const told = await notifyTwoStep("support_waiting", row.user_id, token.id, {
    owners: true,
    at,
    link: link(token.id, cancel),
  });
  return {
    ok: true,
    message: `Confirmed. Sign in with your password on or after ${at}, then set up your new phone. ${told ? "We emailed you a link that stops it." : "Our email with the link that stops it didn't go: if you need to stop it, write to Metalira support."}`,
  };
}

/** The daily job: resets whose 3 days are over, and locks nobody was emailed about. */
export async function applyDueResets(): Promise<number> {
  const { data, error } = await createAdminSupabase().rpc("two_step_support_resets_due");
  if (error) {
    console.error("identity.two_step_due_resets_failed:", errorSummary(error));
    return 0;
  }
  const day = new Date().toISOString().slice(0, 10);
  for (const userId of data ?? []) {
    await notifyTwoStep("support_reset", userId, `${userId}/${day}`, { owners: true });
  }
  return (data ?? []).length;
}
