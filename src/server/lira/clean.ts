import "server-only";

import { formatNaira } from "@/lib/money";

/**
 * Cleans a read's result before the model sees it (docs/LIRA_STAGE_1.md decision 8).
 *
 * - **Personal data hidden.** A text value under a key that names a NIN, BVN, PIN, RSA PIN, TIN,
 *   NHF number, bank account, phone, email, date of birth, password, token, secret or ciphertext
 *   becomes "[hidden]", whatever it holds. A key that says it is masked (`masked`, `last4`) keeps
 *   its value only if it looks masked (dots or stars and at most 4 digits). Any 10- or 11-digit
 *   string (the length of a NIN, BVN, NUBAN or phone number) is hidden under any key. Counts and
 *   flags under such keys ("workersWithoutNin": 3) are kept: they are not personal data.
 * - **Locations and selfies hidden** (slice L2.9). A value under a key that names coordinates
 *   (`lat`, `lng`, `latitude`, `longitude`, `coords`, `geom`, `gps`...) becomes "[hidden]" whatever
 *   it holds, numbers included: a coordinate is a number. A text value under a key naming a selfie
 *   (its storage path) is hidden; a count of selfies ("noSelfie": 2) is kept.
 * - **Contact details inside text hidden** (slice L2.9). People type phone numbers and email
 *   addresses into names, notes and reasons; an email address or a 10- to 13-digit number inside
 *   any text becomes "[hidden]" there, so free text can't carry them to the model.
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
  "nins",
  "bvns",
  "tin",
  "nhf",
  "nuban",
  "acct",
  "phone",
  "phones",
  "mobile",
  "email",
  "emails",
  "dob",
  "birth",
  "selfie",
  "selfies",
]);

/** Words naming a coordinate: hidden whatever the value, numbers included (slice L2.9). */
const COORDINATE_WORDS = new Set([
  "lat",
  "lng",
  "lon",
  "latitude",
  "longitude",
  "coords",
  "coordinates",
  "geom",
  "geog",
  "geopoint",
  "gps",
]);

/** An email address inside text. */
const EMAIL_IN_TEXT = /[^\s@<>()[\]"',;:]+@[^\s@<>()[\]"',;:]+\.[A-Za-z]{2,}/g;
/** A phone-like run of digits inside text (not part of a longer word, an id or a date). */
const NUMBER_IN_TEXT = /(?<![\w-])\+?\d[\d\s-]{8,13}\d(?![\w-])/g;

const MASK_WORDS = new Set(["masked", "mask", "last4"]);
const LOOKS_MASKED = /^[•*xX\s-]*\d{0,4}$/;
const PERSONAL_NUMBER = /^\+?\d[\d\s-]{8,13}\d$/;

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
  if (w.some((part) => MASK_WORDS.has(part))) return false;
  if (w.some((part) => SENSITIVE_WORDS.has(part))) return true;
  const joined = w.join("_");
  return (
    /(^|_)account_(number|no|num)(_|$)/.test(joined) ||
    /(^|_)bank_account(_|$)/.test(joined) ||
    /(^|_)rsa(_|$)/.test(joined)
  );
}

export function isCoordinateKey(key: string): boolean {
  return words(key).some((part) => COORDINATE_WORDS.has(part));
}

/** Email addresses and phone-length numbers inside a text, hidden; the rest kept. */
export function hideContactsInText(text: string): string {
  return text.replace(EMAIL_IN_TEXT, HIDDEN).replace(NUMBER_IN_TEXT, (run) => {
    const digits = run.replace(/[\s+-]/g, "");
    return digits.length >= 10 && digits.length <= 13 ? HIDDEN : run;
  });
}

function isMaskKey(key: string): boolean {
  return words(key).some((part) => MASK_WORDS.has(part));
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
  if (key !== null && isCoordinateKey(key)) return HIDDEN;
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
  if (typeof value === "string") {
    if (key !== null && isMaskKey(key)) return LOOKS_MASKED.test(value) ? value : HIDDEN;
    const digits = value.replace(/[\s-]/g, "");
    if (PERSONAL_NUMBER.test(value) && /^\+?\d{10,13}$/.test(digits)) return HIDDEN;
    return hideContactsInText(value);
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
