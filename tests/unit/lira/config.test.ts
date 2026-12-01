import { describe, expect, it } from "vitest";

import { isSafeLiraHref } from "@/lib/lira";
import { liraConfig, liraConnected } from "@/server/lira/config";
import { hostRequestOptions, isOpenRouter } from "@/server/lira/model";

const FULL = {
  LIRA_MODEL_BASE_URL: "https://openrouter.ai/api/v1/",
  LIRA_MODEL_API_KEY: "test-key-not-real",
  LIRA_MODEL: "anthropic/claude-haiku",
} as unknown as NodeJS.ProcessEnv;

const env = (patch: Record<string, string>) => ({ ...FULL, ...patch }) as NodeJS.ProcessEnv;

describe("Lira config", () => {
  it("is not connected while any variable is missing", () => {
    expect(liraConnected({} as NodeJS.ProcessEnv)).toBe(false);
    for (const key of Object.keys(FULL)) {
      expect(liraConnected(env({ [key]: "  " })), key).toBe(false);
    }
  });

  it("reads the three variables and trims the base URL", () => {
    expect(liraConfig(FULL)).toEqual({
      baseURL: "https://openrouter.ai/api/v1",
      apiKey: "test-key-not-real",
      model: "anthropic/claude-haiku",
    });
  });

  it("refuses a plain-http endpoint except on this machine", () => {
    expect(liraConfig(env({ LIRA_MODEL_BASE_URL: "http://example.com/v1" }))).toBeNull();
    expect(liraConfig(env({ LIRA_MODEL_BASE_URL: "not a url" }))).toBeNull();
    expect(liraConfig(env({ LIRA_MODEL_BASE_URL: "http://localhost:4000/v1" }))).not.toBeNull();
  });

  it("sends OpenRouter's extras only to OpenRouter", () => {
    const openRouter = liraConfig(FULL)!;
    expect(isOpenRouter(openRouter)).toBe(true);
    expect(hostRequestOptions(openRouter)).toEqual({
      reasoning: { enabled: false },
      cache_control: { type: "ephemeral" },
      provider: { data_collection: "deny", zdr: true },
    });
    const other = liraConfig(env({ LIRA_MODEL_BASE_URL: "https://api.deepinfra.com/v1/openai" }))!;
    expect(hostRequestOptions(other)).toEqual({});
  });
});

describe("Lira links", () => {
  it("shows only the app's own screens", () => {
    expect(isSafeLiraHref("/app/clients")).toBe(true);
    expect(isSafeLiraHref("/app/roster?week=2026-11-30")).toBe(true);
    expect(isSafeLiraHref("/app")).toBe(true);
    expect(isSafeLiraHref("https://evil.example/app")).toBe(false);
    expect(isSafeLiraHref("//evil.example/app")).toBe(false);
    expect(isSafeLiraHref("/app//evil.example")).toBe(false);
    expect(isSafeLiraHref("javascript:alert(1)")).toBe(false);
    expect(isSafeLiraHref("/m/home")).toBe(false);
  });
});
