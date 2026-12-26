import {
  billingOff,
  canSeeArea,
  canSeeAreas,
  companyOffBy,
  hasAnyPack,
  toAccess,
  type Access,
  type AppArea,
  BILLING_AREAS,
  type GateArea,
} from "@/lib/access";
import { hiddenInSimple, type AppMode } from "@/lib/app-mode";
import { ALL_MODULES_ON, type ModuleId, type Modules } from "@/lib/modules";
import { MANAGER_ROLES, type Role } from "@/lib/roles";
import type { StaffPartId } from "@/lib/staff-parts";
import { plainSay, type Say } from "@/lib/words";

/**
 * The manager app's navigation, in sidebar order. Pages, the sidebar and tests all read from here.
 * `icon` is a key into the icon map in src/components/shell/nav-icons.tsx.
 *
 * `roles` is the owner's role-to-nav decision (docs/PHASE_0.md "Roles and access"). It drives
 * both the sidebar and direct-URL access: a page whose item does not list the viewer's role
 * sends them to /no-access.
 */
export type NavIcon =
  | "home"
  | "roster"
  | "attendance"
  | "timesheets"
  | "people"
  | "team"
  | "leave"
  | "payroll"
  | "clients"
  | "projects"
  | "unbilled"
  | "invoices"
  | "collections"
  | "revenue"
  | "costs"
  | "stores"
  | "settings"
  | "reports"
  | "my_time"
  | "chat";

export type NavItem = {
  label: string;
  href: string;
  icon: NavIcon;
  /** Roles that see this item and may open its page. Owner and admin see everything. */
  roles: readonly Role[];
  /** One line of context under the page title. */
  description: string;
  /** Empty-state sentence until the feature is built. */
  empty: string;
  /**
   * The module switch this page belongs to (slice 3.0). When the company has it off, the item
   * leaves the sidebar and the page, and every page below it, shows "This part is switched off".
   */
  module?: ModuleId;
  /**
   * The part of the app this page is (slice CR.4). A custom role that hides it loses the item
   * and every page below it (no-access), and mutate() refuses the area's changes. Home has none:
   * everyone sees it.
   */
  area?: AppArea;
  /**
   * Pages that share this item's tab (slice 11.8): in Simple mode "Ready to bill" has no tab of
   * its own, so Invoices covers it. The tab lights on any of them; their URLs still work.
   */
  covers?: readonly string[];
};

/**
 * One top item of the menu (slice 11.2): a section whose pages show as tabs at the top of each
 * of them. The menu shows the section's name and opens its first page the viewer may open; a
 * section with one page left for the viewer shows that page's own name instead.
 */
export type NavGroup = {
  /** Null for the ungrouped Home item at the top. */
  label: string | null;
  /** The section's icon in the menu, when it shows its own name. */
  icon?: NavIcon;
  items: NavItem[];
};

const MANAGERS = MANAGER_ROLES;

export const NAV: NavGroup[] = [
  {
    label: null,
    items: [
      {
        label: "Home",
        href: "/app",
        roles: MANAGERS,
        icon: "home",
        description: "Shifts, approvals and money that need you today.",
        empty: "Nothing needs you yet. Add a site and your people to get started.",
      },
    ],
  },
  {
    // Slice 11.2 (owner, 21 Dec 2026): "Workforce" became two plain sections.
    label: "Rota and attendance",
    icon: "roster",
    items: [
      {
        label: "Rota",
        module: "shifts",
        href: "/app/roster",
        // Slice HO.2: HR rosters the offices, a line manager their team at their offices, and so
        // does a finance user who line-manages (owner, 3 Dec 2026); finance with no team sees an
        // empty page.
        roles: ["owner", "super_admin", "admin", "ops_manager", "hr", "line_manager", "finance"],
        icon: "roster",
        area: "roster",
        description: "Who works where, and when.",
        empty: "No shifts yet. Publish a rota to start tracking attendance.",
      },
      {
        label: "Live attendance",
        module: "shifts",
        href: "/app/attendance",
        // Slice 3.7: the Phase 3 access table's punch readers (hr included).
        roles: ["owner", "super_admin", "admin", "hr", "ops_manager", "line_manager"],
        icon: "attendance",
        area: "attendance",
        description: "Clock-ins as they happen, by site.",
        empty: "No one is on shift right now.",
      },
      {
        label: "Timesheets",
        module: "people",
        href: "/app/timesheets",
        roles: MANAGERS,
        icon: "timesheets",
        area: "timesheets",
        description: "Hours worked, overtime and exceptions to approve.",
        empty: "No timesheets to approve.",
      },
    ],
  },
  {
    label: "People",
    icon: "people",
    items: [
      {
        label: "People",
        module: "people",
        href: "/app/people",
        // Slice 4.0b (owner, 21 Nov 2026): line managers get the list, showing only their
        // reportees (public.my_reportees). Adding, importing, editing and invites stay closed
        // to them in EXTRA_PAGES, and every write action checks its own roles.
        roles: ["owner", "super_admin", "admin", "hr", "ops_manager", "line_manager"],
        icon: "people",
        area: "people",
        description: "Every worker, their pay rate and where they are mapped.",
        empty: "No people yet. Import a staff list to add your team.",
      },
      {
        label: "My team",
        module: "people",
        href: "/app/team",
        // Slice U.5: any manager role may be named a worker's line manager, so every manager
        // role has My team (public.my_reportees); someone with no reportees sees an empty page.
        roles: MANAGERS,
        icon: "team",
        area: "team",
        description: "The workers who report to you.",
        empty: "No one reports to you yet.",
      },
      {
        label: "Leave",
        module: "people",
        href: "/app/leave",
        roles: ["owner", "super_admin", "admin", "hr", "ops_manager", "line_manager"],
        icon: "leave",
        area: "leave",
        description: "Requests, balances and who is away.",
        empty: "No leave requests waiting.",
      },
    ],
  },
  {
    label: "Pay staff",
    icon: "payroll",
    items: [
      {
        label: "Pay staff",
        module: "payroll",
        href: "/app/payroll",
        // Slice 5.2: owner, hr and finance (admins see no payroll, PHASE_5 decision 8).
        roles: ["owner", "super_admin", "hr", "finance"],
        icon: "payroll",
        area: "payroll",
        description: "Prepare, approve and release your pay runs.",
        empty: "No payroll runs yet. Approve timesheets to prepare the first run.",
      },
    ],
  },
  {
    label: "Clients and billing",
    icon: "clients",
    items: [
      {
        label: "Clients",
        href: "/app/clients",
        roles: ["owner", "super_admin", "admin", "finance", "ops_manager"],
        icon: "clients",
        area: "clients",
        description: "The companies you work for, their billing details and contacts.",
        empty: "No clients yet. Add the first company you work for.",
      },
      {
        label: "Projects",
        href: "/app/projects",
        // Slice 8.0: PROJECT_READERS (src/lib/projects.ts). Finance reads; the rest run them.
        roles: ["owner", "super_admin", "admin", "ops_manager", "projects", "finance"],
        icon: "projects",
        area: "projects",
        description: "Client and internal projects, physical or digital.",
        empty: "No projects yet. Start one with a name and a client.",
      },
      {
        label: "Ready to bill",
        href: "/app/unbilled",
        roles: ["owner", "super_admin", "admin", "finance", "ops_manager"],
        icon: "unbilled",
        area: "unbilled",
        description: "What work is done and approved, but not on an invoice yet?",
        empty: "No work ready to bill.",
      },
      {
        label: "Invoices",
        href: "/app/invoices",
        roles: ["owner", "super_admin", "admin", "finance", "ops_manager"],
        icon: "invoices",
        area: "invoices",
        description: "Draft invoices from work ready to bill, check them and post them.",
        empty: "No invoices yet.",
      },
      {
        label: "Money in",
        href: "/app/collections",
        roles: ["owner", "super_admin", "admin", "finance"],
        icon: "collections",
        area: "collections",
        description: "What do clients owe you, and what have they paid?",
        empty: "No invoices yet.",
      },
    ],
  },
  {
    // Slice 11.2: Reports joins this section for its own readers (REPORTS_NAV_ITEM, navForRole).
    label: "Money overview",
    icon: "revenue",
    items: [
      {
        // Slice 13.4: the section's first page has its name, as Pay staff's does.
        label: "Money overview",
        href: "/app/revenue",
        // Slice 7.5: the operations manager reads margins, with labour only as a site's total of
        // 3 or more workers (owner question 6, default).
        roles: ["owner", "super_admin", "admin", "finance", "ops_manager"],
        icon: "revenue",
        area: "revenue",
        description: "What is left over each month, by site and client.",
        empty: "No figures yet. They appear once you bill a client, release pay or log a cost.",
      },
      {
        label: "Costs",
        href: "/app/costs",
        roles: ["owner", "super_admin", "admin", "finance", "ops_manager"],
        icon: "costs",
        area: "costs",
        description: "Costs by month, category and site, one-off, monthly or spread.",
        empty: "No costs logged yet.",
      },
      {
        label: "Stores",
        href: "/app/stores",
        // Slice 7.2: a store's keeper may be a line manager, Finance or an admin (owner
        // question 5, default); keepers see only the stores they keep.
        roles: ["owner", "super_admin", "admin", "finance", "ops_manager", "line_manager"],
        icon: "stores",
        area: "stores",
        description: "Materials on hand by store, issues to sites at average cost, counts.",
        empty: "No stores yet.",
      },
    ],
  },
  {
    label: "Settings",
    items: [
      {
        label: "Settings",
        href: "/app/settings",
        roles: ["owner", "super_admin", "admin", "hr", "finance"],
        icon: "settings",
        area: "settings",
        description: "Company details, pay cycle, team and billing.",
        empty: "Nothing to set up here yet.",
      },
    ],
  },
];

export const NAV_ITEMS: NavItem[] = NAV.flatMap((group) => group.items);

/**
 * Slice 11.2: Reports in the menu, under Money overview. Not in NAV, so it never decides a page's
 * roles, module or area: its page is an EXTRA_PAGES row, and the menu shows it exactly when that
 * row lets the viewer open it (canAccessHref).
 */
export const REPORTS_NAV_ITEM: NavItem = {
  label: "Reports",
  href: "/app/reports",
  icon: "reports",
  roles: ["owner", "super_admin", "ops_manager", "finance"],
  description: "What happened at a client's sites this month, and what does your accountant need?",
  empty: "No reports to make yet.",
};

/** Pages outside NAV that the menu adds to a section, each shown only to those who may open it. */
const SECTION_EXTRAS: Readonly<Record<string, readonly NavItem[]>> = {
  "Money overview": [REPORTS_NAV_ITEM],
};

/**
 * The same, in Simple mode (slice 11.8): Reports sits under Clients and billing, so Money overview
 * (its one page since slice 13.4) is a plain link with no tabs.
 */
const SIMPLE_SECTION_EXTRAS: Readonly<Record<string, readonly NavItem[]>> = {
  "Clients and billing": [REPORTS_NAV_ITEM],
};

/**
 * Slice 12.0: with Clients and billing off, the bank statement upload and salary matching stay,
 * under Pay staff (owner decision 10). Their pages are EXTRA_PAGES rows ("statements"), so the menu
 * shows them exactly when they would open.
 */
export const BANK_STATEMENTS_NAV_ITEM: NavItem = {
  label: "Bank statements",
  href: "/app/collections/statements",
  icon: "collections",
  roles: ["owner", "super_admin", "admin", "finance"],
  description: "Upload your bank statement and see which salaries it shows as paid.",
  empty: "No statements yet.",
};

export const SALARY_PAYMENTS_NAV_ITEM: NavItem = {
  label: "Salary payments",
  href: "/app/collections/money-out",
  icon: "payroll",
  roles: ["owner", "super_admin", "admin", "finance"],
  description: "Money out of your account, matched to the salaries it paid.",
  empty: "No money out yet.",
};

const PAY_STAFF_LABEL = "Pay staff";
const BILLING_LABEL = "Clients and billing";

/** The extra pages of each section while Clients and billing is off (slice 12.0). */
function extrasWithoutBilling(simple: boolean): Readonly<Record<string, readonly NavItem[]>> {
  const statements = [BANK_STATEMENTS_NAV_ITEM, SALARY_PAYMENTS_NAV_ITEM];
  return simple
    ? { [PAY_STAFF_LABEL]: [...statements, REPORTS_NAV_ITEM] }
    : { [PAY_STAFF_LABEL]: statements, "Money overview": [REPORTS_NAV_ITEM] };
}

const READY_TO_BILL_HREF = "/app/unbilled";
const INVOICES_HREF = "/app/invoices";

/**
 * Slice 14.1: "Chat", for a manager login that can read team chat now (off until an owner turns it
 * on). Like My time it isn't in NAV: its page is an EXTRA_PAGES row with no area, and the database
 * decides who reads a chat.
 */
export const CHAT_NAV_ITEM: NavItem = {
  label: "Chat",
  href: "/app/chat",
  icon: "chat",
  roles: MANAGERS,
  description: "Messages with your team.",
  empty: "No chats yet.",
};

/** Slice 5.5: surveys waiting for you, and running them; only while the company has Surveys on. */
export const SURVEYS_NAV_ITEM: NavItem = {
  label: "Surveys",
  href: "/app/surveys",
  icon: "people",
  roles: MANAGERS,
  description: "Short, anonymous questions.",
  empty: "No surveys yet.",
};

/** The sidebar with Surveys last, on its own. */
export function withSurveys(groups: NavGroup[], on: boolean): NavGroup[] {
  return on ? [...groups, { label: null, items: [SURVEYS_NAV_ITEM] }] : groups;
}

/** Slice 6.2: Purchases, while Buying is on and the viewer may send a request. */
export const PURCHASES_NAV_ITEM: NavItem = {
  label: "Purchases",
  href: "/app/purchases",
  icon: "costs",
  roles: MANAGERS,
  description: "Ask to buy something, and approve what others ask for.",
  empty: "No purchase requests yet.",
};

export function withPurchases(groups: NavGroup[], on: boolean): NavGroup[] {
  return on ? [...groups, { label: null, items: [PURCHASES_NAV_ITEM] }] : groups;
}

/** The sidebar with Chat straight after Home. */
export function withChat(groups: NavGroup[], on: boolean): NavGroup[] {
  if (!on) return groups;
  const chat: NavGroup = { label: null, items: [CHAT_NAV_ITEM] };
  const [first, ...rest] = groups;
  return first && first.label === null ? [first, chat, ...rest] : [chat, ...groups];
}

/**
 * Slice MC.1: "My time", for a manager login linked to their own employee record only (the
 * sidebar adds it with `withMyTime`). Not in NAV, so it never decides a page's roles or area: its
 * pages are EXTRA_PAGES rows.
 */
export const MY_TIME_NAV_ITEM: NavItem = {
  label: "My time",
  href: "/app/my-time",
  icon: "my_time",
  roles: MANAGERS,
  description: "Your shifts, and clock in and out for your own day.",
  empty: "No shifts for you in the next 14 days.",
  module: "shifts",
};

/**
 * Slice MC.2: the rest of a linked login's own self-service, as in the worker app: its own days
 * ("My hours", with Shifts on), its leave ("My leave") and its pay ("My pay": payslips and "Pay so
 * far this cycle"). Like My time, not in NAV: their pages are EXTRA_PAGES rows with no area.
 */
export const MY_HOURS_NAV_ITEM: NavItem = {
  label: "My hours",
  href: "/app/my-hours",
  icon: "timesheets",
  roles: MANAGERS,
  description: "Your own days this pay period, and what to do if one is wrong.",
  empty: "No days yet this period.",
  module: "shifts",
};

export const MY_LEAVE_NAV_ITEM: NavItem = {
  label: "My leave",
  href: "/app/my-leave",
  icon: "leave",
  roles: MANAGERS,
  description: "Your days left, your requests, and asking for leave.",
  empty: "No leave requests yet.",
};

export const MY_PAY_NAV_ITEM: NavItem = {
  label: "My pay",
  href: "/app/my-pay",
  icon: "payroll",
  roles: MANAGERS,
  description: "Your payslips, and your pay so far this cycle.",
  empty: "No payslips yet.",
};

/** Slice 3.2: one's own expense claims, while the company takes them or one has some. */
export const MY_EXPENSES_NAV_ITEM: NavItem = {
  label: "My expenses",
  href: "/app/my-expenses",
  icon: "payroll",
  roles: MANAGERS,
  description: "Send a receipt, and see where each claim is.",
  empty: "No claims yet.",
};

/** Slice 2.1: one's own papers, while the company has Documents on. */
export const MY_DOCUMENTS_NAV_ITEM: NavItem = {
  label: "My documents",
  href: "/app/my-documents",
  icon: "people",
  roles: MANAGERS,
  description: "Your papers on file, and what your company asks you for.",
  empty: "Nothing on file yet.",
};

/** Slice 2.2a: letters to sign and policies to read, while the company has Letters on. */
export const MY_LETTERS_NAV_ITEM: NavItem = {
  label: "My letters",
  href: "/app/my-letters",
  icon: "people",
  roles: MANAGERS,
  description: "Letters your company sent you, to sign or to read.",
  empty: "No letters yet.",
};

/** Slice 2.4: what the company gave one, while it has Equipment on. */
export const MY_EQUIPMENT_NAV_ITEM: NavItem = {
  label: "My equipment",
  href: "/app/my-equipment",
  icon: "people",
  roles: MANAGERS,
  description: "What your company gave you, and saying you received it.",
  empty: "Nothing is with you.",
};

/** Slice 5.2: the courses one was given, while the company has Training on. */
export const MY_TRAINING_NAV_ITEM: NavItem = {
  label: "My training",
  href: "/app/my-training",
  icon: "people",
  roles: MANAGERS,
  description: "Courses your company gave you, and saying you finished them.",
  empty: "No courses yet.",
};

/** Slice 5.1a: one's own goals, while the company has Goals on. */
export const MY_GOALS_NAV_ITEM: NavItem = {
  label: "My goals",
  href: "/app/my-goals",
  icon: "people",
  roles: MANAGERS,
  description: "Your goals, how far along you are, and proposing one.",
  empty: "No goals yet.",
};

/** Slice 5.1b: one's own reviews, while the company has Review rounds on. */
export const MY_REVIEWS_NAV_ITEM: NavItem = {
  label: "My reviews",
  href: "/app/my-reviews",
  icon: "people",
  roles: MANAGERS,
  description: "Your self-review, your manager's review and your sign-off.",
  empty: "No reviews yet.",
};

/** Slice 2.3: what a linked login has to do as a new starter, while the company has Checklists on. */
export const MY_CHECKLIST_NAV_ITEM: NavItem = {
  label: "My to-do list",
  href: "/app/my-checklist",
  icon: "people",
  roles: MANAGERS,
  description: "What your company asks you to do as you join.",
  empty: "Nothing to do.",
};

/** Slice 12.9: what someone who doesn't clock in still sees of My time and My hours. */
export interface MyNavAttendance {
  clock: boolean;
  hours: boolean;
}

/** The "Me" group's items for a linked login in a company with `modules` on, in order. */
export function myNavItems(
  modules: Modules = ALL_MODULES_ON,
  attendance: MyNavAttendance = { clock: true, hours: true },
  documents = false,
  letters = false,
  equipment = false,
  checklist = false,
  expenses = false,
  training = false,
  goals = false,
  reviews = false,
): NavItem[] {
  return [
    ...(attendance.clock ? [MY_TIME_NAV_ITEM] : []),
    ...(attendance.hours ? [MY_HOURS_NAV_ITEM] : []),
    MY_LEAVE_NAV_ITEM,
    MY_PAY_NAV_ITEM,
    ...(expenses ? [MY_EXPENSES_NAV_ITEM] : []),
    ...(documents ? [MY_DOCUMENTS_NAV_ITEM] : []),
    ...(letters ? [MY_LETTERS_NAV_ITEM] : []),
    ...(equipment ? [MY_EQUIPMENT_NAV_ITEM] : []),
    ...(training ? [MY_TRAINING_NAV_ITEM] : []),
    ...(goals ? [MY_GOALS_NAV_ITEM] : []),
    ...(reviews ? [MY_REVIEWS_NAV_ITEM] : []),
    ...(checklist ? [MY_CHECKLIST_NAV_ITEM] : []),
  ].filter((item) => item.module === undefined || modules[item.module]);
}

/**
 * The sidebar with the "Me" group first after Home, when the login is linked to its own employee
 * record: My time and My hours with Shifts on, My leave and My pay always (the worker app shows
 * leave and payslips whatever the switches say).
 */
export function withMyTime(
  groups: NavGroup[],
  linked: boolean,
  modules: Modules = ALL_MODULES_ON,
  attendance?: MyNavAttendance,
  documents = false,
  letters = false,
  equipment = false,
  checklist = false,
  expenses = false,
  training = false,
  goals = false,
  reviews = false,
): NavGroup[] {
  if (!linked) return groups;
  const [first, ...rest] = groups;
  const mine: NavGroup = {
    label: "Me",
    items: myNavItems(
      modules,
      attendance,
      documents,
      letters,
      equipment,
      checklist,
      expenses,
      training,
      goals,
      reviews,
    ),
  };
  if (first && first.label === null) return [first, mine, ...rest];
  return [mine, ...groups];
}

/**
 * The menu beside the first-day screen (slice 12.1, review M1): without Clients and billing,
 * Revenue and Projects, which that screen is still asking about. It only hides links; every page
 * keeps its own check, and the menu is whole again on any other page and once the screen is done.
 */
export function navWhileSetupPending(groups: NavGroup[]): NavGroup[] {
  const asked: readonly AppArea[] = [...BILLING_AREAS, "projects"];
  return groups
    .map((g) => ({ ...g, items: g.items.filter((i) => !i.area || !asked.includes(i.area)) }))
    .filter((g) => g.items.length > 0);
}

/**
 * Slice 12.5: the menu's sentences that hold a word a company may change, as templates
 * (src/lib/words.ts). NAV itself keeps the app's words: its labels are keys. A test checks that
 * every NAV sentence with such a word has its template here.
 */
const NAV_TEMPLATES: readonly string[] = [
  "Pay {staff}",
  "Nothing needs you yet. Add {a site} and your people to get started.",
  "Clock-ins as they happen, by {site}.",
  "Every {worker}, their pay rate and where they are mapped.",
  "No people yet. Import {a staff|adj} list to add your team.",
  "The {workers} who report to you.",
  "What is left over each month, by {site} and client.",
  "Costs by month, category and {site}, one-off, monthly or spread.",
  "Materials on hand by store, issues to {sites} at average cost, counts.",
];

const TEMPLATE_OF: ReadonlyMap<string, string> = new Map(
  NAV_TEMPLATES.map((template) => [plainSay(template), template]),
);

/** One of the menu's own sentences in the company's words; any other text comes back as it is. */
export function navText(text: string, say: Say): string {
  const template = TEMPLATE_OF.get(text);
  return template === undefined ? text : say(template);
}

/** A menu item in the company's words. */
export function navItemInWords(item: NavItem, say: Say): NavItem {
  return {
    ...item,
    label: navText(item.label, say),
    description: navText(item.description, say),
    empty: navText(item.empty, say),
  };
}

/** The whole menu in the company's words, for display only (its labels are no longer NAV's keys). */
export function navInWords(groups: NavGroup[], say: Say): NavGroup[] {
  return groups.map((group) => ({
    ...group,
    label: group.label === null ? null : navText(group.label, say),
    items: group.items.map((item) => navItemInWords(item, say)),
  }));
}

export function findNavItem(href: string): NavItem {
  const item = NAV_ITEMS.find((i) => i.href === href);
  if (!item) throw new Error(`No nav item for ${href}`);
  return item;
}

/** The nav item whose route contains `pathname` (longest match wins). */
export function activeNavHref(pathname: string): string | undefined {
  return NAV_ITEMS.map((i) => i.href)
    .filter((href) => pathname === href || pathname.startsWith(`${href}/`))
    .sort((a, b) => b.length - a.length)[0];
}

/** True when the item belongs to no module, or to one the company has on. */
function moduleOn(item: NavItem, modules: Modules): boolean {
  return item.module === undefined || modules[item.module];
}

/**
 * The sidebar for `who` (an access, or a bare role) in a company with `modules` on: items any
 * of their packs may open whose module is on, with empty groups dropped.
 *
 * Slice 11.8: `appMode` (default "full", so every existing caller is unchanged). In "simple" the
 * menu leaves out Costs and Stores (Money overview stays since slice 13.4), moves Reports under
 * Clients and billing, and folds "Ready to bill" into the Invoices tab for anyone who can open both. It
 * only hides: `canAccessHref`, `pageAccess` and every page's own check are untouched, so a direct
 * link still opens for anyone allowed.
 */
export function navForRole(
  who: Access | Role,
  modules: Modules = ALL_MODULES_ON,
  appMode: AppMode = "full",
): NavGroup[] {
  const simple = appMode === "simple";
  const access = toAccess(who);
  const noBilling = billingOff(access);
  const extras = noBilling
    ? extrasWithoutBilling(simple)
    : simple
      ? SIMPLE_SECTION_EXTRAS
      : SECTION_EXTRAS;
  return NAV.map((group) => {
    let items = group.items.filter(
      (item) =>
        hasAnyPack(who, item.roles) &&
        moduleOn(item, modules) &&
        canSeeAreas(toAccess(who), item.area ? [item.area] : []) &&
        !(simple && hiddenInSimple(item.href)),
    );
    if (simple && items.some((item) => item.href === INVOICES_HREF)) {
      // Ready to bill becomes a tab inside Invoices, only where the viewer can open Invoices
      // (a role showing Ready to bill but hiding Invoices keeps its own item).
      items = items
        .filter((item) => item.href !== READY_TO_BILL_HREF)
        .map((item) =>
          item.href === INVOICES_HREF ? { ...item, covers: [READY_TO_BILL_HREF] } : item,
        );
    }
    return {
      ...group,
      // Slice 12.0: only Projects is left in this section while Clients and billing is off.
      ...(noBilling && group.label === BILLING_LABEL
        ? { label: "Projects", icon: "projects" as const }
        : {}),
      items: [
        ...items,
        // Slice 11.2: extra pages in a section only when the page itself would open (same rule).
        ...(group.label ? (extras[group.label] ?? []) : []).filter(
          (item) =>
            canAccessHref(who, item.href, modules) &&
            // Reports makes a service report (Clients) or the accountant pack (Invoices): a role
            // hiding both has nothing to make there, so no dead-end menu item (11.2 review L1).
            (item.href !== REPORTS_NAV_ITEM.href ||
              canSeeArea(access, "clients") ||
              canSeeArea(access, "invoices") ||
              // Slice 12.0: the accountant pack of payroll alone, for its makers.
              (canSeeArea(access, "accountant_pack") &&
                hasAnyPack(access, ["owner", "super_admin", "finance"]))),
        ),
      ],
    };
  }).filter((group) => group.items.length > 0);
}

/**
 * The two pages Simple mode joins as one Invoices tab (slice 11.8), as a small row of links at
 * the top of each: "Ready to bill" first, then "Invoices". Null unless the company is Simple and
 * the viewer may open both pages (anyone else sees the menu as it is).
 */
export function billingTabs(
  who: Access | Role,
  modules: Modules = ALL_MODULES_ON,
  appMode: AppMode = "full",
): { label: string; href: string }[] | null {
  if (appMode !== "simple") return null;
  if (
    !canAccessHref(who, READY_TO_BILL_HREF, modules) ||
    !canAccessHref(who, INVOICES_HREF, modules)
  ) {
    return null;
  }
  return [
    { label: "Ready to bill", href: READY_TO_BILL_HREF },
    { label: "Invoices", href: INVOICES_HREF },
  ];
}

/** True when `pathname` is this item's page or a page that shares its tab (`covers`). */
export function isItemPage(item: NavItem, pathname: string): boolean {
  return item.href === pathname || (item.covers ?? []).includes(pathname);
}

/** One top item of the menu: what it says, where it goes, and the pages it covers. */
export type MenuEntry = {
  label: string;
  href: string;
  icon: NavIcon;
  /** The section's pages the viewer may open, in order; its tabs when there are two or more. */
  items: NavItem[];
};

/**
 * The menu's top items for groups already filtered for the viewer (navForRole, withMyTime):
 * a section with two or more pages shows its own name and opens its first page; a section with
 * one page left links straight to it under that page's name; a section with none is gone.
 */
export function menuEntries(groups: NavGroup[]): MenuEntry[] {
  return groups.flatMap((group): MenuEntry[] => {
    const [first] = group.items;
    if (!first) return [];
    if (group.items.length === 1 || group.label === null) {
      return [{ label: first.label, href: first.href, icon: first.icon, items: group.items }];
    }
    return [
      { label: group.label, href: first.href, icon: group.icon ?? first.icon, items: group.items },
    ];
  });
}

/**
 * The href of the viewer's page that contains `pathname` (the longest match among the groups'
 * pages), so the menu lights its section. Home covers what no other page does.
 */
export function activeMenuHref(groups: NavGroup[], pathname: string): string | undefined {
  return groups
    .flatMap((g) =>
      g.items.flatMap((i) =>
        [i.href, ...(i.covers ?? [])].map((h): [string, string] => [h, i.href]),
      ),
    )
    .filter(([href]) => pathname === href || pathname.startsWith(`${href}/`))
    .sort((a, b) => b[0].length - a[0].length)[0]?.[1];
}

/**
 * The tabs at the top of a section's page (slice 11.2): the section's pages the viewer may open,
 * on the pages themselves only (not the pages below them), and only for sections of two or more.
 */
export function sectionTabs(
  groups: NavGroup[],
  pathname: string,
): { label: string; items: NavItem[] } | null {
  const group = groups.find(
    (g) => g.items.length > 1 && g.items.some((item) => isItemPage(item, pathname)),
  );
  if (!group) return null;
  return { label: group.label ?? "Pages", items: group.items };
}

/**
 * Home's description and empty-state sentence, so they never point at a part that is switched
 * off (slice 3.0), Clients and billing included (`billing`, slice 12.0).
 */
export function homeCopy(
  modules: Modules,
  billing = true,
  say: Say = plainSay,
): { description: string; empty: string } {
  const home = findNavItem("/app");
  if (!billing) {
    if (!modules.people) {
      return { description: "What needs you today.", empty: "Nothing needs you yet." };
    }
    return {
      description: `${modules.shifts ? "Shifts and approvals" : "Approvals"}${modules.payroll ? ", and pay," : ""} that need you today.`,
      empty: say("Nothing needs you yet. Add {a branch} and your people to get started."),
    };
  }
  if (modules.shifts) return { description: home.description, empty: navText(home.empty, say) };
  if (modules.people) {
    return {
      description: "Approvals and money that need you today.",
      empty: "Nothing needs you yet. Add a client and your people to get started.",
    };
  }
  return {
    description: "Clients, invoices and money that need you today.",
    empty: "Nothing needs you yet. Add your first client to get started.",
  };
}

/**
 * Pages that are not sidebar items but need their own roles: the setup wizard, settings
 * sections narrower than Settings itself, and the People pages that change data (the people
 * import included). A segment written `[name]` matches any one segment
 * (`/app/people/[id]/edit`). The most specific match (most segments) wins over NAV.
 */
export const EXTRA_PAGES: readonly {
  href: string;
  roles: readonly Role[];
  /** The module the page belongs to when it isn't its nav item's (Settings > Payroll rules). */
  module?: ModuleId;
  /**
   * The parts of the app the page is (CR.4), each of which the role must show. Left out, the
   * page is its nav item's area (`/app/people/approvals` is People).
   */
  areas?: readonly GateArea[];
  /** The part of the staff file the page is, which the company turns on for itself (slice 2.1). */
  part?: StaffPartId;
}[] = [
  { href: "/app/setup", roles: ["owner", "super_admin", "admin"], areas: ["settings"] },
  // Slice 4.1a: search results, for every manager. No area: each kind of result is read only when
  // the page it opens would let the person in (src/server/search/search.ts).
  { href: "/app/search", roles: MANAGERS, areas: [] },
  // Slice 4.1b: the inbox, for every manager. No area: each kind of item is read only when the
  // page it opens would let the person in (src/server/home/inbox.ts, as Home's todayPlan).
  { href: "/app/inbox", roles: MANAGERS, areas: [] },
  // Slice 4.2b: stand-ins, for every manager whose role shows People; the database says the rest.
  { href: "/app/stand-ins", roles: MANAGERS, areas: ["people"] },
  // Slice 14.6: chat messages people reported. The database leaves out any about the person looking.
  { href: "/app/chat/reports", roles: ["owner", "super_admin", "hr"], areas: ["people"] },
  // Slice 12.0: the first setup's two billing steps go with Clients and billing.
  {
    href: "/app/setup/invoices",
    roles: ["owner", "super_admin", "admin"],
    areas: ["settings", "billing"],
  },
  {
    href: "/app/setup/clients",
    roles: ["owner", "super_admin", "admin"],
    areas: ["settings", "billing"],
  },
  { href: "/app/settings/company", roles: ["owner", "super_admin", "admin"] },
  // Slice 13.6: the pages split out of Company, for the same people. The late and no-show minutes
  // go with Shifts, as they did there.
  { href: "/app/settings/app", roles: ["owner", "super_admin", "admin"] },
  { href: "/app/settings/lira", roles: ["owner", "super_admin", "admin"] },
  {
    href: "/app/settings/attendance-rules",
    roles: ["owner", "super_admin", "admin"],
    module: "shifts",
  },
  // Slice 9.2: the company's full export (owner and super admin), people's data requests (also
  // HR) and closing the account (owners). The page shows each part only to its roles.
  { href: "/app/settings/data", roles: ["owner", "super_admin", "hr"], areas: ["settings"] },
  // Slice 2.6b: who changed what, from the log. Its readers are the log's own (audit_log_select).
  {
    href: "/app/settings/history",
    roles: ["owner", "super_admin", "admin"],
    areas: ["settings"],
  },
  // Slice PDF.1: the company's PDF style and colours. Owners and super admins change it; admins,
  // Finance and HR see it read-only (and can open a sample PDF).
  {
    href: "/app/settings/documents",
    roles: ["owner", "super_admin", "admin", "finance", "hr"],
    areas: ["settings"],
  },
  {
    href: "/app/settings/documents/sample",
    roles: ["owner", "super_admin", "admin", "finance", "hr"],
    areas: ["settings"],
  },
  // Slice 9.2: a person's data request export (a route handler on their page).
  {
    href: "/app/people/[id]/data-export",
    roles: ["owner", "super_admin", "hr"],
    areas: ["people"],
  },
  // Slice 6.11: the company's own offices (Head office and branches), edited by the roles that
  // edit sites. Listed on Settings > Company details.
  // Slice HO.2: HR opens the offices for their Posts section (the rest stays read-only to HR).
  { href: "/app/settings/offices", roles: ["owner", "super_admin", "admin", "ops_manager", "hr"] },
  { href: "/app/settings/offices/new", roles: ["owner", "super_admin", "admin", "ops_manager"] },
  {
    href: "/app/settings/offices/[id]",
    roles: ["owner", "super_admin", "admin", "ops_manager", "hr"],
  },
  {
    href: "/app/settings/offices/[id]/checkpoints/print",
    roles: ["owner", "super_admin", "admin", "ops_manager"],
  },
  // Slice 7.3: overhead rules (Settings > Overhead) and the shares by site and month. Owner,
  // super admin and Finance change the rules; admins and ops managers read. Both are Revenue.
  {
    href: "/app/settings/overhead",
    roles: ["owner", "super_admin", "admin", "finance", "ops_manager"],
    areas: ["settings", "revenue"],
  },
  {
    href: "/app/revenue/overhead",
    roles: ["owner", "super_admin", "admin", "finance", "ops_manager"],
    areas: ["revenue"],
  },
  // Slice 7.5: one row's P&L (a site's, a client's, a contract's or a month's) and the lines
  // behind every figure. The Revenue page's readers.
  {
    href: "/app/revenue/[view]/[id]",
    roles: ["owner", "super_admin", "admin", "finance", "ops_manager"],
    areas: ["revenue"],
  },
  // Slice 2.3: the company's collection bank account. Finance approves changes to it.
  { href: "/app/settings/bank-account", roles: ["owner", "super_admin", "admin", "finance"] },
  // Slice 9.5: verifying the company's bank account (documents, the bank's name check, a second
  // person's approval). Owner, super admin, admin, ops manager and Finance; Settings shown.
  {
    href: "/app/settings/bank-account/verification",
    roles: ["owner", "super_admin", "admin", "ops_manager", "finance"],
    areas: ["settings", "billing"],
  },
  // Slice 6.0: VAT rates, numbering, reminders and the accountant line. Owner, admin and finance
  // read; owner and finance change (the owner alone records the accountant's confirmation).
  {
    href: "/app/settings/billing",
    roles: ["owner", "super_admin", "admin", "finance"],
    areas: ["settings", "billing"],
  },
  // Slice 12.0: bank statements and salary matching. Money in's while Clients and billing is on;
  // Payroll's while it is off, so a company that never invoices still sees salaries marked paid.
  {
    href: "/app/collections/statements",
    roles: ["owner", "super_admin", "admin", "finance"],
    areas: ["statements"],
  },
  {
    href: "/app/collections/money-out",
    roles: ["owner", "super_admin", "admin", "finance"],
    areas: ["statements"],
  },
  // Slice 12.0: where a page of a part the company switched off sends its readers.
  { href: "/app/switched-off", roles: [...MANAGERS, "projects"], areas: [] },
  // Slice 9.4: Metalira's own subscription (plan, invoices, paying). Owners, super admins and
  // Finance read it and pay; only owners change the plan (the page and the database check).
  {
    href: "/app/settings/subscription",
    roles: ["owner", "super_admin", "finance"],
    areas: ["settings"],
  },
  { href: "/app/settings/departments", roles: ["owner", "super_admin", "admin", "hr"] },
  // Slice 12.9: who clocks in, by group. The owner and HR change it; admins and ops read it.
  {
    href: "/app/settings/attendance",
    roles: ["owner", "super_admin", "admin", "hr", "ops_manager"],
    module: "people",
    areas: ["people"],
  },
  // Slice 3.4: shared clock-in tablets. Owner and admin switch them on; ops adds them; HR reads.
  {
    href: "/app/settings/tablets",
    roles: ["owner", "super_admin", "admin", "ops_manager", "hr"],
    module: "shifts",
    areas: ["attendance"],
  },
  // Slice L2.16: certificate and licence types and the post roles that need them.
  {
    href: "/app/settings/certificates",
    roles: ["owner", "super_admin", "admin", "hr", "ops_manager"],
    module: "people",
    areas: ["people"],
  },
  // Slice 2.1: the kinds of paper a company keeps. Off until the company turns Documents on.
  {
    href: "/app/settings/document-types",
    roles: ["owner", "super_admin", "hr"],
    module: "people",
    areas: ["people"],
    part: "documents",
  },
  // Slice 2.2a: the wording of a company's letters. Off until the company turns Letters on.
  {
    href: "/app/settings/letter-templates",
    roles: ["owner", "super_admin", "hr"],
    module: "people",
    areas: ["people"],
    part: "letters",
  },
  // Slice 2.4: what a company hands out. Off until the company turns Equipment on.
  {
    href: "/app/settings/equipment-kinds",
    roles: ["owner", "super_admin", "admin", "hr", "ops_manager"],
    module: "people",
    areas: ["people"],
    part: "equipment",
  },
  // Slice 5.2: courses and who has finished them. A line manager has their own team's; the database decides.
  { href: "/app/people/training", roles: MANAGERS, areas: ["people"], part: "training" },
  { href: "/app/people/training/[id]", roles: MANAGERS, areas: ["people"], part: "training" },
  // Slice 5.1a: goals. A line manager has their own team's; the database decides.
  { href: "/app/people/goals", roles: MANAGERS, areas: ["people"], part: "goals" },
  { href: "/app/people/goals/[id]", roles: MANAGERS, areas: ["people"], part: "goals" },
  // Slice 5.4a: openings and applicants, for the same people as job offers. Nobody else is told.
  {
    href: "/app/people/hiring",
    roles: ["owner", "super_admin", "hr"],
    areas: ["people"],
    part: "hiring",
  },
  {
    href: "/app/people/hiring/[id]",
    roles: ["owner", "super_admin", "hr"],
    areas: ["people"],
    part: "hiring",
  },
  {
    href: "/app/people/hiring/applicants/[id]",
    roles: ["owner", "super_admin", "hr"],
    areas: ["people"],
    part: "hiring",
  },
  // Slice 5.1b: review rounds. A line manager has their own team's; the database decides.
  { href: "/app/people/reviews", roles: MANAGERS, areas: ["people"], part: "reviews" },
  { href: "/app/people/reviews/[id]", roles: MANAGERS, areas: ["people"], part: "reviews" },
  { href: "/app/people/reviews/review/[id]", roles: MANAGERS, areas: ["people"], part: "reviews" },
  // Slice 2.3: the joiner and leaver lists a company keeps.
  {
    href: "/app/settings/checklists",
    roles: ["owner", "super_admin", "admin", "hr"],
    module: "people",
    areas: ["people"],
    part: "checklists",
  },
  // Slice ID.1: ID cards on or off (owner, super admin); admins and HR see the switch and counts.
  {
    href: "/app/settings/id-cards",
    roles: ["owner", "super_admin", "admin", "hr"],
    module: "people",
    areas: ["settings", "people"],
  },
  // Slice L2.19: rotation patterns. Roster editors add and archive; HR reads (worker pages).
  {
    href: "/app/settings/rotations",
    roles: ["owner", "super_admin", "admin", "ops_manager", "hr"],
    module: "shifts",
    areas: ["settings", "roster"],
  },
  // Slice 3.1: shift swaps and open shifts, for whoever can change a rota.
  {
    href: "/app/roster/swaps",
    roles: ["owner", "super_admin", "admin", "ops_manager", "hr", "line_manager"],
    module: "shifts",
    areas: ["roster"],
  },
  // Slice L2.19: apply each worker's rotation to the coming weeks (the roster editors).
  {
    href: "/app/roster/rotations",
    roles: ["owner", "super_admin", "admin", "ops_manager"],
    module: "shifts",
    areas: ["roster"],
  },
  // Slice L2.18: the probation preset (owner and HR change it; admins read).
  {
    href: "/app/settings/probation",
    roles: ["owner", "super_admin", "admin", "hr"],
    module: "people",
    areas: ["settings"],
  },
  // Slice L2.14: offboarding preset A and the notice during probation (owner and HR change it;
  // admins read).
  {
    href: "/app/settings/leavers",
    roles: ["owner", "super_admin", "admin", "hr"],
    module: "people",
    areas: ["settings"],
  },
  // Slice 3.5: breaks, weekly rest, shift limits and overtime (owner and HR change them).
  {
    href: "/app/settings/working-time",
    roles: ["owner", "super_admin", "admin", "hr", "finance"],
    module: "shifts",
    areas: ["settings"],
  },
  // Slice 4.1: leave types, presets, holidays and the working week.
  { href: "/app/settings/leave", roles: ["owner", "super_admin", "admin", "hr"] },
  { href: "/app/settings/holidays", roles: ["owner", "super_admin", "admin", "hr"] },
  // Slice 5.0: payroll rules. Owner, hr and finance read; owner and hr add a version (admins see
  // no payroll, PHASE_5 decision 8). Part of Payroll: hidden when the company has it off.
  {
    href: "/app/settings/payroll",
    roles: ["owner", "super_admin", "hr", "finance"],
    module: "payroll",
    areas: ["settings", "payroll"],
  },
  {
    href: "/app/settings/payroll/new",
    roles: ["owner", "super_admin", "hr"],
    module: "payroll",
    areas: ["settings", "payroll"],
  },
  // Slice 5.6: statutory remittances (owner, hr and finance record payments and download
  // schedules). Listed before the run's page so the static path wins the tie.
  {
    href: "/app/payroll/remittances",
    roles: ["owner", "super_admin", "hr", "finance"],
    module: "payroll",
  },
  // Slice 3.8: the columns of each pension administrator's schedule.
  {
    href: "/app/payroll/pension-files",
    roles: ["owner", "super_admin", "hr", "finance"],
    module: "payroll",
  },
  // Slice 5.3b: pay reviews. Only people who see pay.
  {
    href: "/app/payroll/reviews",
    roles: ["owner", "super_admin", "hr", "finance"],
    areas: ["payroll"],
    module: "payroll",
    part: "pay_reviews",
  },
  {
    href: "/app/payroll/reviews/[id]",
    roles: ["owner", "super_admin", "hr", "finance"],
    areas: ["payroll"],
    module: "payroll",
    part: "pay_reviews",
  },
  // Slice 5.2: a payroll run's page (owner, hr, finance; hr and owner prepare, finance decides).
  {
    href: "/app/payroll/[id]",
    roles: ["owner", "super_admin", "hr", "finance"],
    module: "payroll",
  },
  // Slice 5.5: a run's payslips with their PDFs (owner, hr, finance).
  {
    href: "/app/payroll/[id]/payslips",
    roles: ["owner", "super_admin", "hr", "finance"],
    module: "payroll",
  },
  // Slice 4.4: leave balances (and HR's adjustments). Ops managers read requests' dates and type
  // only, never balances. A request's own page follows Leave.
  { href: "/app/leave/balances", roles: ["owner", "super_admin", "admin", "hr", "line_manager"] },
  // Slice L2.17: the incident log, linked from Live attendance and the site and office pages.
  // Owner, admin and ops manager see every site; any other manager reads and logs only at their
  // team's sites (the database decides). Kinds are company set-up (owner, admin, ops manager).
  {
    href: "/app/incidents",
    roles: ["owner", "super_admin", "admin", "hr", "finance", "ops_manager", "line_manager"],
    module: "shifts",
    areas: ["attendance"],
  },
  {
    href: "/app/incidents/new",
    roles: ["owner", "super_admin", "admin", "hr", "finance", "ops_manager", "line_manager"],
    module: "shifts",
    areas: ["attendance"],
  },
  {
    href: "/app/incidents/kinds",
    roles: ["owner", "super_admin", "admin", "ops_manager"],
    module: "shifts",
    areas: ["attendance"],
  },
  {
    href: "/app/incidents/[id]",
    roles: ["owner", "super_admin", "admin", "hr", "finance", "ops_manager", "line_manager"],
    module: "shifts",
    areas: ["attendance"],
  },
  // Slice 1.12: inviting, re-roling and removing managers.
  { href: "/app/settings/team", roles: ["owner", "super_admin", "admin"] },
  { href: "/app/people/new", roles: ["owner", "super_admin", "admin", "hr"] },
  // Slice 2.1: adding and editing clients. Contacts are changed on the client page, which
  // finance opens too.
  { href: "/app/clients/new", roles: ["owner", "super_admin", "admin", "ops_manager"] },
  { href: "/app/clients/[id]/edit", roles: ["owner", "super_admin", "admin", "ops_manager"] },
  // Slice 2.2: adding a site, and the checkpoint QR sheet (only these roles read the codes).
  // The site page itself follows Clients, so finance reads it.
  { href: "/app/clients/[id]/sites/new", roles: ["owner", "super_admin", "admin", "ops_manager"] },
  {
    href: "/app/clients/[id]/sites/[id]/checkpoints/print",
    roles: ["owner", "super_admin", "admin", "ops_manager"],
  },
  // Slice 2.4: adding and editing contracts and their rate cards. The contract page itself is
  // read by every Clients reader (finance sets WHT rates there).
  {
    href: "/app/clients/[id]/contracts/new",
    roles: ["owner", "super_admin", "admin", "ops_manager"],
  },
  {
    href: "/app/clients/[id]/contracts/[id]/edit",
    roles: ["owner", "super_admin", "admin", "ops_manager"],
  },
  {
    href: "/app/clients/[id]/contracts/[id]/rates",
    roles: ["owner", "super_admin", "admin", "ops_manager"],
  },
  // Slice 2.5: adding and changing a draft contract's headcount rows.
  {
    href: "/app/clients/[id]/contracts/[id]/headcount",
    roles: ["owner", "super_admin", "admin", "ops_manager"],
  },
  // Slice 2.7: activating and ending a contract.
  {
    href: "/app/clients/[id]/contracts/[id]/activate",
    roles: ["owner", "super_admin", "admin", "ops_manager"],
  },
  {
    href: "/app/clients/[id]/contracts/[id]/end",
    roles: ["owner", "super_admin", "admin", "ops_manager"],
  },
  // Slice 13.7: starting a rota before rates are agreed, and agreeing them later.
  {
    href: "/app/roster/start",
    roles: ["owner", "super_admin", "admin", "ops_manager"],
    module: "shifts",
    areas: ["roster", "clients"],
  },
  {
    href: "/app/clients/[id]/contracts/[id]/agree",
    roles: ["owner", "super_admin", "admin", "ops_manager"],
  },
  // Slice 2.8: changes to a live contract. A post's history page follows Clients (finance reads).
  {
    href: "/app/clients/[id]/contracts/[id]/posts/new",
    roles: ["owner", "super_admin", "admin", "ops_manager"],
  },
  {
    href: "/app/clients/[id]/contracts/[id]/posts/[id]/change",
    roles: ["owner", "super_admin", "admin", "ops_manager"],
  },
  {
    href: "/app/clients/[id]/contracts/[id]/posts/[id]/close",
    roles: ["owner", "super_admin", "admin", "ops_manager"],
  },
  // Slice 6.1: recording a completed job on a per_job contract (owner, finance, ops_manager).
  {
    href: "/app/clients/[id]/contracts/[id]/jobs/new",
    roles: ["owner", "super_admin", "finance", "ops_manager"],
  },
  { href: "/app/people/[id]/edit", roles: ["owner", "super_admin", "admin", "hr"] },
  // Slice 1.8: importing employees writes workers, pay and bank details. Owner and HR only since
  // pay is theirs (owner decision, 23 Nov 2026).
  { href: "/app/people/import", roles: ["owner", "super_admin", "hr"] },
  // Slice L2.16: certificates expiring or expired, with Remind to renew.
  {
    href: "/app/people/certificates",
    roles: ["owner", "super_admin", "admin", "hr", "ops_manager"],
    areas: ["people"],
  },
  // Slice 2.5: the company's own fields, filling them in from a file, and the org chart.
  {
    href: "/app/settings/own-fields",
    roles: ["owner", "super_admin", "admin", "hr"],
    module: "people",
    areas: ["people"],
  },
  {
    href: "/app/people/own-fields",
    roles: ["owner", "super_admin", "admin", "hr"],
    areas: ["people"],
  },
  {
    href: "/app/people/org-chart",
    roles: ["owner", "super_admin", "admin", "hr", "ops_manager", "line_manager"],
    areas: ["people"],
  },
  // Slice 2.1: whose papers are missing, running out or waiting for a check.
  {
    href: "/app/people/documents",
    roles: ["owner", "super_admin", "admin", "hr", "ops_manager"],
    areas: ["people"],
    part: "documents",
  },
  // Slice 4.3a: saved groups. Operations managers pick one on a list or a letter, and don't make them.
  {
    href: "/app/people/groups",
    roles: ["owner", "super_admin", "admin", "hr"],
    areas: ["people"],
  },
  // Slice 5.3a: planned people against actual. Owner and HR only.
  {
    href: "/app/people/headcount",
    roles: ["owner", "super_admin", "hr"],
    areas: ["people"],
    part: "headcount",
  },
  // Slice 2.2a: letters sent, who has answered, and sending one.
  {
    href: "/app/people/letters",
    roles: ["owner", "super_admin", "admin", "hr", "ops_manager"],
    areas: ["people"],
    part: "letters",
  },
  // Slice 2.2b: job offers. An admin or an ops manager isn't told there are any.
  {
    href: "/app/people/letters/offers",
    roles: ["owner", "super_admin", "hr"],
    areas: ["people"],
    part: "letters",
  },
  // Slice 2.4: the equipment register. Finance reads it; a line manager has their own team's.
  {
    href: "/app/people/equipment",
    roles: MANAGERS,
    areas: ["people"],
    part: "equipment",
  },
  {
    href: "/app/people/equipment/new",
    roles: ["owner", "super_admin", "admin", "hr", "ops_manager"],
    areas: ["people"],
    part: "equipment",
  },
  {
    href: "/app/people/equipment/import",
    roles: ["owner", "super_admin", "admin", "hr", "ops_manager"],
    areas: ["people"],
    part: "equipment",
  },
  // After the named pages, which win the tie.
  { href: "/app/people/equipment/[id]", roles: MANAGERS, areas: ["people"], part: "equipment" },
  // Slice 5.5: surveys. Every manager answers; owner, super admin and HR run them.
  { href: "/app/surveys", roles: MANAGERS, areas: [], part: "surveys" },
  {
    href: "/app/surveys/new",
    roles: ["owner", "super_admin", "hr"],
    areas: ["people"],
    part: "surveys",
  },
  // Slice 3.2: expense claims to approve. The page shows each viewer only the claims the database
  // lets them read (their team's, or every one for owner, super admin, Finance and HR).
  { href: "/app/expenses", roles: MANAGERS, areas: ["people"] },
  // Slice 6.2: purchase requests; the database says whose each person reads.
  { href: "/app/purchases", roles: MANAGERS, areas: ["costs"] },
  {
    href: "/app/settings/purchases",
    roles: ["owner", "super_admin", "admin"],
    areas: ["settings"],
  },
  // Slice 3.8: the health plan register and its plans (owner, super admin, HR; names and numbers only).
  {
    href: "/app/people/health-plans",
    roles: ["owner", "super_admin", "hr"],
    areas: ["people"],
  },
  {
    href: "/app/settings/health-plans",
    roles: ["owner", "super_admin", "hr"],
    areas: ["settings", "people"],
  },
  // Slice 6.3a: supplier bills (the pages show nothing until buying is on).
  {
    href: "/app/costs/bills",
    roles: ["owner", "super_admin", "finance", "ops_manager"],
    areas: ["costs"],
  },
  {
    href: "/app/costs/suppliers",
    roles: ["owner", "super_admin", "finance", "ops_manager"],
    areas: ["costs"],
  },
  // Slice 6.3b: paying supplier bills, and the month's tax and VAT.
  { href: "/app/costs/bills/pay", roles: ["owner", "finance"], areas: ["costs"] },
  { href: "/app/costs/bills/tax", roles: ["owner", "finance"], areas: ["costs"] },
  // Slice 3.10: contractor payments (off until switched on) and their switch.
  {
    href: "/app/payroll/contractors",
    roles: ["owner", "super_admin", "hr", "finance"],
    areas: ["payroll"],
  },
  {
    href: "/app/settings/contractors",
    roles: ["owner", "super_admin", "finance"],
    areas: ["payroll"],
  },
  {
    href: "/app/settings/allowances",
    roles: ["owner", "super_admin", "hr"],
    areas: ["payroll"],
  },
  {
    href: "/app/settings/pay-grades",
    roles: ["owner", "super_admin", "hr", "finance"],
    areas: ["payroll"],
  },
  {
    href: "/app/settings/expenses",
    roles: ["owner", "super_admin"],
    areas: ["settings"],
  },
  {
    href: "/app/settings/approvals",
    roles: ["owner", "super_admin"],
    areas: ["settings"],
  },
  // Slice 2.3: what is left to do for people joining and leaving. A manager without the whole company sees
  // their team's lists, or the tasks given to them.
  {
    href: "/app/people/checklists",
    roles: MANAGERS,
    areas: ["people"],
    part: "checklists",
  },
  // Slice ID.1: make ID cards for many people, and the notice to show or print.
  {
    href: "/app/people/id-cards",
    roles: ["owner", "super_admin", "admin", "hr"],
    areas: ["people"],
  },
  // Slice L2.18: probations to decide and their history (owner, super admin, admin, HR).
  {
    href: "/app/people/probation",
    roles: ["owner", "super_admin", "admin", "hr"],
    areas: ["people"],
  },
  // Worker invites and PIN resets (slice 1.9): the roles that may create invites.
  { href: "/app/people/invites", roles: ["owner", "super_admin", "admin", "hr"] },
  // Self-onboarding invites and their review (slice U.4): the owner or HR.
  { href: "/app/people/onboarding", roles: ["owner", "super_admin", "hr"] },
  // Slice 11.11: ask employees for their details by link and review what they send: the owner, a
  // super admin or HR (People shown).
  { href: "/app/people/details", roles: ["owner", "super_admin", "hr"], areas: ["people"] },
  // Bank-detail approvals (slice 1.7): finance approves too, without the People list.
  { href: "/app/people/approvals", roles: ["owner", "super_admin", "admin", "hr", "finance"] },
  // "Export CSV" from the People list (slice U.1, a route handler): every role that reads the
  // list, in its own scope (a line manager exports only their reportees; the route checks again).
  {
    href: "/app/people/export",
    roles: ["owner", "super_admin", "admin", "hr", "ops_manager", "line_manager"],
  },
  // "Export selected to CSV" on the other lists (slice U.2, one route handler for clients, sites,
  // attendance, timesheets, leave and the payroll lists): every role that reads one of them. The
  // route checks each list's own readers and builds the file in the caller's scope.
  {
    href: "/app/export",
    roles: ["owner", "super_admin", "admin", "hr", "finance", "ops_manager", "line_manager"],
    // CR.4: each list's own area is checked by its export spec.
    areas: [],
  },
  // Slice L2.12: Reports, the client service report (owner and ops_manager) and the accountant
  // pack (owner and Finance). Each download checks its own makers and areas; the page shows each
  // to its makers only.
  {
    href: "/app/reports",
    roles: ["owner", "super_admin", "ops_manager", "finance"],
    areas: [],
  },
  // Slice 4.4a: built reports, so admin and HR open the builder too (from People). Each kind of
  // report is offered only when the page it mirrors opens for the person.
  {
    href: "/app/reports/build",
    roles: ["owner", "super_admin", "admin", "hr", "ops_manager", "finance"],
    areas: [],
  },
  // Slice MC.1: My time (own shifts and clock-in) for any manager login linked to their own
  // employee record; the page itself shows nothing to a login that isn't linked. The link screen
  // is where a manager accepts or declines a link waiting for them. Both belong to no area: a
  // custom role that hides parts of the app never hides a person's own clock-in.
  { href: "/app/my-time", roles: MANAGERS, module: "shifts", areas: [] },
  { href: "/app/my-time/link", roles: MANAGERS, areas: [] },
  // Slice MC.2: the linked login's own days, leave, pay and notices, as the worker app has them.
  // No area (the worker app is unaffected by areas, CR.4 default 5); each page shows nothing to a
  // login that isn't linked, and the database checks the record is the caller's own.
  { href: "/app/my-time/notices", roles: MANAGERS, areas: [] },
  { href: "/app/my-hours", roles: MANAGERS, module: "shifts", areas: [] },
  { href: "/app/my-leave", roles: MANAGERS, areas: [] },
  { href: "/app/my-pay", roles: MANAGERS, areas: [] },
  { href: "/app/my-expenses", roles: MANAGERS, areas: [] },
  // Slice 2.1: a linked login's own papers, as the worker app has them.
  { href: "/app/my-documents", roles: MANAGERS, areas: [], part: "documents" },
  { href: "/app/my-letters", roles: MANAGERS, areas: [], part: "letters" },
  { href: "/app/my-equipment", roles: MANAGERS, areas: [], part: "equipment" },
  { href: "/app/my-training", roles: MANAGERS, areas: [], part: "training" },
  { href: "/app/my-goals", roles: MANAGERS, areas: [], part: "goals" },
  { href: "/app/my-reviews", roles: MANAGERS, areas: [], part: "reviews" },
  { href: "/app/my-checklist", roles: MANAGERS, areas: [], part: "checklists" },
  // Slice 8.1: My tasks, a manager's own project tasks (any manager role: a line manager on a
  // project gets tasks too). Projects area: a role that hides Projects has no project tasks.
  { href: "/app/my-tasks", roles: MANAGERS, areas: ["projects"] },
  // Slice GS.1: Settings > Your account, the ways a manager signs in (password, Google, email
  // link). Every manager role, no area: it is the person's own login, never the company's.
  { href: "/app/settings/account", roles: MANAGERS, areas: [] },
  // Slice 11.4: the help pages (content/help/), short task pages with no company data in them.
  // Every manager role and a custom role holding only the Projects pack, no area and no module,
  // so they stay readable whatever is switched off.
  { href: "/app/help", roles: [...MANAGERS, "projects"], areas: [] },
  // Slice ML.1: the person's own morning brief, every manager role (private.brief_people).
  { href: "/app/brief", roles: MANAGERS, areas: [] },
  // Slice 14.1: team chat, every manager role as the database has it (private.chat_caller).
  { href: "/app/chat", roles: [...MANAGERS, "projects"], areas: [] },
  // A worker's page (slice 1.11): line managers open their own reportees to unlock phone
  // sign-in; RLS shows them no one else. Last, so the named People pages above win the tie.
  {
    href: "/app/people/[id]",
    roles: ["owner", "super_admin", "admin", "hr", "ops_manager", "line_manager"],
  },
];

function segments(path: string): string[] {
  return path.split("/").filter(Boolean);
}

/** True when `pathname` is `href` or below it, with `[name]` segments matching any segment. */
function pageMatches(href: string, pathname: string): boolean {
  const pattern = segments(href);
  const path = segments(pathname);
  if (path.length < pattern.length) return false;
  return pattern.every((part, i) =>
    /^\[[a-z]+\]$/.test(part) ? (path[i] ?? "") !== "" : part === path[i],
  );
}

function extraPage(pathname: string) {
  return EXTRA_PAGES.filter((p) => pageMatches(p.href, pathname)).sort(
    (a, b) => segments(b.href).length - segments(a.href).length,
  )[0];
}

/**
 * Slice 2.1: the part of the staff file a page belongs to, which the company turns on for itself; null
 * for every other page. RouteGate shows "This part is switched off" while it is off.
 */
export function staffPartForHref(pathname: string): StaffPartId | null {
  return extraPage(pathname)?.part ?? null;
}

/** The packs whose sidebar item opens `area` (CR.4), for the custom role form. */
export function areaOpenedBy(area: AppArea): readonly Role[] {
  return NAV_ITEMS.find((item) => item.area === area)?.roles ?? [];
}

/**
 * The parts of the app `pathname` is (CR.4): an extra page's own areas, else the area of the nav
 * item whose route contains it. Home and paths under no nav item are none.
 */
export function areasForHref(pathname: string): readonly GateArea[] {
  const extra = extraPage(pathname);
  if (extra?.areas) return extra.areas;
  const href = activeNavHref(pathname);
  const area = href ? findNavItem(href).area : undefined;
  return area ? [area] : [];
}

/**
 * True when `who` may open `pathname` by their packs (see canAccessHref) and their role shows
 * every area the page is (CR.4).
 */
function roleMayOpen(who: Access | Role, pathname: string): boolean {
  if (!canSeeAreas(toAccess(who), areasForHref(pathname))) return false;
  const extra = extraPage(pathname);
  if (extra) return hasAnyPack(who, extra.roles);
  const href = activeNavHref(pathname);
  if (!href || (href === "/app" && pathname !== "/app")) return false;
  return hasAnyPack(who, findNavItem(href).roles);
}

/** The company's own switch behind a page (slice 12.0). */
export type CompanySection = "billing" | "projects";

/**
 * The part the company itself switched off that `pathname` belongs to, when the viewer's role
 * would open the page otherwise; null when nothing is off, when Metalira support locked it, or
 * when the role could never open it.
 */
export function sectionSwitchedOff(who: Access | Role, pathname: string): CompanySection | null {
  const access = toAccess(who);
  if (!access.company) return null;
  const areas = areasForHref(pathname);
  const off = areas.find((area) => !canSeeArea(access, area) && companyOffBy(access, area));
  if (!off || companyOffBy(access, off) !== "company") return null;
  const role: Access = { ...access, areas: access.roleAreas ?? null, company: undefined };
  if (!roleMayOpen(role, pathname)) return null;
  return off === "projects" ? "projects" : "billing";
}

/** The page that says a part is switched off, for `section`. */
export function switchedOffHref(section: CompanySection): string {
  return `/app/switched-off?part=${section}`;
}

/**
 * The module `pathname` belongs to: an extra page's own module (Settings > Payroll rules belongs
 * to Payroll), else the module of the nav item whose route contains it (`/app/people/[id]/edit`
 * and `/app/people/import` belong to People), or null.
 */
export function moduleForHref(pathname: string): ModuleId | null {
  const extra = extraPage(pathname);
  if (extra?.module) return extra.module;
  const href = activeNavHref(pathname);
  if (!href) return null;
  return findNavItem(href).module ?? null;
}

export type PageAccess = "allow" | "forbidden" | "switched_off";

/**
 * Whether `role` may open `pathname` in a company with `modules` on. The role comes first, so a
 * role that could never open the page is refused (no-access) whatever the switches say; a page
 * the role may open whose module is off is "switched_off".
 */
export function pageAccess(
  role: Access | Role,
  pathname: string,
  modules: Modules = ALL_MODULES_ON,
): PageAccess {
  if (!roleMayOpen(role, pathname)) return "forbidden";
  const part = moduleForHref(pathname);
  if (part && !modules[part]) return "switched_off";
  return "allow";
}

/**
 * True when `role` may open `pathname` (a nav item's page or a page below it, or an extra page)
 * and, given `modules`, its module is on. Paths that sit under no nav item are refused, and Home
 * covers only /app itself, so a new page must be added to NAV or EXTRA_PAGES (with its roles)
 * before anyone can reach it.
 */
export function canAccessHref(
  role: Access | Role,
  pathname: string,
  modules: Modules = ALL_MODULES_ON,
): boolean {
  return pageAccess(role, pathname, modules) === "allow";
}
