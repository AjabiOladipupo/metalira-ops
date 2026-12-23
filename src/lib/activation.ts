/**
 * Contract activation (slice 2.7), pure and isomorphic: the checklist and preview the contract
 * page shows before "Activate contract", the plain-English list of a database refusal, and the
 * expansion of roster requirements into required shifts (the same rules as
 * `private.required_shifts`, for tests and screens).
 *
 * The database is the authority: `activate_contract` runs the same checks inside its
 * transaction and refuses with MLCT codes. This preview only says what will happen.
 */

import { addDays, formatDate, isWithin } from "./dates";
import {
  crossesMidnight,
  durationMinutes,
  formatDays,
  formatHours,
  headcountIsPriced,
  headcountRateKey,
  headcountRequired,
  isoWeekday,
  postLabel,
  type HeadcountLine,
} from "./headcount";
import {
  formatRateKey,
  missingRateKeys,
  normaliseKeyPart,
  rateCardInForce,
  type RateCardVersion,
} from "./rate-cards";

export type ActivationCode =
  "MLCT1" | "MLCT2" | "MLCT3" | "MLCT4" | "MLCT5" | "MLCT6" | "MLCT7" | "MLCT8" | "MLCT9";

export const ACTIVATION_CODES: readonly ActivationCode[] = [
  "MLCT1",
  "MLCT2",
  "MLCT3",
  "MLCT4",
  "MLCT5",
  "MLCT6",
  "MLCT7",
  "MLCT8",
  "MLCT9",
];

/** What each checklist line is about, in the order the dialog shows them. */
export const CHECK_LABELS: Record<ActivationCode, string> = {
  MLCT1: "Contract is a draft",
  MLCT2: "Billing contact",
  MLCT3: "Sites with a geofence",
  MLCT8: "Client and sites in use",
  MLCT4: "Rate card on the go-live date",
  MLCT5: "A rate for every headcount row",
  MLCT9: "Service type and WHT on every rate line",
  MLCT6: "Headcount",
  MLCT7: "Go-live date",
};

/** Where each checklist item is put right: the activate page and Home's setup checklist use it. */
export function activationFixLink(
  code: ActivationCode,
  clientId: string,
  contractId: string,
): { href: string; label: string } | null {
  const base = `/app/clients/${clientId}/contracts/${contractId}`;
  switch (code) {
    case "MLCT2":
      return { href: `/app/clients/${clientId}?tab=contacts`, label: "Add a billing contact" };
    case "MLCT3":
    case "MLCT8":
      return { href: `/app/clients/${clientId}?tab=sites`, label: "Open the sites" };
    case "MLCT4":
    case "MLCT5":
    case "MLCT9":
      return { href: `${base}?tab=rates`, label: "Open the rate card" };
    case "MLCT6":
      return { href: `${base}?tab=headcount`, label: "Open the headcount" };
    case "MLCT7":
      return { href: `${base}/edit`, label: "Change the dates" };
    default:
      return null;
  }
}

export interface ActivationIssue {
  code: ActivationCode;
  message: string;
}

export interface ActivationCheck {
  code: ActivationCode;
  label: string;
  ok: boolean;
  /** Why it fails, in plain English; empty when ok. */
  messages: string[];
}

export interface ActivationSite {
  id: string;
  name: string;
  archived: boolean;
  hasGeofence: boolean;
}

export interface ActivationInput {
  contract: {
    status: "draft" | "active" | "ended";
    type: string;
    startDate: string;
    endDate: string | null;
  };
  /** The company's today (`private.org_today`). */
  today: string;
  /** Null: the later of the start date and today, as the database chooses. */
  goLiveDate?: string | null;
  clientArchived: boolean;
  hasBillingContact: boolean;
  /** The contract's visible sites (the hidden "No fixed site" is never among them). */
  sites: readonly ActivationSite[];
  /**
   * Freelancer pack FP.2: a services company's contract carries its client's hidden "No fixed
   * site", which needs no geofence, so it may go live with no visible site at all.
   */
  noFixedSite?: boolean;
  /** Oldest first. */
  versions: readonly RateCardVersion[];
  headcount: readonly HeadcountLine[];
}

export interface PlannedPost {
  headcountId: string;
  siteId: string;
  siteName: string;
  name: string;
  days: string;
  hours: string;
  requiredCount: number;
}

export interface ActivationPlan {
  goLiveDate: string;
  ready: boolean;
  checks: ActivationCheck[];
  issues: ActivationIssue[];
  posts: PlannedPost[];
  /** "Creates 4 posts and 4 roster requirements from 1 Dec 2026." */
  summary: string;
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

function list(names: readonly string[]): string {
  return [...names].sort((a, b) => a.localeCompare(b)).join(", ");
}

/** The default go-live date: the later of the contract's start and the company's today. */
export function defaultGoLiveDate(startDate: string, today: string): string {
  return startDate > today ? startDate : today;
}

/**
 * The checklist and preview for "Activate contract", with the same checks and messages as
 * `activate_contract` (migration 20261119150000).
 */
export function planActivation(input: ActivationInput): ActivationPlan {
  const { contract, today } = input;
  const goLive = input.goLiveDate ?? defaultGoLiveDate(contract.startDate, today);
  const issues: ActivationIssue[] = [];
  const add = (code: ActivationCode, message: string) => issues.push({ code, message });

  if (contract.status === "ended") add("MLCT1", "This contract has ended and can't be activated.");

  if (goLive < contract.startDate) add("MLCT7", "The go-live date is before the contract starts.");
  if (goLive < today) add("MLCT7", "The go-live date is in the past.");
  if (contract.endDate !== null && contract.endDate < goLive) {
    add("MLCT7", "The contract ends before the go-live date.");
  }

  if (!input.hasBillingContact) {
    add("MLCT2", "The client has no billing contact. Add one with an email address.");
  }

  if (input.clientArchived) add("MLCT8", "The client is archived. Restore it first.");
  const archived = input.sites.filter((s) => s.archived).map((s) => s.name);
  if (archived.length > 0) {
    add("MLCT8", `Archived sites: ${list(archived)}. Restore them or take them off the contract.`);
  }

  if (input.sites.length === 0 && !input.noFixedSite)
    add("MLCT3", "The contract has no sites. Add at least one.");
  const noFence = input.sites.filter((s) => !s.hasGeofence).map((s) => s.name);
  if (noFence.length > 0) {
    add("MLCT3", `No geofence at ${list(noFence)}. Set one on each site.`);
  }

  const version = rateCardInForce(input.versions, goLive);
  if (!version) {
    add("MLCT4", `No rate card is in force on ${formatDate(goLive)}.`);
  } else if (headcountIsPriced(contract.type)) {
    // Every version from the go-live date to the end, so a change scheduled while the contract
    // was a draft can't leave a post unpriced later.
    const keys = input.headcount.map(headcountRateKey);
    const versions = [...input.versions]
      .filter(
        (v) =>
          (v.effectiveTo === null || v.effectiveTo >= goLive) &&
          (contract.endDate === null || v.effectiveFrom <= contract.endDate),
      )
      .sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? -1 : 1));
    for (const v of versions) {
      const on = v.effectiveFrom > goLive ? v.effectiveFrom : goLive;
      const missing = missingRateKeys(keys, v);
      if (missing.length > 0) {
        const from = on === goLive ? "" : ` from ${formatDate(on)}`;
        add(
          "MLCT5",
          `No rate for ${missing.map(formatRateKey).join(", ")}${from}. Add it to the rate card.`,
        );
      }
    }
  }

  // Two rows at one site that would open posts of the same name (as the database compares them).
  const siteNames = new Map(input.sites.map((s) => [s.id, s.name]));
  const byName = new Map<string, { site: string; names: string[] }>();
  for (const line of input.headcount) {
    const name = postLabel(line);
    const key = `${line.siteId}|${normaliseKeyPart(name)}`;
    const entry = byName.get(key) ?? { site: siteNames.get(line.siteId) ?? "a site", names: [] };
    entry.names.push(name);
    byName.set(key, entry);
  }
  const clashes = [...byName.values()]
    .filter((e) => e.names.length > 1)
    .map((e) => `${e.site}: ${[...e.names].sort()[0]}`)
    .sort();
  if (clashes.length > 0) {
    add(
      "MLCT6",
      `Two headcount rows would open posts with the same name (${clashes.join(", ")}). Rename one.`,
    );
  }

  if (headcountRequired(contract.type) && input.headcount.length === 0) {
    add("MLCT6", "A manned-post contract needs headcount. Add the posts first.");
  }

  const order = Object.keys(CHECK_LABELS) as ActivationCode[];
  const checks: ActivationCheck[] = order
    .filter((code) => code !== "MLCT1" || contract.status === "ended")
    .map((code) => {
      const messages = issues.filter((i) => i.code === code).map((i) => i.message);
      return { code, label: CHECK_LABELS[code], ok: messages.length === 0, messages };
    });

  const siteName = new Map(input.sites.map((s) => [s.id, s.name]));
  const posts: PlannedPost[] = input.headcount.map((line) => ({
    headcountId: line.id,
    siteId: line.siteId,
    siteName: siteName.get(line.siteId) ?? "a site",
    name: postLabel(line),
    days: formatDays(line.daysOfWeek),
    hours: formatHours(line),
    requiredCount: line.requiredCount,
  }));

  const ready = issues.length === 0 && contract.status === "draft";
  const summary =
    contract.status === "active"
      ? "This contract is live."
      : `Creates ${plural(posts.length, "post", "posts")} and ${plural(
          posts.length,
          "rota requirement",
          "rota requirements",
        )} from ${formatDate(goLive)}.`;
  return { goLiveDate: goLive, ready, checks, issues, posts, summary };
}

/**
 * The activation checks in the order a new company meets them: who it needs, what it charges, then
 * the rest (slice 13.1). MLCT1 (the contract has ended) has nothing to put right.
 */
const NEXT_ORDER: readonly ActivationCode[] = [
  "MLCT6",
  "MLCT4",
  "MLCT5",
  "MLCT9",
  "MLCT3",
  "MLCT8",
  "MLCT2",
  "MLCT7",
];

/** The first unfinished part of a draft contract, or null when nothing is left. */
export function nextActivationCheck(plan: Pick<ActivationPlan, "checks">): ActivationCheck | null {
  for (const code of NEXT_ORDER) {
    const check = plan.checks.find((c) => c.code === code && !c.ok);
    if (check) return check;
  }
  return null;
}

/** What the contract page leads with while the contract is a draft (slice 13.6). */
export interface DraftNextPart {
  /** What is left, in the activate page's own words. */
  text: string;
  button: { label: string; href: string };
  /** Tabs with something of their own left to do: each has its own button, so this stays off them. */
  unfinishedTabs: readonly ("rates" | "headcount")[];
  done: number;
  total: number;
}

/**
 * A draft contract's next unfinished part and the one button that opens the very form for it, from
 * the activate page's own checks; once nothing is left, activating it. It only points: activation
 * checks everything again.
 */
export function draftNextPart(input: {
  plan: Pick<ActivationPlan, "checks" | "ready">;
  clientId: string;
  contractId: string;
  /** Rate card versions and headcount rows the contract has. */
  versions: number;
  headcount: number;
  /** The contract's own sites, and whether the client has any to choose from. */
  sites: readonly ActivationSite[];
  clientHasSites: boolean;
}): DraftNextPart {
  const { plan, clientId, contractId } = input;
  const client = `/app/clients/${clientId}`;
  const base = `${client}/contracts/${contractId}`;
  const left = (codes: readonly ActivationCode[]) =>
    plan.checks.some((c) => !c.ok && codes.includes(c.code));
  const shared = {
    done: plan.checks.filter((c) => c.ok).length,
    total: plan.checks.length,
    unfinishedTabs: [
      ...(left(["MLCT4", "MLCT5", "MLCT9"]) ? (["rates"] as const) : []),
      ...(left(["MLCT6"]) ? (["headcount"] as const) : []),
    ],
  };
  const check = nextActivationCheck(plan);
  const activate = { label: "Activate contract", href: `${base}/activate` };
  if (!check) {
    return {
      text: "Everything is ready. Activating it makes its posts and the shifts to fill.",
      button: activate,
      ...shared,
    };
  }
  const to = (label: string, href: string): DraftNextPart => ({
    text: check.messages[0] ?? check.label,
    button: { label, href },
    ...shared,
  });
  switch (check.code) {
    case "MLCT4":
    case "MLCT5":
    case "MLCT9":
      if (input.versions === 0) return to("Add rate card", `${base}/rates`);
      if (input.versions === 1) return to("Edit rate card", `${base}/rates`);
      break;
    case "MLCT6":
      if (input.headcount === 0) return to("Add headcount", `${base}/headcount/new`);
      break;
    case "MLCT3": {
      if (input.sites.length === 0) {
        return input.clientHasSites
          ? to("Choose the sites", `${base}/edit`)
          : to("Add a site", `${client}/sites/new`);
      }
      const site = input.sites.find((s) => !s.hasGeofence);
      if (site) return to(`Open ${site.name}`, `${client}/sites/${site.id}`);
      break;
    }
    default:
      break;
  }
  const fix = activationFixLink(check.code, clientId, contractId);
  return fix ? to(fix.label, fix.href) : to(activate.label, activate.href);
}

function isActivationCode(value: unknown): value is ActivationCode {
  return typeof value === "string" && (ACTIVATION_CODES as readonly string[]).includes(value);
}

/**
 * The items of an `activate_contract` refusal: its DETAIL is a JSON list of `{code, message}`.
 * Falls back to the one message when the detail is missing or odd.
 */
export function activationIssuesFromDb(error: {
  code: string;
  message: string;
  details?: string | null;
}): ActivationIssue[] {
  try {
    const parsed: unknown = JSON.parse(error.details ?? "");
    if (Array.isArray(parsed)) {
      const items = parsed.flatMap((item: unknown) => {
        if (typeof item !== "object" || item === null) return [];
        const { code, message } = item as { code?: unknown; message?: unknown };
        return isActivationCode(code) && typeof message === "string" ? [{ code, message }] : [];
      });
      if (items.length > 0) return items;
    }
  } catch {
    // Not JSON: use the message.
  }
  return isActivationCode(error.code) ? [{ code: error.code, message: error.message }] : [];
}

// ---------------------------------------------------------------------------
// Required shifts (mirrors private.required_shifts)
// ---------------------------------------------------------------------------

export interface RosterPost {
  id: string;
  name: string;
  openedOn: string;
  /** The last day staffed, or null while open. */
  closedOn: string | null;
}

export interface RosterRequirement {
  id: string;
  postId: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  daysOfWeek: readonly number[];
  /** "18:00" or "18:00:00". */
  startTime: string;
  endTime: string;
  requiredCount: number;
}

export interface RequiredShift {
  requirementId: string;
  postId: string;
  postName: string;
  /** The day the shift starts (a night shift belongs to it). */
  date: string;
  /** Wall-clock start, `YYYY-MM-DDTHH:MM`, in the company's time zone. */
  startsAt: string;
  /** Wall-clock end; the next day when the shift crosses midnight. */
  endsAt: string;
  requiredCount: number;
}

/** The days from `from` to `to` inclusive. */
export function datesBetween(from: string, to: string): string[] {
  const days: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) days.push(d);
  return days;
}

export const MAX_SHIFT_RANGE_DAYS = 62;

/**
 * One shift per post and date from `from` to `to` (62 days at most): the requirement in force
 * that day, when the weekday is one of its days and the post is open that day, and the contract
 * is live on it (`contract.goLiveDate` to `contract.endDate`).
 */
export function expandRequiredShifts(args: {
  posts: readonly RosterPost[];
  requirements: readonly RosterRequirement[];
  from: string;
  to: string;
  contract?: { goLiveDate: string | null; endDate: string | null };
}): RequiredShift[] {
  const { from, to } = args;
  if (to < from) throw new RangeError("The from date is after the to date.");
  const days = datesBetween(from, to);
  if (days.length > MAX_SHIFT_RANGE_DAYS) throw new RangeError("Ask for 62 days or fewer.");
  const posts = new Map(args.posts.map((p) => [p.id, p]));
  const shifts: RequiredShift[] = [];
  for (const date of days) {
    if (args.contract) {
      const { goLiveDate, endDate } = args.contract;
      if (goLiveDate !== null && date < goLiveDate) continue;
      if (endDate !== null && date > endDate) continue;
    }
    const weekday = isoWeekday(date);
    for (const r of args.requirements) {
      const post = posts.get(r.postId);
      if (!post) continue;
      if (!isWithin(date, r.effectiveFrom, r.effectiveTo)) continue;
      if (!isWithin(date, post.openedOn, post.closedOn)) continue;
      if (!r.daysOfWeek.includes(weekday)) continue;
      const start = r.startTime.slice(0, 5);
      const end = r.endTime.slice(0, 5);
      const endDate = crossesMidnight(start, end) ? addDays(date, 1) : date;
      shifts.push({
        requirementId: r.id,
        postId: post.id,
        postName: post.name,
        date,
        startsAt: `${date}T${start}`,
        endsAt: `${endDate}T${end}`,
        requiredCount: r.requiredCount,
      });
    }
  }
  return shifts.sort((a, b) =>
    a.startsAt === b.startsAt
      ? a.postName.localeCompare(b.postName)
      : a.startsAt < b.startsAt
        ? -1
        : 1,
  );
}

/** Person-shifts and hours over a set of required shifts. */
export function summariseRequiredShifts(shifts: readonly RequiredShift[]): {
  shifts: number;
  personShifts: number;
  personMinutes: number;
} {
  let personShifts = 0;
  let personMinutes = 0;
  for (const s of shifts) {
    personShifts += s.requiredCount;
    personMinutes += s.requiredCount * durationMinutes(s.startsAt.slice(11), s.endsAt.slice(11));
  }
  return { shifts: shifts.length, personShifts, personMinutes };
}

// ---------------------------------------------------------------------------
// Ending
// ---------------------------------------------------------------------------

export interface EndPlanInput {
  status: "draft" | "active" | "ended";
  goLiveDate: string | null;
  endDate: string | null;
  endReason: string | null;
  today: string;
  endOn: string;
  openPosts: number;
}

/** What "End contract" will do, or why it can't. */
export function planEndContract(
  input: EndPlanInput,
): { ok: true; summary: string } | { ok: false; reason: string } {
  if (input.status !== "active") return { ok: false, reason: "Only a live contract can be ended." };
  if (input.endReason !== null) {
    return input.endDate === input.endOn
      ? { ok: true, summary: `Already ending on ${formatDate(input.endOn)}. Nothing changes.` }
      : {
          ok: false,
          reason: `This contract is already ending on ${formatDate(input.endDate ?? input.endOn)}.`,
        };
  }
  if (input.endOn < input.today) {
    return { ok: false, reason: "The last day of service can't be in the past." };
  }
  if (input.goLiveDate !== null && input.endOn < input.goLiveDate) {
    return { ok: false, reason: "The last day of service can't be before the go-live date." };
  }
  if (input.endDate !== null && input.endOn > input.endDate) {
    return {
      ok: false,
      reason: `The contract already ends on ${formatDate(input.endDate)}. It can end earlier, not later.`,
    };
  }
  return {
    ok: true,
    summary: `Closes ${plural(input.openPosts, "post", "posts")}, their rota requirements and the rate card on ${formatDate(input.endOn)}. The contract ends after that day.`,
  };
}
