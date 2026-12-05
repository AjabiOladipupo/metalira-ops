/**
 * Security re-review M-1 (PE.1, 4 Dec 2026): the worker app notice and Settings > Company > Lira
 * say names and work details go to the AI processor "under strict zero-retention data protection
 * terms". That rests on every model request asking OpenRouter to route only to upstream providers
 * that keep nothing and don't train (`zdr: true`, `data_collection: "deny"`). This pins the
 * request body as it leaves the app, so the notice can't become untrue unnoticed. No network: the
 * fetch is stubbed.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { askModel } from "@/server/lira/ask";
import { hostRequestOptions, liraModel } from "@/server/lira/model";

const OPENROUTER = { baseURL: "https://openrouter.ai/api/v1", apiKey: "test-key", model: "m" };

function completion() {
  return new Response(
    JSON.stringify({
      id: "x",
      object: "chat.completion",
      created: 0,
      model: "m",
      choices: [
        { index: 0, message: { role: "assistant", content: "Done." }, finish_reason: "stop" },
      ],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Lira's model requests ask for zero retention", () => {
  it("asks OpenRouter for zero-retention endpoints and no data collection", () => {
    expect(hostRequestOptions(OPENROUTER)).toMatchObject({
      provider: { data_collection: "deny", zdr: true },
    });
  });

  it("sends both in the body of every question", async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: { body?: unknown }) => {
        bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return completion();
      }),
    );
    await askModel({
      model: liraModel(OPENROUTER),
      instructions: "Answer briefly.",
      messages: [{ role: "user", content: "Hello" }],
      tools: {},
      requestOptions: hostRequestOptions(OPENROUTER),
    });
    expect(bodies.length).toBeGreaterThan(0);
    for (const body of bodies) {
      expect(body.provider).toEqual({ data_collection: "deny", zdr: true });
    }
  });
});
