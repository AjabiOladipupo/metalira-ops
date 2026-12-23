/**
 * One company per tab (slice 13.14, docs/PHASE_13.md). Someone who manages two companies can
 * switch in one tab while another still shows the first. Three things are compared: the company
 * the shell (top bar, menu) was drawn for, the one the page body was drawn for, and the one the
 * browser is in now (the readable twin of the httpOnly choice). `RouteGate` and the company
 * switcher slot mark theirs; `CompanyWatch` in the /app layout acts on the answer.
 *
 * This is a help for the person. What stops a save made for another company is the server
 * (slice 13.15, src/lib/company-check.ts), from the company the page says it is for.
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
  /** The person's own companies, as they were when the top bar was drawn. */
  companies: readonly TabCompany[];
}

export type TabState =
  | { kind: "same" }
  /** The two halves of the tab were drawn for different companies: draw both again. */
  | { kind: "mixed"; key: string }
  /**
   * The whole tab shows `shows`, but the browser has moved on to `now`. Null when this tab doesn't
   * know that company: joined since, or one the person was removed from.
   */
  | { kind: "stale"; key: string; shows: TabCompany; now: TabCompany | null };

export function tabState({ shell, page, current, companies }: TabMarks): TabState {
  if (shell === null || page === null) return { kind: "same" };
  if (shell !== page) return { kind: "mixed", key: `${shell}|${page}` };
  if (current === null || current === page) return { kind: "same" };
  return {
    kind: "stale",
    key: `${page}>${current}`,
    shows: companies.find((c) => c.id === page) ?? { id: page, name: "another company" },
    now: companies.find((c) => c.id === current) ?? null,
  };
}

export function readOpenCompany(cookie: string): string | null {
  for (const part of cookie.split(";")) {
    const [name, value] = part.trim().split("=");
    if (name === OPEN_COMPANY_COOKIE && value && UUID.test(value)) return value.toLowerCase();
  }
  return null;
}

/**
 * What the readable twin must become on this page read, so it always says what the httpOnly choice
 * says: an id to set, null to remove it, undefined when it is right already.
 */
export function twinToSet(
  chosen: string | undefined,
  twin: string | undefined,
): string | null | undefined {
  const right = chosen !== undefined && UUID.test(chosen) ? chosen : undefined;
  if (twin === right) return undefined;
  return right ?? null;
}

let marks: Omit<TabMarks, "current"> = { shell: null, page: null, companies: [] };
/** How long after a switch or a sign-out its new page may take to arrive. */
export const LEFT_WITHIN_MS = 3000;
/** On while the person is leaving on purpose (switching company, signing out). */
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
  /**
   * Runs a change of company or a sign-out: the server saves nothing from this page meanwhile. If
   * the page is still here a moment later, it didn't happen and the page counts again.
   */
  async leave(action: () => Promise<void>): Promise<void> {
    leaving = true;
    changed();
    try {
      await action();
    } finally {
      // The new page's marks (or the sign-in page) normally come first.
      setTimeout(() => {
        leaving = false;
        changed();
      }, LEFT_WITHIN_MS);
    }
  },
  /** The company a save from this page is for (13.15); null while the page doesn't say. */
  madeFor: (): string | null => (leaving ? NO_COMPANY : marks.page),
  /** The company the page shows, by name. */
  shown: (): TabCompany | null => marks.companies.find((c) => c.id === marks.page) ?? null,
  state(): TabState {
    if (leaving || typeof document === "undefined") return { kind: "same" };
    return tabState({ ...marks, current: readOpenCompany(document.cookie) });
  },
};

/** True while this page isn't for the company the browser is in: nothing is saved from it. */
export const tabIsBehind = (): boolean => companyTab.state().kind !== "same";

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

/**
 * Team chat asks for its messages in the background, by POST. It names its person and company on
 * every call and says so in the chat when refused, so a refusal there isn't a save being stopped.
 */
export function answersForItself(url: string, origin: string): boolean {
  // So do a person's own phone alerts (slice 14.5).
  return /^\/app\/(chat|alerts)\/api\//.test(new URL(url, origin).pathname);
}
