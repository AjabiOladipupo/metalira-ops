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
   * Slice 12.0: the areas the whole company has off and whose switch each is (left out when
   * everything is on), so a refusal can say who turns it back on.
   */
  company?: CompanyOff;
  /** The areas the role itself shows, before the company's switches (set with `company`). */
  roleAreas?: ReadonlySet<AppArea> | null;
  /**
   * Whether their role lets them ask Lira (CR.5): true for built-in kinds, a custom role's own
   * `lira_enabled` (on by default). The company's Lira switch must be on as well.
   */
  lira: boolean;
  /** How their role reads on screen: the custom role's name, or the built-in label. */
  label: string;
}

/**
 * What a company has switched off (slices AP.3 and 12.0): `by` says for each area whether the
 * company did it (its own switch in Settings, App and features) or Metalira support (a lock).
 */
export interface CompanyOff {
  by: ReadonlyMap<AppArea, "company" | "support">;
  /** Whether Payroll is on: bank statements belong to it while Clients and billing is off. */
  payrollOn: boolean;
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

/** The areas Clients and billing is (the database's private.company_areas_off). */
export const BILLING_AREAS = [
  "clients",
  "unbilled",
  "invoices",
  "collections",
  "revenue",
] as const satisfies readonly AppArea[];

/**
 * What a page, a change or a read may need besides an area (slice 12.0):
 * - "billing": Clients and billing is on for the company, whatever the role shows. For parts of
 *   Settings that only make sense with invoices (VAT, bank account verification).
 * - "statements": bank statements and salary matching. Money in's while billing is on; Payroll's
 *   while it is off (owner decision 10), for a role that shows both.
 * - "accountant_pack": the pack of files for the accountant. Invoices' while billing is on;
 *   Payroll's while it is off, when it holds the payroll files alone.
 */
export type GateArea = AppArea | "billing" | "statements" | "accountant_pack";

export function isAppArea(value: unknown): value is AppArea {
  return typeof value === "string" && (APP_AREAS as readonly string[]).includes(value);
}

/** How each area reads on screen (Settings, Team), in APP_AREAS order. */
export const AREA_LABELS: Record<AppArea, string> = {
  roster: "Rota",
  attendance: "Live attendance",
  timesheets: "Timesheets",
  people: "People",
  team: "My team",
  leave: "Leave",
  payroll: "Payroll",
  clients: "Clients",
  projects: "Projects",
  unbilled: "Ready to bill",
  invoices: "Invoices",
  collections: "Money in",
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
   * Slices AP.3 and 12.0: the areas the whole company has switched off. They are hidden whatever
   * the role, as the database hides them. A bare list counts as Metalira support's.
   */
  companyOff: readonly AppArea[] | CompanyOff = [],
): Access {
  const customRole = kind === "custom" && custom ? custom.role : null;
  const packs = new Set<Role>(kind === "custom" ? (custom?.packs ?? []) : packsForKind(kind));
  const roleAreas =
    kind === "custom" ? new Set<AppArea>((custom?.areas ?? []).filter(isAppArea)) : null;
  const company: CompanyOff =
    "by" in companyOff
      ? companyOff
      : { by: new Map(companyOff.map((a) => [a, "support" as const])), payrollOn: true };
  const areas =
    company.by.size === 0
      ? roleAreas
      : new Set<AppArea>(
          (roleAreas ? [...roleAreas] : APP_AREAS).filter((a) => !company.by.has(a)),
        );
  const lira = kind === "custom" ? custom?.liraEnabled === true : true;
  return {
    kind,
    packs,
    customRole,
    areas,
    ...(company.by.size > 0 ? { company, roleAreas } : {}),
    lira,
    label: customRole?.name ?? ROLE_LABELS[kind],
  };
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
export function canSeeArea(who: Access, area: GateArea): boolean {
  if (area === "billing") return !billingOff(who);
  if (area === "accountant_pack") {
    if (!billingOff(who)) return canSeeArea(who, "invoices");
    return who.company!.payrollOn && canSeeArea(who, "payroll");
  }
  if (area === "statements") {
    if (!billingOff(who)) return canSeeArea(who, "collections");
    const role = who.roleAreas ?? null;
    return (
      who.company!.payrollOn &&
      canSeeArea(who, "payroll") &&
      (role === null || role.has("collections"))
    );
  }
  const { areas } = who;
  return areas === null || areas.has(area);
}

/** Whether the member's own role shows `area`, whatever the company switched off (slice 12.0). */
export function roleShowsArea(who: Access, area: AppArea): boolean {
  const shown = who.company ? (who.roleAreas ?? null) : who.areas;
  return shown === null || shown.has(area);
}

/** Whether the company has Clients and billing off (slice 12.0), by its own switch or a lock. */
export function billingOff(who: Access): boolean {
  return who.company?.by.has("invoices") ?? false;
}

/** Whether the company has Projects off. */
export function projectsOff(who: Access): boolean {
  return who.company?.by.has("projects") ?? false;
}

/** The company's own switch behind an area: "Clients and billing" or "Projects". */
export function sectionName(area: GateArea): "Clients and billing" | "Projects" {
  return area === "projects" ? "Projects" : "Clients and billing";
}

/** The parts switched off for the company, by its own switch or a lock, in the words of Settings. */
export function companyOffParts(who: Access): string[] {
  const names = new Set<string>();
  const billing: readonly AppArea[] = ["clients", "unbilled", "invoices", "collections"];
  for (const area of who.company?.by.keys() ?? []) {
    if (billing.includes(area) || (area === "revenue" && billingOff(who))) {
      names.add("Clients and billing");
    } else {
      names.add(AREA_LABELS[area]);
    }
  }
  return [...names].sort((a, b) => a.localeCompare(b));
}

/** Whose switch hides `area` for the whole company, or null when it isn't the company's. */
export function companyOffBy(who: Access, area: GateArea): "company" | "support" | null {
  const real: AppArea =
    area === "billing" || area === "statements"
      ? "collections"
      : area === "accountant_pack"
        ? "invoices"
        : area;
  return who.company?.by.get(real) ?? null;
}

/**
 * The refusal when a change or download is in an area that is hidden (the database's MLAR1). Given
 * who asked, it says whether their role hides it, the company switched it off, or Metalira support
 * did.
 */
export function areaHiddenMessage(area: GateArea, who?: Access): string {
  const by = who ? companyOffBy(who, area) : null;
  if (by === "company") {
    return `${sectionName(area)} is switched off for your company. An owner or an admin can switch it on in Settings, App and features.`;
  }
  const label =
    area === "billing"
      ? "Clients and billing"
      : area === "statements"
        ? AREA_LABELS.collections
        : area === "accountant_pack"
          ? AREA_LABELS.invoices
          : AREA_LABELS[area];
  if (by === "support") {
    return `${label} is switched off for your company by Metalira support. Contact Metalira support to turn it back on.`;
  }
  return `${label} is hidden for your role. Ask an owner to show it in Settings, Team.`;
}

/** True when the member's role shows every one of `areas`. */
export function canSeeAreas(who: Access, areas: readonly GateArea[]): boolean {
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
