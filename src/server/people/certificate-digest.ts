import "server-only";

import { createHash } from "node:crypto";
import { createElement } from "react";
import { z } from "zod";

import { CERTIFICATE_EDITORS } from "@/lib/certificates/presets";
import { INBOX_EMAIL_CAPS } from "@/lib/inbox";
import { emailAppUrl } from "@/server/email/config";
import { sendEmail } from "@/server/email/send";
import { emailDisplayName } from "@/server/email/team";
import {
  CertificateDigestEmail,
  certificateDigestSubject,
} from "@/server/email/templates/certificate-digest";
import { usersCoveredByDigest, type DigestCoverage } from "@/server/home/daily-digest";
import { recipientsSeeingArea } from "@/server/identity/area-members";
import { createAdminSupabase } from "@/server/supabase/admin";

/**
 * The managers' daily certificate digest (slice L2.16). Run from the daily cron route
 * (/api/cron/query-reminders) after the query reminders. For each company where a certificate
 * entered its warning window or expired today, or a worker uploaded one that waits for a check
 * (public.certificate_digest_counts, on the company's own date; the email also counts every
 * upload waiting for a check), one email to each manager who edits certificates (owner, super admin, admin, HR, ops
 * manager; up to 10, never a custom role hiding People), counts only, with a link to People >
 * Certificates. A company with People switched off gets none (slice 11.2). A manager who has the
 * morning email on (slice 11.14) and gets its certificates row gets no separate digest: that
 * email carries the same totals each morning, so this one goes only to managers without it.
 *
 * Inside the shared caps: one public.claim_manager_email per company and day (kind
 * `certificate_digest`, a reference made from the company and its date), so a second run the same
 * day sends nothing. A day the job misses is not caught up: the next digest still gives the
 * totals, and the list is always in the app. Logs counts and error names only.
 */

type Admin = ReturnType<typeof createAdminSupabase>;

const MAX_RECIPIENTS = 10;
const MAX_COMPANIES = 200;

export interface CertificateDigestResult {
  companies: number;
  emailed: number;
  skipped: number;
  failed: number;
}

/** A stable reference for one company's digest on one day (a version-8 style UUID). */
export function digestRef(organisationId: string, today: string): string {
  const hex = createHash("sha256")
    .update(`certificate_digest|${organisationId}|${today}`)
    .digest("hex");
  const variant = ((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

async function managerAddresses(
  admin: Admin,
  organisationId: string,
  coverage?: DigestCoverage,
): Promise<string[]> {
  const { data, error } = await admin
    .from("memberships")
    .select("user_id")
    .eq("organisation_id", organisationId)
    .overlaps("packs", [...CERTIFICATE_EDITORS]);
  if (error) throw new Error(`Could not read managers (${error.code})`);
  const users = await recipientsSeeingArea(admin, organisationId, "people", [
    ...new Set((data ?? []).map((m) => m.user_id)),
  ]);
  // Slice 11.14: managers the morning email goes to, with this news in it, don't get this one.
  const covered = await usersCoveredByDigest(
    organisationId,
    users,
    "certificate_digest",
    admin,
    coverage,
  );
  const addresses: string[] = [];
  for (const userId of users) {
    if (addresses.length >= MAX_RECIPIENTS) break;
    if (covered.has(userId)) continue;
    const { data: user } = await admin.auth.admin.getUserById(userId);
    const to = user.user?.email;
    if (to && user.user?.email_confirmed_at && z.email().safeParse(to).success) {
      if (!addresses.some((a) => a.toLowerCase() === to.toLowerCase())) addresses.push(to);
    }
  }
  return addresses;
}

export async function runCertificateDigest(
  options: { coverage?: DigestCoverage } = {},
): Promise<CertificateDigestResult> {
  const admin = createAdminSupabase({ channel: "system" });
  const result: CertificateDigestResult = { companies: 0, emailed: 0, skipped: 0, failed: 0 };
  const { data, error } = await admin.rpc("certificate_digest_counts");
  if (error) throw new Error(`Could not count certificates (${error.code})`);
  const rows = (data ?? []).slice(0, MAX_COMPANIES);
  const appUrl = emailAppUrl();

  for (const row of rows) {
    result.companies += 1;
    try {
      // Slice 11.2: a company with People switched off has no certificates on screen, so no
      // digest either (the list it links to is People > Certificates).
      const { data: org, error: orgError } = await admin
        .from("organisations")
        .select("name, people_enabled")
        .eq("id", row.organisation_id)
        .maybeSingle();
      if (orgError) throw new Error(`Could not read the company (${orgError.code})`);
      if (!org || !org.people_enabled) {
        result.skipped += 1;
        continue;
      }
      const addresses = await managerAddresses(admin, row.organisation_id, options.coverage);
      if (addresses.length === 0) {
        result.skipped += 1;
        continue;
      }
      const ref = digestRef(row.organisation_id, row.today);
      const claim = await admin.rpc("claim_manager_email", {
        p_organisation_id: row.organisation_id,
        p_kind: "certificate_digest",
        p_ref_id: ref,
        p_recipients: addresses.length,
        p_org_cap: INBOX_EMAIL_CAPS.perCompany,
        p_global_cap: INBOX_EMAIL_CAPS.overall,
      });
      if (claim.error) throw new Error(`Could not check the email caps (${claim.error.code})`);
      if (!claim.data) {
        result.skipped += 1;
        continue;
      }
      for (const [i, to] of addresses.entries()) {
        try {
          await sendEmail({
            to,
            subject: certificateDigestSubject(row.entering, row.expired_today, row.waiting_new),
            react: createElement(CertificateDigestEmail, {
              organisationName: emailDisplayName(org.name),
              entering: row.entering,
              expiredToday: row.expired_today,
              expiring: row.expiring,
              expired: row.expired,
              waiting: row.waiting,
              waitingNew: row.waiting_new,
              listUrl: `${appUrl}/app/people/certificates`,
              appUrl,
            }),
            tags: [{ name: "type", value: "certificate_digest" }],
            idempotencyKey: `certificate-digest/${ref}/${i}`,
          });
          result.emailed += 1;
        } catch (sendError) {
          result.failed += 1;
          console.error(
            "people.certificate_digest_email_failed:",
            sendError instanceof Error ? sendError.name : "unknown",
          );
        }
      }
    } catch (companyError) {
      result.failed += 1;
      console.error(
        "people.certificate_digest_failed:",
        companyError instanceof Error ? companyError.name : "unknown",
      );
    }
  }
  return result;
}
