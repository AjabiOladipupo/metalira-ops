import type { BusinessType, Modules } from "@/lib/modules";

/**
 * The four first-day questions (slice 11.5, docs/PHASE_11.md "11.5") and what the answers change.
 * Isomorphic: the first-day screen renders these lists, the server validates against them, and the
 * checklist reads the answers. The database repeats every rule (migration
 * 20261222100000_setup_checklist: `private.setup_answers_plan` is the twin of {@link planSetup};
 * tests/rls/setup-checklist.test.ts compares them over every combination).
 */

export const SETUP_INDUSTRIES = [
  { id: "security", label: "Security", hint: "Guards, patrols and alarm response." },
  { id: "cleaning", label: "Cleaning", hint: "Offices, homes and industrial cleaning." },
  {
    id: "facility",
    label: "Facility management",
    hint: "Maintenance, grounds and mixed site services.",
  },
  { id: "other", label: "Other", hint: "Staffing, field teams, agencies and the rest." },
] as const;

export type SetupIndustry = (typeof SETUP_INDUSTRIES)[number]["id"];

export const SETUP_INDUSTRY_IDS = SETUP_INDUSTRIES.map((i) => i.id) as [
  SetupIndustry,
  ...SetupIndustry[],
];

export const STAFF_BANDS = [
  { id: "none", label: "Just me" },
  { id: "1_10", label: "1 to 10" },
  { id: "11_50", label: "11 to 50" },
  { id: "51_200", label: "51 to 200" },
  { id: "over_200", label: "More than 200" },
] as const;

export type StaffBand = (typeof STAFF_BANDS)[number]["id"];

export const STAFF_BAND_IDS = STAFF_BANDS.map((b) => b.id) as [StaffBand, ...StaffBand[]];

export function isSetupIndustry(value: unknown): value is SetupIndustry {
  return typeof value === "string" && (SETUP_INDUSTRY_IDS as readonly string[]).includes(value);
}

export function isStaffBand(value: unknown): value is StaffBand {
  return typeof value === "string" && (STAFF_BAND_IDS as readonly string[]).includes(value);
}

/** The answers as stored (one row of company_setup_answers). */
export interface SetupAnswers {
  industry: SetupIndustry;
  staffBand: StaffBand;
  sendsInvoices: boolean;
  runsPayroll: boolean;
}

/** What the answers set: the business type and the three module switches. */
export interface SetupPlan {
  businessType: BusinessType;
  modules: Modules;
}

/**
 * What the answers change (the database's `setup_answers_plan`, step for step):
 * - People are on when the company has staff or runs payroll (payroll needs People).
 * - Shifts are on when it has staff to roster.
 * - Payroll is on when it runs payroll here.
 * - It is a workforce business when People are on or the industry is security, cleaning or
 *   facility management; otherwise a services business.
 * - A module Metalira support removed (`locked`) stays off, and People off takes Shifts and
 *   Payroll with it.
 */
export function planSetup(
  answers: Pick<SetupAnswers, "industry" | "staffBand" | "runsPayroll">,
  locked: readonly string[] = [],
): SetupPlan {
  const hasStaff = answers.staffBand !== "none";
  const wantsPeople = hasStaff || answers.runsPayroll;
  const people = wantsPeople && !locked.includes("people");
  return {
    businessType: wantsPeople || answers.industry !== "other" ? "workforce" : "services",
    modules: {
      people,
      shifts: people && hasStaff && !locked.includes("shifts"),
      payroll: people && answers.runsPayroll && !locked.includes("payroll"),
    },
  };
}

/**
 * The company's `industry` the answers set: security and facility management are one value on
 * the company row, cleaning is its own, and Other keeps what the company already had.
 */
export function companyIndustryFor(industry: SetupIndustry, current: string | null): string {
  switch (industry) {
    case "security":
    case "facility":
      return "security_facility";
    case "cleaning":
      return "cleaning";
    default:
      return current ?? "other";
  }
}

/** The company-row industry as the closest first-day answer, to pre-fill a company mid-wizard. */
export function industryAnswerFor(industry: string | null): SetupIndustry | null {
  switch (industry) {
    case "security_facility":
      return "security";
    case "cleaning":
      return "cleaning";
    case null:
      return null;
    default:
      return "other";
  }
}

/** The smallest band that holds `count` workers, to pre-fill from an expected headcount. */
export function staffBandFor(count: number | null): StaffBand | null {
  if (count === null || count < 0) return null;
  if (count === 0) return "none";
  if (count <= 10) return "1_10";
  if (count <= 50) return "11_50";
  if (count <= 200) return "51_200";
  return "over_200";
}

/**
 * One short sentence saying what the answers do, for the first-day screen ("This sets up Shifts,
 * People and Payroll."). Numbers first, plain words.
 */
export function describeSetupPlan(plan: SetupPlan): string {
  const on = (
    [
      ["Shifts", plan.modules.shifts],
      ["People", plan.modules.people],
      ["Payroll", plan.modules.payroll],
    ] as const
  )
    .filter(([, enabled]) => enabled)
    .map(([name]) => name);
  const kind =
    plan.businessType === "workforce"
      ? " Your company is set up as a workforce business."
      : " Your company is set up as a services business.";
  if (on.length === 0)
    return `This keeps People, Shifts and Payroll off. You can turn them on later.${kind}`;
  const list = on.length === 1 ? on[0] : `${on.slice(0, -1).join(", ")} and ${on[on.length - 1]}`;
  return `This turns on ${on.length} ${on.length === 1 ? "part" : "parts"}: ${list}.${kind}`;
}
