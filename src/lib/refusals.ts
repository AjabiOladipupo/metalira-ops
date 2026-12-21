/**
 * Plain refusals (slice 11.0, docs/PHASE_11.md): every refusal code the database raises
 * (MLxxx, the SQLSTATE of a `raise exception ... using errcode`) says three things in plain words:
 * why it was refused, who can do it (when anyone can) and what to do next.
 *
 * This is the one map. The per-area maps (team, owners, admin portal, sites, rotations and the
 * rest) read from it. `mutate()` uses it instead of "The change was not saved." when the code is
 * known; a code that isn't here keeps the generic sentence. A unit test reads every code raised in
 * `supabase/migrations` and fails when one has no entry, so a new refusal can't ship without words.
 *
 * Wording rules (docs/DESIGN_SYSTEM.md voice): sentence case, plain words, no emoji, no name or
 * number of a record, and nothing that says whether a record the person can't see exists. Where a
 * code is deliberately generic in the database (a link that can't be used, "no company with that
 * link"), the words stay generic too.
 */

import { AR_BV } from "./refusal-text/ar-bv";
import { CC_DX } from "./refusal-text/cc-dx";
import { FK_KP } from "./refusal-text/fk-kp";
import { LB_OW } from "./refusal-text/lb-ow";
import { PA_PX } from "./refusal-text/pa-px";
import { QY_SX } from "./refusal-text/qy-sx";
import { TA_YA } from "./refusal-text/ta-ya";
import type { RefusalEntries, RefusalEntry } from "./refusal-text/types";

export type { RefusalEntry } from "./refusal-text/types";

/** The parts of one refusal. `who` is empty when no one in particular can do it. */
export interface PlainRefusal {
  readonly why: string;
  readonly who: string;
  readonly next: string;
}

/** The sentence a screen shows when a refusal has no entry. */
export const GENERIC_REFUSAL = "The change was not saved.";

const CODE_PATTERN = /^ML[A-Z0-9]{3}$/;

function merge(...parts: RefusalEntries[]): Readonly<Record<string, RefusalEntry>> {
  const out: Record<string, RefusalEntry> = {};
  for (const part of parts) {
    for (const [code, entry] of Object.entries(part)) {
      if (code in out) throw new Error(`Refusal ${code} is written twice.`);
      out[code] = entry;
    }
  }
  return out;
}

/** Every known refusal code with its three parts: why, who can do it, what to do next. */
export const REFUSALS: Readonly<Record<string, RefusalEntry>> = merge(
  AR_BV,
  CC_DX,
  FK_KP,
  LB_OW,
  PA_PX,
  QY_SX,
  TA_YA,
);

/**
 * Codes raised for a reason that never reaches a person's screen as a refusal of their own
 * action (they guard rows that only the database writes, or are shown by their own screen).
 * Kept explicit: the unit test allows no entry for these and for nothing else.
 */
export const REFUSALS_NEVER_SHOWN: Readonly<Record<string, string>> = {};

function sentence(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/** True for the shape of one of our refusal codes: ML and three letters or digits. */
export function isRefusalCode(code: unknown): code is string {
  return typeof code === "string" && CODE_PATTERN.test(code);
}

/** The three parts for a code, or null when the code isn't known. */
export function plainRefusal(code: string | null | undefined): PlainRefusal | null {
  if (!code) return null;
  const entry = REFUSALS[code];
  if (!entry) return null;
  const [why, who, next] = entry;
  return { why: sentence(why), who: sentence(who), next: sentence(next) };
}

/** The refusal as one message: why, then who can do it, then what to do next. Null when unknown. */
export function refusalText(code: string | null | undefined): string | null {
  const parts = plainRefusal(code);
  if (!parts) return null;
  return [parts.why, parts.who, parts.next].filter(Boolean).join(" ");
}

/** The message for a code, or `fallback` (the generic sentence by default) when unknown. */
export function refusalMessage(
  code: string | null | undefined,
  fallback: string = GENERIC_REFUSAL,
): string {
  return refusalText(code) ?? fallback;
}

/**
 * The refusal code on an error, found on the error or anywhere down its `cause` chain (a spec
 * may wrap the database's error). Null when there isn't one of ours.
 */
export function refusalCodeOf(error: unknown): string | null {
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current && typeof current === "object"; depth += 1) {
    const { code } = current as { code?: unknown };
    if (isRefusalCode(code)) return code;
    current = (current as { cause?: unknown }).cause;
  }
  return null;
}

/**
 * A per-area map's words, read from the central map: `codes` names the refusals the area handles
 * and `overrides` keeps a sentence that is more exact than the shared one for a code several
 * areas raise (MLPT patrol rounds and project tasks, for example). A code that is neither known
 * nor overridden is a mistake in the area's list, so it throws when the module loads.
 */
export function refusalTexts(
  codes: readonly string[],
  overrides: Readonly<Record<string, string>> = {},
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const code of codes) {
    const text = overrides[code] ?? refusalText(code);
    if (!text) throw new Error(`Refusal ${code} has no plain words in src/lib/refusals.ts.`);
    out[code] = text;
  }
  return out;
}

/** The same for maps that also name the form field a refusal belongs under. */
export function fieldedRefusals(
  fields: Readonly<Record<string, string | null>>,
  overrides: Readonly<Record<string, string>> = {},
): Record<string, { message: string; field?: string }> {
  const out: Record<string, { message: string; field?: string }> = {};
  for (const [code, field] of Object.entries(fields)) {
    const message = overrides[code] ?? refusalText(code);
    if (!message) throw new Error(`Refusal ${code} has no plain words in src/lib/refusals.ts.`);
    out[code] = field ? { message, field } : { message };
  }
  return out;
}
