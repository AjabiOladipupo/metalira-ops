/**
 * One company per tab (slice 13.14, docs/PHASE_13.md). Someone who manages two companies can
 * switch in one tab while another still shows the first. Three things are compared: the company
 * the shell (top bar, menu) was drawn for, the one the page body was drawn for, and the one the
 * browser is in now (the readable twin of the httpOnly choice). `RouteGate` and the company
 * switcher slot mark theirs; `CompanyWatch` in the /app layout acts on the answer.
 *
 * This is a help for the person, not a permission check: every read and write still runs under
 * the server's own choice of company, its role checks and row-level security.
 */

import { NO_COMPANY } from "./company-check";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Holds the same id as the server's httpOnly `mo_org`; readable by the page. The server never acts on it. */
export const OPEN_COMPANY_COOKIE = "mo_org_open";

export interface TabCompany {
  id: string;
  name: string;
}

export interface TabMarks {
  shell: string | null;
  page: string | null;
  /** From the cookie; null when no choice was ever made. */
  current: string | null;
  /** The person's own companies. */
  companies: readonly TabCompany[];
}

export type TabState =
  | { kind: "same" }
  /** The two halves of the tab were drawn for different companies: draw both again. */
  | { kind: "mixed"; key: string }
  /** The whole tab shows `shows`, but the browser has moved on to `now`. */
  | { kind: "stale"; shows: TabCompany; now: TabCompany };

export function tabState({ shell, page, current, companies }: TabMarks): TabState {
  if (shell === null || page === null) return { kind: "same" };
  if (shell !== page) return { kind: "mixed", key: `${shell}|${page}` };
  if (current === null || current === page) return { kind: "same" };
  const shows = companies.find((c) => c.id === page);
  // A choice the person can't open (removed from it since) isn't where the server puts them.
  const now = companies.find((c) => c.id === current);
  return shows && now ? { kind: "stale", shows, now } : { kind: "same" };
}

export function readOpenCompany(cookie: string): string | null {
  for (const part of cookie.split(";")) {
    const [name, value] = part.trim().split("=");
    if (name === OPEN_COMPANY_COOKIE && value) return decodeURIComponent(value);
  }
  return null;
}

/**
 * What the readable twin must be set to on this page read, or null: someone who chose a company
 * before 13.14 has only the httpOnly choice, so the proxy copies it once.
 */
export function twinToSet(chosen: string | undefined, twin: string | undefined): string | null {
  return twin === undefined && chosen !== undefined && UUID.test(chosen) ? chosen : null;
}

let marks: Omit<TabMarks, "current"> = { shell: null, page: null, companies: [] };
/** What the server said the browser is in, when the readable copy says otherwise (13.15). */
let told: { now: string; cookie: string | null } | null = null;
/** Off while the person is leaving on purpose (switching company, signing out). */
let leaving = false;
let version = 0;
const listeners = new Set<() => void>();

function changed(): void {
  version += 1;
  for (const l of listeners) l();
}

export const companyTab = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  version: () => version,
  /** Looks at the cookie again (another tab may have changed it). */
  look: changed,
  mark(part: "shell" | "page", company: string, companies?: readonly TabCompany[]): void {
    marks = { ...marks, [part]: company, ...(companies ? { companies } : {}) };
    leaving = false;
    changed();
  },
  /** A page that went away takes its mark with it. */
  unmark(part: "shell" | "page", company: string): void {
    if (marks[part] !== company) return;
    marks = { ...marks, [part]: null };
    changed();
  },
  /** The server refused: it has the browser in `now`. False when the person isn't in it. */
  serverSays(now: string): boolean {
    if (!marks.companies.some((c) => c.id === now)) return false;
    told = { now, cookie: readOpenCompany(document.cookie) };
    changed();
    return companyTab.state().kind === "stale";
  },
  /** Back in the page's company. */
  back(): void {
    told = null;
    changed();
  },
  /** The company a save from this page is for (13.15); null when the page doesn't say. */
  madeFor: (): string | null => (leaving ? NO_COMPANY : marks.page),
  leave(): void {
    leaving = true;
    changed();
  },
  /** The company the page shows, by name. */
  shown: (): TabCompany | null => marks.companies.find((c) => c.id === marks.page) ?? null,
  state(): TabState {
    if (leaving || typeof document === "undefined") return { kind: "same" };
    const cookie = readOpenCompany(document.cookie);
    // The server's word holds until the readable copy changes: then another choice was made.
    if (told && told.cookie !== cookie) told = null;
    return tabState({ ...marks, current: told?.now ?? cookie });
  },
};

/** True while this tab shows a company the browser has left: background reads wait. */
export const tabIsStale = (): boolean => companyTab.state().kind === "stale";

/**
 * Whether a request could save something: anything but a read, to this app. Server Actions, the
 * exports and every other form go this way.
 */
export function mightSave(method: string, url: string, origin: string): boolean {
  if (["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase())) return false;
  try {
    return new URL(url, origin).origin === origin;
  } catch {
    return false;
  }
}
