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
 *   A key naming a place (`location`, `position`, `geo`, `point`) hides anything but a flag or a
 *   whole count, and a PostGIS value (`POINT(…)`, hex well-known binary) is hidden under any key.
 * - **Contact details inside text hidden** (slice L2.9 and its review). People type phone numbers,
 *   email addresses and ID numbers into names, notes and reasons. After NFKC normalisation, an
 *   email address, an RSA PIN (`PEN` and 12 digits) or a run of 10 or 11 digits (12 or 13 with
 *   234 first, or more than 13) with spaces, dots, dashes, brackets or slashes between them
 *   becomes "[hidden]" in place; letters right before the digits don't protect them. Ids, ISO
 *   dates and naira amounts are set aside during the scan, and a list of short equal groups
 *   ("1001 1002 1003") is kept.
 * - **Long whole numbers hidden.** A 10- to 13-digit whole number is hidden unless its key names
 *   kobo, a count or an amount.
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
  "long",
  "latitude",
  "longitude",
  "latlng",
  "lnglat",
  "coords",
  "coordinate",
  "coordinates",
  "geom",
  "geog",
  "geopoint",
  "geojson",
  "wkt",
  "gps",
]);

/**
 * Words naming a place (slice L2.9 review L1): any text, list or object under them is hidden.
 * A flag or a whole count is kept ("locationConsent": true, "no_location": 2): a coordinate is
 * never a whole number.
 */
const PLACE_WORDS = new Set(["location", "position", "geo", "point"]);

/** Words naming a count or an amount: a long whole number under them is not a personal number. */
const AMOUNT_WORDS = new Set([
  "count",
  "total",
  "amount",
  "sum",
  "minutes",
  "seconds",
  "ms",
  "tokens",
  "bytes",
  "size",
]);

/** An email address inside text. */
const EMAIL_IN_TEXT = /[^\s@<>()[\]"',;:]+@[^\s@<>()[\]"',;:]+\.[A-Za-z]{2,}/g;
/** A pension PIN (RSA PIN): PEN and 12 digits, inside any text. */
const RSA_PIN_IN_TEXT = /\bPEN\s*-?\d{12}(?!\d)/gi;
/**
 * A run of digits inside text with phone-style separators between them (spaces, dots, dashes,
 * brackets, slashes), not right after another digit. Letters before it don't protect it
 * ("NIN12345678901", "a/c0123456789"). Whether it is hidden depends on how many digits it holds.
 */
const DIGIT_RUN = /(?<!\d)\+?\(?\d(?:[\s.\-()/]{0,2}\d)+\)?/g;
/** Kept out of the digit scan and put back: ids, ISO dates and times, naira amounts. */
const PROTECTED_IN_TEXT =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d{4}-\d{2}-\d{2}(?:T[\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)?|₦\s?[\d,]+(?:\.\d{1,2})?/gi;
/** A PostGIS value: well-known text, or hex well-known binary. */
const POSTGIS_VALUE =
  /^\s*(?:SRID=\d+;\s*)?(?:POINT|LINESTRING|POLYGON|MULTI\w+|GEOMETRYCOLLECTION)\s*Z?M?\s*\(|^(?:00|01)[0-9A-Fa-f]{40,}$/i;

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

export function isPlaceKey(key: string): boolean {
  return words(key).some((part) => PLACE_WORDS.has(part));
}

function isAmountKey(key: string): boolean {
  return isKoboKey(key) || words(key).some((part) => AMOUNT_WORDS.has(part));
}

/**
 * Whether a run of digits is a personal number: 10 or 11 digits (an account number, a phone, a
 * NIN or BVN), or 12 or 13 starting 234 (a phone with the country code). A list whose groups are
 * all the same length, two to six digits ("1001 1002 1003"), is a list, not a number. A longer
 * run that isn't such a list is hidden too: it may be two numbers written side by side.
 */
function isPersonalDigitRun(run: string): boolean {
  const digits = run.replace(/\D/g, "");
  const groups = run.split(/[^\d]+/).filter(Boolean);
  const first = groups[0]?.length ?? 0;
  const list =
    groups.length >= 3 && first >= 2 && first <= 6 && groups.every((g) => g.length === first);
  if (list) return false;
  return (
    digits.length === 10 ||
    digits.length === 11 ||
    ((digits.length === 12 || digits.length === 13) && digits.startsWith("234")) ||
    digits.length > 13
  );
}

const MARK_OPEN = "";
const MARK_CLOSE = "";

/** An index as letters (a, b, … z, ba …), so a placeholder holds no digit. */
function letters(n: number): string {
  let out = "";
  let i = n;
  do {
    out = String.fromCharCode(97 + (i % 26)) + out;
    i = Math.floor(i / 26);
  } while (i > 0);
  return out;
}

/**
 * Email addresses, RSA PINs and personal numbers inside a text, hidden; the rest kept. The text
 * is NFKC-normalised first (fullwidth digits read as digits). Ids, ISO dates and naira amounts
 * are set aside during the digit scan and put back. Text with nothing to hide comes back exactly
 * as it was.
 */
export function hideContactsInText(text: string): string {
  const normal = text.normalize("NFKC");
  const kept: string[] = [];
  const marked = normal.replace(PROTECTED_IN_TEXT, (m) => {
    kept.push(m);
    return `${MARK_OPEN}${letters(kept.length - 1)}${MARK_CLOSE}`;
  });
  let changed = false;
  const hide = () => {
    changed = true;
    return HIDDEN;
  };
  const scanned = marked
    .replace(EMAIL_IN_TEXT, hide)
    .replace(RSA_PIN_IN_TEXT, hide)
    .replace(DIGIT_RUN, (run) => (isPersonalDigitRun(run) ? hide() : run));
  if (!changed) return text;
  return scanned.replace(
    new RegExp(`${MARK_OPEN}([a-z]+)${MARK_CLOSE}`, "g"),
    (_m, code: string) => {
      let n = 0;
      for (const ch of code) n = n * 26 + (ch.charCodeAt(0) - 97);
      return kept[n] ?? "";
    },
  );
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
  // A place: anything but a flag or a whole count (review L1).
  if (
    key !== null &&
    isPlaceKey(key) &&
    typeof value !== "boolean" &&
    !(typeof value === "number" && Number.isSafeInteger(value))
  ) {
    return HIDDEN;
  }
  // A 10- to 13-digit whole number is a phone, an account or an ID number, unless it is a count
  // or an amount by its key (review L2).
  if (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    Math.abs(value) >= 1_000_000_000 &&
    Math.abs(value) < 10_000_000_000_000 &&
    !(key !== null && isAmountKey(key))
  ) {
    return HIDDEN;
  }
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
    // A PostGIS value (well-known text or hex binary) is a place, under any key (review L1).
    if (POSTGIS_VALUE.test(value)) return HIDDEN;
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

/**
 * One sentence as the model may see it (slice L2.20, security review L2): a card's summary, a
 * card's or read's refusal, a mutation's message. The same in-text filter as a read's strings
 * (`cleanResult`): emails, phone, account and ID numbers, RSA PINs and PostGIS values hidden;
 * names, dates, staff IDs, ids and naira amounts kept.
 */
export function cleanModelText(text: string): string {
  const cleaned = cleanValue(text, null, 0);
  return typeof cleaned === "string" ? cleaned : HIDDEN;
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
