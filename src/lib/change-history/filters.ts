import { addDays } from "@/lib/dates";

import { HISTORY_KINDS, type HistoryKind } from "./words";

/** Slice 2.6b: what Settings > Change history is showing, kept in its address. Pure. */

export const HISTORY_PATH = "/app/settings/history";
/** Who opens it: the roles audit_log's own policy lets read (HR and others don't get it). */
export const HISTORY_READERS = ["owner", "super_admin", "admin"] as const;
export const HISTORY_PAGE = 50;
export const HISTORY_DEFAULT_DAYS = 90;
/** 12 months at a time: the database refuses more. */
export const HISTORY_MAX_DAYS = 365;
export const HISTORY_CSV_LINES = 5_000;
export const HISTORY_CSV_PER_HOUR = 5;

/** "Changed by" choices that aren't a person: they are the log's channels. */
export const HISTORY_CHANNELS = {
  lira: "Anyone, with Lira",
  metalira_support: "Metalira support",
  worker_app: "Anyone, in the worker app",
  import: "Anyone, from a file",
  system: "The app itself",
} as const;
export type HistoryChannel = keyof typeof HISTORY_CHANNELS;

export interface HistoryFilters {
  from: string;
  to: string;
  /** One person's record. */
  person: string | null;
  /** What was typed to find the person, while it isn't one person yet. */
  q: string;
  /** A login, or a channel. */
  by: string | null;
  kind: HistoryKind | null;
  /** Also the counters and copies the app keeps for itself. */
  all: boolean;
  /** Where the page starts: after this line. */
  before: { at: string; id: string } | null;
}

export type SearchParams = Readonly<Record<string, string | string[] | undefined>>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const uuid = (v: string | undefined) => (v && UUID.test(v.toLowerCase()) ? v.toLowerCase() : null);

function realDate(value: string | undefined): string | null {
  if (!value || !/^20\d{2}-\d{2}-\d{2}$/.test(value)) return null;
  const at = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== value ? null : value;
}

/**
 * Anything in the address that doesn't fit is ignored: the last 90 days, everyone, every kind. Dates the
 * wrong way round are turned; more than 12 months keeps the last 12.
 */
export function parseHistoryFilters(params: SearchParams, today: string): HistoryFilters {
  const one = (key: string) => {
    const value = params[key];
    return (Array.isArray(value) ? value[0] : value)?.trim() || undefined;
  };
  let to = realDate(one("to")) ?? today;
  let from = realDate(one("from")) ?? addDays(to, 1 - HISTORY_DEFAULT_DAYS);
  if (from > to) [from, to] = [to, from];
  const earliest = addDays(to, -HISTORY_MAX_DAYS);
  if (from < earliest) from = earliest;
  const by = one("by");
  const kind = one("kind");
  const cursor = /^(20\d{2}-\d{2}-\d{2}T[\d:.]{8,15}(?:Z|[+-]\d{2}:\d{2}))_([0-9a-f-]{36})$/.exec(
    // A "+" in an address arrives as a space.
    (one("before") ?? "").replace(" ", "+"),
  );
  const cursorId = uuid(cursor?.[2]);
  const person = uuid(one("person"));
  return {
    from,
    to,
    person,
    q: person ? "" : (one("q") ?? "").slice(0, 100),
    by: by && Object.hasOwn(HISTORY_CHANNELS, by) ? by : uuid(by),
    kind: kind && Object.hasOwn(HISTORY_KINDS, kind) ? (kind as HistoryKind) : null,
    all: one("all") === "1",
    before: cursor && cursorId ? { at: cursor[1]!, id: cursorId } : null,
  };
}

/** The page at these filters; the defaults stay out of the address. */
export function historyHref(filters: Partial<HistoryFilters>, path = HISTORY_PATH): string {
  const query = new URLSearchParams();
  if (filters.person) query.set("person", filters.person);
  else if (filters.q) query.set("q", filters.q);
  if (filters.by) query.set("by", filters.by);
  if (filters.kind) query.set("kind", filters.kind);
  if (filters.from) query.set("from", filters.from);
  if (filters.to) query.set("to", filters.to);
  if (filters.all) query.set("all", "1");
  if (filters.before) query.set("before", `${filters.before.at}_${filters.before.id}`);
  return query.size ? `${path}?${query.toString()}` : path;
}
