import "server-only";

import { formatNaira } from "@/lib/money";

/**
 * Cleans a read's result before the model sees it (docs/LIRA_STAGE_1.md decision 8).
 *
 * - **Personal numbers hidden.** A text value under a key that names a NIN, BVN, PIN, RSA PIN,
 *   bank account number, password, token, secret or ciphertext becomes "[hidden]", whatever it
 *   holds, unless the key says it is already masked (`masked`, `last4`). Counts and flags under
 *   such keys ("workersWithoutNin": 3) are kept: they are numbers, not personal data.
 * - **Money formatted.** A whole-kobo value under a key ending in `kobo` becomes naira text with
 *   `formatNaira()` and the key loses its suffix (`netKobo` → `net`), so the model quotes money
 *   and never adds it up (rule 1: format only at the edge; this is the edge).
 * - **Bounded.** The JSON is cut to `MAX_RESULT_CHARS` with a note to open the screen.
 */

export const MAX_RESULT_CHARS = 12_000;
export const HIDDEN = "[hidden]";

const SENSITIVE_WORDS = new Set([
  "nin",
  "bvn",
  "pin",
  "password",
  "token",
  "secret",
  "ciphertext",
  "enc",
  "iban",
]);

/** `accountNumberEnc` → ["account", "number", "enc"]. */
function words(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

export function isSensitiveKey(key: string): boolean {
  const w = words(key);
  if (w.includes("masked") || w.includes("last4") || w.includes("mask")) return false;
  if (w.some((part) => SENSITIVE_WORDS.has(part))) return true;
  const joined = w.join("_");
  return /(^|_)account_(number|no|num)(_|$)/.test(joined) || /(^|_)rsa(_|$)/.test(joined);
}

function isKoboKey(key: string): boolean {
  return /kobo$/i.test(key);
}

function koboKeyName(key: string): string {
  const stripped = key.replace(/_?kobo$/i, "");
  return stripped.length > 0 ? stripped : key;
}

function asKobo(value: unknown): bigint | null {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isSafeInteger(value)) return BigInt(value);
  if (typeof value === "string" && /^-?\d{1,18}$/.test(value)) return BigInt(value);
  return null;
}

function cleanValue(value: unknown, key: string | null, depth: number): unknown {
  if (depth > 12) return "[too deep]";
  if (value === null || value === undefined) return value ?? null;
  if (
    key !== null &&
    isSensitiveKey(key) &&
    typeof value !== "number" &&
    typeof value !== "boolean"
  ) {
    return HIDDEN;
  }
  if (key !== null && isKoboKey(key)) {
    const kobo = asKobo(value);
    if (kobo !== null) return formatNaira(kobo);
  }
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Uint8Array || value instanceof ArrayBuffer) return "[binary]";
  if (Array.isArray(value)) return value.map((item) => cleanValue(item, null, depth + 1));
  if (value instanceof Map) return cleanValue(Object.fromEntries(value), key, depth);
  if (value instanceof Set) return cleanValue([...value], key, depth);
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    const entries = Object.entries(value as Record<string, unknown>);
    const taken = new Set(entries.map(([k]) => k));
    for (const [k, v] of entries) {
      let name = k;
      if (isKoboKey(k) && asKobo(v) !== null) {
        const renamed = koboKeyName(k);
        if (!taken.has(renamed)) name = renamed;
      }
      out[name] = cleanValue(v, k, depth + 1);
    }
    return out;
  }
  if (typeof value === "function" || typeof value === "symbol") return undefined;
  return value;
}

/** The result as the model may see it: personal numbers hidden, money formatted, bounded. */
export function cleanResult(value: unknown): unknown {
  const cleaned = cleanValue(value, null, 0);
  const json = JSON.stringify(cleaned) ?? "null";
  if (json.length <= MAX_RESULT_CHARS) return cleaned;
  return {
    partial: true,
    note: "Only the first part of this answer fits here. Say so, and point the person to the screen for the rest.",
    json: json.slice(0, MAX_RESULT_CHARS),
  };
}
