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

const MAX_BYTES = 64 * 1024;

/**
 * The body as text, at most 64 KB (review L6): a declared length over the cap is refused before
 * anything is read, and a body without one stops being read at the cap. Null when too large.
 */
async function boundedText(request: Request): Promise<string | null> {
  const declared = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > MAX_BYTES) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function POST(request: Request) {
  const rawBody = await boundedText(request);
  if (rawBody === null) return new Response(null, { status: 413 });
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
