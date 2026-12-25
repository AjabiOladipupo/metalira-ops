import { isWithin } from "@/lib/dates";
import type { Kobo } from "@/lib/money";
import type { Say } from "@/lib/words";
import type { Database } from "@/types/db";

/**
 * Pure, browser-safe rules for the People screens (slice 1.5): labels, the mapping status, the
 * line-manager choice, and how a pay version reads. No I/O.
 */

export type EmploymentType = Database["public"]["Enums"]["employment_type"];
export type PayType = Database["public"]["Enums"]["pay_type"];

export const EMPLOYMENT_TYPE_LABELS: Record<EmploymentType, string> = {
  permanent: "Permanent",
  contract: "Contract",
  casual: "Casual",
  daily: "Daily",
};

/**
 * Slice 12.3: the optional staff category. A label only: no pay, tax, pension, leave or
 * probation rule reads it (the employment type drives those). Never branch on it for money.
 */
export type WorkerCategory = Database["public"]["Enums"]["worker_category"];

export const WORKER_CATEGORY_LABELS: Record<WorkerCategory, string> = {
  full_time: "Full time",
  part_time: "Part time",
  intern: "Intern",
  corps_member: "Corps member",
  volunteer: "Volunteer",
  consultant: "Consultant",
  board: "Board member",
};

export const WORKER_CATEGORIES = Object.keys(WORKER_CATEGORY_LABELS) as readonly WorkerCategory[];

export const WORKER_CATEGORY_OPTIONS = WORKER_CATEGORIES.map((value) => ({
  value,
  label: WORKER_CATEGORY_LABELS[value],
}));

/** Shown wherever a category is chosen. */
export const WORKER_CATEGORY_NOTE =
  "This label doesn't change pay, tax, pension, leave or probation.";

export const PAY_TYPE_LABELS: Record<PayType, string> = {
  monthly: "Monthly",
  daily: "Daily",
  hourly: "Hourly",
};

export function fullName(person: { firstName: string; lastName: string }): string {
  return `${person.firstName} ${person.lastName}`;
}

/** Two initials for an avatar: "Musa Ibrahim" gives "MI". */
export function initials(person: { firstName: string; lastName: string }): string {
  return `${person.firstName.charAt(0)}${person.lastName.charAt(0)}`.toUpperCase();
}

/** The two letters a login shows with no picture: from its name, else its email address. */
export function accountInitials(source: string): string {
  const parts = source.split(/[\s@._-]+/).filter(Boolean);
  const letters =
    parts.length > 1 ? `${parts[0]?.[0]}${parts[1]?.[0]}` : (parts[0] ?? "").slice(0, 2);
  return letters.toUpperCase();
}

/**
 * Mapped means the worker has a department, a line manager and a site (docs/PHASE_1.md 1.6).
 * Projects are optional: not every worker's hours count toward a client project.
 */
export function isMapped(worker: {
  departmentId: string | null;
  hasLineManager: boolean;
  siteIds: readonly string[];
}): boolean {
  return missingPlaces(worker).length === 0;
}

/** What a person still needs before they are mapped, and the mapping panel's own boxes (13.5). */
export type MissingPlace = "department" | "site" | "manager";

export function missingPlaces(worker: {
  departmentId: string | null;
  hasLineManager: boolean;
  siteIds: readonly string[];
}): MissingPlace[] {
  return [
    ...(worker.departmentId === null ? (["department"] as const) : []),
    ...(worker.siteIds.length === 0 ? (["site"] as const) : []),
    ...(worker.hasLineManager ? [] : (["manager"] as const)),
  ];
}

export function parseMissingPlace(value: string): MissingPlace | null {
  return value === "department" || value === "site" || value === "manager" ? value : null;
}

/** "Not set: branch, line manager", in the company's words. */
export function notSetText(missing: readonly MissingPlace[], say: Say): string {
  const names: Record<MissingPlace, string> = {
    department: "department",
    site: say("{site}"),
    manager: "line manager",
  };
  return `Not set: ${missing.map((m) => names[m]).join(", ")}`;
}

/** The mapping panel on People with this person picked, at the first box still empty. */
export function mappingHref(workerId: string, missing: readonly MissingPlace[] = []): string {
  return `/app/people?map=${workerId}${missing[0] ? `&set=${missing[0]}` : ""}`;
}

// ---------------------------------------------------------------------------
// Line manager choice
// ---------------------------------------------------------------------------

/**
 * A line manager is a worker or a manager-app user who is not a worker (owner decision 3). One
 * select holds both, so each option's value carries its kind: `w:<worker id>` or
 * `m:<membership id>`. An empty value means no line manager.
 */
export type LineManagerRef =
  { kind: "worker"; id: string } | { kind: "membership"; id: string } | null;

export function encodeLineManager(ref: LineManagerRef): string {
  if (!ref) return "";
  return `${ref.kind === "worker" ? "w" : "m"}:${ref.id}`;
}

/** The two columns a line-manager choice writes; anything unrecognised clears both. */
export function decodeLineManager(value: string | null | undefined): {
  lineManagerWorkerId: string | null;
  lineManagerMembershipId: string | null;
} {
  const trimmed = (value ?? "").trim();
  if (trimmed.startsWith("w:") && trimmed.length > 2) {
    return { lineManagerWorkerId: trimmed.slice(2), lineManagerMembershipId: null };
  }
  if (trimmed.startsWith("m:") && trimmed.length > 2) {
    return { lineManagerWorkerId: null, lineManagerMembershipId: trimmed.slice(2) };
  }
  return { lineManagerWorkerId: null, lineManagerMembershipId: null };
}

// ---------------------------------------------------------------------------
// Pay versions
// ---------------------------------------------------------------------------

export interface PayAmounts {
  payType: PayType;
  basic: Kobo | null;
  housing: Kobo | null;
  transport: Kobo | null;
  otherAllowances: Kobo | null;
  /** Slice 3.6: named allowances on a monthly version; absent when there are none. */
  items?: readonly { id: string; name: string; amount: Kobo; pensionable: boolean }[];
  dailyRate: Kobo | null;
  hourlyRate: Kobo | null;
}

/**
 * The headline amount of a pay version: monthly gross (basic plus allowances), the daily rate
 * or the hourly rate. Exact bigint kobo.
 */
export function payHeadline(rate: PayAmounts): Kobo {
  switch (rate.payType) {
    case "monthly":
      return (
        (rate.basic ?? 0n) +
        (rate.housing ?? 0n) +
        (rate.transport ?? 0n) +
        (rate.otherAllowances ?? 0n) +
        (rate.items ?? []).reduce((sum, i) => sum + i.amount, 0n)
      );
    case "daily":
      return rate.dailyRate ?? 0n;
    case "hourly":
      return rate.hourlyRate ?? 0n;
  }
}

/** What the headline amount is per: "a month", "a day", "an hour". */
export const PAY_PERIOD: Record<PayType, string> = {
  monthly: "a month",
  daily: "a day",
  hourly: "an hour",
};

export type PayVersionState = "current" | "scheduled" | "ended";

/** Whether a version is in force today, starts later, or has ended. */
export function payVersionState(
  version: { effectiveFrom: string; effectiveTo: string | null },
  today: string,
): PayVersionState {
  if (version.effectiveFrom > today) return "scheduled";
  return isWithin(today, version.effectiveFrom, version.effectiveTo) ? "current" : "ended";
}

/** The version in force on `today`, if any. */
export function currentPayVersion<T extends { effectiveFrom: string; effectiveTo: string | null }>(
  versions: readonly T[],
  today: string,
): T | null {
  return versions.find((v) => payVersionState(v, today) === "current") ?? null;
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

/** Case-insensitive match on full name or staff ID. A blank query matches everyone. */
export function matchesPeopleSearch(
  person: { firstName: string; lastName: string; staffId: string },
  query: string,
): boolean {
  const q = query.trim().toLowerCase().replace(/\s+/g, " ");
  if (!q) return true;
  return (
    fullName(person).toLowerCase().includes(q) ||
    `${person.lastName} ${person.firstName}`.toLowerCase().includes(q) ||
    person.staffId.toLowerCase().includes(q)
  );
}

// ---------------------------------------------------------------------------
// Change requests from the worker app (slice 1.10)
// ---------------------------------------------------------------------------

export type WorkerChangeTopic = Database["public"]["Enums"]["worker_change_topic"];

/** What a worker asked to change, as the manager app names it. */
export const CHANGE_TOPIC_LABELS: Record<WorkerChangeTopic, string> = {
  name: "Name",
  phone: "Phone number",
  email: "Email address",
  next_of_kin: "Next of kin",
  nin: "NIN",
  tax_pension: "Tax or pension",
  work: "Work details",
  other: "Something else",
};
