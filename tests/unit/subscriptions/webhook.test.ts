/**
 * Slice 9.4: the subscription webhook (src/server/billing/subscription-webhook.ts), CLAUDE.md rule
 * 7, with the real provider adapter on recorded fixtures (fixtures/billing/provider) and a fake
 * database client. Never a network call. What the database decides for amount mismatches,
 * duplicates and unknown references against the real tables is in tests/rls/subscriptions.test.ts.
 */
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { getPaymentProvider } = await import("@/lib/payments");
const { handleSubscriptionWebhook, webhookSourceIp } =
  await import("@/server/billing/subscription-webhook");

const creds = { apiKey: "MK_TEST_FAKE", secretKey: "fake-secret-key", contractCode: "0000000000" };
const PUBLISHED_IP = "35.242.133.146";
const recorded = (name: string) =>
  readFileSync(path.join(process.cwd(), "fixtures/billing/provider", name), "utf8");
const sign = (body: string, secret = creds.secretKey) =>
  createHmac("sha512", secret).update(body, "utf8").digest("hex");

function providerWith(transactionBody: string) {
  const fetchFn = vi.fn<typeof fetch>(async (input) => {
    const url = String(input);
    if (url.endsWith("/api/v1/auth/login")) return new Response(recorded("login.json"));
    if (url.includes("/api/v2/transactions/")) return new Response(transactionBody);
    return new Response("{}", { status: 404 });
  });
  return { provider: getPaymentProvider(creds, { fetch: fetchFn }), fetchFn };
}

function adminWith(outcome: string) {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- typed for the calls' arguments
  const rpc = vi.fn(async (_name: string, _args: Record<string, unknown>) => ({
    data: [{ outcome, organisation_id: "org-1", invoice_id: "inv-1", payment_id: null }],
    error: null,
  }));
  return { admin: { rpc } as never, rpc };
}

const body = recorded("webhook-successful.json");
const headers = (sig = sign(body), extra: Record<string, string> = {}) =>
  new Headers({ "monnify-signature": sig, "content-type": "application/json", ...extra });

let logs: string[];

beforeEach(() => {
  logs = [];
  for (const level of ["log", "warn", "error", "info"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(" "));
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

function neverLogsTheBody() {
  const all = logs.join("\n");
  expect(all).not.toContain("owner@example.com");
  expect(all).not.toContain("MLSUB-MLS-000001");
  expect(all).not.toContain("52675");
}

describe("the source address", () => {
  it("is x-real-ip on Vercel only, never x-forwarded-for", () => {
    const trap = new Headers({ "x-forwarded-for": PUBLISHED_IP });
    expect(webhookSourceIp(trap, { VERCEL: "1" })).toBeNull();
    const both = new Headers({ "x-forwarded-for": PUBLISHED_IP, "x-real-ip": "203.0.113.9" });
    expect(webhookSourceIp(both, { VERCEL: "1" })).toBe("203.0.113.9");
    expect(webhookSourceIp(new Headers({ "x-real-ip": PUBLISHED_IP }), { VERCEL: "1" })).toBe(
      PUBLISHED_IP,
    );
  });

  it("is none off Vercel unless a local trial says so, and never in production", () => {
    const h = new Headers({ "x-real-ip": PUBLISHED_IP });
    expect(webhookSourceIp(h, {})).toBeNull();
    expect(webhookSourceIp(h, { METALIRA_WEBHOOK_LOCAL_IP: "1" })).toBe(PUBLISHED_IP);
    expect(
      webhookSourceIp(h, { METALIRA_WEBHOOK_LOCAL_IP: "1", VERCEL_ENV: "production" }),
    ).toBeNull();
  });

  it("refuses a delivery from another address before the signature or the provider", async () => {
    const { provider, fetchFn } = providerWith(recorded("transaction-paid.json"));
    const { admin, rpc } = adminWith("paid");
    const result = await handleSubscriptionWebhook(
      { rawBody: body, headers: headers() },
      { provider, admin, sourceIp: "198.51.100.7", env: "sandbox" },
    );
    expect(result).toEqual({ status: 403, outcome: "untrusted_source" });
    expect(fetchFn).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("refuses the x-forwarded-for trap end to end", async () => {
    const { provider, fetchFn } = providerWith(recorded("transaction-paid.json"));
    const { admin, rpc } = adminWith("paid");
    const h = headers(sign(body), { "x-forwarded-for": PUBLISHED_IP });
    const result = await handleSubscriptionWebhook(
      { rawBody: body, headers: h },
      { provider, admin, sourceIp: webhookSourceIp(h, { VERCEL: "1" }), env: "sandbox" },
    );
    expect(result.status).toBe(403);
    expect(fetchFn).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("the signature", () => {
  it.each([
    ["signed with another key", sign(body, "another-secret")],
    ["missing", ""],
    ["of another body", sign(body.replace("52675.00", "1.00"))],
  ])("refuses a body %s", async (_label, sig) => {
    const { provider, fetchFn } = providerWith(recorded("transaction-paid.json"));
    const { admin, rpc } = adminWith("paid");
    const h = sig ? headers(sig) : new Headers();
    const result = await handleSubscriptionWebhook(
      { rawBody: body, headers: h },
      { provider, admin, sourceIp: PUBLISHED_IP, env: "sandbox" },
    );
    expect(result.status).toBe(401);
    expect(fetchFn).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("is 404 when payments aren't connected", async () => {
    const result = await handleSubscriptionWebhook(
      { rawBody: body, headers: headers() },
      { provider: null, sourceIp: PUBLISHED_IP },
    );
    expect(result).toEqual({ status: 404, outcome: "not_configured" });
  });
});

describe("re-fetching and settling", () => {
  it("settles from the re-fetched transaction, not the webhook's fields", async () => {
    // The webhook claims ₦99,999,999; the provider's own record says ₦52,675.
    const forgedAmount = body.replaceAll("52675.00", "99999999.00");
    const { provider } = providerWith(recorded("transaction-paid.json"));
    const { admin, rpc } = adminWith("paid");
    const onPaid = vi.fn();
    const result = await handleSubscriptionWebhook(
      { rawBody: forgedAmount, headers: headers(sign(forgedAmount)) },
      { provider, admin, sourceIp: PUBLISHED_IP, env: "sandbox", onPaid },
    );
    expect(result).toEqual({ status: 200, outcome: "paid" });
    expect(rpc).toHaveBeenCalledWith("record_subscription_payment", {
      p_transaction_reference: "MNFY|20|20261212101010|000101",
      p_payment_reference: "MLSUB-MLS-000001-abcdefghijkl",
      p_status: "successful",
      p_amount_kobo: "5267500",
      p_currency: "NGN",
      p_paid_at: "2026-12-12T09:12:30.000Z",
      p_method: "CARD",
      p_provider: "monnify",
      p_provider_env: "sandbox",
    });
    expect(onPaid).toHaveBeenCalledOnce();
    neverLogsTheBody();
  });

  it("records nothing when the provider's answer is about another transaction", async () => {
    const other = recorded("transaction-paid.json").replace("000101", "000999");
    const { provider } = providerWith(other);
    const { admin, rpc } = adminWith("paid");
    const result = await handleSubscriptionWebhook(
      { rawBody: body, headers: headers() },
      { provider, admin, sourceIp: PUBLISHED_IP, env: "sandbox" },
    );
    expect(result.status).toBe(502);
    expect(rpc).not.toHaveBeenCalled();
    neverLogsTheBody();
  });

  it("passes a partly paid or overpaid status on for review, never as paid", async () => {
    const partly = recorded("transaction-paid.json").replace('"PAID"', '"PARTIALLY_PAID"');
    const { provider } = providerWith(partly);
    const { admin, rpc } = adminWith("needs_review");
    const onPaid = vi.fn();
    await handleSubscriptionWebhook(
      { rawBody: body, headers: headers() },
      { provider, admin, sourceIp: PUBLISHED_IP, env: "sandbox", onPaid },
    );
    expect(rpc.mock.calls[0]![1]).toMatchObject({ p_status: "needs_review" });
    expect(onPaid).not.toHaveBeenCalled();
  });

  it.each(["duplicate", "unknown_reference", "mismatch", "already_paid"])(
    "answers 200 and gives no value for %s",
    async (outcome) => {
      const { provider } = providerWith(recorded("transaction-paid.json"));
      const { admin } = adminWith(outcome);
      const onPaid = vi.fn();
      const result = await handleSubscriptionWebhook(
        { rawBody: body, headers: headers() },
        { provider, admin, sourceIp: PUBLISHED_IP, env: "sandbox", onPaid },
      );
      expect(result).toEqual({ status: 200, outcome });
      expect(onPaid).not.toHaveBeenCalled();
      neverLogsTheBody();
    },
  );

  it("ignores other events without asking the provider", async () => {
    const refund = JSON.stringify({
      eventType: "SUCCESSFUL_REFUND",
      eventData: { transactionReference: "MNFY|1" },
    });
    const { provider, fetchFn } = providerWith(recorded("transaction-paid.json"));
    const { admin, rpc } = adminWith("paid");
    const result = await handleSubscriptionWebhook(
      { rawBody: refund, headers: headers(sign(refund)) },
      { provider, admin, sourceIp: PUBLISHED_IP, env: "sandbox" },
    );
    expect(result).toEqual({ status: 200, outcome: "ignored" });
    expect(fetchFn).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("asks for a retry (502) when the provider can't be reached", async () => {
    const fetchFn = vi.fn<typeof fetch>(async () => {
      throw new TypeError("network down");
    });
    const provider = getPaymentProvider(creds, { fetch: fetchFn });
    const { admin, rpc } = adminWith("paid");
    const result = await handleSubscriptionWebhook(
      { rawBody: body, headers: headers() },
      { provider, admin, sourceIp: PUBLISHED_IP, env: "sandbox" },
    );
    expect(result.status).toBe(502);
    expect(rpc).not.toHaveBeenCalled();
  });
});
