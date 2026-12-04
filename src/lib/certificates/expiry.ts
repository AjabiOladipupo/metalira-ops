/**
 * Certificates and licences (slice L2.16): expiry maths shared by the screens, the roster, the
 * daily email and Lira. Pure and browser-safe. Dates are ISO calendar days (`2026-12-04`) in the
 * company's time zone, as `private.org_today` gives them.
 *
 * A certificate is:
 * - `no_expiry` when it has no expiry date;
 * - `expired` from the day after its expiry date (a licence that expires on 12 Jan is still valid
 *   on 12 Jan);
 * - `expiring` from `warnDays` before its expiry date up to and including that date;
 * - `valid` otherwise.
 *
 * A required certificate is checked against a shift's date, never today's, so a roster for next
 * month warns about a licence that will have expired by then (docs/LIRA.md L2.16). Warn only: a
 * missing or expired certificate never blocks an assignment (owner answer 11, 3 Dec 2026).
 */

import { addDays, formatDate } from "@/lib/dates";

export type CertificateState = "no_expiry" | "valid" | "expiring" | "expired";

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  const a = Date.UTC(+from.slice(0, 4), +from.slice(5, 7) - 1, +from.slice(8, 10));
  const b = Date.UTC(+to.slice(0, 4), +to.slice(5, 7) - 1, +to.slice(8, 10));
  return Math.round((b - a) / 86_400_000);
}

/** Where a certificate stands on `onDate`, and the days left to its expiry (null: none). */
export function certificateState(
  expiresOn: string | null,
  warnDays: number,
  onDate: string,
): { state: CertificateState; daysLeft: number | null } {
  if (!expiresOn) return { state: "no_expiry", daysLeft: null };
  const daysLeft = daysBetween(onDate, expiresOn);
  if (daysLeft < 0) return { state: "expired", daysLeft };
  if (daysLeft <= warnDays) return { state: "expiring", daysLeft };
  return { state: "valid", daysLeft };
}

/** "12 Jan" for this year's dates and next year's in the first months, else "12 Jan 2028". */
export function shortExpiry(expiresOn: string, today: string): string {
  const full = formatDate(expiresOn);
  return expiresOn.slice(0, 4) === today.slice(0, 4) || daysBetween(today, expiresOn) < 120
    ? full.replace(/ \d{4}$/, "")
    : full;
}

/** The words a list shows: "Expires 12 Jan", "Expired 2 Dec", "No expiry date", "Valid to …". */
export function expiryLabel(expiresOn: string | null, warnDays: number, today: string): string {
  const { state } = certificateState(expiresOn, warnDays, today);
  if (state === "no_expiry" || !expiresOn) return "No expiry date";
  if (state === "expired") return `Expired ${shortExpiry(expiresOn, today)}`;
  if (state === "expiring") return `Expires ${shortExpiry(expiresOn, today)}`;
  return `Valid to ${formatDate(expiresOn)}`;
}

/** What a requirement needs of one worker on a day. */
export interface HeldCertificate {
  certificateTypeId: string;
  expiresOn: string | null;
}

export interface RequiredType {
  certificateTypeId: string;
  name: string;
  warnDays: number;
}

/** One requirement a worker falls short of on a shift's date. */
export interface CertificateGap {
  certificateTypeId: string;
  name: string;
  /** missing: none on file; expired: expired by the shift; expiring: inside its warning days. */
  kind: "missing" | "expired" | "expiring";
  expiresOn: string | null;
}

/**
 * The required certificates a worker is short of on `onDate`, worst first (missing, expired,
 * expiring), then by name. `held` is the worker's active certificates only.
 */
export function certificateGaps(
  required: readonly RequiredType[],
  held: readonly HeldCertificate[],
  onDate: string,
): CertificateGap[] {
  const byType = new Map(held.map((h) => [h.certificateTypeId, h]));
  const gaps: CertificateGap[] = [];
  const seen = new Set<string>();
  for (const r of required) {
    if (seen.has(r.certificateTypeId)) continue;
    seen.add(r.certificateTypeId);
    const h = byType.get(r.certificateTypeId);
    if (!h) {
      gaps.push({
        certificateTypeId: r.certificateTypeId,
        name: r.name,
        kind: "missing",
        expiresOn: null,
      });
      continue;
    }
    const { state } = certificateState(h.expiresOn, r.warnDays, onDate);
    if (state === "expired" || state === "expiring") {
      gaps.push({
        certificateTypeId: r.certificateTypeId,
        name: r.name,
        kind: state,
        expiresOn: h.expiresOn,
      });
    }
  }
  const rank = { missing: 0, expired: 1, expiring: 2 } as const;
  return gaps.sort((a, b) => rank[a.kind] - rank[b.kind] || a.name.localeCompare(b.name));
}

/** The roster chip for a worker's gaps on a shift: "Guard licence expires 12 Jan" and so on. */
export function gapNote(gaps: readonly CertificateGap[], today: string): string | null {
  const first = gaps[0];
  if (!first) return null;
  const more = gaps.length > 1 ? ` (+${gaps.length - 1} more)` : "";
  if (first.kind === "missing") return `No ${first.name} on file${more}`;
  const when = first.expiresOn ? shortExpiry(first.expiresOn, today) : "";
  return first.expiresOn && first.expiresOn < today
    ? `${first.name} expired ${when}${more}`
    : `${first.name} expires ${when}${more}`;
}

/** The last day of `iso`'s month. */
export function endOfMonth(iso: string): string {
  const year = +iso.slice(0, 4);
  const month = +iso.slice(5, 7);
  const next =
    month === 12 ? `${year + 1}-01-01` : `${year}-${String(month + 1).padStart(2, "0")}-01`;
  return addDays(next, -1);
}

/**
 * The window a list or Lira asks about, from words: "this month" (default: today to the month's
 * end), "next month", "N days", "this week" (to Sunday), "expired" (already expired only). Null
 * when the words aren't understood.
 */
export function windowFrom(
  phrase: string | null | undefined,
  today: string,
): { to: string; expiredOnly: boolean; label: string } | null {
  const p = (phrase ?? "").trim().toLowerCase();
  if (!p || p === "this month" || p === "month") {
    return { to: endOfMonth(today), expiredOnly: false, label: "by the end of this month" };
  }
  if (p === "next month") {
    const firstNext = addDays(endOfMonth(today), 1);
    return { to: endOfMonth(firstNext), expiredOnly: false, label: "by the end of next month" };
  }
  if (p === "expired" || p === "already expired") {
    return { to: addDays(today, -1), expiredOnly: true, label: "already expired" };
  }
  if (p === "this week" || p === "week") {
    const weekday = new Date(`${today}T00:00:00Z`).getUTCDay(); // 0 Sunday
    return { to: addDays(today, (7 - weekday) % 7), expiredOnly: false, label: "by Sunday" };
  }
  const days = /^(?:next\s+|in\s+|within\s+)?(\d{1,3})\s*(?:days?|d)$/.exec(p);
  if (days) {
    const n = Number(days[1]);
    if (n < 1 || n > 365) return null;
    return { to: addDays(today, n), expiredOnly: false, label: `in the next ${n} days` };
  }
  const months = /^(?:next\s+|in\s+|within\s+)?(\d{1,2})\s*months?$/.exec(p);
  if (months) {
    const n = Number(months[1]);
    if (n < 1 || n > 12) return null;
    return { to: addDays(today, n * 30), expiredOnly: false, label: `in the next ${n * 30} days` };
  }
  return null;
}

/** A certificate or licence number as typed: letters, digits, spaces, "/", "-" and ".". */
export const CERTIFICATE_NUMBER = /^[A-Za-z0-9][A-Za-z0-9 ./-]{2,39}$/;

/** The last four letters or digits of a number, upper case, for the masked display. */
export function numberLast4(value: string): string {
  return value
    .replace(/[^A-Za-z0-9]/g, "")
    .slice(-4)
    .toUpperCase();
}

/** `••••7Q2A`, from the last four. */
export function maskCertificateNumber(last4: string | null | undefined): string {
  return last4 ? `${"•".repeat(4)}${last4}` : "";
}
