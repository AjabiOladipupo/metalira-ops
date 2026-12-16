import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { formatNaira, toKobo } from "@/lib/money";
import { errorSummary } from "@/lib/observability/scrub";
import {
  InvalidWebhookPayloadError,
  ProviderRequestError,
  type PaymentProvider,
} from "@/lib/payments";
import { createAdminSupabase } from "@/server/supabase/admin";
import type { Database } from "@/types/db";

import {
  sandboxSourceAllowed,
  subscriptionPaymentsConfig,
  subscriptionProvider,
  type ProviderEnv,
} from "./subscription-config";

export { sandboxSourceAllowed };

/**
 * The subscription payment webhook (slice 9.4, /api/billing/provider/webhook), exactly as CLAUDE.md
 * rule 7 and src/lib/payments/provider.ts say:
 * 1. The source address comes only from the platform (`x-real-ip` on Vercel; never
 *    `x-forwarded-for`); off Vercel there is none, so every delivery is refused unless
 *    METALIRA_WEBHOOK_LOCAL_IP is exactly "1" (a local trial). It must be the provider's published
 *    address.
 * 2. The signature is checked on the raw body, in constant time, before anything is parsed.
 * 3. The transaction is fetched again from the provider by its own reference; the webhook's fields
 *    decide nothing.
 * 4. `record_subscription_payment` finds the company and invoice only from our own payment
 *    reference on the fetched transaction, gives value only when it is paid in full with the
 *    invoice's exact amount and currency, and settles each transaction reference once.
 * Never logged: the body, the parsed event, the fetched transaction. Logs carry outcome words and
 * error names only.
 *
 * Answers: 200 for anything settled or deliberately ignored (so the provider stops retrying); 401,
 * 403 and 400 for a delivery refused outright; 502 when the provider couldn't be asked and 503
 * while the transaction is still pending (the provider retries); 404 when payments aren't
 * connected (the route is not revealed).
 */

type Admin = SupabaseClient<Database>;

export interface WebhookRequest {
  rawBody: string;
  headers: Headers;
}

export interface WebhookDeps {
  provider?: PaymentProvider | null;
  admin?: Admin;
  env?: ProviderEnv;
  /** Off Vercel: allow the `x-real-ip` header (a local trial only). */
  sourceIp?: string | null;
  /** Called after a payment gave value (the receipt email). */
  onPaid?: (paid: { organisationId: string; invoiceId: string }) => void;
}

export interface WebhookOutcome {
  status: number;
  outcome: string;
}

/** The platform's own client address: `x-real-ip` on Vercel only; never `x-forwarded-for`. */
export function webhookSourceIp(
  headers: Headers,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | null {
  const onVercel = env.VERCEL === "1";
  const local = env.METALIRA_WEBHOOK_LOCAL_IP === "1" && env.VERCEL_ENV !== "production";
  if (!onVercel && !local) return null;
  const ip = headers.get("x-real-ip")?.trim();
  return ip ? ip : null;
}

export async function handleSubscriptionWebhook(
  request: WebhookRequest,
  deps: WebhookDeps = {},
): Promise<WebhookOutcome> {
  const provider = deps.provider === undefined ? subscriptionProvider() : deps.provider;
  if (!provider) return { status: 404, outcome: "not_configured" };

  const ip = deps.sourceIp === undefined ? webhookSourceIp(request.headers) : deps.sourceIp;
  const providerEnv = deps.env ?? subscriptionPaymentsConfig().env;
  if (!provider.isTrustedWebhookSource(ip) && !sandboxSourceAllowed(ip, providerEnv)) {
    // Sandbox only: the provider's test deliveries come from an address its docs don't publish.
    // The address is logged only when the delivery carries the provider's valid signature (so it is
    // the provider's server, never a person's); unsigned callers log no address. Still refused.
    if (providerEnv === "sandbox") {
      const signed = provider.verifyWebhook(request.rawBody, request.headers).ok;
      if (signed) console.warn("subscription.webhook_untrusted_source:", ip ?? "none");
      else console.warn("subscription.webhook_untrusted_source: unsigned");
    }
    return { status: 403, outcome: "untrusted_source" };
  }

  const verified = provider.verifyWebhook(request.rawBody, request.headers);
  if (!verified.ok) return { status: 401, outcome: `signature_${verified.reason}` };

  let event;
  try {
    event = provider.parseWebhookEvent(request.rawBody);
  } catch (error) {
    if (error instanceof InvalidWebhookPayloadError)
      return { status: 400, outcome: "invalid_payload" };
    throw error;
  }
  if (event.type !== "payment.completed") return { status: 200, outcome: "ignored" };

  let tx;
  try {
    tx = await provider.verifyTransaction({ transactionId: event.transactionId });
  } catch (error) {
    const kind = error instanceof ProviderRequestError ? error.kind : "unavailable";
    console.error("subscription.webhook_refetch_failed:", kind);
    return { status: 502, outcome: `refetch_${kind}` };
  }
  // The fetched transaction must be the one the webhook named (the adapter checks it too).
  if (tx.transactionId !== event.transactionId) return { status: 200, outcome: "refetch_mismatch" };

  const admin = deps.admin ?? createAdminSupabase({ channel: "system" });
  const env = deps.env ?? subscriptionPaymentsConfig().env;
  const { data, error } = await admin.rpc("record_subscription_payment", {
    p_transaction_reference: tx.transactionId,
    p_payment_reference: tx.txRef,
    p_status: tx.status,
    // Whole kobo as text: no number ever holds kobo (PostgREST casts it to bigint).
    p_amount_kobo: tx.paidAmountKobo.toString() as unknown as number,
    p_currency: tx.currency,
    // Review M2: optional in SQL (default null), so a transaction without them still settles.
    ...(tx.paidAt ? { p_paid_at: tx.paidAt } : {}),
    ...(tx.method ? { p_method: tx.method } : {}),
    p_provider: provider.name,
    p_provider_env: env,
  });
  if (error) {
    console.error("subscription.webhook_record_failed:", error.code ?? "unknown");
    return { status: 500, outcome: "record_failed" };
  }
  const row = data?.[0];
  const outcome = row?.outcome ?? "unknown";
  if (outcome !== "paid" && outcome !== "duplicate" && outcome !== "pending") {
    // For Metalira's review: the outcome word only.
    console.warn("subscription.webhook_not_settled:", outcome);
  }
  if (outcome === "paid" && row?.organisation_id && row.invoice_id) {
    deps.onPaid?.({ organisationId: row.organisation_id, invoiceId: row.invoice_id });
  }
  // Review M2: still pending at the provider: ask for a retry, so a later delivery settles it
  // (the daily job also asks the provider about recent checkouts).
  if (outcome === "pending") return { status: 503, outcome };
  return { status: 200, outcome };
}

/** The receipt email to every owner after a payment gave value. */
export async function emailPaymentReceipt(
  paid: { organisationId: string; invoiceId: string },
  admin: Admin = createAdminSupabase({ channel: "system" }),
): Promise<void> {
  try {
    const { sendSubscriptionNotice } = await import("./subscription-job");
    const [{ data: invoice }, { data: payment }] = await Promise.all([
      admin
        .from("subscription_invoices")
        .select("number, total_kobo")
        .eq("id", paid.invoiceId)
        .maybeSingle(),
      admin
        .from("subscription_payments")
        .select("receipt_number")
        .eq("invoice_id", paid.invoiceId)
        .maybeSingle(),
    ]);
    if (!invoice || !payment) return;
    await sendSubscriptionNotice(admin, paid.organisationId, "paid", {
      invoiceId: paid.invoiceId,
      invoiceNumber: invoice.number,
      amount: formatNaira(toKobo(invoice.total_kobo)),
      receiptNumber: payment.receipt_number,
    });
  } catch (error) {
    console.error("subscription.receipt_email_failed:", errorSummary(error));
  }
}
