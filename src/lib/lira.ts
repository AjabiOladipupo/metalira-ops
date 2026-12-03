import { z } from "zod";

import { isOwner } from "@/lib/access";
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
}

/** Card tokens: the card's id and a random secret, `<uuid>.<43 base64url characters>`. */
export const LIRA_CARD_TOKEN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[A-Za-z0-9_-]{43}$/;

export const confirmLiraCardSchema = z.object({
  token: z.string().regex(LIRA_CARD_TOKEN, "That card can't be confirmed."),
});

export type ConfirmLiraCardResult =
  | {
      ok: true;
      message: string;
      link: LiraLink | null;
      /** Text the panel copies for the person (slice L2.8's payment reminder). */
      copy?: string;
    }
  | { ok: false; message: string };

export type AskLiraResult =
  | { ok: true; answer: string; links: LiraLink[]; cards: LiraCard[] }
  | {
      ok: false;
      code: "off" | "not_connected" | "capped" | "forbidden" | "invalid" | "failed";
      message: string;
    };

/**
 * Whether the manager shell shows the Lira button, and in which state (docs/LIRA.md). Only a
 * manager of the active company sees it. While Lira is off for the company only the owner sees it,
 * and the panel says how to turn it on; everyone else sees nothing. `null` means no button.
 */
export function liraButtonStatus({
  role,
  hasCompany,
  liraEnabled,
  connected,
}: {
  role: Role | null | undefined;
  hasCompany: boolean;
  liraEnabled: boolean;
  connected: boolean;
}): LiraStatus | null {
  if (!role || !isManagerRole(role) || !hasCompany) return null;
  if (!liraEnabled) return isOwner(role) ? "off" : null;
  return connected ? "ready" : "not_connected";
}

/** Only links to the app's own screens are ever shown. */
export function isSafeLiraHref(href: string): boolean {
  return /^\/app(\/[a-z0-9\-/]*)?(\?[a-zA-Z0-9=&_\-]*)?$/.test(href) && !href.includes("//");
}

export const LIRA_COPY = {
  off: "Lira is off for your company. The owner can turn it on in Settings > Company.",
  notConnected: "Lira isn't connected yet. Your company can keep using every screen as usual.",
  failed: "Lira couldn't answer just now. Try again in a minute.",
} as const;
