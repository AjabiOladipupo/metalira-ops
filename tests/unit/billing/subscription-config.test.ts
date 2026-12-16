import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  subscriptionPaymentsConfig,
  subscriptionProvider,
  subscriptionProviderEnv,
} from "@/server/billing/subscription-config";

const own = {
  MONNIFY_SUBSCRIPTION_API_KEY: "MK_TEST_SUBSCRIPTION",
  MONNIFY_SUBSCRIPTION_SECRET_KEY: "subscription-secret",
  MONNIFY_SUBSCRIPTION_CONTRACT_CODE: "1234567890",
};
const lookupKeys = {
  MONNIFY_API_KEY: "MK_PROD_LOOKUP",
  MONNIFY_SECRET_KEY: "lookup-secret",
  MONNIFY_CONTRACT_CODE: "0987654321",
};

describe("subscription keys (owner, 16 Dec 2026)", () => {
  it("connects with subscriptions' own three keys", () => {
    expect(subscriptionPaymentsConfig(own)).toEqual({ connected: true, env: "sandbox" });
    expect(subscriptionProvider(own)).not.toBeNull();
  });

  it("never falls back to the account name check's keys", () => {
    expect(subscriptionPaymentsConfig(lookupKeys)).toEqual({ connected: false, env: "sandbox" });
    expect(subscriptionProvider(lookupKeys)).toBeNull();
  });

  it("needs all three of its own keys", () => {
    const partial = { ...own, MONNIFY_SUBSCRIPTION_CONTRACT_CODE: "" };
    expect(subscriptionPaymentsConfig({ ...partial, ...lookupKeys }).connected).toBe(false);
  });

  it("stays on the sandbox unless MONNIFY_ENV is exactly live", () => {
    expect(subscriptionProviderEnv({})).toBe("sandbox");
    expect(subscriptionProviderEnv({ MONNIFY_ENV: "Live" })).toBe("sandbox");
    expect(subscriptionProviderEnv({ MONNIFY_ENV: "live" })).toBe("live");
  });
});
