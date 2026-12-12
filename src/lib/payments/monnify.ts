/**
 * Monnify adapter for Metalira's own subscription billing (slice 9.4). Customer money never goes
 * through it (see ./provider.ts and CLAUDE.md rule 6).
 *
 * Checked against Monnify's developer documentation on 12 Dec 2026 (read through a web search of
 * developers.monnify.com and support.monnify.com; the pages themselves could not be opened from
 * the build session, so confirm each line in the live docs before going live, docs/PHASE_9.md
 * "What 9.4 built"):
 * - Webhooks (developers.monnify.com/docs/webhooks, support.monnify.com "Monnify Webhooks:
 *   Events, Security, Timeout and Idempotency"): header `monnify-signature`, a hex HMAC-SHA512 of
 *   the request body keyed with the client secret key; notifications come only from
 *   35.242.133.146 ("drop requests from a different origin"); answer 200 quickly; keep track of
 *   notifications to drop duplicates. Monnify's sample code hashes `JSON.stringify(parsedBody)`.
 *   We hash the raw body exactly as received; confirm with a captured sandbox delivery and never
 *   "fix" a mismatch by re-serialising.
 * - Auth (developers.monnify.com/docs/collections/quickstart): POST /api/v1/auth/login with
 *   `Basic base64(apiKey:secretKey)`, a bearer token for an hour.
 * - One-time checkout (developers.monnify.com/docs/collections/one-time-payment): POST
 *   /api/v1/merchant/transactions/init-transaction with amount, customerName, customerEmail,
 *   paymentReference (ours, unique per attempt), paymentDescription, currencyCode, contractCode,
 *   redirectUrl and paymentMethods (["CARD", "ACCOUNT_TRANSFER"], owner Q8); returns
 *   responseBody.checkoutUrl (valid 40 minutes) and transactionReference. An older page names
 *   the methods field `enabledPaymentMethod`: confirm in the sandbox.
 * - Verify (developers.monnify.com/docs/collections/manage-payments/verify-transactions):
 *   GET /api/v2/transactions/{transactionReference} (URL-encoded) and
 *   GET /api/v2/merchant/transactions/query?paymentReference=...; responseBody carries
 *   transactionReference, paymentReference, amountPaid, totalPayable, paymentStatus, currency,
 *   paidOn and paymentMethod. Statuses seen: PAID, PENDING, EXPIRED, FAILED; OVERPAID and
 *   PARTIALLY_PAID are expected but not confirmed. Only PAID gives value.
 * - Fees (monnify.com/pricing): local cards 1.5% capped at ₦2,000; bank transfer 1.5% capped at
 *   ₦2,000 or ₦500 flat; before VAT. Confirm in the dashboard.
 *
 * Amounts: Monnify sends naira as JSON numbers. Every response is parsed with
 * `parseProviderJson`, which keeps each number as its exact source text (no float), and amounts are
 * converted with `fromMonnifyAmount`. Requests send the amount as an exact decimal literal.
 */
import "server-only";
import { createHmac } from "node:crypto";
import { z } from "zod";
import { constantTimeEqual } from "@/lib/crypto/constant-time";
import { koboToMajorString, KOBO_PER_NAIRA, type Kobo } from "@/lib/money";
import {
  InvalidWebhookPayloadError,
  ProviderNotImplementedError,
  ProviderRequestError,
  type CreatePaymentLinkInput,
  type PaymentLink,
  type PaymentProvider,
  type PaymentProviderOptions,
  type ProviderAuditPayload,
  type ProviderCredentials,
  type TransactionStatus,
  type VerifiedTransaction,
  type VerifyTransactionInput,
  type WebhookEvent,
  type WebhookEventType,
  type WebhookVerification,
} from "./provider";

export const MONNIFY_SANDBOX_BASE_URL = "https://sandbox.monnify.com";
export const MONNIFY_LIVE_BASE_URL = "https://api.monnify.com";

/** Header Monnify sends the webhook signature in. */
export const MONNIFY_SIGNATURE_HEADER = "monnify-signature";

/**
 * Monnify's published webhook source address (developers.monnify.com/docs/webhooks and
 * support.monnify.com, checked 12 Dec 2026: "webhook notifications will only originate from
 * 35.242.133.146"). The docs don't say whether the sandbox sends from the same address: a sandbox
 * delivery from elsewhere is refused (fails closed) and the owner is told in docs/PHASE_9.md.
 */
export const MONNIFY_WEBHOOK_IPS: readonly string[] = ["35.242.133.146"];

/** Monnify amounts are major units (naira): 64231250n gives "642312.50". Positive only. */
export function toMonnifyAmount(kobo: Kobo): string {
  if (kobo <= 0n) throw new RangeError(`toMonnifyAmount: ${kobo} is not a positive amount`);
  return koboToMajorString(kobo);
}

/**
 * Largest JSON number accepted. Below 1e13 naira (15 significant digits with kobo) a double's
 * shortest decimal form is exact, so the string check below cannot be fooled by rounding.
 */
const MAX_NUMERIC_MAJOR = 1e13;

/** Provider amounts only: digits, optionally a point and one or two decimals. No sign, ₦ or commas. */
const PROVIDER_AMOUNT = /^(\d+)(?:\.(\d{1,2}))?$/;

/**
 * Converts a Monnify major-unit amount to kobo without float maths. Strict: rejects negatives,
 * signs, currency symbols, commas, exponents, whitespace and more than two decimals.
 *
 * A JSON number is already a float by the time we see it. It is accepted only when it is finite
 * below `MAX_NUMERIC_MAJOR` and its shortest decimal form passes the same check, which is exact
 * in that range. Slice 9.4: responses are parsed with `parseProviderJson`, which hands this the
 * number's own source text, so the number path is only a fallback for callers holding a number.
 */
export function fromMonnifyAmount(major: number | string): Kobo {
  if (
    typeof major === "number" &&
    !(Number.isFinite(major) && Math.abs(major) < MAX_NUMERIC_MAJOR)
  ) {
    throw new RangeError(`fromMonnifyAmount: ${major} is not a finite amount in range`);
  }
  const text = typeof major === "number" ? String(major) : major;
  const match = PROVIDER_AMOUNT.exec(text);
  if (!match) {
    throw new RangeError(`fromMonnifyAmount: "${text}" is not a provider amount`);
  }
  const [, whole = "", fraction = ""] = match;
  return BigInt(whole) * KOBO_PER_NAIRA + BigInt(fraction.padEnd(2, "0"));
}

/** Fields kept from a Monnify `eventData` or `responseBody` for the audit trail. Nothing personal. */
const AUDIT_FIELDS = [
  "transactionReference",
  "paymentReference",
  "paymentStatus",
  "amountPaid",
  "totalPayable",
  "settlementAmount",
  "currency",
  "currencyCode",
  "paidOn",
  "paymentMethod",
] as const;

/**
 * Reduces a Monnify webhook (`eventType` + `eventData`) or API response (`responseBody`) to
 * `ProviderAuditPayload`: the event type plus allow-listed primitive fields. Customer, account,
 * card, product and settlement objects, and any field not listed, are dropped.
 */
export function redactMonnifyPayload(payload: unknown): ProviderAuditPayload {
  const out: Record<string, string | number | boolean | null> = {};
  if (typeof payload !== "object" || payload === null) return out;
  const { eventType, eventData, responseBody } = payload as {
    eventType?: unknown;
    eventData?: unknown;
    responseBody?: unknown;
  };
  if (typeof eventType === "string") out.eventType = eventType;
  const data = "eventData" in payload ? eventData : responseBody;
  if (typeof data !== "object" || data === null) return out;
  const record = data as Record<string, unknown>;
  for (const field of AUDIT_FIELDS) {
    const value = record[field];
    if (
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean" ||
      value === null
    ) {
      out[field] = value;
    }
  }
  return out;
}

const HEX_SHA512 = /^[0-9a-f]{128}$/;

/** True when `headerValue` is the hex HMAC-SHA512 of the exact raw body under `secretKey`. */
function verifySignature(rawBody: string, headerValue: string, secretKey: string): boolean {
  const expected = createHmac("sha512", secretKey).update(rawBody, "utf8").digest("hex");
  // Hex case carries no meaning; normalise so an upper-case digest still compares equal.
  const provided = headerValue.trim().toLowerCase();
  return HEX_SHA512.test(provided) && constantTimeEqual(provided, expected);
}

/** Provider references: bounded, and only characters that are safe in logs and URL paths. */
const reference = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9|_.-]+$/);

const webhookSchema = z.object({
  eventType: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Z_]+$/),
  eventData: z.object({
    transactionReference: reference,
    paymentReference: reference.optional(),
  }),
});

const EVENT_TYPES: Readonly<Record<string, WebhookEventType>> = {
  SUCCESSFUL_TRANSACTION: "payment.completed",
};

function parseEvent(rawBody: string): WebhookEvent {
  let json: unknown;
  try {
    // Plain parse: nothing here reads an amount, and a number where a reference belongs must
    // stay a number so the shape check refuses it.
    json = JSON.parse(rawBody);
  } catch {
    throw new InvalidWebhookPayloadError("Webhook payload is not valid JSON");
  }
  const parsed = webhookSchema.safeParse(json);
  if (!parsed.success) {
    throw new InvalidWebhookPayloadError("Webhook payload does not have the expected shape");
  }
  const { eventType, eventData } = parsed.data;
  const type: WebhookEventType = Object.hasOwn(EVENT_TYPES, eventType)
    ? (EVENT_TYPES[eventType] ?? "unknown")
    : "unknown";
  const transactionId = eventData.transactionReference;
  return {
    deliveryKey: `${eventType}:${transactionId}`,
    type,
    transactionId,
    auditPayload: redactMonnifyPayload(json),
  };
}

/**
 * Parses provider JSON keeping every number as its exact source text ("25000.00", never the
 * float 25000), using JSON.parse's source access (Node 21 and later). Throws on anything that
 * isn't JSON. Strings stay strings, so an amount sent as a string reads the same way.
 */
export function parseProviderJson(text: string): unknown {
  type Reviver = (
    this: unknown,
    key: string,
    value: unknown,
    context?: { source?: string },
  ) => unknown;
  const reviver: Reviver = (_key, value, context) => {
    if (typeof value === "number") {
      if (typeof context?.source !== "string") {
        throw new InvalidWebhookPayloadError("This runtime can't read numbers exactly");
      }
      return context.source;
    }
    return value;
  };
  return JSON.parse(text, reviver as Parameters<typeof JSON.parse>[1]);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Monnify `paymentStatus` to ours: only PAID is `successful` (rule 7). */
export function monnifyStatus(paymentStatus: unknown): TransactionStatus {
  switch (paymentStatus) {
    case "PAID":
      return "successful";
    case "OVERPAID":
    case "PARTIALLY_PAID":
      return "needs_review";
    case "PENDING":
      return "pending";
    default:
      return "failed";
  }
}

/**
 * Monnify's `paidOn` ("2026-12-12 10:20:30.0" or ISO) as ISO 8601. Monnify's wall-clock times are
 * Lagos time; anything not understood is left out (the database then records the time it settled).
 */
export function monnifyPaidAt(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/.exec(
    value.trim(),
  );
  if (!m) return undefined;
  const zone = m[3] ?? "+01:00";
  const at = new Date(
    `${m[1]}T${m[2]}${zone === "Z" ? "Z" : zone.includes(":") ? zone : `${zone.slice(0, 3)}:${zone.slice(3)}`}`,
  );
  return Number.isNaN(at.getTime()) ? undefined : at.toISOString();
}

/** Reads a verify response's `responseBody` into a `VerifiedTransaction`. */
export function readMonnifyTransaction(body: unknown): VerifiedTransaction {
  if (!isRecord(body)) throw new ProviderRequestError("invalid_response");
  const transactionId = body.transactionReference;
  const txRef = body.paymentReference;
  if (typeof transactionId !== "string" || !REFERENCE.test(transactionId)) {
    throw new ProviderRequestError("invalid_response");
  }
  if (typeof txRef !== "string" || !REFERENCE.test(txRef)) {
    throw new ProviderRequestError("invalid_response");
  }
  const currency = body.currency ?? body.currencyCode;
  if (currency !== "NGN") throw new ProviderRequestError("invalid_response");
  const amount = (v: unknown): bigint => {
    if (typeof v !== "string") throw new ProviderRequestError("invalid_response");
    try {
      return fromMonnifyAmount(v);
    } catch {
      throw new ProviderRequestError("invalid_response");
    }
  };
  return {
    transactionId,
    txRef,
    status: monnifyStatus(body.paymentStatus),
    amountKobo: amount(body.totalPayable ?? body.amountPaid),
    paidAmountKobo: amount(body.amountPaid ?? "0"),
    currency: "NGN",
    paidAt: monnifyPaidAt(body.paidOn),
    method: typeof body.paymentMethod === "string" ? body.paymentMethod : undefined,
    auditPayload: redactMonnifyPayload({ responseBody: body }),
  };
}

const REFERENCE = /^[A-Za-z0-9|_.-]{1,128}$/;
/** Checkout pages Monnify hands back: https on a monnify.com host only. */
const CHECKOUT_HOST = /(^|\.)monnify\.com$/;

const DEFAULT_TIMEOUT_MS = 10_000;
const TOKEN_MARGIN_MS = 60_000;

/**
 * Builds the Monnify provider from Metalira's own credentials (server env, `src/server/` only).
 * Defaults to the sandbox host, so reaching live always needs an explicit `baseUrl`.
 */
export function createMonnifyProvider(
  creds: ProviderCredentials,
  opts: PaymentProviderOptions = {},
): PaymentProvider {
  const baseUrl = opts.baseUrl ?? MONNIFY_SANDBOX_BASE_URL;
  // Metalira's API key and secret go to this host: allow only Monnify's own.
  if (baseUrl !== MONNIFY_SANDBOX_BASE_URL && baseUrl !== MONNIFY_LIVE_BASE_URL) {
    throw new TypeError("createMonnifyProvider: baseUrl must be Monnify's sandbox or live host");
  }
  const doFetch = opts.fetch ?? fetch;
  const now = opts.now ?? Date.now;
  let token: { value: string; expiresAt: number } | null = null;

  const notImplemented = (method: string, endpoint: string) =>
    new ProviderNotImplementedError(`monnify.${method} (${endpoint} on ${baseUrl})`);

  /** One call; the body is parsed exactly and never logged. */
  async function call(
    path: string,
    init: RequestInit,
  ): Promise<{ status: number; json: Record<string, unknown> }> {
    let response: Response;
    try {
      response = await doFetch(`${baseUrl}${path}`, {
        ...init,
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS),
      });
    } catch {
      throw new ProviderRequestError("unavailable");
    }
    let json: unknown = null;
    try {
      json = parseProviderJson(await response.text());
    } catch {
      json = null;
    }
    return { status: response.status, json: isRecord(json) ? json : {} };
  }

  async function accessToken(force: boolean): Promise<string> {
    if (!creds.apiKey.trim() || !creds.secretKey.trim())
      throw new ProviderRequestError("not_configured");
    if (!force && token && token.expiresAt > now()) return token.value;
    const basic = Buffer.from(`${creds.apiKey}:${creds.secretKey}`, "utf8").toString("base64");
    const { status, json } = await call("/api/v1/auth/login", {
      method: "POST",
      headers: { Authorization: `Basic ${basic}`, "Content-Type": "application/json" },
    });
    const body = isRecord(json.responseBody) ? json.responseBody : {};
    const value = typeof body.accessToken === "string" ? body.accessToken : "";
    if (status !== 200 || json.requestSuccessful !== true || !value) {
      token = null;
      throw new ProviderRequestError("unavailable");
    }
    const seconds =
      typeof body.expiresIn === "string" && /^\d{1,6}$/.test(body.expiresIn)
        ? Number(body.expiresIn)
        : 3600;
    token = { value, expiresAt: now() + Math.max(0, seconds * 1000 - TOKEN_MARGIN_MS) };
    return value;
  }

  /** An authorised call, logging in again once on a 401. */
  async function authorised(path: string, init: RequestInit) {
    let bearer = await accessToken(false);
    const withAuth = (b: string): RequestInit => ({
      ...init,
      headers: {
        ...(init.headers as Record<string, string> | undefined),
        Authorization: `Bearer ${b}`,
      },
    });
    let result = await call(path, withAuth(bearer));
    if (result.status === 401) {
      bearer = await accessToken(true);
      result = await call(path, withAuth(bearer));
    }
    return result;
  }

  function responseBody(result: {
    status: number;
    json: Record<string, unknown>;
  }): Record<string, unknown> {
    if (result.status === 404) throw new ProviderRequestError("not_found");
    if (
      result.status !== 200 ||
      result.json.requestSuccessful !== true ||
      !isRecord(result.json.responseBody)
    ) {
      throw new ProviderRequestError(
        result.status >= 500 || result.status === 429 ? "unavailable" : "refused",
      );
    }
    return result.json.responseBody;
  }

  return {
    name: "monnify",

    async createVirtualAccount() {
      throw notImplemented("createVirtualAccount", "POST /api/v2/bank-transfer/reserved-accounts");
    },

    async createPaymentLink(input: CreatePaymentLinkInput): Promise<PaymentLink> {
      if (!REFERENCE.test(input.txRef)) throw new ProviderRequestError("refused");
      if (input.currency !== "NGN") throw new ProviderRequestError("refused");
      if (!creds.contractCode.trim()) throw new ProviderRequestError("not_configured");
      const amount = toMonnifyAmount(input.amountKobo);
      // The amount goes as an exact decimal literal: built as text, never through a float.
      const placeholder = "__AMOUNT__";
      const text = JSON.stringify({
        amount: placeholder,
        customerName: input.customer.name.slice(0, 100),
        customerEmail: input.customer.email,
        paymentReference: input.txRef,
        paymentDescription: input.description.slice(0, 100),
        currencyCode: "NGN",
        contractCode: creds.contractCode,
        redirectUrl: input.redirectUrl,
        paymentMethods: ["CARD", "ACCOUNT_TRANSFER"],
      }).replace(`"${placeholder}"`, amount);
      const body = responseBody(
        await authorised("/api/v1/merchant/transactions/init-transaction", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: text,
        }),
      );
      const url = typeof body.checkoutUrl === "string" ? body.checkoutUrl : "";
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        throw new ProviderRequestError("invalid_response");
      }
      if (parsed.protocol !== "https:" || !CHECKOUT_HOST.test(parsed.hostname)) {
        throw new ProviderRequestError("invalid_response");
      }
      if (body.paymentReference !== undefined && body.paymentReference !== input.txRef) {
        throw new ProviderRequestError("invalid_response");
      }
      return { url: parsed.toString(), txRef: input.txRef };
    },

    async verifyTransaction(input: VerifyTransactionInput): Promise<VerifiedTransaction> {
      if ("transactionId" in input) {
        if (!REFERENCE.test(input.transactionId)) throw new ProviderRequestError("refused");
        const tx = readMonnifyTransaction(
          responseBody(
            await authorised(`/api/v2/transactions/${encodeURIComponent(input.transactionId)}`, {
              method: "GET",
            }),
          ),
        );
        // The answer must be about the transaction asked for.
        if (tx.transactionId !== input.transactionId)
          throw new ProviderRequestError("invalid_response");
        return tx;
      }
      if (!REFERENCE.test(input.txRef)) throw new ProviderRequestError("refused");
      const query = new URLSearchParams({ paymentReference: input.txRef });
      const tx = readMonnifyTransaction(
        responseBody(
          await authorised(`/api/v2/merchant/transactions/query?${query.toString()}`, {
            method: "GET",
          }),
        ),
      );
      if (tx.txRef !== input.txRef) throw new ProviderRequestError("invalid_response");
      return tx;
    },

    isTrustedWebhookSource(ip: string | null): boolean {
      if (!ip) return false;
      return MONNIFY_WEBHOOK_IPS.includes(ip.trim());
    },

    verifyWebhook(rawBody: string, headers: Headers): WebhookVerification {
      if (!creds.secretKey.trim()) return { ok: false, reason: "not_configured" };
      const headerValue = headers.get(MONNIFY_SIGNATURE_HEADER);
      if (!headerValue) return { ok: false, reason: "missing_header" };
      return verifySignature(rawBody, headerValue, creds.secretKey)
        ? { ok: true }
        : { ok: false, reason: "mismatch" };
    },

    parseWebhookEvent: parseEvent,
  };
}
