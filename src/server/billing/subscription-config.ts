import "server-only";

import { createHash } from "node:crypto";

import { getPaymentProvider, type PaymentProvider } from "@/lib/payments";
import { VAT_RATE_V1 } from "@/lib/billing/vat";

/**
 * Server-only settings for Metalira's own subscription billing (slice 9.4). Read only here.
 *
 * Payments (Metalira's own provider account, CLAUDE.md rules 6 and 7):
 * - MONNIFY_SUBSCRIPTION_API_KEY, MONNIFY_SUBSCRIPTION_SECRET_KEY, MONNIFY_SUBSCRIPTION_CONTRACT_CODE:
 *   subscriptions' own keys (owner, 16 Dec 2026). They are never the account name lookup's
 *   MONNIFY_API_KEY / MONNIFY_SECRET_KEY / MONNIFY_CONTRACT_CODE (src/server/billing/bank-lookup.ts),
 *   which hold live keys, and there is no fallback to them: subscriptions test on the sandbox with
 *   sandbox keys while the name check uses live ones. Without all three, the Subscription page says
 *   "Payments not connected yet" and nothing else changes.
 * - MONNIFY_ENV: `live` reaches the live host; anything else (or nothing) is the sandbox. Live waits
 *   for the owner's yes (docs/PHASE_9.md "What 9.4 built").
 *
 * The seller (Metalira's own registration, from the owner when 9.4 needs it, owner decision 10):
 * - METALIRA_VAT_REGISTERED: exactly `true` adds VAT at the rate in force on the issue date
 *   (VAT_RATE_V1, docs/RULES_NIGERIA.md); anything else charges none (the rules for an
 *   unregistered company).
 * - METALIRA_TIN: printed on the invoice; a placeholder until it is set.
 */

type Env = Readonly<Record<string, string | undefined>>;

export type ProviderEnv = "sandbox" | "live";

export interface SubscriptionPaymentsConfig {
  connected: boolean;
  env: ProviderEnv;
}

const SANDBOX_HOST = "https://sandbox.monnify.com";
const LIVE_HOST = "https://api.monnify.com";

export function subscriptionProviderEnv(env: Env = process.env): ProviderEnv {
  return env.MONNIFY_ENV?.trim() === "live" ? "live" : "sandbox";
}

function credentials(env: Env) {
  const apiKey = env.MONNIFY_SUBSCRIPTION_API_KEY?.trim() ?? "";
  const secretKey = env.MONNIFY_SUBSCRIPTION_SECRET_KEY?.trim() ?? "";
  const contractCode = env.MONNIFY_SUBSCRIPTION_CONTRACT_CODE?.trim() ?? "";
  return apiKey && secretKey && contractCode ? { apiKey, secretKey, contractCode } : null;
}

/** Whether payments are connected, and to which environment. Safe to show (no secrets). */
export function subscriptionPaymentsConfig(env: Env = process.env): SubscriptionPaymentsConfig {
  return { connected: credentials(env) !== null, env: subscriptionProviderEnv(env) };
}

let cached: { key: string; provider: PaymentProvider } | null = null;

/** The provider for subscriptions, or null when the keys aren't set. One client per key, so its
 * bearer token (Metalira's own) is reused until it expires. */
export function subscriptionProvider(env: Env = process.env): PaymentProvider | null {
  const creds = credentials(env);
  if (!creds) return null;
  const baseUrl = subscriptionProviderEnv(env) === "live" ? LIVE_HOST : SANDBOX_HOST;
  // The secret signs webhooks too, so a changed secret must give a fresh client (only its hash is kept).
  const secretHash = createHash("sha256").update(creds.secretKey).digest("hex");
  const key = `${baseUrl}|${creds.apiKey}|${creds.contractCode}|${secretHash}`;
  if (cached?.key !== key) cached = { key, provider: getPaymentProvider(creds, { baseUrl }) };
  return cached.provider;
}

export interface MetaliraSeller {
  name: string;
  vatRegistered: boolean;
  /** Null until METALIRA_TIN is set: the invoice prints a placeholder. */
  tin: string | null;
}

export const METALIRA_LEGAL_NAME = "Meta Lira Technology LTD";

export function metaliraSeller(env: Env = process.env): MetaliraSeller {
  const tin = env.METALIRA_TIN?.trim() ?? "";
  return {
    name: METALIRA_LEGAL_NAME,
    vatRegistered: env.METALIRA_VAT_REGISTERED?.trim() === "true",
    tin: /^[0-9A-Za-z-]{6,20}$/.test(tin) ? tin : null,
  };
}

/** VAT on Metalira's invoice issued on `date`: the rate in force when registered, else 0. */
export function metaliraVatRateBps(seller: MetaliraSeller, date: string): number {
  if (!seller.vatRegistered) return 0;
  return date >= VAT_RATE_V1.effectiveFrom ? VAT_RATE_V1.rateBps : 0;
}

/**
 * Sandbox only (owner, 16 Dec 2026): MONNIFY_SANDBOX_WEBHOOK_IPS, a comma-separated list of exact
 * addresses, adds the sandbox's own webhook sending addresses. Ignored once payments are live, so
 * live deliveries are only ever accepted from the published address (CLAUDE.md rule 7).
 */
export function sandboxSourceAllowed(
  ip: string | null,
  providerEnv: ProviderEnv,
  env: Env = process.env,
): boolean {
  if (providerEnv !== "sandbox" || !ip) return false;
  const allowed = (env.MONNIFY_SANDBOX_WEBHOOK_IPS ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter((value) => /^[0-9a-fA-F:.]+$/.test(value));
  return allowed.includes(ip.trim());
}
