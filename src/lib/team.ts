import { actsAsOwner, hasAnyPack, isOwner } from "@/lib/access";
import { ROLE_LABELS, type Role } from "@/lib/roles";

/**
 * Team rules (slice 1.12; "the owner" became "an owner" in slice 1.13), shared by the Team page (which buttons to show) and the server
 * (which refusals to explain). The database enforces the same rules for every client
 * (supabase/migrations/20261117120000_team_invites.sql); these never replace that check.
 */

/**
 * The roles a team invite or a role change may grant, in the role picker's order: the built-in
 * roles, then Super admin (slice CR.2, owners only). Owner, worker and client approver never.
 */
export const TEAM_ROLES = [
  "admin",
  "hr",
  "finance",
  "ops_manager",
  "line_manager",
  "super_admin",
] as const;

export type TeamRole = (typeof TEAM_ROLES)[number];

/** Roles that may open Settings → Team and invite, change and remove managers. */
export const TEAM_MANAGERS = ["owner", "super_admin", "admin"] as const satisfies readonly Role[];

export function isTeamRole(value: unknown): value is TeamRole {
  return typeof value === "string" && (TEAM_ROLES as readonly string[]).includes(value);
}

/**
 * The roles an owner may step down or be moved to (CR.2 review L2): the built-in roles, never
 * super admin. Making someone a super admin is the team page's own grant, by an owner, with every
 * owner emailed; an owner change doesn't carry it.
 */
export const OWNER_DEMOTE_ROLES = [
  "admin",
  "hr",
  "finance",
  "ops_manager",
  "line_manager",
] as const satisfies readonly TeamRole[];

export function canManageTeam(role: Role): boolean {
  return hasAnyPack(role, TEAM_MANAGERS);
}

/** One line per role, for the invite form's hint and the role picker. */
export const TEAM_ROLE_HINTS: Record<TeamRole, string> = {
  admin: "Everything, including settings and the team, except owner-only actions.",
  hr: "People, pay details and bank-detail approvals.",
  finance: "Payroll, invoices, collections and bank-detail approvals.",
  ops_manager: "Rosters, attendance, sites and projects.",
  line_manager: "Their own team's timesheets and leave.",
  super_admin:
    "Everything an owner can do, except changing owners and super admins, the company Lira switch and the owner-only bank account steps.",
};

/**
 * Roles only an owner or a super admin may give, change or take away (admin since 1.12; finance
 * and HR from 19 Nov 2026, because they approve bank account and bank-detail changes; super
 * admins from CR.2). The database's private.sensitive_grant.
 */
export const OWNER_ONLY_ROLES = ["admin", "hr", "finance"] as const satisfies readonly TeamRole[];

export function isOwnerOnlyRole(role: string): boolean {
  return (OWNER_ONLY_ROLES as readonly string[]).includes(role);
}

/** Only a strict owner gives, changes or takes away the super admin role (slice CR.2). */
export function isSuperAdminRole(role: string): boolean {
  return role === "super_admin";
}

/** The roles `actor` may offer in an invite or a role change. */
export function grantableRoles(actor: Role): TeamRole[] {
  if (isOwner(actor)) return [...TEAM_ROLES];
  if (actsAsOwner(actor)) return TEAM_ROLES.filter((r) => !isSuperAdminRole(r));
  if (canManageTeam(actor)) {
    return TEAM_ROLES.filter((r) => !isOwnerOnlyRole(r) && !isSuperAdminRole(r));
  }
  return [];
}

export function roleOptions(actor: Role): { value: TeamRole; label: string }[] {
  return grantableRoles(actor).map((r) => ({ value: r, label: ROLE_LABELS[r] }));
}

export type TeamRefusal =
  | "not_allowed"
  | "owner_only"
  | "owner_only_super_admin"
  | "super_admin_protected"
  | "own_membership"
  | "owner_protected"
  | "not_a_manager"
  | "same_role"
  | "bad_role";

/** Why `actor` may not give `role` at all (an invite or a role change), or null when they may. */
export function grantRefusal(actor: Role, role: string): TeamRefusal | null {
  if (!isTeamRole(role)) return "bad_role";
  if (isSuperAdminRole(role) && !isOwner(actor)) return "owner_only_super_admin";
  if (isOwnerOnlyRole(role) && !actsAsOwner(actor)) return "owner_only";
  return null;
}

/** Why `actor` may not invite someone as `role`, or null when they may. */
export function inviteRefusal(actor: Role, role: string): TeamRefusal | null {
  if (!canManageTeam(actor)) return "not_allowed";
  if (!isTeamRole(role)) return "bad_role";
  if (isSuperAdminRole(role) && !isOwner(actor)) return "owner_only_super_admin";
  if (isOwnerOnlyRole(role) && !actsAsOwner(actor)) return "owner_only";
  return null;
}

/**
 * Whether `actor` may resend and cancel a pending invite for `role`: the level the database's
 * private.grant_level asks for (owner and super admin invites need an owner; admin, HR and
 * finance an owner or a super admin; the rest any team manager).
 */
export function canManageInvite(actor: Role, role: string): boolean {
  if (!canManageTeam(actor)) return false;
  if (role === "owner" || isSuperAdminRole(role)) return isOwner(actor);
  if (isOwnerOnlyRole(role) || role === "custom") return actsAsOwner(actor);
  return true;
}

export interface TeamTarget {
  userId: string;
  role: Role;
}

/** Why `actor` may not change or remove `target`, or null when they may. */
export function memberRefusal(
  actor: { userId: string; role: Role },
  target: TeamTarget,
): TeamRefusal | null {
  if (!canManageTeam(actor.role)) return "not_allowed";
  if (target.userId === actor.userId) return "own_membership";
  if (isOwner(target.role)) return "owner_protected";
  if (!isTeamRole(target.role)) return "not_a_manager";
  if (isSuperAdminRole(target.role) && !isOwner(actor.role)) {
    return actsAsOwner(actor.role) ? "super_admin_protected" : "owner_only_super_admin";
  }
  if (isOwnerOnlyRole(target.role) && !actsAsOwner(actor.role)) return "owner_only";
  return null;
}

/** Why `actor` may not give `target` the role `next`, or null when they may. */
export function roleChangeRefusal(
  actor: { userId: string; role: Role },
  target: TeamTarget,
  next: string,
): TeamRefusal | null {
  const refusal = memberRefusal(actor, target);
  if (refusal) return refusal;
  if (!isTeamRole(next)) return "bad_role";
  if (isSuperAdminRole(next) && !isOwner(actor.role)) return "owner_only_super_admin";
  if (isOwnerOnlyRole(next) && !actsAsOwner(actor.role)) return "owner_only";
  if (next === target.role) return "same_role";
  return null;
}

export const TEAM_REFUSAL_MESSAGES: Record<TeamRefusal, string> = {
  not_allowed: "Only an owner, a super admin or an admin can manage the team.",
  owner_only:
    "Only an owner or a super admin can give, change or remove the admin, finance or HR role.",
  owner_only_super_admin: "Only an owner can make someone a super admin, or change or remove one.",
  super_admin_protected: "A super admin can't change or remove another super admin. Ask an owner.",
  own_membership: "You can't change your own role or remove yourself.",
  owner_protected:
    "Owners are changed with an owner request: make someone an owner, or ask another owner to approve a removal.",
  not_a_manager: "Workers are managed from People, not here.",
  same_role: "They already have that role.",
  bad_role: "Choose admin, HR, finance, operations manager, line manager or super admin.",
};

export type InviteState = "pending" | "expired" | "accepted" | "revoked";

/** The state of an invite at `now`: used and cancelled win over expired. */
export function inviteState(
  invite: { acceptedAt: string | null; revokedAt: string | null; expiresAt: string },
  now: Date = new Date(),
): InviteState {
  if (invite.acceptedAt) return "accepted";
  if (invite.revokedAt) return "revoked";
  return Date.parse(invite.expiresAt) <= now.getTime() ? "expired" : "pending";
}

/** The path of a team invite link: /join/<64 hex characters>. */
export const TEAM_INVITE_PATH = "/join";

export function teamInvitePath(token: string): string {
  return `${TEAM_INVITE_PATH}/${token}`;
}

export function isInviteToken(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

/**
 * What an HR or Finance invite means for approvals (owner decisions, 3 Dec 2026): sent (or sent
 * again) by an owner, it counts as confirmed when accepted; by anyone else, an owner confirms it
 * in Settings, Team before the person can approve payroll (Finance) or bank changes (both).
 * Null for other roles.
 */
export function financeInviteNote(viewer: Role, inviteRole: Role): string | null {
  if (inviteRole !== "finance" && inviteRole !== "hr") return null;
  const access = inviteRole === "finance" ? "Finance" : "HR";
  const what = inviteRole === "finance" ? "payroll or bank changes" : "bank changes";
  return isOwner(viewer)
    ? `You're an owner, so their ${access} access counts as confirmed when they accept.`
    : `An owner confirms their ${access} access in Settings, Team before they can approve ${what}.`;
}
