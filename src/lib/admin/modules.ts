import type { AppArea } from "@/lib/access";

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
  { id: "projects", name: "Projects", needs: null },
  { id: "revenue", name: "Revenue", needs: null },
  { id: "costs", name: "Costs", needs: null },
  { id: "stores", name: "Stores", needs: null },
] as const;

export type PlatformModule = (typeof PLATFORM_MODULES)[number]["id"];

export const PLATFORM_MODULE_IDS = PLATFORM_MODULES.map((m) => m.id) as [
  PlatformModule,
  ...PlatformModule[],
];

/** The modules a new company can start with (Lira is always turned on by its owner). */
export const PROVISION_MODULE_IDS = PLATFORM_MODULE_IDS.filter((m) => m !== "lira") as Exclude<
  PlatformModule,
  "lira"
>[];

export function platformModuleName(id: string): string {
  return PLATFORM_MODULES.find((m) => m.id === id)?.name ?? id;
}

/** The four company switches that hide a CR.4 area for everyone in the company. */
export const COMPANY_AREA_SWITCHES = [
  "projects",
  "revenue",
  "costs",
  "stores",
] as const satisfies readonly AppArea[];

export interface CompanyAreaFlags {
  projects_enabled?: boolean | null;
  revenue_enabled?: boolean | null;
  costs_enabled?: boolean | null;
  stores_enabled?: boolean | null;
}

/** The areas a company has switched off; anything not read counts as on. */
export function companyAreasOff(org: CompanyAreaFlags | null | undefined): AppArea[] {
  if (!org) return [];
  const off: AppArea[] = [];
  if (org.projects_enabled === false) off.push("projects");
  if (org.revenue_enabled === false) off.push("revenue");
  if (org.costs_enabled === false) off.push("costs");
  if (org.stores_enabled === false) off.push("stores");
  return off;
}

/** The modules a new company starts with by business type (as the database's default). */
export function defaultProvisionModules(
  type: "workforce" | "services",
): Exclude<PlatformModule, "lira">[] {
  return type === "workforce"
    ? ["shifts", "people", "payroll", "projects", "revenue", "costs", "stores"]
    : ["projects", "revenue", "costs", "stores"];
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
