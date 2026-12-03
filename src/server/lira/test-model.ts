import "server-only";

import type { LanguageModel } from "ai";
import type { MockLanguageModelV4 } from "ai/test";
import { cookies } from "next/headers";

import type { LiraConfig } from "./config";
import type { AskDeps } from "./specs";

/**
 * A scripted model for the end-to-end tests of Lira's cards (slice L2.2). The tests never call a
 * real model, and the stage 1 specs need Lira "not connected", so this is on only when all three
 * hold:
 * - the app was started by Playwright with `LIRA_TEST_MODEL=1` (playwright.config.ts);
 * - it is not running on Vercel;
 * - the browser sent the `metalira-lira-test-model=1` cookie (only the card specs set it).
 *
 * It understands one sentence, "propose <capability> <JSON input>", and calls that capability's
 * `propose__` tool with the input, through the real card path. It has no confirm tool to call:
 * nothing changes until the person presses Confirm, as with the real model.
 */

export const LIRA_TEST_COOKIE = "metalira-lira-test-model";

const TEST_CONFIG: LiraConfig = {
  baseURL: "http://localhost/lira-test-model",
  apiKey: "test",
  model: "test/scripted",
};

function allowed(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.LIRA_TEST_MODEL === "1" && !env.VERCEL && !env.VERCEL_ENV;
}

/** Whether this request uses the scripted model. */
export async function liraTestModelActive(): Promise<boolean> {
  if (!allowed()) return false;
  try {
    return (await cookies()).get(LIRA_TEST_COOKIE)?.value === "1";
  } catch {
    return false;
  }
}

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};

const PROPOSE = /^propose ([a-z_]+(?:\.[a-z_]+)+) (\{[\s\S]*\})\s*$/;

type PromptMessage = { role: string; content: unknown };

function lastText(prompt: readonly PromptMessage[], role: string): string {
  const message = [...prompt].reverse().find((m) => m.role === role);
  if (!message) return "";
  if (typeof message.content === "string") return message.content;
  if (!Array.isArray(message.content)) return "";
  return message.content
    .map((part: { type?: string; text?: string }) =>
      part.type === "text" ? (part.text ?? "") : "",
    )
    .join("");
}

function lastToolOutput(prompt: readonly PromptMessage[]): unknown {
  const message = prompt.at(-1);
  if (!message || message.role !== "tool" || !Array.isArray(message.content)) return undefined;
  const part = message.content.find((p: { type?: string }) => p.type === "tool-result") as
    { output?: { value?: unknown } } | undefined;
  return part?.output?.value;
}

export function scriptedLiraModel(Mock: typeof MockLanguageModelV4): LanguageModel {
  let step = 0;
  return new Mock({
    doGenerate: async ({ prompt, tools }) => {
      step += 1;
      const messages = prompt as unknown as PromptMessage[];
      const text = (value: string) => ({
        content: [{ type: "text" as const, text: value }],
        finishReason: { unified: "stop" as const, raw: undefined },
        usage,
        warnings: [],
      });
      if (messages.at(-1)?.role === "tool") {
        const out = lastToolOutput(messages) as { ok?: boolean; refusal?: string } | undefined;
        return text(
          out?.ok
            ? "Here is a card for that. Check it and press Confirm to make the change."
            : `I couldn't make that card. ${out?.refusal ?? ""}`.trim(),
        );
      }
      const match = PROPOSE.exec(lastText(messages, "user").trim());
      if (!match || step > 1) return text('Test model: ask "propose <capability> <JSON input>".');
      const toolName = `propose__${match[1]!.replace(/\./g, "__")}`;
      // Like a real model, it can only call a tool it was given (the person's role decides).
      if (!(tools ?? []).some((t) => t.name === toolName)) {
        return text("Test model: that change isn't offered to you.");
      }
      return {
        content: [
          {
            type: "tool-call" as const,
            toolCallId: "call-1",
            toolName,
            input: match[2]!,
          },
        ],
        finishReason: { unified: "tool-calls" as const, raw: undefined },
        usage,
        warnings: [],
      };
    },
  });
}

/** The ask spec's dependencies for this request: the scripted model, or the real ones. */
export async function liraTestDeps(): Promise<AskDeps | undefined> {
  if (!(await liraTestModelActive())) return undefined;
  // Loaded only here, so the mock model never loads outside the test build's scripted path.
  const { MockLanguageModelV4 } = await import("ai/test");
  return { config: () => TEST_CONFIG, model: () => scriptedLiraModel(MockLanguageModelV4) };
}
