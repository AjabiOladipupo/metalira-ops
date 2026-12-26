/**
 * The Settings index cards (slice 11.2). Isomorphic data: the page filters them per viewer.
 */

import { shownIn, type AppMode } from "@/lib/app-mode";
import { plainSay, type Say } from "@/lib/words";

export type SettingsSection = { href: string; title: string; body: string };

/**
 * Slice 12.0: what a card says while the company has Clients and billing off, so no card talks
 * about invoices or clients. Cards of that part itself are gone (canAccessHref).
 */
const WITHOUT_BILLING: Readonly<Record<string, Partial<Omit<SettingsSection, "href">>>> = {
  "/app/settings/company": { body: "Business details, logo, pay cycle and plan." },
  "/app/settings/documents": {
    body: "One style and three colours for payslips and other PDFs.",
  },
  "/app/settings/subscription": {
    body: "What you pay Metalira: the plan, active workers and Lira questions.",
  },
  "/app/settings/bank-account": {
    title: "Company bank account",
    body: "The account your salaries are paid from, with approvals and history.",
  },
};

/**
 * Settings, grouped under four headings (slice 11.2), with the cards most companies rarely open
 * under "More settings", closed until clicked. Each card shows exactly when its page would open
 * for the viewer (canAccessHref: roles, areas and the company's module switches), as before; a
 * heading with no card left is gone.
 */
export const SETTINGS_GROUPS: readonly { title: string; sections: readonly SettingsSection[] }[] = [
  {
    title: "Your company",
    sections: [
      {
        href: "/app/settings/company",
        title: "Company details",
        body: "Business details, logo, pay cycle, invoice email and plan.",
      },
      {
        href: "/app/settings/app",
        title: "App and features",
        body: "Parts of the app on or off, your own words, reminders, team chat and the morning brief.",
      },
      {
        href: "/app/settings/attendance-rules",
        title: "Attendance",
        body: "When a clock-in counts as late, and when a missing one counts as a no-show.",
      },
      {
        href: "/app/settings/tablets",
        title: "Clock-in tablets",
        body: "One tablet at the gate: staff ID, PIN and a photo, for people without a smartphone.",
      },
      {
        href: "/app/settings/lira",
        title: "Lira",
        body: "Turn the assistant on or off, and see how much it is used.",
      },
      {
        href: "/app/settings/team",
        title: "Team",
        body: "Invite managers, change their roles and remove access.",
      },
      {
        href: "/app/settings/documents",
        title: "Documents and PDFs",
        body: "One style and three colours for invoices, receipts, credit notes, payslips and reports.",
      },
      {
        href: "/app/settings/subscription",
        title: "Your Metalira plan",
        body: "What you pay Metalira: the plan, active workers, invoices and Lira questions.",
      },
    ],
  },
  {
    title: "Money and billing",
    sections: [
      {
        href: "/app/settings/bank-account",
        title: "Where clients pay",
        body: "Your business bank account on invoices, with approvals and history.",
      },
      {
        href: "/app/settings/bank-account/verification",
        title: "Bank account verification",
        body: "Show your business documents so invoices can say the account name was checked.",
      },
      {
        href: "/app/settings/billing",
        title: "Invoice settings",
        body: "VAT rate as dated versions, invoice numbers, reminders and your accountant's check.",
      },
      {
        href: "/app/settings/payroll",
        title: "Payroll rules",
        body: "PAYE bands, reliefs, pension, NHF and levies, as dated versions.",
      },
    ],
  },
  {
    title: "People rules",
    sections: [
      {
        href: "/app/settings/leave",
        title: "Leave",
        body: "Leave types, days a year and pay, from a preset or your own.",
      },
      {
        href: "/app/settings/working-time",
        title: "Breaks and overtime",
        body: "Breaks, weekly rest, shift limits and overtime rates, as dated versions.",
      },
      {
        href: "/app/settings/holidays",
        title: "Holidays",
        body: "Public holidays and the working week that leave counts.",
      },
    ],
  },
  {
    title: "Your account and data",
    sections: [
      {
        href: "/app/settings/account",
        title: "Your account",
        body: "Your profile picture, and how you sign in: password, Google and email links.",
      },
      {
        href: "/app/settings/data",
        title: "Data and export",
        body: "Download all the company's data, answer people's data requests, or close the account.",
      },
      {
        href: "/app/settings/history",
        title: "Change history",
        body: "Who changed what, when and why.",
      },
    ],
  },
];

/** Cards most companies set once or never, closed under "More settings". */
export const SETTINGS_MORE: readonly SettingsSection[] = [
  {
    href: "/app/settings/departments",
    title: "Departments",
    body: "Add and rename departments, set who heads each one and which sits under which.",
  },
  {
    href: "/app/settings/own-fields",
    title: "Your own fields",
    body: "Details the app doesn't have, such as uniform size, languages or grant code.",
  },
  {
    href: "/app/settings/attendance",
    title: "Who clocks in",
    body: "Clocking in on or off for a department, staff category or office, from a date.",
  },
  {
    href: "/app/settings/certificates",
    title: "Certificates",
    body: "Licence and training types, how early to warn, and which post roles need each.",
  },
  {
    href: "/app/settings/document-types",
    title: "Document types",
    body: "The papers you keep about each person, who opens each, and who must have it.",
  },
  {
    href: "/app/settings/checklists",
    title: "Checklists",
    body: "What has to be done when somebody joins or leaves, who does it and by when.",
  },
  {
    href: "/app/settings/letter-templates",
    title: "Letter templates",
    body: "The wording of the letters and policies you send staff, with blanks the app fills in for each person.",
  },
  {
    href: "/app/settings/equipment-kinds",
    title: "Equipment kinds",
    body: "What you hand out: laptops, keys, radios, uniforms and your own.",
  },
  {
    href: "/app/settings/allowances",
    title: "Named allowances",
    body: "Pay items of your own, such as Night allowance, shown by name on payslips.",
  },
  {
    href: "/app/settings/pay-grades",
    title: "Pay grades",
    body: "A grade and step table. Put people on a step; a raise needs a second person.",
  },
  {
    href: "/app/settings/contractors",
    title: "Contractor payments",
    body: "Pay contractors, with withholding tax. Off until you switch it on.",
  },
  {
    href: "/app/settings/expenses",
    title: "Expense claims",
    body: "Switch claims on, and set the amount above which Finance approves too.",
  },
  {
    href: "/app/settings/purchases",
    title: "Buying",
    body: "Purchase requests before anything is bought. Off until you switch it on.",
  },
  {
    href: "/app/settings/approvals",
    title: "Approval steps",
    body: "Add one more approval to leave or expense claims. Off until you set it.",
  },
  {
    href: "/app/settings/health-plans",
    title: "Health plans",
    body: "Keep the list of who is on which HMO plan. Off until you switch it on.",
  },
  {
    href: "/app/settings/id-cards",
    title: "ID cards",
    body: "A digital ID card for each person, with a code anyone can scan to check it.",
  },
  {
    href: "/app/settings/rotations",
    title: "Rotation patterns",
    body: "Working and off days in a repeating cycle, such as 5 on, 2 off.",
  },
  {
    href: "/app/settings/probation",
    title: "Probation",
    body: "3 months from the start date, or none, for new employees.",
  },
  {
    href: "/app/settings/leavers",
    title: "Leavers",
    body: "Notice by length of service (preset A) and the notice during probation.",
  },
  {
    href: "/app/settings/overhead",
    title: "Overhead",
    body: "How overhead is shared across sites: approved hours, headcount or revenue.",
  },
];

/** Every Settings card, in the order the page shows them (tests read it). */
export const SETTINGS_SECTIONS: readonly SettingsSection[] = [
  ...SETTINGS_GROUPS.flatMap((g) => g.sections),
  ...SETTINGS_MORE,
];

/**
 * The headings and cards `opens` lets through (the page passes canAccessHref for the viewer and
 * the company's switches), with empty headings dropped.
 *
 * Slice 11.8: in Simple mode (`appMode`, default Full) Overhead is left out of the index: it
 * shares the costs of Costs and Stores, which Simple hides. The other rarely used
 * pages are already closed under "More settings" in both modes. A hidden page still opens by its
 * link for anyone allowed.
 */
export function visibleSettings(
  opens: (href: string) => boolean,
  appMode: AppMode = "full",
  billing = true,
): {
  groups: { title: string; sections: SettingsSection[] }[];
  more: SettingsSection[];
} {
  const shows = (s: SettingsSection) => opens(s.href) && shownIn(appMode, s.href);
  const worded = (s: SettingsSection) => (billing ? s : { ...s, ...WITHOUT_BILLING[s.href] });
  return {
    groups: SETTINGS_GROUPS.map((g) => ({
      title: !billing && g.title === "Money and billing" ? "Money" : g.title,
      sections: g.sections.filter(shows).map(worded),
    })).filter((g) => g.sections.length > 0),
    more: SETTINGS_MORE.filter(shows),
  };
}

/** The cards' sentences that follow the company's own words (slice 12.5). */
const TEMPLATES: ReadonlyMap<string, string> = new Map(
  [
    "3 months from the start date, or none, for new {employees}.",
    "Clocking in on or off for a department, {staff|adj} category or {office}, from a date.",
    "How overhead is shared across {sites}: approved hours, headcount or revenue.",
  ].map((template) => [plainSay(template), template]),
);

/** A card in the company's words; what the plan charges for ("active workers") stays. */
export function sectionInWords(section: SettingsSection, say: Say): SettingsSection {
  const template = TEMPLATES.get(section.body);
  return template === undefined ? section : { ...section, body: say(template) };
}
