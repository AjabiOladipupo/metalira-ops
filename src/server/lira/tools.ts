import "server-only";

import type { ToolSet } from "ai";

import type { LiraLink } from "@/lib/lira";
import type { ManagerRole } from "@/lib/roles";
import type { MutationContext } from "@/server/identity/mutate";

/**
 * Lira's tools (docs/LIRA_STAGE_1.md decision 7). Slice L1.1 ships none: Lira can only say it
 * can't look things up yet. Slice L1.2 builds the read tools from the capability registry here.
 */

export interface LiraToolContext extends Omit<MutationContext, "role"> {
  role: ManagerRole;
}

export interface LiraToolbox {
  tools: ToolSet;
  /** Links to the screens behind the tools that answered, in the order they were first used. */
  links: () => LiraLink[];
}

export function createLiraToolbox(ctx: LiraToolContext): LiraToolbox {
  void ctx;
  return { tools: {}, links: () => [] };
}
