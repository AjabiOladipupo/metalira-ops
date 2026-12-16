import "server-only";

import { createHash } from "node:crypto";

import type { SupabaseClient, User } from "@supabase/supabase-js";
import { createElement } from "react";
import { z } from "zod";

import { INBOX_EMAIL_CAPS } from "@/lib/inbox";
import { isRole } from "@/lib/roles";
import { emailAppUrl } from "@/server/email/config";
import { sendEmail } from "@/server/email/send";
import { emailDisplayName } from "@/server/email/team";
import { GoogleLinkedEmail, googleLinkedSubject } from "@/server/email/templates/google-linked";
import { createAdminSupabase } from "@/server/supabase/admin";
import type { Database } from "@/types/db";

/**
 * Slice GS.1 (independent security review M1): when a Google account is first linked to a manager
 * login, every owner of each company the login manages is emailed once (names and the address
 * only). Sent after the response, inside the shared manager email caps
 * (public.claim_manager_email, kind `google_linked`, one claim per company and identity), so a
 * retry or a second sign-in never sends twice. Addresses are never logged.
 */

type Admin = SupabaseClient<Database>;

/** A Google identity counts as first linked for this long after Supabase made it. */
export const GOOGLE_LINK_FRESH_MS = 15 * 60 * 1000;

/** The Google identities made in the last GOOGLE_LINK_FRESH_MS. */
export function freshGoogleIdentities(user: Pick<User, "identities">, now = Date.now()) {
  return (user.identities ?? []).filter((identity) => {
    if (identity.provider !== "google" || !identity.created_at) return false;
    const made = Date.parse(identity.created_at);
    return !Number.isNaN(made) && now - made >= 0 && now - made <= GOOGLE_LINK_FRESH_MS;
  });
}

/** A stable uuid for one company and one identity (claim_manager_email's ref). */
export function noticeRef(organisationId: string, identityId: string): string {
  const hex = createHash("sha256")
    .update(`google_linked:${organisationId}:${identityId}`)
    .digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function logFailure(what: string, error: unknown) {
  console.error(`identity.${what}:`, error instanceof Error ? error.name : "unknown");
}

export interface GoogleLinkedResult {
  sent: number;
  /** False when something failed before every company was handled (the job tries again). */
  ok: boolean;
}

/**
 * Emails the owners about a first Google link. Never throws; returns how many emails went. The
 * callback passes the login's fresh Google identities; the daily job (re-review L-R1) passes the
 * outbox's identity ids. Both claim the same ref per company and identity, so nothing goes twice.
 */
export async function notifyGoogleLinked(
  user: Pick<User, "id" | "email" | "identities">,
  deps: { admin?: Admin; send?: typeof sendEmail; now?: number; identityIds?: string[] } = {},
): Promise<number> {
  return (await notifyGoogleLinkedResult(user, deps)).sent;
}

export async function notifyGoogleLinkedResult(
  user: Pick<User, "id" | "email" | "identities">,
  deps: { admin?: Admin; send?: typeof sendEmail; now?: number; identityIds?: string[] } = {},
): Promise<GoogleLinkedResult> {
  const fresh = deps.identityIds
    ? deps.identityIds.map((id) => ({ identity_id: id, id }))
    : freshGoogleIdentities(user, deps.now);
  if (fresh.length === 0 || !user.email) return { sent: 0, ok: true };
  let sent = 0;
  try {
    const admin = deps.admin ?? createAdminSupabase();
    const send = deps.send ?? sendEmail;
    const { data: rows, error } = await admin
      .from("memberships")
      .select("organisation_id, role, organisations ( name )")
      .eq("user_id", user.id);
    if (error) throw new Error(error.code);
    const companies = (rows ?? []).filter((r) => isRole(r.role) && r.role !== "worker");
    if (companies.length === 0) return { sent: 0, ok: true };
    const { data: profile } = await admin
      .from("profiles")
      .select("full_name")
      .eq("user_id", user.id)
      .maybeSingle();
    const managerName = emailDisplayName(profile?.full_name ?? null);
    const appUrl = emailAppUrl();
    for (const company of companies) {
      const { data: owners, error: ownersError } = await admin
        .from("memberships")
        .select("user_id")
        .eq("organisation_id", company.organisation_id)
        .eq("role", "owner");
      if (ownersError) throw new Error(ownersError.code);
      const recipients: string[] = [];
      for (const owner of owners ?? []) {
        const { data } = await admin.auth.admin.getUserById(owner.user_id);
        const to = data.user?.email;
        if (to && data.user?.email_confirmed_at && z.email().safeParse(to).success) {
          recipients.push(to);
        }
      }
      if (recipients.length === 0) continue;
      for (const identity of fresh) {
        const ref = noticeRef(company.organisation_id, identity.identity_id ?? identity.id);
        const claim = await admin.rpc("claim_manager_email", {
          p_organisation_id: company.organisation_id,
          p_kind: "google_linked",
          p_ref_id: ref,
          p_recipients: Math.min(recipients.length, 10),
          p_org_cap: INBOX_EMAIL_CAPS.perCompany,
          p_global_cap: INBOX_EMAIL_CAPS.overall,
        });
        if (claim.error) throw new Error(claim.error.code);
        if (!claim.data) continue;
        const organisationName = emailDisplayName(company.organisations?.name ?? null);
        for (const to of recipients.slice(0, 10)) {
          await send({
            to,
            subject: googleLinkedSubject(organisationName),
            react: createElement(GoogleLinkedEmail, {
              organisationName,
              managerName,
              managerEmail: user.email,
              appUrl,
            }),
            tags: [{ name: "type", value: "google_linked" }],
            idempotencyKey: `google-linked/${ref}/${createHash("sha256").update(to).digest("hex").slice(0, 16)}`,
          });
          sent += 1;
        }
      }
    }
  } catch (error) {
    logFailure("google_linked_notice_failed", error);
    return { sent, ok: false };
  }
  return { sent, ok: true };
}

/**
 * Re-review L-R1: the daily job's part. Every Google identity the database recorded (any path,
 * the app's callback or not) in the last 7 days and not yet handled; marked done once its owners'
 * emails were claimed and sent (or there was nobody to tell). Returns the identities handled.
 */
export async function sendGoogleLinkNotices(
  deps: { admin?: Admin; send?: typeof sendEmail } = {},
): Promise<number> {
  let handled = 0;
  try {
    const admin = deps.admin ?? createAdminSupabase();
    const { data, error } = await admin.rpc("google_link_notices_due", { p_limit: 100 });
    if (error) throw new Error(error.code);
    for (const row of data ?? []) {
      const { data: found, error: userError } = await admin.auth.admin.getUserById(row.user_id);
      if (userError) continue;
      const user = found.user;
      const result = user
        ? await notifyGoogleLinkedResult(user, {
            admin,
            ...(deps.send ? { send: deps.send } : {}),
            identityIds: [row.identity_id],
          })
        : { sent: 0, ok: true };
      if (!result.ok) continue;
      const done = await admin.rpc("google_link_notice_done", { p_identity_id: row.identity_id });
      if (!done.error) handled += 1;
    }
  } catch (error) {
    logFailure("google_link_notices_failed", error);
  }
  return handled;
}
