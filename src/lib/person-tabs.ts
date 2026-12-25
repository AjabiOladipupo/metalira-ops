import { canSeeArea, hasAnyPack, hasOnlyPacks, type Access } from "@/lib/access";
import { WORKER_EXPORTERS } from "@/lib/data-export";
import type { ManagerRole } from "@/lib/roles";

/**
 * The tabs of a person's page (slice 13.5): which there are, what sits in each, and who has them.
 * Pure. A tab is offered only when the viewer can see something in it, by the same roles, areas and
 * company switches its sections check themselves; opening a tab gives nobody anything their role
 * hides, because every section still checks for itself.
 *
 * Links from before the tabs (`#bank` in an email, Lira's `#query-draft=…`) still work: the browser
 * keeps the part after `#` to itself, so the page opens the tab that part lives in once loaded
 * (_components/person-panels.tsx). `personHref` writes the tab into the address so it opens at once.
 */
export const PERSON_TABS = ["overview", "pay", "time", "documents", "more"] as const;
export type PersonTab = (typeof PERSON_TABS)[number];

export const PERSON_TAB_LABELS: Record<PersonTab, string> = {
  overview: "Overview",
  pay: "Pay and bank",
  time: "Time and leave",
  documents: "Documents",
  more: "More",
};

/** Every section's id on the page, and the tab it is in. A new section needs a row here. */
export const PERSON_SECTIONS = {
  checklists: "overview",
  "ask-details": "overview",
  "change-requests": "overview",
  job: "overview",
  contact: "overview",
  probation: "overview",
  "own-fields": "overview",
  equipment: "overview",
  "next-of-kin": "overview",
  pay: "pay",
  "paid-here": "pay",
  "cost-split": "pay",
  tax: "pay",
  bank: "pay",
  "tax-pension": "pay",
  attendance: "time",
  "manager-clock-in": "time",
  rotation: "time",
  leave: "time",
  documents: "documents",
  letters: "documents",
  certificates: "documents",
  "id-card": "documents",
  "hr-file": "more",
  "sign-in": "more",
  "data-request": "more",
  history: "more",
  end: "more",
} as const satisfies Record<string, PersonTab>;
export type PersonSection = keyof typeof PERSON_SECTIONS;

function isSection(id: string): id is PersonSection {
  return Object.hasOwn(PERSON_SECTIONS, id);
}

/** The section named after `#` in an address, with Lira's query draft opening the HR file. */
export function sectionFromHash(hash: string): PersonSection | null {
  const id = hash.replace(/^#/, "");
  if (id.startsWith("query-draft=")) return "hr-file";
  return isSection(id) ? id : null;
}

/** A person's page, at a tab or at a section (which opens its tab). */
export function personHref(workerId: string, at?: PersonSection | { tab: PersonTab }): string {
  const page = `/app/people/${workerId}`;
  if (at === undefined) return page;
  const tab = typeof at === "string" ? PERSON_SECTIONS[at] : at.tab;
  return `${page}${tab === "overview" ? "" : `?tab=${tab}`}${typeof at === "string" ? `#${at}` : ""}`;
}

// The same lists as the sections' own (src/server/people, kept off the browser); a unit test compares them.
/** The HR file's readers (docs/PHASE_4.md 4.6). */
const HR_FILE: readonly ManagerRole[] = ["owner", "super_admin", "admin", "hr", "line_manager"];
/** Roles that read who clocks in (12.9), rotations (L2.19) and, with line managers, certificates. */
const ATTENDANCE: readonly ManagerRole[] = ["owner", "super_admin", "admin", "hr", "ops_manager"];
const PEOPLE_EDITORS: readonly ManagerRole[] = ["owner", "super_admin", "admin", "hr"];

export interface PersonTabsFor {
  access: Access;
  /** The company's Shifts switch. */
  shiftsOn: boolean;
  /** The person still works here. */
  active: boolean;
  /** Their leave is readable: the role shows Leave, or they report to the viewer. */
  leaveReadable: boolean;
}

/** The tabs this viewer has on this person's page, in order. Overview is always one. */
export function personTabsFor({
  access,
  shiftsOn,
  active,
  leaveReadable,
}: PersonTabsFor): PersonTab[] {
  const people = canSeeArea(access, "people");
  const hrFile = hasAnyPack(access, HR_FILE);
  const editor = hasAnyPack(access, PEOPLE_EDITORS);
  const shown: Record<PersonTab, boolean> = {
    overview: true,
    // Bank, tax and pension, masked for the roles that can't open them; never for a line manager.
    pay: !hasOnlyPacks(access, ["line_manager"]),
    time:
      (people && ((shiftsOn && hasAnyPack(access, ATTENDANCE)) || editor)) ||
      (hrFile && leaveReadable),
    documents: people && hasAnyPack(access, [...ATTENDANCE, "line_manager"]),
    // The HR file's readers are also the ones who unlock a phone sign-in.
    more: hrFile || (people && hasAnyPack(access, WORKER_EXPORTERS)) || (editor && active),
  };
  return PERSON_TABS.filter((tab) => shown[tab]);
}

/** The tab an address asks for, or Overview when it names none or one this viewer hasn't got. */
export function parsePersonTab(
  value: string | string[] | undefined,
  tabs: readonly PersonTab[],
): PersonTab {
  const asked = Array.isArray(value) ? value[0] : value;
  return tabs.find((tab) => tab === asked) ?? "overview";
}
