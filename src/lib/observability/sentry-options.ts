import { scrubEvent } from "./scrub";

/**
 * Sentry options shared by the browser and the Node server.
 * Error monitoring plus 10% of traces. No session replay and no default PII (rule 9).
 */
export function sharedSentryOptions(environment: string | undefined) {
  return {
    environment: environment ?? "development",
    tracesSampleRate: 0.1,
    sendDefaultPii: false,
    beforeSend: scrubEvent,
    beforeSendTransaction: scrubEvent,
    // Lira (docs/LIRA_STAGE_1.md decision 5): the AI SDK traces model calls by default, and
    // Sentry would record their prompts, tool results and answers. Never.
    dataCollection: {
      genAI: { inputs: false, outputs: false },
      mcp: { inputs: false, outputs: false },
    },
  };
}
