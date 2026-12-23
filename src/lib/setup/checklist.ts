import type { Modules, Sections } from "@/lib/modules";
import { NO_FIXED_SITE_NAME } from "@/lib/no-fixed-site";
import { HEAD_OFFICE_NAME } from "@/lib/office-sites";
import { plainSay, type Say } from "@/lib/words";

import { invoicesFromMetalira, sectionsWayBack, type SetupAnswers } from "./answers";
import { starterGuideFor, type StarterGuide } from "./starter-kits";

/**
 * Home's setup checklist (slice 11.5, docs/PHASE_11.md "11.5"): pure assembly, no I/O. The items
 * depend on the first-day answers and the company's modules; every tick comes from a count of real
 * rows read under the person's own RLS (src/server/setup/checklist.ts), never from a click. The
 * card hides itself once every item is done, and a person may hide it for good.
 */

export type ChecklistKey =
  | "company"
  | "site"
  | "people"
  | "needs"
  | "roster"
  | "app"
  | "clock_in"
  | "client"
  | "contract"
  | "invoice";

/**
 * What is left before a roster has shifts to fill (slice 13.1): a contract taken live with its
 * headcount and rates, or a post at the company's own office, which needs no contract.
 */
export interface NeedsStep {
  kind: "contract" | "office";
  detail: string;
  /** The exact unfinished part. */
  href: string;
}

/** What the company has so far (a number above 0 means it has one or more; Home reads one row, never a full count). A site is a real one (never a placeholder). */
export interface ChecklistFacts {
  sites: number;
  people: number;
  /** Published roster weeks. */
  rosters: number;
  punches: number;
  /** An open post, at a client's site or an office: a roster has something to fill. */
  posts: number;
  /** What to do next while there is no open post; null when it wasn't read. */
  needs: NeedsStep | null;
  /** Active workers with no PIN and no invite they can still use; null when it wasn't read. */
  notInvited: number | null;
  clients: number;
  contracts: number;
  invoices: number;
  /** The company's first client, so the next form can open for it; null when there is none. */
  firstClientId: string | null;
}

/** True for a site that counts as the company's own work: not the hidden "No fixed site" and not a Head office nobody has filled in. */
export function isRealSite(site: {
  kind: string;
  name: string;
  address: string | null;
  geofence_set_at: string | null;
}): boolean {
  if (site.name === NO_FIXED_SITE_NAME) return false;
  if (site.kind === "office" && site.name === HEAD_OFFICE_NAME) {
    return site.address !== null && site.geofence_set_at !== null;
  }
  return true;
}

export const EMPTY_FACTS: ChecklistFacts = {
  sites: 0,
  people: 0,
  rosters: 0,
  punches: 0,
  posts: 0,
  needs: null,
  notInvited: null,
  clients: 0,
  contracts: 0,
  invoices: 0,
  firstClientId: null,
};

export interface ChecklistItem {
  key: ChecklistKey;
  title: string;
  /** One plain sentence under the title. */
  detail: string;
  /** The real form or screen the item opens. */
  href: string;
  done: boolean;
  /** A second way in, shown as a small link ("Add one person"). */
  alt?: { label: string; href: string };
}

export interface Checklist {
  items: ChecklistItem[];
  done: number;
  total: number;
  /** The first item not done yet. */
  next: ChecklistItem;
  /**
   * The example setup for its kind of organisation (slices 11.6 and 12.8): a link to its one-page
   * guide in Help, for a company with People on and a kind that has one, whose role can open Help. It is not a step,
   * so it is never counted or ticked, and it goes with the card.
   */
  guide: StarterGuide | null;
  /**
   * Slice 12.1 (review L3): for a company that said it works for no other organisation, what is off
   * and where its switch is, for a person who can open it. Never a step.
   */
  wayBack: { text: string; label: string; href: string } | null;
  /**
   * Slice 12.5: for a company with Clients and billing off that uses the app's words, where to
   * choose its own. Never a step.
   */
  words: { href: string } | null;
}

/** Where Clients and billing, and Projects, are switched (Settings > App and features > Modules). */
const MODULES_HREF = "/app/settings/app";

export interface ChecklistInput {
  answers: SetupAnswers;
  modules: Modules;
  facts: ChecklistFacts;
  /** Slice 12.0: false when the company has Clients and billing off. Left out, it is on. */
  billing?: boolean;
  /** Slice 12.1: which parts the company's own switch has off (never one Metalira support locked). */
  offByCompany?: Sections;
  /** Slice 12.5: the company's own words; left out, the app's. */
  say?: Say;
  /** Slice 12.5: whether the company chose a word; left out, nothing is offered. */
  ownWords?: boolean;
  /** Whether this person may open a screen (the pages' own check, `canAccessHref`). */
  canOpen: (href: string) => boolean;
}

/** Which items a company gets, in order, from its modules and answers. */
export function checklistKeys(
  modules: Modules,
  answers: Pick<SetupAnswers, "sendsInvoices" | "hasClients">,
  /** Slice 12.0: false when the company has Clients and billing off. */
  billing = true,
): ChecklistKey[] {
  const invoices = invoicesFromMetalira(answers, billing);
  if (modules.people) {
    return [
      "company",
      "site",
      "people",
      ...(modules.shifts
        ? (["needs", "roster", "app", "clock_in"] as const)
        : invoices
          ? (["client"] as const)
          : []),
    ];
  }
  // No staff and nobody to invoice: the first branch is still a real first step (12.1 review L2).
  if (!billing) return ["company", "site"];
  // No staff to manage: a services company starts from its clients.
  return ["company", "client", ...(invoices ? (["contract", "invoice"] as const) : [])];
}

function describeItem(
  key: ChecklistKey,
  facts: ChecklistFacts,
  billing: boolean,
  people: boolean,
  say: Say,
): Omit<ChecklistItem, "done"> {
  switch (key) {
    case "company":
      return {
        key,
        title: "Company details",
        detail: "Your name and head office state, done at sign-up.",
        href: "/app/settings/company",
      };
    case "site":
      if (!billing) {
        return {
          key,
          title: say("Add your first {branch}"),
          detail: people
            ? say("Where your {staff} work and clock in: its name, address and a pin on the map.")
            : "Where you work from: its name, address and a pin on the map.",
          href: "/app/settings/offices/new",
        };
      }
      return {
        key,
        title: say("Add your first {site}"),
        detail: facts.firstClientId
          ? say("A {site} for your client, where {workers} clock in.")
          : say("Add the client first, then its {site}. Your own {office} works too."),
        href: facts.firstClientId
          ? `/app/clients/${facts.firstClientId}/sites/new`
          : "/app/clients/new",
        alt: { label: say("Add {an office} instead"), href: "/app/settings/offices/new" },
      };
    case "people":
      return {
        key,
        title: "Add your people",
        detail: "Import a file first, or add them one by one.",
        href: "/app/people/import",
        alt: { label: "Add one person", href: "/app/people/new" },
      };
    case "needs": {
      const office = facts.needs ? facts.needs.kind === "office" : !billing;
      return {
        key,
        title: office ? "Say who you need" : "Say who you need and what you charge",
        detail: facts.needs?.detail ?? "How many people, on which days and hours.",
        href: facts.needs?.href ?? (office ? "/app/settings/offices" : "/app/clients"),
      };
    }
    case "app": {
      const left = facts.notInvited ?? 0;
      return {
        key,
        title: say("Get {workers} onto the app"),
        detail:
          left > 0
            ? `${left.toLocaleString("en-NG")} ${left === 1 ? "person hasn't" : "people haven't"} been invited to the worker app, or their invite has run out.`
            : "Invite your people so they can clock in on their phones.",
        href: "/app/people/invites",
      };
    }
    case "roster":
      return {
        key,
        title: "Publish a rota",
        detail: say("Give each {worker} a shift, then publish the week."),
        href: "/app/roster",
      };
    case "clock_in":
      return {
        key,
        title: "See your first clock-in",
        detail: say("{A worker} clocks in on the worker app. It shows on Live attendance."),
        href: "/app/attendance",
      };
    case "client":
      return {
        key,
        title: "Add your first client",
        detail: say("The company you send {staff} to or invoice."),
        href: "/app/clients/new",
      };
    case "contract":
      return {
        key,
        title: "Add a contract",
        detail: "Rates and dates, so the work can be billed.",
        href: facts.firstClientId
          ? `/app/clients/${facts.firstClientId}/contracts/new`
          : "/app/clients/new",
      };
    case "invoice":
      return {
        key,
        title: "Create your first invoice",
        detail: "Draft one from work ready to bill, check it, then post it.",
        href: "/app/invoices",
      };
  }
}

function isDone(key: ChecklistKey, facts: ChecklistFacts): boolean {
  switch (key) {
    case "company":
      return true;
    case "site":
      return facts.sites > 0;
    case "people":
      return facts.people > 0;
    case "roster":
      return facts.rosters > 0;
    case "needs":
      // A published roster had posts to fill, even when they have closed since.
      return facts.posts > 0 || facts.rosters > 0;
    case "app":
      // Everyone is invited, or clock-ins already arrive (a supervisor may clock a crew in).
      return facts.punches > 0 || (facts.people > 0 && facts.notInvited === 0);
    case "clock_in":
      return facts.punches > 0;
    case "client":
      return facts.clients > 0;
    case "contract":
      return facts.contracts > 0;
    case "invoice":
      return facts.invoices > 0;
  }
}

/**
 * The items a person sees, in order, with their ticks: the company's items from its answers and
 * modules, those the person's role can't open left out (so an item nobody they know of could tick
 * never holds the card open). Shared by the Home card and Lira's `setup.progress` (slice 11.9).
 */
export function checklistItems(input: ChecklistInput): ChecklistItem[] {
  const items: ChecklistItem[] = [];
  const billing = input.billing ?? true;
  // A step may open one tab or section of a screen; the role check is on the screen.
  const canOpen = (href: string) => input.canOpen(href.split(/[?#]/)[0]!);
  for (const key of checklistKeys(input.modules, input.answers, billing)) {
    const item = describeItem(
      key,
      input.facts,
      billing,
      input.modules.people,
      input.say ?? plainSay,
    );
    if (key !== "company" && !canOpen(item.href)) continue;
    const { alt, ...rest } = item;
    items.push({
      ...rest,
      ...(alt && canOpen(alt.href) ? { alt } : {}),
      done: isDone(key, input.facts),
    });
  }
  return items;
}

/**
 * The checklist for a person, or null when there is nothing to show: every item is done, or the
 * person can open none of the steps after the first.
 */
export function buildChecklist(input: ChecklistInput): Checklist | null {
  const items = checklistItems(input);
  const next = items.find((i) => !i.done);
  if (!next) return null;
  // Every example puts people on posts, so it is of no use while People is off (12.8).
  const guide = input.modules.people ? starterGuideFor(input.answers.industry) : null;
  const words =
    input.billing === false && input.ownWords === false && input.canOpen(MODULES_HREF)
      ? { href: `${MODULES_HREF}#words` }
      : null;
  const wayBack =
    input.answers.hasClients === false && input.offByCompany && input.canOpen(MODULES_HREF)
      ? sectionsWayBack(input.offByCompany)
      : null;
  return {
    items,
    done: items.filter((i) => i.done).length,
    total: items.length,
    next,
    guide: guide && input.canOpen(guide.href) ? guide : null,
    wayBack: wayBack
      ? { text: wayBack, label: "Open Modules", href: `${MODULES_HREF}#modules` }
      : null,
    words,
  };
}
