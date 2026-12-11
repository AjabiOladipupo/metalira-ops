import "server-only";

import { createElement } from "react";
import { z } from "zod";

import { INBOX_EMAIL_CAPS } from "@/lib/inbox";
import { emailAppUrl } from "@/server/email/config";
import { sendEmail } from "@/server/email/send";
import { emailDisplayName } from "@/server/email/team";
import {
  ProjectNoticeEmail,
  projectNoticeSubject,
  type ProjectNoticeKind,
} from "@/server/email/templates/project-notice";
import { createAdminSupabase } from "@/server/supabase/admin";

/**
 * Project notices (slice 8.8, owner 11 Dec 2026; docs/PHASE_8.md "What 8.8 built"). Managers have
 * no in-app inbox (inbox items are workers' only), so each is a Resend email with React Email,
 * as the other manager emails:
 *
 * - a scope change request raised: to the people who can decide it (the manager recorded on the
 *   request, owners, super admins), never the person who raised it;
 * - a scope change request approved or rejected: to the person who raised it (a withdrawal tells
 *   nobody);
 * - a KPI gone off track: to the project's manager and the company's owners, once, when a
 *   reading turns the KPI's reading in force red after it wasn't; never the person who recorded
 *   it.
 *
 * Each runs after the change has committed (from `after()` in the Server Action, or a Lira card's
 * `follow`). The database decides what to send and to whom (`project_scope_change_notice`,
 * `project_kpi_red_notice`, secret key only), read back by id, never from request input. One
 * claim per record and kind in `manager_emails` (audited; kinds `project_scope_raised`,
 * `project_scope_decided`, `project_kpi_red`) inside the shared manager caps; past a cap nothing is
 * sent and the project page still shows it. Names and the project's and KPI's names only: no
 * amounts, no scope text, no readings. Never undoes anything; logs error names only.
 */

type Admin = ReturnType<typeof createAdminSupabase>;

/** The most people one notice goes to. */
export const PROJECT_NOTICE_MAX_RECIPIENTS = 5;

export interface ProjectNoticeFacts {
  projectId: string;
  projectName: string;
  kpiName: string | null;
  actorName: string | null;
  decision: "approved" | "rejected" | null;
  decisionId: string | null;
  recipients: string[];
}

const UUID = z.uuid();

/** Parses a notice read's JSON; null when there is nothing to send. Pure; exported for tests. */
export function toNoticeFacts(data: unknown): ProjectNoticeFacts | null {
  if (typeof data !== "object" || data === null) return null;
  const r = data as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" && v.trim() !== "" ? v : null);
  const projectId = str(r.project_id);
  if (!projectId || !UUID.safeParse(projectId).success) return null;
  const recipients = (Array.isArray(r.recipients) ? r.recipients : [])
    .filter((x): x is string => typeof x === "string" && UUID.safeParse(x).success)
    .slice(0, PROJECT_NOTICE_MAX_RECIPIENTS);
  return {
    projectId,
    projectName: str(r.project_name) ?? "a project",
    kpiName: str(r.kpi_name),
    actorName: str(r.actor_name),
    decision: r.decision === "approved" || r.decision === "rejected" ? r.decision : null,
    decisionId: str(r.decision_id),
    recipients: [...new Set(recipients)],
  };
}

function logFailure(what: string, error: unknown): void {
  console.error(`projects.${what}:`, error instanceof Error ? error.name : "unknown");
}

async function addressesOf(admin: Admin, userIds: readonly string[]): Promise<string[]> {
  const out: string[] = [];
  for (const userId of userIds) {
    const { data: user } = await admin.auth.admin.getUserById(userId);
    const to = user.user?.email;
    if (to && user.user?.email_confirmed_at && z.email().safeParse(to).success) out.push(to);
  }
  return out;
}

/** Claims and sends one notice to its people; the number of emails sent. */
async function send(
  admin: Admin,
  organisationId: string,
  facts: ProjectNoticeFacts,
  notice: { kind: ProjectNoticeKind; claimKind: string; refId: string },
): Promise<number> {
  if (facts.recipients.length === 0) return 0;
  const addresses = await addressesOf(admin, facts.recipients);
  if (addresses.length === 0) return 0;
  const claim = await admin.rpc("claim_manager_email", {
    p_organisation_id: organisationId,
    p_kind: notice.claimKind,
    p_ref_id: notice.refId,
    p_recipients: addresses.length,
    p_org_cap: INBOX_EMAIL_CAPS.perCompany,
    p_global_cap: INBOX_EMAIL_CAPS.overall,
  });
  if (claim.error) throw new Error(`Could not check the email caps (${claim.error.code})`);
  if (!claim.data) return 0;
  const { data: org } = await admin
    .from("organisations")
    .select("name")
    .eq("id", organisationId)
    .maybeSingle();
  const appUrl = emailAppUrl();
  const project = emailDisplayName(facts.projectName) ?? "a project";
  let sent = 0;
  for (const [i, to] of addresses.entries()) {
    try {
      await sendEmail({
        to,
        subject: projectNoticeSubject(notice.kind, project),
        react: createElement(ProjectNoticeEmail, {
          kind: notice.kind,
          organisationName: emailDisplayName(org?.name ?? null),
          project,
          kpi: emailDisplayName(facts.kpiName),
          actorName: emailDisplayName(facts.actorName),
          projectUrl: `${appUrl}/app/projects/${facts.projectId}`,
          appUrl,
        }),
        tags: [{ name: "type", value: notice.claimKind }],
        idempotencyKey: `${notice.claimKind}/${notice.refId}/${i}`,
      });
      sent += 1;
    } catch (e) {
      logFailure("notice_email_failed", e);
    }
  }
  return sent;
}

/** A scope change request was raised: tell the people who can decide it. */
export async function notifyScopeChangeRaised(
  organisationId: string,
  changeId: string,
): Promise<number> {
  try {
    UUID.parse(organisationId);
    UUID.parse(changeId);
    const admin = createAdminSupabase({ channel: "system" });
    const { data, error } = await admin.rpc("project_scope_change_notice", {
      p_organisation_id: organisationId,
      p_change_id: changeId,
      p_event: "raised",
    });
    if (error) throw new Error(`Could not read the scope notice (${error.code})`);
    const facts = toNoticeFacts(data);
    if (!facts) return 0;
    return await send(admin, organisationId, facts, {
      kind: "scope_raised",
      claimKind: "project_scope_raised",
      refId: changeId,
    });
  } catch (e) {
    logFailure("scope_raised_notice_failed", e);
    return 0;
  }
}

/** A scope change request was approved or rejected: tell the person who raised it. */
export async function notifyScopeChangeDecided(
  organisationId: string,
  changeId: string,
): Promise<number> {
  try {
    UUID.parse(organisationId);
    UUID.parse(changeId);
    const admin = createAdminSupabase({ channel: "system" });
    const { data, error } = await admin.rpc("project_scope_change_notice", {
      p_organisation_id: organisationId,
      p_change_id: changeId,
      p_event: "decided",
    });
    if (error) throw new Error(`Could not read the scope notice (${error.code})`);
    const facts = toNoticeFacts(data);
    if (!facts?.decision || !facts.decisionId) return 0;
    return await send(admin, organisationId, facts, {
      kind: facts.decision === "approved" ? "scope_approved" : "scope_rejected",
      claimKind: "project_scope_decided",
      refId: facts.decisionId,
    });
  } catch (e) {
    logFailure("scope_decided_notice_failed", e);
    return 0;
  }
}

/** A KPI reading was recorded: tell the manager and owners if it turned the KPI red. */
export async function notifyKpiReading(
  organisationId: string,
  measurementId: string,
): Promise<number> {
  try {
    UUID.parse(organisationId);
    UUID.parse(measurementId);
    const admin = createAdminSupabase({ channel: "system" });
    const { data, error } = await admin.rpc("project_kpi_red_notice", {
      p_organisation_id: organisationId,
      p_measurement_id: measurementId,
    });
    if (error) throw new Error(`Could not read the KPI notice (${error.code})`);
    const facts = toNoticeFacts(data);
    if (!facts) return 0;
    return await send(admin, organisationId, facts, {
      kind: "kpi_red",
      claimKind: "project_kpi_red",
      refId: measurementId,
    });
  } catch (e) {
    logFailure("kpi_red_notice_failed", e);
    return 0;
  }
}
