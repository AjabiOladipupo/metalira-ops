import { after } from "next/server";

import {
  emailPaymentReceipt,
  handleSubscriptionWebhook,
} from "@/server/billing/subscription-webhook";

/**
 * The payment provider's webhook for Metalira's own subscription invoices (slice 9.4). Everything
 * is decided in src/server/billing/subscription-webhook.ts (CLAUDE.md rule 7): the platform's
 * source address, the signature on the raw body, the transaction fetched again, our own reference,
 * paid in full and exactly once. The body is read as text exactly as received and never logged.
 * The answer carries no detail.
 */

export const maxDuration = 30;

export async function POST(request: Request) {
  const rawBody = await request.text();
  if (rawBody.length > 64_000) return new Response(null, { status: 413 });
  let result;
  try {
    result = await handleSubscriptionWebhook(
      { rawBody, headers: request.headers },
      { onPaid: (paid) => after(() => emailPaymentReceipt(paid)) },
    );
  } catch (error) {
    console.error("subscription.webhook_failed:", error instanceof Error ? error.name : "unknown");
    return new Response(null, { status: 500 });
  }
  return new Response(null, { status: result.status, headers: { "cache-control": "no-store" } });
}
