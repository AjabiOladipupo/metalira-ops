/**
 * Slice 3.4 (shared clock-in tablet): what the tablet and the server agree on. Isomorphic: no React,
 * no server code. The tablet keeps no staff ID or PIN in the clear: both are sealed to the server's key
 * for that tablet (envelope.ts) before they are saved in the queue.
 */

export const TABLET_PATH = "/m/tablet";
/** The tablet's secret: an HttpOnly cookie, so no script on the tablet can read it. */
export const TABLET_COOKIE = "metalira-tablet";
export const TABLET_COOKIE_PATH = "/api/tablet";
/** Sent by the tablet's page on every call; another site can't add it without a CORS preflight. */
export const TABLET_HEADER = "x-metalira-tablet";

/** One-time codes: 8 characters with none that look alike (no 0, 1, I, L, O, U). */
export const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ";
export const CODE_LENGTH = 8;
export const CODE_MINUTES = 30;

/** A code as typed: upper case, spaces and dashes dropped. */
export function normaliseCode(value: string): string {
  return value.toUpperCase().replace(/[\s-]/g, "");
}

export function formatCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

export interface Envelope {
  /** The tablet's one-use public key (base64, uncompressed P-256 point). */
  e: string;
  /** AES-GCM nonce (base64). */
  n: string;
  /** Ciphertext and tag (base64). */
  c: string;
}

/** What is sealed: the PIN, bound to the one punch it was typed for. */
export interface Sealed {
  s: string;
  p: string;
  i: string;
  k: TabletKind;
  t: number;
}

export const ENVELOPE_INFO = "metalira-tablet-v1:";

export type TabletKind = "clock_in" | "clock_out";

export interface TabletPayload {
  envelope: Envelope;
  /** Which punches are one person's, to keep their order: a short hash, not the staff ID. */
  who: string;
  location_notice: string;
  selfie_notice: string;
  latitude: number | null;
  longitude: number | null;
  accuracy_m: number | null;
}

declare module "@/lib/offline/types" {
  interface QueuePayloads {
    tablet_punch: TabletPayload & { kind: TabletKind };
  }
}

/** The same for the same staff ID on this tablet. Deleted with its punch. */
export async function personTag(deviceId: string, staffId: string): Promise<string> {
  const bytes = new TextEncoder().encode(`${deviceId}:${staffId.trim().toLowerCase()}`);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(hash.slice(0, 4), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** What the tablet learns about itself. No worker's data is ever in it. */
export interface TabletInfo {
  deviceId: string;
  organisationId: string;
  organisationName: string;
  siteName: string;
  deviceName: string;
  /** The server's public key for this tablet (base64, uncompressed P-256 point). */
  publicKey: string;
}

/**
 * The server's answer about one punch.
 * - recorded: done.
 * - refused: never tried again; the reason is shown if the worker is still there.
 * - later: tried again (too many tries just now, or the company paused tablet clock-in).
 * - off: the tablet was switched off or is unknown: it clears itself.
 */
export type TabletReason =
  | "wrong_pin"
  | "held"
  | "locked"
  | "not_here"
  | "left"
  | "attendance_off"
  | "no_login"
  | "refused"
  | "too_many"
  | "paused";

export type TabletAnswer =
  | { result: "recorded"; recordedAt: string }
  | { result: "refused"; reason: TabletReason }
  | { result: "later"; reason: TabletReason }
  | { result: "off" }
  /** The server doesn't know this tablet: it keeps its queue and asks for a code. */
  | { result: "unknown" };

export const TABLET_MESSAGES: Record<TabletReason, string> = {
  wrong_pin: "That staff ID and PIN don't match. Try again.",
  held: "PIN sign-in is held for this staff ID. Ask HR for a new PIN.",
  locked: "Too many wrong tries for this staff ID. Wait 15 minutes, then try again.",
  not_here: "You aren't on the rota or mapped here now. Ask your supervisor.",
  left: "You can't clock in any more. Ask your supervisor.",
  attendance_off: "You don't need to clock in. Your company has switched clocking in off for you.",
  no_login: "Set your PIN first, with the invite link from your company.",
  refused: "This was not recorded. Ask your supervisor.",
  too_many: "Too many tries just now. It is saved and sent again later.",
  paused: "Tablet clock-in is switched off. It is saved and sent again later.",
};
