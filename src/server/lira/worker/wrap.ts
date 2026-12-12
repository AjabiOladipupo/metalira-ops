import "server-only";

import type { ToolSet } from "ai";

import type { Pseudonymiser } from "./pseudonymise";

/**
 * Names out, codes in, at the tool boundary (slice 9.7, owner decision 4): every tool's input from
 * the model has codes put back as names before it runs (a card made for "Worker W1" names nobody
 * else), and every result the model gets has names replaced by codes. The card the worker sees
 * keeps the real words: only what goes back to the model is masked.
 */
export function pseudonymiseTools(tools: ToolSet, p: Pseudonymiser): ToolSet {
  const out: ToolSet = {};
  for (const [name, t] of Object.entries(tools)) {
    const execute = t.execute;
    if (!execute) {
      out[name] = t;
      continue;
    }
    out[name] = {
      ...t,
      execute: async (input: unknown, options: Parameters<NonNullable<typeof execute>>[1]) => {
        const result: unknown = await execute(p.unmaskDeep(input), options);
        return p.maskDeep(result);
      },
    } as typeof t;
  }
  return out;
}
