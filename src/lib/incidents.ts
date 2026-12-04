import { z } from "zod";

import type { SendResult } from "@/lib/offline/types";

/**
 * Incidents and occurrences (slice L2.17, docs/LIRA.md "What L2.17 built"). Pure rules shared by
 * the worker app, the manager screens, the server and Lira. Isomorphic: no I/O, no React.
 *
 * The database checks the same rules (migration 20261205211700_incidents.sql,
 * `private.incident_text_ok`), so the phone refuses a report before it is queued rather than
 * after it has waited for the network.
 */

export const INCIDENT_SEVERITIES = ["low", "medium", "high"] as const;
export type IncidentSeverity = (typeof INCIDENT_SEVERITIES)[number];

export const SEVERITY_LABELS: Record<IncidentSeverity, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
};

export const INCIDENT_STATUSES = ["open", "closed"] as const;
export type IncidentStatus = (typeof INCIDENT_STATUSES)[number];

export const INCIDENT_SOURCES = ["worker_app", "screen", "lira"] as const;
export type IncidentSource = (typeof INCIDENT_SOURCES)[number];

export const SOURCE_LABELS: Record<IncidentSource, string> = {
  worker_app: "Worker app",
  screen: "Logged on screen",
  lira: "Logged with Lira",
};

export const NOTE_KINDS = [
  "note",
  "correction",
  "closed",
  "reopened",
  "shared",
  "unshared",
] as const;
export type IncidentNoteKind = (typeof NOTE_KINDS)[number];

export const NOTE_KIND_LABELS: Record<IncidentNoteKind, string> = {
  note: "Note",
  correction: "Correction",
  closed: "Closed",
  reopened: "Reopened",
  shared: "Shared with the client",
  unshared: "No longer shared",
};

/** Longest texts, in characters (the database enforces the same). */
export const TITLE_MAX = 120;
export const DESCRIPTION_MAX = 4000;
export const NOTE_MAX = 2000;
export const REASON_MAX = 500;
export const CLIENT_SUMMARY_MAX = 1000;
export const KIND_NAME_MAX = 40;

/** Most photos on one incident. */
export const MAX_INCIDENT_PHOTOS = 4;
/** The bucket's limit per photo (600 KB). The phone aims well below it. */
export const MAX_INCIDENT_PHOTO_BYTES = 600 * 1024;
/** The longer side of a photo the phone sends, in pixels. */
export const INCIDENT_PHOTO_MAX_SIDE = 1280;

/** How far back a report may be dated: the phone's queue keeps unsent items 14 days. */
export const WORKER_BACKDATE_DAYS = 14;
/** How far back a manager may log one. */
export const MANAGER_BACKDATE_DAYS = 31;

/** Text as stored: Windows line breaks made plain, outer spaces trimmed. */
export function normaliseIncidentText(text: string): string {
  return text.replace(/\r\n?/g, "\n").trim();
}

/**
 * Between two digits of a long number, any run of these joins them (security review L6): spaces
 * of every width, line breaks, tabs, `. / ( ) , _` (the comma and low line added by security
 * review L-C), every hyphen, dash and minus, and the invisible zero-width characters. The database's `private.incident_long_number_pattern` uses the same set
 * (this one is a superset through `\s`, so the phone never queues what the database refuses).
 */
const NUMBER_JOINERS =
  "[\\s./(),_\\u00ad\\u1680\\u2000-\\u200d\\u2010-\\u2015\\u2028\\u2029\\u202f\\u205f\\u2060\\u2212\\u3000\\ufe58\\ufe63\\uff0d\\ufeff-]";
const LONG_NUMBER = new RegExp(`\\p{Nd}(${NUMBER_JOINERS}*\\p{Nd}){9,}`, "u");

/**
 * True when the text holds a run of 10 or more digits joined only by spaces, line breaks, dots,
 * slashes, brackets, commas, low lines or dashes: a phone, account, NIN or BVN number. It reads
 * the text after NFKC (fullwidth and styled digits become 0-9) and counts every script's decimal digits. Times and
 * dates such as "22:30 on 4/12/2026" stay allowed because a colon or a word breaks the run.
 */
export function hasLongNumber(text: string): boolean {
  return LONG_NUMBER.test(text.normalize("NFKC"));
}

/** Plain text: line breaks only where allowed; other control characters and < > refused. */
export function isPlainIncidentText(text: string, multiline: boolean): boolean {
  const body = multiline ? text.replace(/\n/g, "") : text;
  return !/[\u0000-\u001f\u007f-\u009f<>]/.test(body);
}

export type TextProblem = "required" | "too_long" | "not_plain" | "number";

/** Why the database would refuse this text, or null when it takes it. */
export function incidentTextProblem(
  text: string,
  max: number,
  multiline: boolean,
): TextProblem | null {
  const value = normaliseIncidentText(text);
  if (value.length === 0) return "required";
  if (value.length > max) return "too_long";
  if (!isPlainIncidentText(value, multiline)) return "not_plain";
  if (hasLongNumber(value)) return "number";
  return null;
}

export const TEXT_PROBLEM_MESSAGES: Record<TextProblem, (max: number) => string> = {
  required: () => "Write something here.",
  too_long: (max) => `Keep it to ${max.toLocaleString("en-NG")} characters.`,
  not_plain: () => "Use plain words: no < or > signs.",
  number: () => "Leave out phone, account and ID numbers.",
};

/** A Zod string for incident text, normalised, with the database's rules. */
export function incidentText(max: number, multiline: boolean) {
  return z
    .string("Write something here.")
    .transform(normaliseIncidentText)
    .superRefine((value, ctx) => {
      const problem = incidentTextProblem(value, max, multiline);
      if (problem) ctx.addIssue({ code: "custom", message: TEXT_PROBLEM_MESSAGES[problem](max) });
    });
}

/** A plausible phone clock: 2020 to 2100, in ms. */
const epochMs = z
  .number()
  .int()
  .min(Date.UTC(2020, 0, 1))
  .max(Date.UTC(2100, 0, 1));

/**
 * One report as the phone queues it (`incident_report` in the offline queue). Photos travel as
 * the queue item's `photos`, never in the payload. No location: an incident names its site.
 */
export const incidentReportPayloadSchema = z.object({
  site_id: z.uuid(),
  /** When it happened, by the phone's clock (ms epoch), chosen by the worker. */
  occurred_at: epochMs,
  kind_id: z.uuid(),
  severity: z.enum(INCIDENT_SEVERITIES),
  title: incidentText(TITLE_MAX, false),
  description: incidentText(DESCRIPTION_MAX, true),
  /**
   * The worker says the report is about their supervisor (owner, 4 Dec 2026, FU.1): no crew
   * supervisor reads it, and the person named never reads it as a line manager. Optional, so a
   * report queued before this field existed still sends.
   */
  about_supervisor: z.boolean().optional(),
});

export type IncidentReportPayload = z.output<typeof incidentReportPayloadSchema>;

declare module "@/lib/offline/types" {
  interface QueuePayloads {
    incident_report: IncidentReportPayload;
  }
}

export const INCIDENT_QUEUE_KIND = "incident_report" as const;

export function isIncidentQueueKind(kind: string): kind is typeof INCIDENT_QUEUE_KIND {
  return kind === INCIDENT_QUEUE_KIND;
}

/** The storage path of an incident's photo: {organisation}/{incident}/{position}.{ext}. */
export function incidentPhotoPath(input: {
  organisationId: string;
  incidentId: string;
  position: number;
  ext: "jpg" | "webp";
}): string {
  return `${input.organisationId}/${input.incidentId}/${input.position}.${input.ext}`;
}

/** "High · Security", the way lists show an incident's severity and kind. */
export function formatSeverityKind(severity: IncidentSeverity, kind: string): string {
  return `${SEVERITY_LABELS[severity]} · ${kind}`;
}

/** Counts by severity in words: "2 high, 1 medium, 4 low", or "None". */
export function formatSeverityCounts(counts: Partial<Record<IncidentSeverity, number>>): string {
  const parts = (["high", "medium", "low"] as const)
    .filter((s) => (counts[s] ?? 0) > 0)
    .map((s) => `${counts[s]} ${s}`);
  return parts.length > 0 ? parts.join(", ") : "None";
}

/** "1 incident" or "3 incidents". */
export function incidentCount(n: number): string {
  return n === 1 ? "1 incident" : `${n.toLocaleString("en-NG")} incidents`;
}

const LOCAL_INPUT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/** The zone's offset from UTC at an instant, in ms (Lagos: +1 hour). */
function zoneOffsetMs(at: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(at));
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((p) => p.type === type)?.value ?? "0");
  const wall = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    get("hour"),
    get("minute"),
    get("second"),
  );
  return wall - Math.floor(at / 1000) * 1000;
}

/**
 * The instant a `datetime-local` value ("2026-12-04T22:30") means in the company's time zone, or
 * null when it isn't one.
 */
export function instantFromLocal(local: string, timeZone: string): Date | null {
  const m = LOCAL_INPUT.exec(local.trim());
  if (!m) return null;
  const [, y, mo, d, h, mi] = m.map(Number) as [number, number, number, number, number, number];
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null;
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  let at = wall - zoneOffsetMs(wall, timeZone);
  const again = wall - zoneOffsetMs(at, timeZone);
  if (again !== at) at = again;
  const back = localInputValue(new Date(at), timeZone);
  return back === local.trim() ? new Date(at) : null;
}

/** An instant as a `datetime-local` value in the company's time zone ("2026-12-04T22:30"). */
export function localInputValue(at: Date, timeZone: string): string {
  const shifted = new Date(at.getTime() + zoneOffsetMs(at.getTime(), timeZone));
  return shifted.toISOString().slice(0, 16);
}

/**
 * The fixed codes a report from the worker app can end with. The phone's queue stores only the
 * queue's own code made from these (never a server message, a name or the report's words).
 */
export const INCIDENT_ERROR_CODES = [
  // Worth trying again.
  "wrong_session",
  "signed_out",
  "failed",
  "photo_failed",
  // Refused for good.
  "not_worker",
  "left",
  "shifts_off",
  "conflict",
  "invalid",
  "bad_site",
  "bad_kind",
  "too_many",
  "photo_invalid",
  "photo_refused",
  // The worker hasn't agreed to the photo notice: the photo is dropped, the report kept.
  "photo_consent",
] as const;

export type IncidentErrorCode = (typeof INCIDENT_ERROR_CODES)[number];

/** The database's refusal (SQLSTATE) as a fixed code. Anything unknown is a transient failure. */
export function incidentCodeFromSqlState(sqlState: string | undefined | null): IncidentErrorCode {
  switch (sqlState) {
    case "MLPU1":
    case "42501":
      return "not_worker";
    case "MLPU2":
      return "conflict";
    case "MLPU3":
      return "left";
    case "MLPU4":
      return "shifts_off";
    case "MLPU9":
      return "wrong_session";
    case "MLIN3":
      return "bad_site";
    case "MLIN4":
      return "bad_kind";
    case "MLIN5":
      return "too_many";
    case "MLINA":
      return "photo_consent";
    case "MLPU5":
    case "MLIN6":
    case "MLIN9":
    case "22023":
    case "22P02":
    case "22003":
    case "22008":
    case "23514":
      return "invalid";
    default:
      return "failed";
  }
}

/** What the report action answers. Never carries server text. */
export type ReportIncidentResult =
  { ok: true; incidentId: string; duplicate: boolean } | { ok: false; code: IncidentErrorCode };

/** What a photo upload answers. */
export type IncidentPhotoResult = { ok: true } | { ok: false; code: IncidentErrorCode };

/** The queue's verdict for a report and its photos. */
export function incidentSendOutcome(
  report: ReportIncidentResult,
  photos: readonly IncidentPhotoResult[],
): SendResult {
  if (!report.ok) {
    switch (report.code) {
      case "wrong_session":
      case "signed_out":
        return { ok: false, wrongSession: true };
      case "failed":
      case "photo_failed":
        return { ok: false, retryable: true, error: "server_error" };
      case "invalid":
        return { ok: false, retryable: false, error: "invalid" };
      default:
        return { ok: false, retryable: false, error: "rejected" };
    }
  }
  // The report is saved. A photo the server will never take is dropped rather than blocking the
  // queue; a transient failure is retried, and the resend finds the report and earlier photos.
  if (photos.some((p) => !p.ok && p.code === "wrong_session")) {
    return { ok: false, wrongSession: true };
  }
  const retry = photos.some(
    (p) => !p.ok && (p.code === "failed" || p.code === "photo_failed" || p.code === "signed_out"),
  );
  if (retry) return { ok: false, retryable: true, error: "server_error" };
  return { ok: true };
}

const CLOCK = /^([01]?\d|2[0-3])[:.]([0-5]\d)$/;
const DATE_CLOCK = /^(\d{4}-\d{2}-\d{2})[ T]([01]?\d|2[0-3])[:.]([0-5]\d)$/;

/**
 * When an incident happened, from words a person said to Lira, as a `datetime-local` value in the
 * company's time zone: "now", "22:30" (today, or yesterday when 22:30 hasn't come yet today),
 * "today 08:15", "yesterday 23:40" or "2026-12-03 23:40". Null when it isn't one of these or is in
 * the future. The database refuses more than 31 days back.
 */
export function parseIncidentWhen(words: string, now: Date, timeZone: string): string | null {
  const nowLocal = localInputValue(now, timeZone);
  const today = nowLocal.slice(0, 10);
  const yesterday = new Date(`${today}T00:00:00Z`);
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  const yday = yesterday.toISOString().slice(0, 10);
  const pad = (h: string) => h.padStart(2, "0");
  const v = words.trim().toLowerCase().replace(/\s+/g, " ");
  if (v === "" || v === "now" || v === "just now") return nowLocal;
  let local: string | null = null;
  const dated = DATE_CLOCK.exec(v);
  if (dated) local = `${dated[1]}T${pad(dated[2]!)}:${dated[3]}`;
  const rel = /^(today|yesterday|last night)(?: at)? (.+)$/.exec(v);
  if (rel) {
    const clock = CLOCK.exec(rel[2]!);
    if (!clock) return null;
    local = `${rel[1] === "today" ? today : yday}T${pad(clock[1]!)}:${clock[2]}`;
  }
  const bare = CLOCK.exec(v.replace(/^at /, ""));
  if (bare) {
    local = `${today}T${pad(bare[1]!)}:${bare[2]}`;
    if (local > nowLocal) local = `${yday}T${pad(bare[1]!)}:${bare[2]}`;
  }
  if (!local || !instantFromLocal(local, timeZone)) return null;
  return local > nowLocal ? null : local;
}

/** "Thu, 3 Dec 2026, 23:40" in the company's time zone, for the incident screens. */
export function formatIncidentWhen(at: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  })
    .format(new Date(at))
    .replace(" at ", ", ");
}
