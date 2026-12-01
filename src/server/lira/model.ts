import "server-only";

import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModel } from "ai";

import type { LiraConfig } from "./config";

/**
 * The one place Lira's model is built (docs/LIRA.md "Provider-neutral plan"). Everything else
 * takes a `LanguageModel`, so tests pass the AI SDK's mock model and the provider can change
 * without touching tools or screens.
 *
 * OpenRouter (the host chosen on 1 Dec 2026) gets three extras, sent only to openrouter.ai so
 * another OpenAI-compatible host never sees fields it doesn't know:
 * - attribution headers (HTTP-Referer and X-Title) naming the app, never a customer;
 * - `reasoning: { enabled: false }`: stage 1 answers are short lookups, so thinking stays off;
 * - top-level `cache_control`, OpenRouter's automatic prompt caching for Claude, so the fixed
 *   instructions and tool definitions are cached between questions;
 * - `provider: { data_collection: "deny", zdr: true }`: OpenRouter routes only to upstream
 *   providers that don't train on or keep prompts. Another host must be confirmed as
 *   no-retention before its variables are set (docs/LIRA_STAGE_1.md "What the owner must provide").
 */

const APP_NAME = "Metalira Ops";
const APP_URL = "https://ops.metaliratech.com";

/** The provider name: request-body extras go under `providerOptions.lira`. */
export const LIRA_PROVIDER = "lira";

export function isOpenRouter(config: LiraConfig): boolean {
  return new URL(config.baseURL).hostname === "openrouter.ai";
}

/** Extra request-body fields for the host (the provider passes unknown keys through). */
export function hostRequestOptions(config: LiraConfig): Record<string, unknown> {
  if (!isOpenRouter(config)) return {};
  return {
    reasoning: { enabled: false },
    cache_control: { type: "ephemeral" },
    // Route only to upstream providers that neither train on nor retain prompts.
    provider: { data_collection: "deny", zdr: true },
  };
}

export function liraModel(config: LiraConfig): LanguageModel {
  const provider = createOpenAICompatible({
    name: LIRA_PROVIDER,
    baseURL: config.baseURL,
    apiKey: config.apiKey,
    includeUsage: true,
    headers: isOpenRouter(config) ? { "HTTP-Referer": APP_URL, "X-Title": APP_NAME } : undefined,
  });
  return provider.chatModel(config.model);
}
