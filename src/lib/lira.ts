import { z } from "zod";

import { canUseLira, isOwner, toAccess, type Access } from "@/lib/access";
import { isManagerRole, type Role } from "@/lib/roles";

/**
 * Lira's shared shapes (docs/LIRA_STAGE_1.md), safe for the browser: the conversation the panel
 * keeps in memory and what a question returns. No conversation text is stored on the server.
 */

/** Messages kept as context per question, and the most characters per message. */
export const LIRA_MAX_TURNS = 10;
export const LIRA_MAX_CHARS = 2000;

export const liraTurnSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string().trim().min(1).max(LIRA_MAX_CHARS),
});

export type LiraTurn = z.infer<typeof liraTurnSchema>;

/** The panel sends the last turns; the newest must be the person's question. */
export const askLiraSchema = z.object({
  messages: z
    .array(liraTurnSchema)
    .min(1)
    .max(LIRA_MAX_TURNS)
    .refine((turns) => turns.at(-1)?.role === "user", "Type a question."),
  /**
   * An employee file the person attached in the panel (slice L2.5): uploaded and checked on the
   * server by the People import's own actions. Only its import id is sent; never the file.
   */
  importBatchId: z.uuid().optional(),
});

/** A crew supervisor's question in the worker app (slice L2.21): no file to attach. */
export const askSupervisorLiraSchema = askLiraSchema.omit({ importBatchId: true }).strict();

/** A link under Lira's answer to the screen that shows the full answer. */
export interface LiraLink {
  href: string;
  label: string;
}

/** What the panel shows before anyone asks: off for the company, no model yet, or ready. */
export type LiraStatus = "off" | "not_connected" | "ready";

/**
 * A confirmation card (docs/LIRA.md "How a card works", slice L2.2): what Lira proposes to change,
 * from the capability's own preview. Nothing changes until the person presses Confirm. The
 * browser holds only the opaque `token`; the capability and the exact input stay on the server,
 * bound to the person and company, so the browser can't change what is confirmed.
 */
export interface LiraCard {
  token: string;
  /** "Add a client". */
  title: string;
  /** The preview's sentence, numbers first. */
  summary: string;
  changes: { label: string; before?: string; after: string }[];
  /** A screen to look at before confirming (the import review), from the server, never the model. */
  link?: LiraLink;
  /** ISO time the card stops working. */
  expiresAt: string;
  /**
   * The button's word when it isn't "Confirm" (slice L2.8): "Copy" for a payment reminder the
   * person sends themselves. Pressing it is still the card's one Confirm.
   */
  confirmLabel?: "Copy";
  /**
   * What the phone adds at Confirm (slice L2.21): "location" means the panel takes the person's
   * location then, and sends it with the token. Never at propose, never to the model.
   */
  needs?: "location";
  /**
   * Rows the person may untick before Confirm (Lira decision 28, the pick card). All start
   * ticked; Confirm sends the keys still ticked, and the server changes only those rows, each
   * checked again. The browser can only leave rows out: a key the card didn't show is refused.
   */
  pick?: LiraPick;
}

/** One row a person may untick on a pick card: "Gate A · Night, Apapa Warehouse 3" and who. */
export interface LiraPickRow {
  /** The row's key on the card ("r1"), sent back at Confirm while ticked. */
  key: string;
  label: string;
  after: string;
  /** A muted line under the row ("Mapped here · 36 h this week"). */
  note?: string;
}

export interface LiraPick {
  /** What the rows are, above the list ("Shifts to fill"). */
  label: string;
  rows: LiraPickRow[];
}

/** A pick row's key: short, lower case, safe to send back. */
export const LIRA_PICK_KEY = /^[a-z][a-z0-9_-]{0,31}$/;

/** The most rows a pick card holds. */
export const LIRA_MAX_PICK_ROWS = 30;

/** Card tokens: the card's id and a random secret, `<uuid>.<43 base64url characters>`. */
export const LIRA_CARD_TOKEN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[A-Za-z0-9_-]{43}$/;

export const confirmLiraCardSchema = z.object({
  token: z.string().regex(LIRA_CARD_TOKEN, "That card can't be confirmed."),
  /** A pick card's rows still ticked (decision 28). Refused on any other card. */
  selected: z.array(z.string().regex(LIRA_PICK_KEY)).max(LIRA_MAX_PICK_ROWS).optional(),
});

export type ConfirmLiraCardResult =
  | {
      ok: true;
      message: string;
      link: LiraLink | null;
      /** Text the panel copies for the person (slice L2.8's payment reminder). */
      copy?: string;
      /** What happened to each ticked row of a pick card (decision 28). */
      rows?: { label: string; after: string }[];
    }
  | { ok: false; message: string };

/**
 * A download Lira made for the person (slice L2.12, decisions 31 and 41): a short-lived link
 * signed for them and their company, shown as a Download button under the answer. Built by the
 * server from a download read's result; the model never sees the link.
 */
export interface LiraDownload {
  href: string;
  label: string;
  /**
   * "PDF" or "ZIP", for the Download button; "FORM" for a query draft (slice L2.15), shown as an
   * "Open the form" button that opens the New query form prefilled. Nothing is downloaded or sent.
   */
  format: "PDF" | "ZIP" | "FORM";
  /** ISO time the link stops working. */
  expiresAt: string;
}

/** The two download routes of slice L2.12, with their signed query. Nothing else is shown. */
const LIRA_DOWNLOAD_HREF =
  /^\/app\/reports\/(service\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\?month=\d{4}-\d{2}|accountant\?year=\d{4})&exp=\d{10}&sig=[A-Za-z0-9_-]{43}$/;

/** A query draft's form link (slice L2.15): the employee's page, the signed draft, the HR file. */
// Slice L2.20 (security review L3): the draft rides in the fragment, never the query string.
const LIRA_FORM_HREF =
  /^\/app\/people\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}#query-draft=[A-Za-z0-9_-]{1,4000}\.\d{10}\.[A-Za-z0-9_-]{43}$/;

export function isLiraFormHref(href: string): boolean {
  return LIRA_FORM_HREF.test(href);
}

export function isLiraDownloadHref(href: string): boolean {
  return LIRA_DOWNLOAD_HREF.test(href) || LIRA_FORM_HREF.test(href);
}

/** A download read's `download`, checked, or null (slice L2.12). */
export function liraDownloadIn(value: unknown): LiraDownload | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { href, label, format, expiresAt } = value as Record<string, unknown>;
  if (typeof href !== "string" || !isLiraDownloadHref(href)) return null;
  if (typeof label !== "string" || label.length === 0 || label.length > 120) return null;
  // A form link is only ever a query draft's, and a query draft's link is only ever a form.
  const form = isLiraFormHref(href);
  if (form ? format !== "FORM" : format !== "PDF" && format !== "ZIP") return null;
  if (format !== "PDF" && format !== "ZIP" && format !== "FORM") return null;
  if (typeof expiresAt !== "string" || Number.isNaN(Date.parse(expiresAt))) return null;
  return { href, label, format, expiresAt };
}

export type AskLiraResult =
  | {
      ok: true;
      answer: string;
      links: LiraLink[];
      cards: LiraCard[];
      /** Downloads made for this answer (slice L2.12). */
      downloads?: LiraDownload[];
    }
  | {
      ok: false;
      code: "off" | "not_connected" | "capped" | "forbidden" | "invalid" | "failed";
      message: string;
    };

/**
 * Whether the manager shell shows the Lira button, and in which state (docs/LIRA.md). Only a
 * manager of the active company sees it, and for a custom role only while the role's own Lira
 * switch is on (CR.5). While Lira is off for the company only the owner sees it, and the panel
 * says how to turn it on; everyone else sees nothing. `null` means no button.
 */
export function liraButtonStatus({
  role,
  hasCompany,
  liraEnabled,
  connected,
}: {
  /** The member's access (the session's), or a bare built-in kind. */
  role: Access | Role | null | undefined;
  hasCompany: boolean;
  liraEnabled: boolean;
  connected: boolean;
}): LiraStatus | null {
  if (!role || !hasCompany) return null;
  const access = toAccess(role);
  if (!isManagerRole(access.kind) || !canUseLira(access)) return null;
  if (!liraEnabled) return isOwner(access) ? "off" : null;
  return connected ? "ready" : "not_connected";
}

/** Only links to the app's own screens are ever shown. */
export function isSafeLiraHref(href: string): boolean {
  return /^\/app(\/[a-z0-9\-/]*)?(\?[a-zA-Z0-9=&_\-]*)?$/.test(href) && !href.includes("//");
}

/**
 * Lira for supervisors in the worker app (slice L2.21, docs/LIRA.md "What L2.21 built"). The
 * Ask Lira row shows only for a worker-supervisor with a crew, with Lira on for the company, the
 * server-only deploy flag not set to LIRA_SUPERVISORS=0, and a model connected. `null` means no row.
 */
export function supervisorLiraStatus({
  crewSize,
  liraEnabled,
  flagOn,
  connected,
}: {
  crewSize: number;
  liraEnabled: boolean;
  flagOn: boolean;
  connected: boolean;
}): "ready" | null {
  return crewSize > 0 && liraEnabled && flagOn && connected ? "ready" : null;
}

/** Only links to the worker app's own screens are ever shown to a supervisor. */
export function isSafeWorkerLiraHref(href: string): boolean {
  return /^\/m(\/[a-z-]+)*$/.test(href);
}

/** A location fix may be at most this old when Confirm sends it. */
export const LIRA_FIX_MAX_AGE_MS = 120_000;
/** The worst accuracy a crew clock-in from Lira accepts, in metres (owner decision 1). */
export const LIRA_MAX_ACCURACY_M = 100;

/** Epoch milliseconds between 2020 and 2100. */
const epochMs = z
  .number()
  .int()
  .min(Date.UTC(2020, 0, 1))
  .max(Date.UTC(2100, 0, 1));

/**
 * The supervisor's location, taken by the panel at Confirm on a card that needs it (slice
 * L2.21). Strict: nothing else rides along. The fix is at most 2 minutes old by the phone's own
 * clock, and never older than the moment it was sent.
 */
export const liraLocationContextSchema = z
  .object({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
    accuracyM: z
      .number()
      .min(0)
      .max(
        LIRA_MAX_ACCURACY_M,
        "Your location isn't accurate enough. Move into the open and try again.",
      ),
    fixAt: epochMs,
    deviceTime: epochMs,
  })
  .strict()
  .refine(
    (v) => v.deviceTime - v.fixAt <= LIRA_FIX_MAX_AGE_MS && v.fixAt - v.deviceTime <= 5_000,
    "That location is too old. Try again.",
  );

export type LiraLocationContext = z.infer<typeof liraLocationContextSchema>;

/** How far the phone's clock may be from the server's at Confirm (security review L3). */
export const LIRA_DEVICE_CLOCK_SKEW_MS = 5 * 60_000;

/**
 * Checked on the server at Confirm: a fix whose phone clock is more than 5 minutes from the
 * server's is refused, so an old or replayed fix with a matching device time can't pass.
 */
export function liraDeviceTimeCurrent(
  context: Pick<LiraLocationContext, "deviceTime">,
  now: number,
): boolean {
  return Math.abs(context.deviceTime - now) <= LIRA_DEVICE_CLOCK_SKEW_MS;
}

export const LIRA_DEVICE_CLOCK_MESSAGE =
  "Your phone's clock is more than 5 minutes out. Set it to automatic time and try again.";

export const confirmSupervisorCardSchema = z
  .object({
    token: z.string().regex(LIRA_CARD_TOKEN, "That card can't be confirmed."),
    context: liraLocationContextSchema.optional(),
  })
  .strict();

export const LIRA_COPY = {
  off: "Lira is off for your company. The owner can turn it on in Settings > Company.",
  notConnected: "Lira isn't connected yet. Your company can keep using every screen as usual.",
  failed: "Lira couldn't answer just now. Try again in a minute.",
} as const;
