import "server-only";

import { tool, type ToolSet } from "ai";
import { z } from "zod";

import type { LiraLink } from "@/lib/lira";
import type { Modules } from "@/lib/modules";
import { canAccessHref, moduleForHref } from "@/lib/nav";
import { ROLE_LABELS, type ManagerRole } from "@/lib/roles";
import { CAPABILITIES } from "@/server/capabilities/registry";
import type { Capability } from "@/server/capabilities/types";
import { MutationError, type MutationContext } from "@/server/identity/mutate";

import { cleanResult } from "./clean";
import { LIRA_LINKS } from "./links";

/**
 * Lira's tools (docs/LIRA_STAGE_1.md decision 7): the registry's reads that the agent may use,
 * and nothing else. This file is the one dispatcher the registry rules ask for
 * (src/server/capabilities/types.ts): it checks the person's role against the capability's
 * `roles`, refuses a part the company has switched off, parses the input with the capability's
 * own Zod schema, and calls `read` with the person's own Supabase client, so row-level security
 * applies exactly as on the screens. It never uses the secret key. Results are cleaned
 * (./clean.ts) before the model sees them.
 */

export interface LiraToolContext extends Omit<MutationContext, "role"> {
  role: ManagerRole;
  /** The company's module switches (a read in a switched-off part is refused). */
  modules: Modules;
}

export interface LiraToolbox {
  tools: ToolSet;
  /** Links to the screens behind the tools that answered, in the order first used. */
  links: () => LiraLink[];
}

/** What a tool returns to the model: the cleaned data, or a plain refusal. */
export type ToolOutput = { ok: true; data: unknown } | { ok: false; refusal: string };

/** Stage 1 exposes only reads the agent may use, for managers. */
export function isLiraTool(c: Capability): boolean {
  return c.kind === "read" && c.agent && c.audience === "manager" && typeof c.read === "function";
}

let cached: readonly Capability[] | null = null;

/**
 * Lira's tools from the registry. A function, not a constant: the registry imports Lira's
 * specs (for `lira.ask`), so it is read on first use, after both modules have loaded.
 */
export function liraCapabilities(): readonly Capability[] {
  cached ??= CAPABILITIES.filter(isLiraTool);
  return cached;
}

/** Providers accept only letters, digits, `_` and `-` in tool names. */
export function toolNameFor(capabilityName: string): string {
  return capabilityName.replace(/\./g, "__");
}

export function capabilityForTool(toolName: string): Capability | undefined {
  return liraCapabilities().find((c) => toolNameFor(c.name) === toolName);
}

const NO_INPUT = z.object({});

function roleList(roles: readonly ManagerRole[]): string {
  const labels = roles.map((r) => ROLE_LABELS[r]);
  if (labels.length <= 1) return labels.join("");
  return `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}`;
}

/** Runs one read for the person: role, switch, schema, then the read under their own RLS. */
export async function runLiraRead(
  ctx: LiraToolContext,
  capability: Capability,
  rawInput: unknown,
): Promise<ToolOutput> {
  if (!isLiraTool(capability)) {
    return { ok: false, refusal: "Lira can't use that." };
  }
  if (!capability.roles.includes(ctx.role)) {
    return {
      ok: false,
      refusal: `The ${ROLE_LABELS[ctx.role]} role can't see this. ${roleList(capability.roles)} can.`,
    };
  }
  // Fail closed: a read with no screen has no module switch to check, so Lira doesn't use it.
  const link = LIRA_LINKS[capability.name];
  if (!link) return { ok: false, refusal: "Lira can't use that." };
  const part = moduleForHref(link.href);
  if (part && !ctx.modules[part]) {
    return { ok: false, refusal: "That part of the app is switched off for this company." };
  }
  const parsed = (capability.input ?? NO_INPUT).safeParse(rawInput ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      ok: false,
      refusal: `That lookup needs different input${issue ? `: ${issue.message}` : ""}.`,
    };
  }
  try {
    const data = await capability.read!(
      { supabase: ctx.supabase, organisationId: ctx.organisationId },
      parsed.data,
    );
    return { ok: true, data: cleanResult(data) };
  } catch (error) {
    if (error instanceof MutationError && error.code !== "failed") {
      return { ok: false, refusal: error.message };
    }
    // Never log the error: it may carry the read's data.
    return { ok: false, refusal: "That lookup didn't work just now." };
  }
}

/** The tools for one question. `run` is the seam the eval harness replaces. */
export function createLiraToolbox(
  ctx: LiraToolContext,
  run: (capability: Capability, input: unknown) => Promise<ToolOutput> = (capability, input) =>
    runLiraRead(ctx, capability, input),
): LiraToolbox {
  const used: string[] = [];
  const tools: ToolSet = {};
  for (const capability of liraCapabilities()) {
    tools[toolNameFor(capability.name)] = tool({
      description: capability.description,
      inputSchema: (capability.input ?? NO_INPUT) as z.ZodType<Record<string, unknown>>,
      execute: async (input: unknown) => {
        const output = await run(capability, input);
        if (output.ok && !used.includes(capability.name)) used.push(capability.name);
        return output;
      },
    });
  }
  return {
    tools,
    links: () => {
      const seen = new Set<string>();
      const links: LiraLink[] = [];
      for (const name of used) {
        const link = LIRA_LINKS[name];
        if (!link || seen.has(link.href)) continue;
        if (!canAccessHref(ctx.role, link.href, ctx.modules)) continue;
        seen.add(link.href);
        links.push(link);
      }
      return links;
    },
  };
}
