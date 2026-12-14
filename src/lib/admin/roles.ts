/**
 * Slice AP.1: the Metalira admin portal's roles and what each may do. Isomorphic (pages, server
 * actions, unit tests). The database decides (private.platform_admin_role_can in migration
 * 20261213100000_platform_admins); tests/rls/platform-admins.test.ts pins this table to it.
 * Owners can do everything support and billing can (owner decision, 13 Dec 2026).
 */

export const ADMIN_ROLES = ["owner", "support", "billing", "read_only"] as const;
export type AdminRole = (typeof ADMIN_ROLES)[number];

export const ADMIN_CAPABILITIES = [
  "read",
  "confirm",
  "manage_admins",
  "support",
  "billing",
  "extend",
  "suspend",
  "modules",
  "provision",
  "announce",
  "features",
  "maintenance",
] as const;
export type AdminCapability = (typeof ADMIN_CAPABILITIES)[number];

const CAN: Record<AdminCapability, readonly AdminRole[]> = {
  read: ADMIN_ROLES,
  confirm: ADMIN_ROLES,
  manage_admins: ["owner"],
  support: ["owner", "support"],
  billing: ["owner", "billing"],
  extend: ["owner", "support", "billing"],
  suspend: ["owner"],
  // Slice AP.3: switching a company's modules and setting up a company are owner admins'.
  modules: ["owner"],
  provision: ["owner"],
  // Slice AP.4: announcements (owner and support admins), feature off-switches and the
  // maintenance page (owner admins).
  announce: ["owner", "support"],
  features: ["owner"],
  maintenance: ["owner"],
};

export function isAdminRole(value: unknown): value is AdminRole {
  return typeof value === "string" && (ADMIN_ROLES as readonly string[]).includes(value);
}

export function adminCan(role: AdminRole | null | undefined, capability: AdminCapability): boolean {
  return role ? CAN[capability].includes(role) : false;
}

export const ADMIN_ROLE_LABELS: Record<AdminRole, string> = {
  owner: "Owner",
  support: "Support",
  billing: "Billing",
  read_only: "Read only",
};

export const ADMIN_ROLE_HINTS: Record<AdminRole, string> = {
  owner:
    "Everything: the admin team, new companies, modules, suspensions and bans, feature switches and the maintenance page.",
  support:
    "Support desk (find a person, resend invites, password links, unlocks, sign out everywhere), notes, labels, trial extensions and announcements. Reads everything else.",
  billing: "Plans, discounts, credit notes and extensions. Reads everything else.",
  read_only: "Reads the portal. Can confirm another admin's request.",
};

/** Plain words for the platform log's action names. Unknown names are shown as they are. */
export const ADMIN_ACTION_LABELS: Record<string, string> = {
  "admin.bootstrapped": "First owner added",
  "admin.invited": "Admin invited",
  "admin.joined": "Admin joined",
  "admin.role_changed": "Role changed",
  "admin.removed": "Admin removed",
  "admin_invite.sent": "Invite link sent",
  "admin_invite.resend_asked": "New invite link asked for",
  "admin_invite.cancelled": "Invite cancelled",
  "admin_request.raised": "Change waiting for a second admin",
  "admin_request.withdrawn": "Change withdrawn",
  "admin_request.declined": "Change declined",
  "session.started": "Signed in",
  "mfa.locked": "Locked after 5 wrong codes",
  "admin.factors_reset": "Authenticator removed",
  "admin_invite.closed_with_inviter": "Invites and requests closed with their sender",
  "customer.viewed": "Customer page viewed",
  // Slice AP.3: actions on a company.
  "company.provisioned": "Company set up",
  "company.owner_invite_resent": "Owner invite sent again",
  "company.trial_extended": "Trial extended",
  "company.plan_chosen": "Next plan set",
  "company.discount_set": "Discount set",
  "company.credit_note_issued": "Credit note issued",
  "payment.reviewed": "Payment marked as reviewed",
  "company.module_added": "Module added",
  "company.module_removed": "Module removed",
  "company.suspended": "Company suspended",
  "company.suspension_lifted": "Suspension lifted",
  "company.banned": "Company banned",
  "company.ban_lifted": "Ban lifted",
  "company_request.raised": "Ban waiting for a second admin",
  "company_request.withdrawn": "Ban withdrawn",
  "company_request.declined": "Ban declined",
  "company.label_added": "Label added",
  "company.label_removed": "Label removed",
  "company.note_added": "Note added",
  // Slice AP.4: platform tools.
  "announcement.posted": "Announcement posted",
  "announcement.withdrawn": "Announcement withdrawn",
  "feature.paused": "Feature paused",
  "feature.resumed": "Feature resumed",
  "maintenance.on": "Maintenance page on",
  "maintenance.updated": "Maintenance message changed",
  "maintenance.off": "Maintenance page off",
  "customers.exported": "Customer list exported",
  // Slice AP.5: the support desk.
  "support.person_looked_up": "Person looked up",
  "support.invite_resent": "Invite sent again",
  "support.worker_invite_resent": "Worker invite sent again",
  "support.password_link_sent": "Password link sent",
  "support.password_link_failed": "Password link didn't go",
  "support.sign_in_unlocked": "Sign-in unlocked",
  "support.pin_unlocked": "PIN sign-in unlocked",
  "support.signed_out": "Signed out everywhere",
};

export function adminActionLabel(action: string): string {
  return ADMIN_ACTION_LABELS[action] ?? action;
}

/** Pending invites, requests and portal links last 7 days (docs/ADMIN_PORTAL.md). */
export const ADMIN_INVITE_DAYS = 7;
