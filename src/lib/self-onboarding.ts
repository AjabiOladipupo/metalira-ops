/**
 * Self-onboarding invites (slice U.4), the rules both sides share. Pure: safe for client
 * components. The database is the authority (migration 20261122300000_self_onboarding.sql).
 *
 * The inviter picks ONE role. Manager roles become a membership with that role; phone app roles
 * become a worker. Since slice 12.2 a phone app invite is `staff` with a job title the inviter
 * types, or `supervisor`; `guard` and `cleaner` are kept for invites already sent. A typed title is
 * only text: nothing reads it as a role. The invitee never chooses or changes either.
 */

import { isOwner, type Access } from "@/lib/access";
import type { Role } from "@/lib/roles";

export const ONBOARDING_ROLES = [
  "hr",
  "finance",
  "ops_manager",
  "line_manager",
  "supervisor",
  "guard",
  "cleaner",
  "staff",
] as const;

export type OnboardingRole = (typeof ONBOARDING_ROLES)[number];

/** The roles a new invite may have. `guard` and `cleaner` are typed titles now (slice 12.2). */
export const ONBOARDING_INVITE_ROLES = [
  "hr",
  "finance",
  "ops_manager",
  "line_manager",
  "supervisor",
  "staff",
] as const satisfies readonly OnboardingRole[];

export type OnboardingInviteRole = (typeof ONBOARDING_INVITE_ROLES)[number];

export const ONBOARDING_MANAGER_ROLES = [
  "hr",
  "finance",
  "ops_manager",
  "line_manager",
] as const satisfies readonly OnboardingRole[];

export type OnboardingManagerRole = (typeof ONBOARDING_MANAGER_ROLES)[number];

export const ONBOARDING_ROLE_LABELS: Record<OnboardingRole, string> = {
  hr: "HR",
  finance: "Finance",
  ops_manager: "Operations manager",
  line_manager: "Line manager",
  supervisor: "Supervisor",
  guard: "Guard",
  cleaner: "Cleaner",
  staff: "Phone app staff",
};

/** What an invite calls the person: the typed job title for `staff`, else the role's name. */
export function onboardingLabel(role: OnboardingRole, jobTitle: string | null): string {
  return role === "staff" && jobTitle ? jobTitle : ONBOARDING_ROLE_LABELS[role];
}

/**
 * The same inside a sentence: a typed title also says which app, so "HR" the title is never read
 * as the HR role ("Approved as HR (phone app).").
 */
export function onboardingSentenceLabel(role: OnboardingRole, jobTitle: string | null): string {
  const label = onboardingLabel(role, jobTitle);
  return role === "staff" ? `${label} (phone app)` : label;
}

export const ONBOARDING_MANAGER_HINTS: Record<OnboardingManagerRole, string> = {
  hr: "People, leave, pay rates and payroll.",
  finance: "Payroll, invoices and collections.",
  ops_manager: "Clients, sites, rosters and timesheets.",
  line_manager: "Their own team's shifts, timesheets and leave.",
};

export function isOnboardingRole(value: unknown): value is OnboardingRole {
  return typeof value === "string" && (ONBOARDING_ROLES as readonly string[]).includes(value);
}

export function isManagerOnboardingRole(role: OnboardingRole): role is OnboardingManagerRole {
  return (ONBOARDING_MANAGER_ROLES as readonly string[]).includes(role);
}

/** Which app the invite opens, shown next to a typed title so "HR" the title is never misread. */
export function onboardingApp(role: OnboardingRole): "Manager app" | "Phone app" {
  return isManagerOnboardingRole(role) ? "Manager app" : "Phone app";
}

export type OnboardingStatus = "sent" | "opened" | "submitted" | "approved" | "cancelled";

/** What the list shows: the stored status, or "expired" for an open invite past its date. */
export type OnboardingListStatus = OnboardingStatus | "expired";

export function listStatus(
  status: OnboardingStatus,
  expiresAt: string,
  now: Date = new Date(),
): OnboardingListStatus {
  if ((status === "sent" || status === "opened") && Date.parse(expiresAt) <= now.getTime()) {
    return "expired";
  }
  return status;
}

export const ONBOARDING_STATUS_LABELS: Record<OnboardingListStatus, string> = {
  sent: "Sent",
  opened: "Opened",
  submitted: "Waiting for HR review",
  approved: "Approved",
  cancelled: "Cancelled",
  expired: "Expired",
};

/** Who may invite and approve: the owner or HR (none of the roles offered is owner or admin). */
export const ONBOARDING_STAFF = ["owner", "super_admin", "hr"] as const;

export const MANAGERS_OWNER_ONLY =
  "Only the owner can invite managers. HR invites phone app staff and crew supervisors.";

/**
 * Security review H1: manager roles (HR, finance, ops manager, line manager) are the owner's to
 * invite and approve; HR onboards phone app roles only. The database checks the same.
 */
export function canOnboardRole(caller: Access | Role, role: OnboardingRole): boolean {
  return isOwner(caller) || !isManagerOnboardingRole(role);
}

/** The roles a caller may offer: all for the owner, phone app roles for HR. */
export function rolesFor(caller: Access | Role): OnboardingInviteRole[] {
  return ONBOARDING_INVITE_ROLES.filter((role) => canOnboardRole(caller, role));
}

/** Invite links: /onboard/<64 hex characters>. */
export const ONBOARDING_PATH = "/onboard";

export function onboardingPath(token: string): string {
  return `${ONBOARDING_PATH}/${token}`;
}

export function isOnboardingToken(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

/** The daily email caps the invite shares with every other manager email (src/lib/inbox.ts). */
export function emailsLeft(
  sent: { company: number; overall: number },
  caps: { perCompany: number; overall: number },
): number {
  return Math.max(0, Math.min(caps.perCompany - sent.company, caps.overall - sent.overall));
}
