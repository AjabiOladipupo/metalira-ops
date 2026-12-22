import { HELP_PAGES } from "./pages.generated";
import type { HelpAudience, HelpPage } from "./types";

export { HELP_PAGES };

/** The roles a help page may be filed under, with the words the filter shows (slice 11.4). */
export const HELP_ROLE_LABELS = {
  owner: "Owners",
  super_admin: "Super admins",
  admin: "Admins",
  hr: "HR",
  finance: "Finance",
  ops_manager: "Operations managers",
  line_manager: "Line managers",
  worker: "Workers",
  supervisor: "Supervisors",
} as const;
export type HelpRole = keyof typeof HELP_ROLE_LABELS;

/** The roles the manager help index filters by, in order. */
export const HELP_FILTER_ROLES: readonly HelpRole[] = [
  "owner",
  "hr",
  "finance",
  "ops_manager",
  "line_manager",
];

export const HELP_INDUSTRY_LABELS = {
  charity: "Charity or NGO",
  retail: "Shop or retail",
  factory: "Factory",
  office: "Office or professional",
  security: "Security",
  cleaning: "Cleaning",
  facility_management: "Facility management",
} as const;
export type HelpIndustry = keyof typeof HELP_INDUSTRY_LABELS;
export const HELP_INDUSTRIES = Object.keys(HELP_INDUSTRY_LABELS) as HelpIndustry[];

/** The headings of the manager help index, in order. */
export const HELP_GROUPS = [
  "First steps",
  "Rota and attendance",
  "People and leave",
  "Payroll",
  "Clients and billing",
  "Site work",
  "Lira and your account",
] as const;

/** The worker app's guides keep to one heading. */
export const WORKER_HELP_GROUP = "Using the app";

export function isHelpRole(value: unknown): value is HelpRole {
  return typeof value === "string" && Object.hasOwn(HELP_ROLE_LABELS, value);
}

export function isHelpIndustry(value: unknown): value is HelpIndustry {
  return typeof value === "string" && Object.hasOwn(HELP_INDUSTRY_LABELS, value);
}

/** One of the app's own paths, nothing else: no host, no query, no `//`, no `..`, no dots at all. */
const MANAGER_LINK = /^\/(app|m)(\/[a-z0-9-]+)*$/;
const WORKER_LINK = /^\/m(\/[a-z0-9-]+)*$/;

/**
 * The links a help page may draw (slice 11.4): a manager page the manager app's and the worker
 * app's own paths, a worker page only the worker app's. Anything else stays text.
 */
export function isSafeHelpHref(audience: HelpAudience, href: string): boolean {
  return (audience === "worker" ? WORKER_LINK : MANAGER_LINK).test(href);
}

const LINK_TARGET = /\]\(([^)\s]{1,500})\)/g;

/** Every link target written in a page's Markdown, in order. */
export function helpLinkTargets(body: string): string[] {
  return [...body.matchAll(LINK_TARGET)].map((m) => m[1]!);
}

/** The targets in `page` the reader may draw as links. */
export function allowedHelpLinks(page: HelpPage): string[] {
  const audience: HelpAudience = page.audience === "worker" ? "worker" : "manager";
  return helpLinkTargets(page.body).filter((href) => isSafeHelpHref(audience, href));
}

export function helpPage(audience: HelpAudience, slug: string): HelpPage | null {
  return HELP_PAGES.find((p) => p.audience === audience && p.slug === slug) ?? null;
}

/** Case- and accent-insensitive words, for the search by title. */
function fold(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

export type HelpFilters = { q?: string; role?: HelpRole | null; industry?: HelpIndustry | null };

/**
 * The pages for `audience` matching the filters: every word of `q` in the title (or the
 * summary), filed under `role`, and for `industry` or for every industry.
 */
export function findHelpPages(audience: HelpAudience, filters: HelpFilters = {}): HelpPage[] {
  const words = fold(filters.q ?? "")
    .slice(0, 100)
    .split(/\s+/)
    .filter(Boolean);
  return HELP_PAGES.filter((p) => {
    if (p.audience !== audience) return false;
    if (filters.role && !p.roles.includes(filters.role)) return false;
    if (
      filters.industry &&
      !p.industries.includes("all") &&
      !p.industries.includes(filters.industry)
    ) {
      return false;
    }
    const text = fold(`${p.title} ${p.summary}`);
    return words.every((w) => text.includes(w));
  });
}

/** Pages grouped under the index headings, in order, empty groups left out. */
export function groupHelpPages(pages: readonly HelpPage[]): { group: string; pages: HelpPage[] }[] {
  const known: readonly string[] = HELP_GROUPS;
  const groups = [
    ...HELP_GROUPS,
    ...new Set(pages.map((p) => p.group).filter((g) => !known.includes(g))),
  ];
  return groups
    .map((group) => ({
      group,
      pages: pages.filter((p) => p.group === group).sort((a, b) => a.order - b.order),
    }))
    .filter((g) => g.pages.length > 0);
}
