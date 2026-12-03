import "server-only";

import { generateText, isStepCount, type LanguageModel, type ToolSet } from "ai";

import type { LiraTurn } from "@/lib/lira";

import { LIRA_PROVIDER } from "./model";

/**
 * One question to Lira: the conversation so far, the instructions and the read tools, through
 * the provider-neutral AI SDK loop (docs/LIRA_STAGE_1.md). Knows nothing about sessions or
 * the database, so the eval harness and unit tests drive it with the AI SDK's mock model.
 *
 * Nothing here logs: the question, the answer and tool results never reach a log or Sentry.
 */

/** At most this many model steps (tool calls and the final answer) per question. */
export const MAX_STEPS = 5;
/** Output cap per model call. */
export const MAX_OUTPUT_TOKENS = 800;
/** A question that takes longer than this is given up. */
export const ASK_TIMEOUT_MS = 45_000;

export interface AskInput {
  model: LanguageModel;
  instructions: string;
  messages: readonly LiraTurn[];
  tools: ToolSet;
  abortSignal?: AbortSignal;
  /** Host-specific request-body fields (./model.ts `hostRequestOptions`). */
  requestOptions?: Record<string, unknown>;
  /** Smaller limits for a supervisor's question (slice L2.21): 4 steps, 500 tokens. */
  maxSteps?: number;
  maxOutputTokens?: number;
}

export interface AskOutcome {
  text: string;
  /** Tool names in the order the model called them (failed calls included). */
  toolCalls: string[];
  inputTokens: number;
  outputTokens: number;
  /** Each model step's tool calls and text, for the eval harness's recordings. Never logged. */
  steps: { toolCalls: { toolName: string; input: unknown }[]; text: string }[];
}

export async function askModel({
  model,
  instructions,
  messages,
  tools,
  abortSignal,
  requestOptions,
  maxSteps = MAX_STEPS,
  maxOutputTokens = MAX_OUTPUT_TOKENS,
}: AskInput): Promise<AskOutcome> {
  const result = await generateText({
    model,
    instructions,
    messages: messages.map((m) => ({ role: m.role, content: m.content })),
    tools,
    stopWhen: isStepCount(Math.min(maxSteps, MAX_STEPS)),
    maxOutputTokens: Math.min(maxOutputTokens, MAX_OUTPUT_TOKENS),
    temperature: 0.2,
    // No AI SDK telemetry: it would hand the prompt and answer to tracing (Sentry). Never.
    telemetry: { isEnabled: false },
    abortSignal: abortSignal ?? AbortSignal.timeout(ASK_TIMEOUT_MS),
    ...(requestOptions && Object.keys(requestOptions).length > 0
      ? { providerOptions: { [LIRA_PROVIDER]: requestOptions as Record<string, never> } }
      : {}),
  });
  return {
    text: result.text.trim(),
    toolCalls: result.steps.flatMap((step) => step.toolCalls.map((call) => call.toolName)),
    inputTokens: tokenCount(result.totalUsage.inputTokens),
    outputTokens: tokenCount(result.totalUsage.outputTokens),
    steps: result.steps.map((step) => ({
      toolCalls: step.toolCalls.map((call) => ({ toolName: call.toolName, input: call.input })),
      text: step.text,
    })),
  };
}

function tokenCount(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}
