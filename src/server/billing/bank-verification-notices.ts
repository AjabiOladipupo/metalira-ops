import "server-only";

import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";

import { createElement } from "react";
import { z } from "zod";

import { formatDateTime } from "@/lib/dates";
import { INBOX_EMAIL_CAPS } from "@/lib/inbox";
import { derivePiiSubkey } from "@/server/crypto/pii";
import { emailAppUrl } from "@/server/email/config";
import { sendEmail } from "@/server/email/send";
import { emailDisplayName } from "@/server/email/team";
import {
  VerificationDecidedEmail,
  VerificationSoloEmail,
  VerificationSubmittedEmail,
  verificationDecidedSubject,
  verificationSoloSubject,
  verificationSubmittedSubject,
} from "@/server/email/templates/bank-verification";
import { recipientsSeeingArea } from "@/server/identity/area-members";
import { createAdminSupabase } from "@/server/supabase/admin";

/**
 * Emails about bank account verification (slice 9.5), with the secret key because addresses live
 * in Supabase Auth. Never an address, a name or a digit in the logs.
 *
 * - Submitted: to each person who can approve (owner, super admin, ops manager, Finance an owner
 *   confirmed; Settings shown; never the sender), within the shared manager email caps: one claim
 *   per verification (`claim_manager_email`, kind `bank_verification_submitted`).
 * - Decided: to the sender, within the same caps (kind `bank_verification_decided`, one claim per
 *   decision).
 * - Solo (FP.3's rules): to every owner, with a cancel link that works signed out, as soon as an
 *   owner confirms alone, and a reminder 12 to 36 hours before it counts. These are security
 *   notices, outside the caps as FP.3's are (Claude default under the owner's delegation, 12 Dec
 *   2026). A solo approval counts only once its email went: the database marks it after at least
 *   one owner's email was accepted, with 24 hours of the hold left.
 *
 * Run after each change (`after()`) and daily (/api/cron/bank-detail-changes).
 */

type Admin = ReturnType<typeof createAdminSupabase>;

function logFailure(what: string, error: unknown): void {
  console.error(`billing.${what}:`, error instanceof Error ? error.name : "unknown");
}

async function addressOf(admin: Admin, userId: string): Promise<string | null> {
  const { data } = await admin.auth.admin.getUserById(userId);
  const email = data.user?.email;
  if (!email || !data.user?.email_confirmed_at || !z.email().safeParse(email).success) return null;
  return email;
}

async function fullName(admin: Admin, userId: string | null): Promise<string | null> {
  if (!userId) return null;
  const { data } = await admin
    .from("profiles")
    .select("full_name")
    .eq("user_id", userId)
    .maybeSingle();
  return emailDisplayName(data?.full_name?.trim() || null);
}

/** The people who can approve, by the database's rule, who see Settings, but not `except`. */
async function approverIds(
  admin: Admin,
  organisationId: string,
  except: string,
): Promise<string[]> {
  const { data, error } = await admin
    .from("memberships")
    .select("user_id, packs, payroll_approver_confirmed_at")
    .eq("organisation_id", organisationId)
    .overlaps("packs", ["owner", "super_admin", "ops_manager", "finance"]);
  if (error) throw new Error(`Could not read approvers: ${error.code}`);
  const ids = [
    ...new Set(
      (data ?? [])
        .filter((m) => {
          const packs = (m.packs ?? []) as string[];
          return (
            packs.includes("owner") ||
            packs.includes("super_admin") ||
            packs.includes("ops_manager") ||
            m.payroll_approver_confirmed_at !== null
          );
        })
        .map((m) => m.user_id),
    ),
  ].filter((id) => id !== except);
  return recipientsSeeingArea(admin, organisationId, "settings", ids);
}

async function claim(
  admin: Admin,
  organisationId: string,
  kind: "bank_verification_submitted" | "bank_verification_decided",
  refId: string,
  recipients: number,
): Promise<boolean> {
  const { data, error } = await admin.rpc("claim_manager_email", {
    p_organisation_id: organisationId,
    p_kind: kind,
    p_ref_id: refId,
    p_recipients: recipients,
    p_org_cap: INBOX_EMAIL_CAPS.perCompany,
    p_global_cap: INBOX_EMAIL_CAPS.overall,
  });
  if (error) throw new Error(`Could not check the email caps (${error.code})`);
  return data === true;
}

async function verificationHead(admin: Admin, organisationId: string, verificationId: string) {
  const { data, error } = await admin
    .from("bank_verifications")
    .select("id, submitted_by, bank_name, account_last4, organisations ( name )")
    .eq("organisation_id", organisationId)
    .eq("id", verificationId)
    .maybeSingle();
  if (error || !data) throw new Error(`Could not read the verification (${error?.code ?? "none"})`);
  const org = data.organisations as unknown as { name: string | null } | null;
  return {
    submittedBy: data.submitted_by,
    bankName: emailDisplayName(data.bank_name),
    last4: data.account_last4,
    organisationName: emailDisplayName(org?.name ?? null),
  };
}

/** After documents are sent: the approvers, once, inside the caps. */
export async function sendVerificationSubmittedNotices(
  organisationId: string,
  verificationId: string,
): Promise<void> {
  try {
    const admin = createAdminSupabase();
    const head = await verificationHead(admin, organisationId, verificationId);
    const ids = (await approverIds(admin, organisationId, head.submittedBy)).slice(0, 10);
    const to: { userId: string; email: string }[] = [];
    for (const userId of ids) {
      const email = await addressOf(admin, userId);
      if (email) to.push({ userId, email });
    }
    if (to.length === 0) return;
    if (
      !(await claim(
        admin,
        organisationId,
        "bank_verification_submitted",
        verificationId,
        to.length,
      ))
    ) {
      return;
    }
    const submitterName = await fullName(admin, head.submittedBy);
    for (const r of to) {
      try {
        await sendEmail({
          to: r.email,
          subject: verificationSubmittedSubject(head.organisationName),
          react: createElement(VerificationSubmittedEmail, {
            organisationName: head.organisationName,
            bankName: head.bankName,
            last4: head.last4,
            appUrl: emailAppUrl(),
            submitterName,
          }),
          tags: [{ name: "type", value: "bank_verification_submitted" }],
          idempotencyKey: `bank-verification-submitted/${verificationId}/${r.userId}`,
        });
      } catch (error) {
        logFailure("verification_submitted_email_failed", error);
      }
    }
  } catch (error) {
    logFailure("verification_submitted_notice_failed", error);
  }
}

/** After someone decides: the sender, once, inside the caps. */
export async function sendVerificationDecidedNotice(
  organisationId: string,
  verificationId: string,
  decisionId: string,
): Promise<void> {
  try {
    const admin = createAdminSupabase();
    const head = await verificationHead(admin, organisationId, verificationId);
    const { data: decision, error } = await admin
      .from("bank_verification_decisions")
      .select("decision, decided_by")
      .eq("organisation_id", organisationId)
      .eq("id", decisionId)
      .maybeSingle();
    if (error || !decision)
      throw new Error(`Could not read the decision (${error?.code ?? "none"})`);
    if (decision.decision !== "approved" && decision.decision !== "rejected") return;
    if (decision.decided_by === head.submittedBy) return;
    const email = await addressOf(admin, head.submittedBy);
    if (!email) return;
    if (!(await claim(admin, organisationId, "bank_verification_decided", decisionId, 1))) return;
    const approved = decision.decision === "approved";
    await sendEmail({
      to: email,
      subject: verificationDecidedSubject(approved),
      react: createElement(VerificationDecidedEmail, {
        organisationName: head.organisationName,
        bankName: head.bankName,
        last4: head.last4,
        appUrl: emailAppUrl(),
        approved,
        deciderName: await fullName(admin, decision.decided_by),
      }),
      tags: [{ name: "type", value: "bank_verification_decided" }],
      idempotencyKey: `bank-verification-decided/${decisionId}`,
    });
  } catch (error) {
    logFailure("verification_decided_notice_failed", error);
  }
}

// ---------------------------------------------------------------------------
// Cancel links (FP.3's table; HMAC purpose of their own)
// ---------------------------------------------------------------------------

const HMAC_PURPOSE = "bank-verification-cancel";

export function verificationCancelSecret(tokenId: string): string {
  return createHmac("sha256", derivePiiSubkey(HMAC_PURPOSE)).update(tokenId).digest("base64url");
}

export function sha256Bytes(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

export const byteaHex = (value: Buffer) => `\\x${value.toString("hex")}`;

/** Reads a PostgREST bytea (`\x…` hex) into bytes, or null. */
export function fromBytea(value: unknown): Buffer | null {
  if (typeof value !== "string" || !/^\\x([0-9a-f]{2})+$/i.test(value)) return null;
  return Buffer.from(value.slice(2), "hex");
}

export function hashesEqual(stored: Buffer | null, given: Buffer): boolean {
  return stored !== null && stored.length === given.length && timingSafeEqual(stored, given);
}

export function verificationCancelPath(token: string): string {
  return `/bank-verification/cancel/${token}`;
}

/** The cancel link for one owner of a solo verification on hold, recorded or reused. */
async function issueCancelLink(admin: Admin, decisionId: string, userId: string): Promise<string> {
  const candidate = randomUUID();
  const { data: storedId, error } = await admin.rpc("issue_bank_verification_cancel_token", {
    p_decision_id: decisionId,
    p_user_id: userId,
    p_token_id: candidate,
    p_token_hash: byteaHex(sha256Bytes(verificationCancelSecret(candidate))),
  });
  if (error || !storedId)
    throw new Error(`Could not record the cancel link: ${error?.code ?? "none"}`);
  return `${emailAppUrl()}${verificationCancelPath(`${storedId}.${verificationCancelSecret(storedId)}`)}`;
}

async function ownerIds(admin: Admin, organisationId: string): Promise<string[]> {
  const { data, error } = await admin
    .from("memberships")
    .select("user_id")
    .eq("organisation_id", organisationId)
    .eq("role", "owner");
  if (error) throw new Error(`Could not read owners: ${error.code}`);
  return [...new Set((data ?? []).map((m) => m.user_id))];
}

interface HoldRow {
  decision_id: string;
  /** solo_approved, or approved with someone new involved (rule 10's 7-day hold, review fix M4). */
  decision: string;
  organisation_id: string;
  hold_ends_at: string;
  bank_name: string;
  account_last4: string;
  organisation_name: string;
}

/** Emails every owner about one hold; true when at least one email was accepted. */
async function emailOwners(admin: Admin, hold: HoldRow, reminder: boolean): Promise<boolean> {
  let sent = false;
  for (const userId of await ownerIds(admin, hold.organisation_id)) {
    try {
      const email = await addressOf(admin, userId);
      if (!email) continue;
      const cancelUrl = await issueCancelLink(admin, hold.decision_id, userId);
      await sendEmail({
        to: email,
        subject: verificationSoloSubject(hold.account_last4),
        react: createElement(VerificationSoloEmail, {
          organisationName: emailDisplayName(hold.organisation_name),
          bankName: emailDisplayName(hold.bank_name),
          last4: hold.account_last4,
          appUrl: emailAppUrl(),
          countsAt: formatDateTime(hold.hold_ends_at),
          cancelUrl,
          reminder,
          newMember: hold.decision === "approved",
        }),
        tags: [
          {
            name: "type",
            value: reminder ? "bank_verification_solo_reminder" : "bank_verification_solo",
          },
        ],
        idempotencyKey: `bank-verification-${reminder ? "reminder" : "solo"}/${hold.decision_id}/${userId}`,
      });
      sent = true;
    } catch (error) {
      logFailure("verification_solo_email_failed", error);
    }
  }
  return sent;
}

/**
 * The solo holds' emails and reminders, for every company (the daily job) or one (after a confirm).
 * Returns how many emails' holds were marked.
 */
export async function sendVerificationSoloNotices(
  organisationId?: string,
): Promise<{ notified: number; reminded: number }> {
  const admin = createAdminSupabase();
  let notified = 0;
  let reminded = 0;
  try {
    const { data, error } = await admin.rpc("bank_verification_solo_notices_due");
    if (error) throw new Error(error.code);
    for (const hold of (data ?? []) as HoldRow[]) {
      if (organisationId && hold.organisation_id !== organisationId) continue;
      if (await emailOwners(admin, hold, false)) {
        const marked = await admin.rpc("mark_bank_verification_solo_notified", {
          p_decision_id: hold.decision_id,
        });
        if (marked.data === true) notified += 1;
      }
    }
  } catch (error) {
    logFailure("verification_solo_notices_failed", error);
  }
  try {
    const { data, error } = await admin.rpc("bank_verification_solo_reminders_due");
    if (error) throw new Error(error.code);
    for (const hold of (data ?? []) as HoldRow[]) {
      if (organisationId && hold.organisation_id !== organisationId) continue;
      if (await emailOwners(admin, hold, true)) {
        const marked = await admin.rpc("mark_bank_verification_solo_reminded", {
          p_decision_id: hold.decision_id,
        });
        if (marked.data === true) reminded += 1;
      }
    }
  } catch (error) {
    logFailure("verification_solo_reminders_failed", error);
  }
  return { notified, reminded };
}
