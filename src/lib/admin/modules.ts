import { BILLING_AREAS, type AppArea, type CompanyOff } from "@/lib/access";
import { isStaffPart, type StaffPartId } from "@/lib/staff-parts";

/**
 * Slice AP.3: the modules Metalira support adds to or removes from a company (owner decision 1,
 * 13 Dec 2026). Isomorphic. Adding switches a module on at once; removing turns it off and locks
 * it, so the company's owner can't turn it back on; nothing is deleted. Lira is the exception:
 * adding unlocks it and the company's owner turns it on (Lira is off by default). The database
 * repeats every rule (private.platform_admin_set_module, migration 20261213120000).
 */

export const PLATFORM_MODULES = [
  { id: "shifts", name: "Shifts", needs: "people" },
  { id: "people", name: "People", needs: null },
  { id: "payroll", name: "Payroll", needs: "people" },
  { id: "lira", name: "Lira", needs: null },
  { id: "billing", name: "Clients and billing", needs: null },
  { id: "projects", name: "Projects", needs: null },
  { id: "revenue", name: "Revenue", needs: null },
  { id: "costs", name: "Costs", needs: null },
  { id: "stores", name: "Stores", needs: null },
  // Phase 12 wave 2: off until the company turns them on (src/lib/staff-parts.ts).
  { id: "documents", name: "Documents", needs: "people" },
  { id: "letters", name: "Letters", needs: "people" },
  { id: "checklists", name: "Checklists", needs: "people" },
  { id: "equipment", name: "Equipment", needs: "people" },
  { id: "training", name: "Training", needs: "people" },
  { id: "surveys", name: "Surveys", needs: "people" },
  { id: "headcount", name: "Headcount plan", needs: "people" },
  { id: "goals", name: "Goals", needs: "people" },
  { id: "hiring", name: "Hiring", needs: "people" },
  { id: "reviews", name: "Review rounds", needs: "people" },
  { id: "pay_reviews", name: "Pay reviews", needs: "people" },
] as const;

/** Modules support takes away or gives back, and only the company itself turns on. */
export function companyTurnsOn(id: PlatformModule): boolean {
  return id === "lira" || isStaffPart(id);
}

export type PlatformModule = (typeof PLATFORM_MODULES)[number]["id"];

export const PLATFORM_MODULE_IDS = PLATFORM_MODULES.map((m) => m.id) as [
  PlatformModule,
  ...PlatformModule[],
];

/** The modules a new company can start with (Lira and the staff file's parts are its own to turn on). */
export type ProvisionModule = Exclude<PlatformModule, "lira" | StaffPartId>;
export const PROVISION_MODULE_IDS = PLATFORM_MODULE_IDS.filter(
  (m) => !companyTurnsOn(m),
) as ProvisionModule[];

export function platformModuleName(id: string): string {
  return PLATFORM_MODULES.find((m) => m.id === id)?.name ?? id;
}

/**
 * The company switches that hide CR.4 areas for everyone in the company. Billing (slice 12.0) hides
 * Clients, Ready to bill, Invoices, Money in and Revenue together. Billing and Projects are the
 * company's own switches as well (set_company_sections); the rest are Metalira support's only.
 */
export const COMPANY_AREA_SWITCHES = [
  "billing",
  "projects",
  "revenue",
  "costs",
  "stores",
] as const satisfies readonly (AppArea | "billing")[];

export interface CompanyAreaFlags {
  billing_enabled?: boolean | null;
  projects_enabled?: boolean | null;
  revenue_enabled?: boolean | null;
  costs_enabled?: boolean | null;
  stores_enabled?: boolean | null;
  payroll_enabled?: boolean | null;
  modules_locked?: readonly string[] | null;
}

/** The areas a company has switched off; anything not read counts as on. */
export function companyAreasOff(org: CompanyAreaFlags | null | undefined): AppArea[] {
  if (!org) return [];
  return [...companyOff(org).by.keys()];
}

/**
 * The same with whose switch each is (slice 12.0): billing and projects are the company's own
 * unless Metalira support locked them; revenue, costs and stores are always support's.
 */
export function companyOff(org: CompanyAreaFlags | null | undefined): CompanyOff {
  const by = new Map<AppArea, "company" | "support">();
  const locked = org?.modules_locked ?? [];
  if (org?.projects_enabled === false) {
    by.set("projects", locked.includes("projects") ? "support" : "company");
  }
  if (org?.billing_enabled === false) {
    for (const area of BILLING_AREAS) {
      by.set(area, locked.includes("billing") ? "support" : "company");
    }
  }
  if (org?.revenue_enabled === false) by.set("revenue", "support");
  if (org?.costs_enabled === false) by.set("costs", "support");
  if (org?.stores_enabled === false) by.set("stores", "support");
  return { by, payrollOn: org?.payroll_enabled !== false };
}

/** The modules a new company starts with by business type (as the database's default). */
export function defaultProvisionModules(type: "workforce" | "services"): ProvisionModule[] {
  return type === "workforce"
    ? ["shifts", "people", "payroll", "billing", "projects", "revenue", "costs", "stores"]
    : ["billing", "projects", "revenue", "costs", "stores"];
}

/** Why a set of modules for a new company can't be used, or null. */
export function provisionModulesProblem(modules: readonly string[]): string | null {
  if ((modules.includes("payroll") || modules.includes("shifts")) && !modules.includes("people")) {
    return "Shifts and Payroll need People.";
  }
  return null;
}

/** Customer labels (update 1): four fixed ones and custom labels (10 a company at most). */
export const COMPANY_LABELS = ["pilot", "test", "vip", "at_risk", "custom"] as const;
export type CompanyLabelKind = (typeof COMPANY_LABELS)[number];
export const COMPANY_LABEL_NAMES: Record<CompanyLabelKind, string> = {
  pilot: "Pilot",
  test: "Test account",
  vip: "VIP",
  at_risk: "At risk",
  custom: "Custom",
};
export const CUSTOM_LABEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 &'-]{0,39}$/;

export function companyLabelName(kind: string, text?: string | null): string {
  if (kind === "custom") return text ?? "Custom";
  return (COMPANY_LABEL_NAMES as Record<string, string>)[kind] ?? kind;
}
