import { shownIn, type AppMode } from "@/lib/app-mode";
import type { LiraLink } from "@/lib/lira";
import { MODULES, type Modules } from "@/lib/modules";

import { SETUP_INDUSTRIES, STAFF_BANDS, type SetupAnswers } from "./answers";
import { PAYROLL_NEAR_DAYS } from "./readiness";

/**
 * What Lira's `setup.progress` read tells the model (slice 11.9, docs/PHASE_11.md "11.9"): where
 * the company stands on the checklists Home shows, as plain steps with a done flag and the one
 * screen each opens. Pure: the server loads the facts (src/server/setup/progress.ts, the same
 * loaders as Home's cards, as the signed-in person under their own RLS) and this file only shapes
 * them. Never a pay figure, bank account, RSA PIN, NIN or staff ID: a step carries its title, its
 * sentence, a note the card itself shows (a count, and the first names only where the card shows
 * names) and a link.
 */

export type ProgressChecklist = "setup" | "bill" | "payroll";

export type ProgressStatus =
  /** Steps left to do: `next` is the first. */
  | "in_progress"
  /** Every step the person's role counts is done. */
  | "complete"
  /** Not begun for a stated reason (no client yet, nobody to pay yet). */
  | "not_started"
  /** The facts couldn't be read just now. */
  | "unavailable";

export interface ProgressStep {
  title: string;
  /** One plain sentence; left out once the step is done. */
  detail?: string;
  /** What the card shows under the step (a count, a state, the first names where it shows names). */
  note?: string;
  done: boolean;
  /** Shown and never required (an RSA PIN for everyone). */
  optional?: true;
  /** The screen that does it, when the person's role may open it; absent for "ask an owner". */
  link: LiraLink | null;
  /** A second way in ("Add one person"). */
  another_way?: LiraLink;
}

export interface ProgressSection {
  checklist: ProgressChecklist;
  title: string;
  status: ProgressStatus;
  /** Counting steps done and in all (optional steps are left out of both). */
  done: number;
  total: number;
  /** The first counting step not done. */
  next: ProgressStep | null;
  steps: ProgressStep[];
  /** Why it hasn't started or couldn't be read. */
  note?: string;
}

export interface SetupProgress {
  /** The first-day answers, for the roles that set the company up; null otherwise or none given. */
  company: {
    industry: string;
    staff: string;
    sendsInvoices: boolean;
    runsPayroll: boolean;
    partsOn: string[];
  } | null;
  /** Simple or Full: Simple leaves Money overview and Overhead out of what is offered. */
  mode: AppMode;
  /** The checklists that apply to this person, in order: setup, bill, payroll. */
  checklists: ProgressSection[];
  /** The one step to offer first, or null when nothing is waiting. */
  next: (ProgressStep & { checklist: ProgressChecklist }) | null;
  /** Every checklist that applies is complete. */
  allDone: boolean;
  /** One sentence for when there is nothing to offer. */
  note?: string;
  /** The screens to show as buttons: the next steps' links, in order. */
  links: LiraLink[];
}

export const SECTION_TITLES: Record<ProgressChecklist, string> = {
  setup: "Set up your company",
  bill: "Get ready to bill",
  payroll: "Get ready for payroll",
};

/** What a checklist item looks like to this file: the setup checklist's and the cards' both fit. */
export interface ProgressItem {
  title: string;
  detail: string;
  note?: string;
  /** A line for a step still open (the last safe day for bank details). */
  hint?: string;
  href?: string;
  done: boolean;
  advisory?: boolean;
  alt?: { label: string; href: string };
}

/** The app's own paths only, as the panel draws them (src/server/lira/tools.ts `linksIn`). */
const APP_PATH = /^\/app(\/[a-z0-9-]+)*$/;

/** A link to `href` when it is one of the app's own paths and Simple mode doesn't hide it. */
export function progressLink(
  label: string,
  href: string | undefined,
  mode: AppMode,
): LiraLink | null {
  // The panel draws plain paths: a tab or section of a screen opens the screen.
  const path = href?.split(/[?#]/)[0];
  if (!path || !APP_PATH.test(path) || !shownIn(mode, path)) return null;
  return { href: path, label: label.slice(0, 60) };
}

/** What a step says when its screen is one Simple mode hides, so "next" is never a dead end. */
export const NOTE_HIDDEN_CAN_SWITCH =
  "This step is in a screen your company keeps hidden in Simple mode. Switch to Show everything in Settings > Company to use it.";
export const NOTE_HIDDEN_ASK_OWNER =
  "This step is in a screen your company keeps hidden in Simple mode. Ask an owner.";

function stepOf(item: ProgressItem, mode: AppMode, canSwitchMode: boolean): ProgressStep {
  const alt = item.alt ? progressLink(item.alt.label, item.alt.href, mode) : null;
  const link = progressLink(item.title, item.href, mode);
  // The screen exists and the role may open it, but Simple leaves it out: say so, in plain words.
  const hidden =
    !item.done &&
    !link &&
    item.href !== undefined &&
    APP_PATH.test(item.href) &&
    !shownIn(mode, item.href);
  const note = [
    item.note && item.hint && !item.done && !/[.!?]$/.test(item.note) ? `${item.note}.` : item.note,
    item.done ? undefined : item.hint,
    hidden ? (canSwitchMode ? NOTE_HIDDEN_CAN_SWITCH : NOTE_HIDDEN_ASK_OWNER) : undefined,
  ]
    .filter(Boolean)
    .join(" ");
  return {
    title: item.title,
    ...(item.done ? {} : { detail: item.detail }),
    ...(note ? { note } : {}),
    done: item.done,
    ...(item.advisory ? { optional: true as const } : {}),
    link,
    ...(alt && !item.done ? { another_way: alt } : {}),
  };
}

/** A checklist's section from its items (the person's own, already filtered by role). */
export function sectionFromItems(
  checklist: ProgressChecklist,
  items: readonly ProgressItem[],
  mode: AppMode,
  /** Whether the person may switch the company to Show everything (owner or super admin). */
  canSwitchMode = false,
): ProgressSection {
  const steps = items.map((i) => stepOf(i, mode, canSwitchMode));
  const counted = items
    .map((item, index) => ({ item, step: steps[index]! }))
    .filter((x) => !x.item.advisory);
  const next = counted.find((x) => !x.item.done)?.step ?? null;
  return {
    checklist,
    title: SECTION_TITLES[checklist],
    status: next ? "in_progress" : "complete",
    done: counted.filter((x) => x.item.done).length,
    total: counted.length,
    next,
    steps,
  };
}

/** A section that is not under way, with the reason in one sentence. */
export function idleSection(
  checklist: ProgressChecklist,
  status: Extract<ProgressStatus, "complete" | "not_started" | "unavailable">,
  note: string,
  next: ProgressStep | null = null,
): ProgressSection {
  return {
    checklist,
    title: SECTION_TITLES[checklist],
    status,
    done: 0,
    total: 0,
    next,
    steps: [],
    note,
  };
}

/** The first-day answers as words, for the roles that set the company up. */
export function companyFacts(
  answers: SetupAnswers,
  modules: Modules,
): NonNullable<SetupProgress["company"]> {
  return {
    industry: SETUP_INDUSTRIES.find((i) => i.id === answers.industry)?.label ?? answers.industry,
    staff: STAFF_BANDS.find((b) => b.id === answers.staffBand)?.label ?? answers.staffBand,
    sendsInvoices: answers.sendsInvoices,
    runsPayroll: answers.runsPayroll,
    partsOn: MODULES.filter((m) => modules[m.id]).map((m) => m.name),
  };
}

export const NOTE_NO_CLIENT = "This starts once the company has a client.";
export const NOTE_NO_PEOPLE = "These steps appear once the company has people to pay.";
export const NOTE_NOT_YET = `These steps appear once someone has a pay rate or the pay day is within ${PAYROLL_NEAR_DAYS} days.`;
export const NOTE_UNAVAILABLE = "Couldn't read this checklist just now.";
export const NOTE_NONE =
  "No checklist applies to this role or company right now. Offer to answer how-to questions from the help pages.";
export const NOTE_WAITING =
  "Nothing is waiting for this role yet: each checklist's note says when its steps appear.";
export const NOTE_ALL_DONE =
  "Every checklist that applies is done. Say so, and offer to answer anything else.";

/**
 * Puts the sections together: the one step to offer first (setup, then billing, then payroll),
 * whether everything is done, and the buttons. A section the person's role has no checklist for
 * is simply not in `sections`.
 */
export function assembleProgress(input: {
  company: SetupProgress["company"];
  mode: AppMode;
  sections: readonly ProgressSection[];
}): SetupProgress {
  const { sections } = input;
  const open =
    sections.find((s) => s.status === "in_progress" && s.next) ??
    sections.find((s) => s.status === "not_started" && s.next);
  const next = open?.next ? { ...open.next, checklist: open.checklist } : null;
  const allDone = sections.length > 0 && sections.every((s) => s.status === "complete");

  // The buttons: each section's next step (and its second way in), at most six in all.
  const links: LiraLink[] = [];
  const add = (link: LiraLink | null | undefined) => {
    if (link && !links.some((l) => l.href === link.href)) links.push(link);
  };
  for (const s of sections) {
    if (s.status === "complete") continue;
    add(s.next?.link);
    add(s.next?.another_way);
  }

  return {
    company: input.company,
    mode: input.mode,
    checklists: [...sections],
    next,
    allDone,
    ...(next
      ? {}
      : { note: allDone ? NOTE_ALL_DONE : sections.length > 0 ? NOTE_WAITING : NOTE_NONE }),
    links: links.slice(0, 6),
  };
}
