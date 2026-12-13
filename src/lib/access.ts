import { ROLE_LABELS, type Role } from "@/lib/roles";

/**
 * What a member may do (slice CR.1, docs/ROLES.md). A member's `role` is their kind: owner, a
 * built-in role, super admin or a custom role. Their packs are the built-in roles they hold, and
 * every role check reads the packs:
 * - a built-in kind holds itself, the owner holds `owner`;
 * - a super admin holds `super_admin` plus admin, hr, finance, ops_manager and line_manager;
 * - a custom role holds the packs its company chose (CR.3).
 *
 * The database keeps the same packs (public.memberships.packs, set by a trigger) and its checks
 * read them too (private.has_role). This is the only file that compares a kind directly
 * (eslint `no-restricted-syntax`): use `hasAnyPack`, `isOwner` or `actsAsOwner` elsewhere.
 */

/** The custom role a member holds, when their kind is `custom`. */
export interface CustomRoleRef {
  id: string;
  name: string;
}

export interface Access {
  /** The member's kind, as stored in `memberships.role`. */
  kind: Role;
  /** The built-in roles they hold. */
  packs: ReadonlySet<Role>;
  customRole: CustomRoleRef | null;
  /**
   * The parts of the app their role shows (CR.4): a custom role's areas, or null for every area
   * (built-in roles, owners and super admins). Areas only narrow what the packs give.
   */
  areas: ReadonlySet<AppArea> | null;
  /**
   * Whether their role lets them ask Lira (CR.5): true for built-in kinds, a custom role's own
   * `lira_enabled` (on by default). The company's Lira switch must be on as well.
   */
  lira: boolean;
  /** How their role reads on screen: the custom role's name, or the built-in label. */
  label: string;
}

/** The packs a super admin holds (the database's private.super_admin_packs()). */
export const SUPER_ADMIN_PACKS = [
  "super_admin",
  "admin",
  "hr",
  "finance",
  "ops_manager",
  "line_manager",
] as const satisfies readonly Role[];

/**
 * The app areas a custom role may show or hide (CR.4). The same list as the database's
 * private.app_areas() (tests/unit/access.test.ts compares them).
 */
export const APP_AREAS = [
  "roster",
  "attendance",
  "timesheets",
  "people",
  "team",
  "leave",
  "payroll",
  "clients",
  "projects",
  "unbilled",
  "invoices",
  "collections",
  "revenue",
  "costs",
  "stores",
  "settings",
] as const;

export type AppArea = (typeof APP_AREAS)[number];

export function isAppArea(value: unknown): value is AppArea {
  return typeof value === "string" && (APP_AREAS as readonly string[]).includes(value);
}

/** How each area reads on screen (Settings, Team), in APP_AREAS order. */
export const AREA_LABELS: Record<AppArea, string> = {
  roster: "Roster",
  attendance: "Live attendance",
  timesheets: "Timesheets",
  people: "People",
  team: "My team",
  leave: "Leave",
  payroll: "Payroll",
  clients: "Clients",
  projects: "Projects",
  unbilled: "Unbilled work",
  invoices: "Invoices",
  collections: "Collections",
  revenue: "Revenue",
  costs: "Costs",
  stores: "Stores",
  settings: "Settings",
};

/** The packs a kind gives. A custom role's packs come from its row (CR.3), so none here. */
export function packsForKind(kind: Role): readonly Role[] {
  if (kind === "super_admin") return SUPER_ADMIN_PACKS;
  if (kind === "custom") return [];
  return [kind];
}

/**
 * The access of a member: by their kind, or for a custom role (CR.3) by the role and the packs the
 * database holds for it (`memberships.packs`), and the areas it shows (CR.4). A custom kind
 * without its role has no packs, so it passes no check (fail closed); a custom role whose areas
 * weren't read shows none.
 */
export function accessFromRole(
  kind: Role,
  custom?: {
    role: CustomRoleRef;
    packs: readonly Role[];
    areas?: readonly string[];
    /** The role's Lira switch (CR.5); not read means off (fail closed). */
    liraEnabled?: boolean;
  },
  /**
   * Slice AP.3: the areas the whole company has switched off (Projects, Revenue, Costs, Stores,
   * set by Metalira support). They are hidden whatever the role, as the database hides them.
   */
  companyOff: readonly AppArea[] = [],
): Access {
  const customRole = kind === "custom" && custom ? custom.role : null;
  const packs = new Set<Role>(kind === "custom" ? (custom?.packs ?? []) : packsForKind(kind));
  const roleAreas =
    kind === "custom" ? new Set<AppArea>((custom?.areas ?? []).filter(isAppArea)) : null;
  const areas =
    companyOff.length === 0
      ? roleAreas
      : new Set<AppArea>(
          (roleAreas ? [...roleAreas] : APP_AREAS).filter((a) => !companyOff.includes(a)),
        );
  const lira = kind === "custom" ? custom?.liraEnabled === true : true;
  return { kind, packs, customRole, areas, lira, label: customRole?.name ?? ROLE_LABELS[kind] };
}

/** `access` itself, or the access a bare kind gives. */
export function toAccess(who: Access | Role): Access {
  return typeof who === "string" ? accessFromRole(who) : who;
}

/** True when the member holds any of `roles` as a pack. */
export function hasAnyPack(who: Access | Role, roles: readonly Role[]): boolean {
  const { packs } = toAccess(who);
  return roles.some((role) => packs.has(role));
}

/**
 * True when every pack the member holds is one of `roles` (and they hold at least one): for the
 * narrowed views, such as a line manager who sees only their reportees.
 */
export function hasOnlyPacks(who: Access, roles: readonly Role[]): boolean {
  // Access only (CR.3 re-review L3): a narrowed view must never be decided by a bare kind.
  const { packs } = who;
  return packs.size > 0 && [...packs].every((pack) => roles.includes(pack));
}

/**
 * The strict owner: the kind, never a pack. For the owner machinery, the solo bank path, the
 * company Lira switch, the first bank account in setup and the owner's single-approver import.
 */
export function isOwner(who: Access | Role): boolean {
  return toAccess(who).kind === "owner";
}

/** An owner or a super admin, where a super admin does what an owner does. */
export function actsAsOwner(who: Access | Role): boolean {
  return hasAnyPack(who, ["owner", "super_admin"]);
}

/**
 * Whether the member's role shows `area` (CR.4). Built-in roles, owners and super admins see
 * every area; a custom role only its own. Areas never grant: callers check packs as well.
 * Access only (CR.3 re-review L3).
 */
export function canSeeArea(who: Access, area: AppArea): boolean {
  const { areas } = who;
  return areas === null || areas.has(area);
}

/** The refusal when a change or download is in an area the role hides (the database's MLAR1). */
export function areaHiddenMessage(area: AppArea): string {
  return `${AREA_LABELS[area]} is hidden for your role. Ask an owner to show it in Settings, Team.`;
}

/** True when the member's role shows every one of `areas`. */
export function canSeeAreas(who: Access, areas: readonly AppArea[]): boolean {
  return areas.every((area) => canSeeArea(who, area));
}

/** The manager packs: holding any of them makes a member a manager of the company. */
const MANAGER_PACKS = [
  "owner",
  "super_admin",
  "admin",
  "hr",
  "finance",
  "ops_manager",
  "line_manager",
] as const satisfies readonly Role[];

/**
 * Whether the member's role lets them ask Lira in the manager app (CR.5): a manager by their
 * packs, and for a custom role its own Lira switch. The company's Lira switch is checked apart
 * (the panel, `lira_begin_question`). The worker app's supervisor Lira is separate.
 */
export function canUseLira(who: Access | Role): boolean {
  const access = toAccess(who);
  if (access.kind === "worker" || access.kind === "client_approver") return false;
  return access.lira && hasAnyPack(access, MANAGER_PACKS);
}

/** A company's own role (CR.3): what it may do comes only from its packs. */
export function isCustomRole(who: Access | Role): boolean {
  return toAccess(who).kind === "custom";
}

/** The member's role as it reads on screen. */
export function roleLabel(who: Access | Role): string {
  return toAccess(who).label;
}

/**
 * Whether a member's bank approval would count (CR.3, money review L3), as
 * `private.bank_approver_confirmed` decides it: an owner or super admin, or an HR or Finance
 * holder whose access an owner gave or confirmed. Only these hear about bank changes to approve.
 */
export function isConfirmedBankApprover(member: {
  packs: readonly string[] | null;
  payroll_approver_confirmed_at: string | null;
}): boolean {
  const packs = member.packs ?? [];
  if (packs.includes("owner") || packs.includes("super_admin")) return true;
  return (
    (packs.includes("hr") || packs.includes("finance")) &&
    member.payroll_approver_confirmed_at !== null
  );
}
