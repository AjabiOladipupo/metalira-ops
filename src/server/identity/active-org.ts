import { accessFromRole, type Access } from "@/lib/access";
import { canAccessHref, sectionSwitchedOff, switchedOffHref } from "@/lib/nav";
import { NO_ACCESS_PATH, SIGN_IN_PATH, WORKER_HOME_PATH, safeNextPath } from "@/lib/auth/routes";
import { isManagerRole, type ManagerRole, type Role } from "@/lib/roles";

/**
 * Pure rules for the active organisation and for who may open which page. No I/O, so they are
 * unit-tested directly; src/server/identity/session.ts feeds them the signed-in user's rows.
 */

/** httpOnly cookie holding the organisation the manager is working in. */
export const ACTIVE_ORG_COOKIE = "mo_org";

export const ACTIVE_ORG_COOKIE_OPTIONS = {
  httpOnly: true,
  sameSite: "lax",
  secure: process.env.NODE_ENV === "production",
  path: "/",
  maxAge: 60 * 60 * 24 * 365,
} as const;

export interface Membership {
  organisationId: string;
  organisationName: string;
  /** The member's kind (`memberships.role`). Permission checks read `access`, never this. */
  role: Role;
  /**
   * What they may do: their packs and, for a custom role, the role (slice CR.3). Left out (tests),
   * it is the access the kind gives.
   */
  access?: Access;
  /**
   * Slice MC.1: the employee record a manager login was linked to (accepted on My time), so they
   * clock in from the manager app. Null or left out when none. Never for a worker's own login.
   */
  linkedWorkerId?: string | null;
}

export interface ManagerMembership extends Membership {
  role: ManagerRole;
  access: Access;
}

/** The member's access: as read from the database, or what their kind gives. */
export function membershipAccess(m: Membership): Access {
  return m.access ?? accessFromRole(m.role);
}

/**
 * Memberships that open the manager app, sorted by organisation name. A custom role opens it
 * when it holds at least one pack (CR.3).
 */
export function managerMemberships(memberships: readonly Membership[]): ManagerMembership[] {
  return memberships
    .filter((m) => isManagerRole(m.role) && membershipAccess(m).packs.size > 0)
    .map((m): ManagerMembership => ({
      ...m,
      role: m.role as ManagerRole,
      access: membershipAccess(m),
    }))
    .sort(
      (a, b) =>
        a.organisationName.localeCompare(b.organisationName, "en", { sensitivity: "base" }) ||
        a.organisationId.localeCompare(b.organisationId),
    );
}

/**
 * The organisation the manager is working in. The cookie counts only when it names one of the
 * user's manager memberships (it is a preference, never an authorisation); otherwise the first
 * manager membership by name; otherwise null.
 */
export function resolveActiveOrg(
  cookieValue: string | null | undefined,
  memberships: readonly Membership[],
): ManagerMembership | null {
  const managed = managerMemberships(memberships);
  return managed.find((m) => m.organisationId === cookieValue) ?? managed[0] ?? null;
}

export type AppAccess =
  { type: "allow"; active: ManagerMembership } | { type: "redirect"; to: string };

/**
 * Where a request for `href` in the manager app goes. Signed out: sign-in. No manager
 * membership: workers to the worker app, everyone else (client approvers, or no organisation
 * at all) to the no-access page. A role the page does not list: no-access. A page the role lists,
 * in a part the company itself switched off (slice 12.0): the page that says so.
 */
export function appAccess(
  signedIn: boolean,
  active: ManagerMembership | null,
  memberships: readonly Membership[],
  href: string,
): AppAccess {
  if (!signedIn) {
    const next = safeNextPath(href);
    return {
      type: "redirect",
      to: next === "/app" ? SIGN_IN_PATH : `${SIGN_IN_PATH}?next=${encodeURIComponent(next)}`,
    };
  }
  if (!active) {
    const isWorker = memberships.some((m) => m.role === "worker");
    return { type: "redirect", to: isWorker ? WORKER_HOME_PATH : NO_ACCESS_PATH };
  }
  if (!canAccessHref(active.access, href)) {
    const off = sectionSwitchedOff(active.access, href);
    return { type: "redirect", to: off ? switchedOffHref(off) : NO_ACCESS_PATH };
  }
  return { type: "allow", active };
}
