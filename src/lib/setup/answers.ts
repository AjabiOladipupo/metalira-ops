import { ALL_SECTIONS_ON, type BusinessType, type Modules, type Sections } from "@/lib/modules";

/**
 * The first-day questions (slice 11.5, docs/PHASE_11.md "11.5"; organisation types and the clients
 * question, slice 12.1, docs/PHASE_12.md "12.1") and what the answers change.
 * Isomorphic: the first-day screen renders these lists, the server validates against them, and the
 * checklist reads the answers. The database repeats every rule (migration
 * 20261229130000_organisation_types: `private.setup_answers_plan` is the twin of {@link planSetup};
 * tests/rls/setup-checklist.test.ts compares them over every combination).
 */

export const SETUP_INDUSTRIES = [
  { id: "charity", label: "Charity or NGO", hint: "Programme, field and office staff." },
  { id: "retail", label: "Shop or retail", hint: "One shop or many branches." },
  { id: "factory", label: "Factory", hint: "Production lines, stores and shifts." },
  { id: "office", label: "Office or professional", hint: "Law, accounting, agencies and studios." },
  { id: "security", label: "Security", hint: "Guards, patrols and alarm response." },
  { id: "cleaning", label: "Cleaning", hint: "Offices, homes and industrial cleaning." },
  {
    id: "facility",
    label: "Facility management",
    hint: "Maintenance, grounds and mixed site services.",
  },
  { id: "other", label: "Other", hint: "Staffing, field teams, logistics and the rest." },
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

/**
 * "Do you do work for other organisations?" (slice 12.1): one question of three answers, stored as
 * `has_clients` and `sends_invoices`. A shop or a factory reads this question before it says it has
 * no clients, so the words leave "client" out.
 */
export const CLIENT_ANSWERS = [
  {
    id: "invoice",
    label: "Yes, and we invoice them from Metalira",
    hint: "Keeps billing and Projects on, for contracts, invoices and payments.",
  },
  {
    id: "sites",
    label: "Yes, but we invoice them somewhere else",
    hint: "Keeps their sites here, for rotas and clock-in.",
  },
  {
    id: "no",
    label: "No",
    hint: "Your staff work at your own branches, shops, factory or offices.",
  },
] as const;

export type ClientAnswer = (typeof CLIENT_ANSWERS)[number]["id"];

export const CLIENT_ANSWER_IDS = CLIENT_ANSWERS.map((a) => a.id) as [
  ClientAnswer,
  ...ClientAnswer[],
];

export function isClientAnswer(value: unknown): value is ClientAnswer {
  return typeof value === "string" && (CLIENT_ANSWER_IDS as readonly string[]).includes(value);
}

/** The two stored answers behind the one question. */
export function clientFacts(answer: ClientAnswer): { hasClients: boolean; sendsInvoices: boolean } {
  return { hasClients: answer !== "no", sendsInvoices: answer === "invoice" };
}

/** The answers as stored (one row of company_setup_answers). */
export interface SetupAnswers {
  industry: SetupIndustry;
  staffBand: StaffBand;
  /** Slice 12.1: works for other organisations. Null or absent: answered before it was asked. */
  hasClients?: boolean | null;
  sendsInvoices: boolean;
  runsPayroll: boolean;
}

/**
 * Whether the company invoices from Metalira now. A company that said on its first day that it works
 * for nobody and has since switched Clients and billing on has changed its answer (slice 12.1); the
 * stored answers never change.
 */
export function invoicesFromMetalira(
  answers: Pick<SetupAnswers, "sendsInvoices" | "hasClients">,
  billing: boolean,
): boolean {
  return billing && (answers.sendsInvoices || answers.hasClients === false);
}

/** What the answers set: the business type and the switches. */
export interface SetupPlan {
  businessType: BusinessType;
  modules: Modules;
  /** Slice 12.1: Clients and billing, and Projects. */
  sections: Sections;
}

/**
 * What the answers change (the database's `setup_answers_plan`, step for step):
 * - People are on when the company has staff or runs payroll (payroll needs People).
 * - Shifts are on when it has staff to roster.
 * - Payroll is on when it runs payroll here.
 * - It is a workforce business when People are on or it is anything but an office or Other;
 *   otherwise a services business.
 * - Clients and billing, and Projects, are off when it works for no other organisation (12.1).
 *   `current` is how they stand now: an answer switches a part off, never on, so one that is off
 *   already stays off (the database's save_setup_answers does the same).
 * - A module Metalira support removed (`locked`) stays off, and People off takes Shifts and
 *   Payroll with it.
 */
export function planSetup(
  answers: Pick<SetupAnswers, "industry" | "staffBand" | "runsPayroll" | "hasClients">,
  locked: readonly string[] = [],
  current: Sections = ALL_SECTIONS_ON,
): SetupPlan {
  const hasStaff = answers.staffBand !== "none";
  const wantsPeople = hasStaff || answers.runsPayroll;
  const people = wantsPeople && !locked.includes("people");
  const hasClients = answers.hasClients ?? true;
  const ownStaffKind = answers.industry !== "other" && answers.industry !== "office";
  return {
    businessType: wantsPeople || ownStaffKind ? "workforce" : "services",
    modules: {
      people,
      shifts: people && hasStaff && !locked.includes("shifts"),
      payroll: people && answers.runsPayroll && !locked.includes("payroll"),
    },
    sections: {
      billing: current.billing && hasClients && !locked.includes("billing"),
      projects: current.projects && hasClients && !locked.includes("projects"),
    },
  };
}

/** Industries on the company row that the first-day list has no answer of its own for. */
const KEPT_BY_OTHER = ["staffing", "field_sales", "logistics", "digital_services"];

/**
 * The company's `industry` the answers set (the database's `save_setup_answers`): security and
 * facility management are one value on the company row, an office is professional services (or stays
 * digital services), and Other keeps an industry the list has no answer for.
 */
export function companyIndustryFor(industry: SetupIndustry, current: string | null): string {
  switch (industry) {
    case "security":
    case "facility":
      return "security_facility";
    case "office":
      return current === "digital_services" ? current : "professional_services";
    case "other":
      return current !== null && KEPT_BY_OTHER.includes(current) ? current : "other";
    default:
      return industry;
  }
}

/** The company-row industry as the closest first-day answer, to pre-fill a company mid-wizard. */
export function industryAnswerFor(industry: string | null): SetupIndustry | null {
  switch (industry) {
    case null:
      return null;
    case "security_facility":
      return "security";
    case "professional_services":
    case "digital_services":
      return "office";
    case "cleaning":
    case "charity":
    case "retail":
    case "factory":
      return industry;
    default:
      return "other";
  }
}

/**
 * The kind of organisation now: the first-day answer, unless Settings > Company has since been
 * changed to something that answer doesn't cover (slice 12.1). The stored answers never change.
 */
export function currentSetupIndustry(
  answer: SetupIndustry,
  companyIndustry: string | null | undefined,
): SetupIndustry {
  if (!companyIndustry || companyIndustryFor(answer, companyIndustry) === companyIndustry) {
    return answer;
  }
  return industryAnswerFor(companyIndustry) ?? answer;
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

/** The parts the answers ask for, by name, that Metalira support has turned off (review L4). */
export function wantedButLocked(
  answers: Parameters<typeof planSetup>[0],
  locked: readonly string[],
): string[] {
  const wanted = planSetup(answers);
  return (
    [
      ["shifts", "Shifts", wanted.modules.shifts],
      ["people", "People", wanted.modules.people],
      ["payroll", "Payroll", wanted.modules.payroll],
      ["billing", "Billing", wanted.sections.billing],
      ["projects", "Projects", wanted.sections.projects],
    ] as const
  )
    .filter(([id, , on]) => on && locked.includes(id))
    .map(([, name]) => name);
}

/**
 * The same way back on Home's checklist, for a company that said it works for nobody (review L3):
 * what is off by the company's own switch, and which switch it is. The switch is called "Clients
 * and billing", so its last two words are quoted: a shop still reads no "client" before its first
 * branch.
 */
export function sectionsWayBack(offByCompany: Sections): string | null {
  const names = [
    ...(offByCompany.billing ? ["Billing"] : []),
    ...(offByCompany.projects ? ["Projects"] : []),
  ];
  if (names.length === 0) return null;
  return `${andList(names)} ${names.length === 1 ? "is" : "are"} off. ${
    offByCompany.billing
      ? "To invoice other organisations, open Modules and tick the switch that ends “and billing”."
      : "Open Modules and tick Projects to use it."
  }`;
}

function andList(names: readonly string[]): string {
  return names.length <= 1
    ? names.join("")
    : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/**
 * Said on the first-day screen when the answer turns Clients and billing, and Projects, off: what
 * stays off and the way back (slice 12.1). A part Metalira support locked is left out, since nobody
 * at the company can turn it on. "Billing", not the switch's full name: a shop never reads "client"
 * on its way to its first branch.
 */
export function describeSectionsOff(plan: SetupPlan, locked: readonly string[] = []): string {
  const off = [
    ...(!plan.sections.billing && !locked.includes("billing") ? ["Billing"] : []),
    ...(!plan.sections.projects && !locked.includes("projects") ? ["Projects"] : []),
  ];
  if (off.length === 0) return "";
  return `${andList(off)} ${off.length === 1 ? "is" : "are"} left off your menu. Turn ${off.length === 1 ? "it" : "them"} on any time in Settings, Company, under Modules.`;
}

/**
 * One short sentence saying what the answers do, for the first-day screen ("This turns on 3 parts:
 * Shifts, People and Payroll."). Numbers first, plain words.
 */
export function describeSetupPlan(
  plan: SetupPlan,
  locked: readonly string[] = [],
  /** Parts asked for that Metalira support turned off (`wantedButLocked`). */
  refused: readonly string[] = [],
): string {
  const on = (
    [
      ["Shifts", plan.modules.shifts],
      ["People", plan.modules.people],
      ["Payroll", plan.modules.payroll],
    ] as const
  )
    .filter(([, enabled]) => enabled)
    .map(([name]) => name);
  const sectionsOff = describeSectionsOff(plan, locked);
  const kind =
    sectionsOff ||
    (plan.businessType === "workforce"
      ? "Your company is set up as a workforce business."
      : "Your company is set up as a services business.");
  const tail =
    refused.length > 0
      ? `${kind} Metalira support has turned ${andList(refused)} off for your company.`
      : kind;
  if (on.length === 0)
    return `This keeps People, Shifts and Payroll off. You can turn them on later. ${tail}`;
  return `This turns on ${on.length} ${on.length === 1 ? "part" : "parts"}: ${andList(on)}. ${tail}`;
}
