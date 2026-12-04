import "server-only";

import { createElement } from "react";
import { z } from "zod";

import { INCIDENT_SEVERITIES } from "@/lib/incidents";
import { INBOX_EMAIL_CAPS } from "@/lib/inbox";
import { emailAppUrl } from "@/server/email/config";
import { sendEmail } from "@/server/email/send";
import { emailDisplayName } from "@/server/email/team";
import { IncidentHighEmail, incidentHighSubject } from "@/server/email/templates/incident-high";
import { createAdminSupabase } from "@/server/supabase/admin";

/**
 * "A high-severity incident sends one email to the site's ops manager" (slice L2.17, rule 8:
 * email or in-app only, never SMS or WhatsApp). Ops managers aren't tied to sites (as for leave
 * cover, slice 4.5), so every ops manager of the company counts as the site's (owner, super admin
 * or admin when there is none), at most 5, never the person who reported it. Managers have no
 * inbox yet (docs/PHASE_4.md), so the in-app notice is the open high-severity count on the
 * Incidents page and on Live attendance.
 *
 * One claim per incident (public.claim_manager_email, kind `incident_high`): a resend of the
 * same report never emails twice, and the shared caps (30 a company, 80 overall a day) hold.
 * The email names the site, the company's kind and the time; never the report's words.
 *
 * Runs after the report is saved (from `after()`), with the secret key because manager addresses
 * live in Supabase Auth. The organisation and incident come from the saved row, read back here,
 * never from request input. Never undoes anything; logs error names only.
 */

type Admin = ReturnType<typeof createAdminSupabase>;

const MAX_RECIPIENTS = 5;

function logFailure(what: string, error: unknown): void {
  console.error(`incidents.${what}:`, error instanceof Error ? error.name : "unknown");
}

async function recipients(admin: Admin, organisationId: string, reportedBy: string) {
  const { data, error } = await admin
    .from("memberships")
    .select("user_id, packs")
    .eq("organisation_id", organisationId)
    .overlaps("packs", ["owner", "super_admin", "admin", "ops_manager"]);
  if (error) throw new Error(`Could not read managers (${error.code})`);
  const members = (data ?? []).filter((m) => m.user_id !== reportedBy);
  let users = members
    .filter((m) => m.packs.includes("ops_manager") && !m.packs.includes("admin"))
    .map((m) => m.user_id);
  if (users.length === 0) {
    users = members
      .filter((m) => m.packs.some((p) => ["owner", "super_admin", "admin"].includes(p)))
      .map((m) => m.user_id);
  }
  return [...new Set(users)].slice(0, MAX_RECIPIENTS);
}

function formatWhen(at: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  })
    .format(new Date(at))
    .replace(" at ", ", ");
}

/** Emails the ops managers about one high-severity incident. Returns how many emails went. */
export async function notifyHighIncident(
  organisationId: string,
  incidentId: string,
): Promise<number> {
  try {
    z.uuid().parse(organisationId);
    z.uuid().parse(incidentId);
    const admin = createAdminSupabase({ channel: "system" });
    const { data: incident, error } = await admin
      .from("incidents")
      .select(
        "id, current_severity, occurred_at, reported_by, sites ( name ), kind:incident_kinds!incidents_current_kind_fkey ( name ), organisations ( name, timezone )",
      )
      .eq("organisation_id", organisationId)
      .eq("id", incidentId)
      .maybeSingle();
    if (error) throw new Error(`Could not read the incident (${error.code})`);
    if (!incident || !(INCIDENT_SEVERITIES as readonly string[]).includes(incident.current_severity)) {
      return 0;
    }
    if (incident.current_severity !== "high") return 0;

    const addresses: string[] = [];
    for (const userId of await recipients(admin, organisationId, incident.reported_by)) {
      const { data: user } = await admin.auth.admin.getUserById(userId);
      const to = user.user?.email;
      if (to && user.user?.email_confirmed_at && z.email().safeParse(to).success)
        addresses.push(to);
    }
    if (addresses.length === 0) return 0;

    const claim = await admin.rpc("claim_manager_email", {
      p_organisation_id: organisationId,
      p_kind: "incident_high",
      p_ref_id: incidentId,
      p_recipients: addresses.length,
      p_org_cap: INBOX_EMAIL_CAPS.perCompany,
      p_global_cap: INBOX_EMAIL_CAPS.overall,
    });
    if (claim.error) throw new Error(`Could not check the email caps (${claim.error.code})`);
    if (!claim.data) return 0;

    const appUrl = emailAppUrl();
    const siteName = emailDisplayName(incident.sites?.name ?? null);
    const kindName = emailDisplayName(incident.kind?.name ?? null);
    const when = formatWhen(incident.occurred_at, incident.organisations?.timezone ?? "Africa/Lagos");
    let sent = 0;
    for (const [i, to] of addresses.entries()) {
      try {
        await sendEmail({
          to,
          subject: incidentHighSubject(siteName),
          react: createElement(IncidentHighEmail, {
            organisationName: emailDisplayName(incident.organisations?.name ?? null),
            siteName,
            kindName,
            when,
            incidentUrl: `${appUrl}/app/incidents/${incidentId}`,
            appUrl,
          }),
          tags: [{ name: "type", value: "incident_high" }],
          idempotencyKey: `incident-high/${incidentId}/${i}`,
        });
        sent += 1;
      } catch (error) {
        logFailure("high_email_failed", error);
      }
    }
    return sent;
  } catch (error) {
    logFailure("high_notice_failed", error);
    return 0;
  }
}
