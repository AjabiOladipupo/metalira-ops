import { DIGIT_RUN, digitCount, scanOutsideProtected } from "../text-numbers";

/**
 * Strips personal data and secrets from Sentry events before they leave the process (rule 9).
 * Shared by the browser and server Sentry configs, so it must stay free of Node-only imports.
 */

export const FILTERED = "[Filtered]";

/**
 * Request headers that never leave the process. Any header whose name passes `isSensitiveKey`
 * (for example `x-supabase-auth` or `x-api-token`) is filtered too.
 */
const SENSITIVE_HEADERS = new Set([
  "authorization",
  "cookie",
  "set-cookie",
  "proxy-authorization",
  "apikey",
  "x-debug-token",
  "x-api-key",
  "monnify-signature",
  // Webhook signatures and shared secrets from any provider, including a stale Flutterwave
  // dashboard still posting here; the pattern below catches `*-signature` and `*-hash` too.
  "verif-hash",
  // A confirmed Lira card's arm token (src/lib/lira-card-scope.ts): server-only, never reported.
  "x-metalira-lira-card",
  // Client IP and location. Location is collected only with recorded consent (rule 9).
  "forwarded",
  "x-real-ip",
  "x-client-ip",
  "true-client-ip",
  "cf-connecting-ip",
  "cf-ipcountry",
]);

/**
 * Header name patterns that carry client IP or location (`*-forwarded-for`, `x-vercel-ip-*`) or a
 * webhook signature or shared secret (`*-signature`, `*-hash`).
 */
const SENSITIVE_HEADER_PATTERN = /(forwarded-for$|^x-vercel-ip-|^x-geo-|(^|-)(signature|hash)$)/;

/** Key parts (snake_case after splitting camelCase) that mark a value as sensitive. */
const SENSITIVE_KEY =
  /(^|_)(nin|bvn|pin|pin_hash|rsa_pin|password|passwd|passcode|secret|token|token_hash|api_key|apikey|auth|authorization|cookie|account_number|account_no|bank_account|nuban|otp)(_|$)/;

/** Encrypted columns end in `_enc` and are never sent, even as ciphertext. */
const ENCRYPTED_KEY = /_enc$/;

/** Keys whose value is a URL: the query string is stripped, as it can carry filters and tokens. */
const URL_KEY = /^(url|http_url|url_full|http_target|from|to|href)$/;

/** Keys whose value is a bare query string: dropped entirely. */
const QUERY_KEY = /^(query|query_string|http_query|url_query)$/;

/**
 * RSA PIN: `PEN` followed by 12 digits, with or without separators ("PEN 1234 5678 9012"). Matched
 * before digit runs so the prefix goes too.
 */
const RSA_PIN = /PEN[\s.\-/]{0,2}(?:\d[\s.\-/]{0,2}){11}\d(?!\d)/gi;

/** A run with this many digits or more is a personal number (NUBAN, NIN, BVN, phone) or longer. */
const LONG_NUMBER_DIGITS = 10;

/**
 * Personal numbers in free text such as error messages and breadcrumbs (slice 9.0, security
 * review L3): RSA PINs and runs of 10 or more digits, written together or with spaces, dots,
 * dashes, brackets or slashes between them ("0123 456 789", "+234 803 123 4567"), as Lira's result
 * cleaner reads them (src/lib/text-numbers.ts). Fullwidth digits count (NFKC). Ids, ISO dates and
 * naira amounts are set aside first, so a UUID, "2026-12-11" or "₦1,234,567.00" stays. Text with
 * nothing to hide comes back exactly as it was.
 */
function scrubNumbers(text: string): string {
  let changed = false;
  const hide = () => {
    changed = true;
    return FILTERED;
  };
  const scanned = scanOutsideProtected(text.normalize("NFKC"), (marked) =>
    marked
      .replace(RSA_PIN, hide)
      .replace(DIGIT_RUN, (run) => (digitCount(run) >= LONG_NUMBER_DIGITS ? hide() : run)),
  );
  return changed ? scanned : text;
}

/**
 * Runs of 64 or more hex characters: raw invite tokens (`/m/invite/<64 hex>`, slice 1.9), token
 * hashes and other key material. The token sits in the URL path, so stripping query strings is not
 * enough. Trace ids (32) and span ids (16) are shorter and stay. A run glued to other hex (such as
 * `%22<token>` in an encoded header) is redacted whole.
 */
const HEX_SECRET = /(?<![0-9a-f])[0-9a-f]{64,}(?![0-9a-f])/gi;

/**
 * FP.3: the solo bank-change cancel link, `/bank-change/cancel/<uuid>.<secret>`. Anyone holding it
 * can cancel the change and sign the owner out, so the whole path segment goes wherever it
 * appears (URLs, breadcrumbs, transaction and span names, headers), and so does a bare token.
 */
const CANCEL_LINK_PATH = /(\/bank-change\/cancel\/)[^\s/?#"'<>&]+/gi;
/**
 * Slice 8.5: a project phase's client accept link, `/phase-review/accept/<uuid>.<secret>`. Anyone
 * holding it can sign the phase off for the client, so the whole path segment goes too.
 */
const REVIEW_LINK_PATH = /(\/phase-review\/accept\/)[^\s/?#"'<>&]+/gi;
/**
 * Slice 2.2b: a job offer's link, `/letter/<uuid>.<secret>`. With it and the address it was sent to, anyone
 * reads the offer and can answer it.
 */
const OFFER_LINK_PATH = /(\/letter\/)[^\s/?#"'<>&]+/gi;
/**
 * Slice AP.1 (security review M1): an admin portal invite, `/admin/join/<43 base64url>`. Anyone
 * holding it could make the invited address's login, so the whole path segment goes too.
 */
const ADMIN_JOIN_PATH = /(\/admin\/join\/)[^\s/?#"'<>&]+/gi;
/**
 * Slice ID.1: the code on an ID card, `/id/<26 letters and digits>`. Whoever holds it sees the
 * card, and an error report must never say which card somebody scanned.
 */
const ID_CARD_PATH = /(\/id\/)[a-z2-7]{26}(?![a-z0-9])/gi;
const CANCEL_TOKEN =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/gi;

/**
 * L2.20: Lira's query draft link carries the draft's wording, its expiry and its signature in the
 * URL fragment (`#query-draft=<draft>.<exp>.<sig>`). Browsers never send a fragment to the server,
 * but Sentry's navigation breadcrumbs (`from`, `to`) and the browser's request.url do hold it, so
 * everything after the name goes, wherever it appears.
 */
const QUERY_DRAFT_FRAGMENT = /(#query-draft=)[^\s"'<>]*/gi;

/**
 * Slice 14.5: where a person's phone alerts go. Whoever holds the address can send to that phone, so
 * everything after a push service's host goes.
 */
const PUSH_ADDRESS =
  /(https:\/\/(?:fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com)\/)[^\s"'<>]+/gi;

/**
 * Removes path tokens (the cancel link, the phase accept link, an admin invite link, an
 * ID card's code, a query draft fragment, a phone alert's address) from any
 * string, SDK metadata included.
 */
export function scrubPathTokens(text: string): string {
  return text
    .replace(CANCEL_LINK_PATH, `$1${FILTERED}`)
    .replace(REVIEW_LINK_PATH, `$1${FILTERED}`)
    .replace(OFFER_LINK_PATH, `$1${FILTERED}`)
    .replace(ADMIN_JOIN_PATH, `$1${FILTERED}`)
    .replace(ID_CARD_PATH, `$1${FILTERED}`)
    .replace(CANCEL_TOKEN, FILTERED)
    .replace(QUERY_DRAFT_FRAGMENT, `$1${FILTERED}`)
    .replace(PUSH_ADDRESS, `$1${FILTERED}`);
}

/** Email addresses in free text. */
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

/**
 * The query string of a URL or path inside free text, such as a span description
 * (`GET https://x.supabase.co/rest/v1/people?email=eq.a`). Keeps everything up to the `?`.
 */
const URL_QUERY = /((?:[a-z][a-z0-9+.-]*:\/\/|\/)[^\s?#"'<>]*)\?[^\s#"'<>]*/gi;

const MAX_DEPTH = 8;

export function normaliseKey(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^a-zA-Z0-9]+/g, "_")
    .toLowerCase();
}

export function isSensitiveKey(key: string): boolean {
  const k = normaliseKey(key);
  return SENSITIVE_KEY.test(k) || ENCRYPTED_KEY.test(k);
}

export function scrubText(text: string): string {
  return scrubNumbers(
    scrubPathTokens(text)
      .replace(HEX_SECRET, FILTERED)
      .replace(URL_QUERY, `$1?${FILTERED}`)
      .replace(EMAIL, FILTERED),
  );
}

/**
 * An error for a server log line (slice 9.0, security review L2): its name, its code when it has
 * one, and its message through scrubText, so a database message that echoes an account number,
 * a phone or an email address never reaches the logs. Logs never carry the error object itself.
 */
export function errorSummary(error: unknown): string {
  if (!(error instanceof Error)) return "unknown error";
  const code = (error as { code?: unknown }).code;
  const codePart =
    typeof code === "string" && /^[A-Za-z0-9_.-]{1,40}$/.test(code) ? ` [${code}]` : "";
  return `${error.name}${codePart}: ${scrubText(error.message).slice(0, 300)}`;
}

/**
 * Redacts tokens in the path (invite links: `/m/invite/<token>`) and strips the query string, which
 * can carry tokens (password reset links) and filters.
 */
export function scrubUrl(url: string): string {
  const path = scrubPathTokens(url).replace(HEX_SECRET, FILTERED);
  const q = path.indexOf("?");
  return q === -1 ? path : `${path.slice(0, q)}?${FILTERED}`;
}

/**
 * Returns a copy of `value` with sensitive keys replaced, URL-valued keys stripped of their query
 * string and query-valued keys dropped. With `text` on (the default), free text inside strings is
 * redacted too; turn it off for SDK metadata such as trace ids.
 */
export function scrubValue(value: unknown, { text = true } = {}, depth = 0): unknown {
  // Path tokens go even from SDK metadata: a transaction name or span can carry the cancel link.
  if (typeof value === "string") return text ? scrubText(value) : scrubPathTokens(value);
  if (value === null || typeof value !== "object") return value;
  if (depth >= MAX_DEPTH) return FILTERED;
  if (Array.isArray(value)) return value.map((item) => scrubValue(item, { text }, depth + 1));

  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    const k = normaliseKey(key);
    if (isSensitiveKey(key) || (QUERY_KEY.test(k) && inner != null && inner !== "")) {
      out[key] = FILTERED;
    } else if (URL_KEY.test(k) && typeof inner === "string") {
      out[key] = scrubUrl(text ? scrubText(inner) : inner);
    } else {
      out[key] = scrubValue(inner, { text }, depth + 1);
    }
  }
  return out;
}

function isSensitiveHeader(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    SENSITIVE_HEADERS.has(lower) || SENSITIVE_HEADER_PATTERN.test(lower) || isSensitiveKey(name)
  );
}

/** Headers whose value is a URL of the page the request came from, which can hold an invite token. */
const URL_HEADERS = new Set(["referer", "referrer", "next-url"]);

function scrubHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase();
    if (isSensitiveHeader(name)) out[name] = FILTERED;
    else if (URL_HEADERS.has(lower) && typeof value === "string") out[name] = scrubUrl(value);
    // Other headers (such as Next's encoded router state) can still carry the path's token.
    else
      out[name] =
        typeof value === "string" ? scrubPathTokens(value).replace(HEX_SECRET, FILTERED) : value;
  }
  return out;
}

type Data = Record<string, unknown>;

/** The parts of a Sentry event this scrubber touches. Structural, so it accepts ErrorEvent and TransactionEvent. */
type ScrubbableEvent = {
  message?: string;
  transaction?: string;
  logentry?: { message?: string; params?: unknown[] };
  request?: {
    url?: string;
    query_string?: unknown;
    cookies?: unknown;
    headers?: Record<string, string>;
    data?: unknown;
    env?: unknown;
  };
  user?: unknown;
  extra?: Data;
  contexts?: Data;
  tags?: Data;
  exception?: {
    values?: Array<{
      value?: string;
      mechanism?: { data?: Data };
      stacktrace?: { frames?: Array<{ vars?: Data }> };
    }>;
  };
  breadcrumbs?: Array<{ message?: string; data?: Data }>;
  spans?: Array<{ description?: string; data?: Data }>;
};

export function scrubEvent<E extends ScrubbableEvent>(event: E): E {
  if (event.message) event.message = scrubText(event.message);
  if (event.transaction) event.transaction = scrubUrl(scrubText(event.transaction));
  if (event.logentry) {
    const { message, params } = event.logentry;
    if (message) event.logentry.message = scrubText(message);
    if (params) event.logentry.params = scrubValue(params) as unknown[];
  }

  const request = event.request;
  if (request) {
    delete request.cookies;
    delete request.env;
    // Bodies arrive as raw strings (JSON, urlencoded, multipart) that key scrubbing cannot reach,
    // and they hold passwords, PINs and identity numbers. Never send them.
    delete request.data;
    if (request.query_string !== undefined) request.query_string = FILTERED;
    if (request.url) request.url = scrubUrl(request.url);
    if (request.headers) request.headers = scrubHeaders(request.headers);
  }

  // sendDefaultPii is off, but keep only an id if anything sets a user.
  if (event.user && typeof event.user === "object" && "id" in event.user) {
    event.user = { id: (event.user as { id: unknown }).id };
  } else if (event.user) {
    delete event.user;
  }

  if (event.extra) event.extra = scrubValue(event.extra) as Data;
  // Contexts and tags hold SDK metadata (trace and span ids), so scrub by key only.
  if (event.contexts) event.contexts = scrubValue(event.contexts, { text: false }) as Data;
  if (event.tags) event.tags = scrubValue(event.tags, { text: false }) as Data;

  for (const exception of event.exception?.values ?? []) {
    if (exception.value) exception.value = scrubText(exception.value);
    if (exception.mechanism?.data) {
      exception.mechanism.data = scrubValue(exception.mechanism.data) as Data;
    }
    // Local variables (only present if includeLocalVariables is ever turned on) are never sent.
    for (const frame of exception.stacktrace?.frames ?? []) delete frame.vars;
  }

  for (const crumb of event.breadcrumbs ?? []) {
    if (crumb.message) crumb.message = scrubText(crumb.message);
    if (crumb.data) crumb.data = scrubValue(crumb.data) as Data;
  }

  for (const span of event.spans ?? []) {
    if (span.description) span.description = scrubText(span.description);
    if (span.data) span.data = scrubValue(span.data) as Data;
  }

  return event;
}
