import "server-only";

import { createElement } from "react";
import { z } from "zod";

import { INCIDENT_SEVERITIES } from "@/lib/incidents";
import { emailAppUrl } from "@/server/email/config";
import { sendEmail } from "@/server/email/send";
import { emailDisplayName } from "@/server/email/team";
import { IncidentHighEmail, incidentHighSubject } from "@/server/email/templates/incident-high";
import { recipientsSeeingArea } from "@/server/identity/area-members";
import { createAdminSupabase } from "@/server/supabase/admin";

/**
 * "A high-severity incident sends one email to the site's ops manager" (slice L2.17, rule 8:
 * email or in-app only, never SMS or WhatsApp). Ops managers aren't tied to sites (as for leave
 * cover, slice 4.5), so every ops manager of the company counts as the site's (owner, super admin
 * or admin when there is none), at most 5, never the person who reported it. Managers have no
 * inbox yet (docs/PHASE_4.md), so the in-app notice is the open high-severity count on the
 * Incidents page and on Live attendance.
 *
 * One claim per incident (public.claim_incident_high_email): a resend of the same report never
 * emails twice. These emails have their own cap, at most 5 incidents a company in any 24 hours
 * (security review M2); after that only the in-app banner and count show. They never count
 * against the shared caps (30 a company, 80 overall a day) that payroll, leave and worker
 * notices depend on. Recipients whose custom role hides Live attendance are left out
 * (recipientsSeeingArea, security review L5). The person a report about a supervisor names
 * (the reporter's line manager, by membership, worker or user) is never emailed, whatever their
 * role (FU.1 security review M1, Claude default under the owner's delegation, 4 Dec 2026).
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

type Named = {
  about_supervisor: boolean;
  about_user_id: string | null;
  about_membership_id: string | null;
  about_worker_id: string | null;
};

/** The users a report about a supervisor names: never emailed about it (FU.1 review M1). */
function namedUsers(
  incident: Named,
  members: readonly { id: string; user_id: string; worker_id: string | null }[],
): Set<string> {
  const named = new Set<string>();
  if (!incident.about_supervisor) return named;
  if (incident.about_user_id) named.add(incident.about_user_id);
  for (const m of members) {
    if (
      (incident.about_membership_id && m.id === incident.about_membership_id) ||
      (incident.about_worker_id && m.worker_id === incident.about_worker_id)
    ) {
      named.add(m.user_id);
    }
  }
  return named;
}

async function recipients(
  admin: Admin,
  organisationId: string,
  reportedBy: string,
  incident: Named,
) {
  const { data, error } = await admin
    .from("memberships")
    .select("id, user_id, worker_id, packs")
    .eq("organisation_id", organisationId)
    .overlaps("packs", ["owner", "super_admin", "admin", "ops_manager"]);
  if (error) throw new Error(`Could not read managers (${error.code})`);
  // Only members who can open Incidents (Live attendance), never the person who reported it.
  const seeing = new Set(
    await recipientsSeeingArea(
      admin,
      organisationId,
      "attendance",
      (data ?? []).map((m) => m.user_id),
    ),
  );
  const named = namedUsers(incident, data ?? []);
  const members = (data ?? []).filter(
    (m) => m.user_id !== reportedBy && seeing.has(m.user_id) && !named.has(m.user_id),
  );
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
        "id, current_severity, occurred_at, reported_by, about_supervisor, about_user_id, about_membership_id, about_worker_id, sites ( name ), kind:incident_kinds!incidents_current_kind_fkey ( name ), organisations ( name, timezone )",
      )
      .eq("organisation_id", organisationId)
      .eq("id", incidentId)
      .maybeSingle();
    if (error) throw new Error(`Could not read the incident (${error.code})`);
    if (
      !incident ||
      !(INCIDENT_SEVERITIES as readonly string[]).includes(incident.current_severity)
    ) {
      return 0;
    }
    if (incident.current_severity !== "high") return 0;

    const addresses: string[] = [];
    for (const userId of await recipients(admin, organisationId, incident.reported_by, incident)) {
      const { data: user } = await admin.auth.admin.getUserById(userId);
      const to = user.user?.email;
      if (to && user.user?.email_confirmed_at && z.email().safeParse(to).success)
        addresses.push(to);
    }
    if (addresses.length === 0) return 0;

    const claim = await admin.rpc("claim_incident_high_email", {
      p_organisation_id: organisationId,
      p_incident_id: incidentId,
      p_recipients: addresses.length,
    });
    if (claim.error) throw new Error(`Could not check the email caps (${claim.error.code})`);
    if (!claim.data) return 0;

    const appUrl = emailAppUrl();
    const siteName = emailDisplayName(incident.sites?.name ?? null);
    const kindName = emailDisplayName(incident.kind?.name ?? null);
    const when = formatWhen(
      incident.occurred_at,
      incident.organisations?.timezone ?? "Africa/Lagos",
    );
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
