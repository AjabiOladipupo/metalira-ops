import "server-only";

import { tool, type ToolSet } from "ai";
import { z } from "zod";

import { isSafeWorkerLiraHref, type LiraLink } from "@/lib/lira";
import type { Modules } from "@/lib/modules";
import { CAPABILITIES } from "@/server/capabilities/registry";
import type { Capability } from "@/server/capabilities/types";
import { MutationError, type MutationContext } from "@/server/identity/mutate";

import { cleanModelText, cleanResult } from "../clean";
import type { ToolOutput } from "../tools";
import {
  LIRA_SUPERVISOR_CARDS,
  LIRA_SUPERVISOR_READS,
  SUPERVISOR_PEOPLE_READS,
  SUPERVISOR_SHIFTS_READS,
} from "./names";

/**
 * A crew supervisor's Lira tools (slice L2.21): the registry's worker-audience reads named in
 * ./names.ts, and nothing else. The dispatcher here checks what the manager one checks (the
 * capability is a supervisor tool, its part of the app is on, its input passes its own Zod
 * schema) and calls `read` with the supervisor's own client, so the database narrows every
 * answer to their own crew. It never uses the secret key. Results are cleaned before the model
 * sees them. Links go only to the worker app's own screens.
 */

/** Who asks: a worker login that supervises a crew, in their company. */
export interface SupervisorToolContext extends Omit<MutationContext, "role"> {
  role: "worker";
  modules: Modules;
}

/** A read Lira may use for a supervisor. */
export function isSupervisorTool(c: Capability): boolean {
  return (
    c.kind === "read" &&
    c.audience === "worker" &&
    c.agent &&
    LIRA_SUPERVISOR_READS.has(c.name) &&
    typeof c.read === "function"
  );
}

/**
 * A change Lira may offer a supervisor as a card (slice L2.21 S.2): a worker-audience write the
 * registry marks `agent: true`, named in LIRA_SUPERVISOR_CARDS. Never `money`.
 */
export function isSupervisorCardCapability(c: Capability): boolean {
  return (
    c.kind === "write" &&
    c.audience === "worker" &&
    c.agent &&
    LIRA_SUPERVISOR_CARDS.has(c.name) &&
    c.action !== null &&
    typeof c.preview === "function"
  );
}

/** The screens behind the supervisor's reads, in the worker app. */
export const SUPERVISOR_LIRA_LINKS: Readonly<Record<string, LiraLink>> = {
  "crew.today": { href: "/m/crew", label: "Clock in crew" },
  "crew_team.summary": { href: "/m/team", label: "My team" },
  "crew_team.days": { href: "/m/team", label: "My team" },
  "crew_team.leave": { href: "/m/team", label: "My team" },
};

export type SupervisorToolAvailability = "offered" | "no_screen" | "switched_off";

/** Whether a supervisor is offered one of the reads, and if not, why. */
export function supervisorToolAvailability(
  capability: Capability,
  modules: Modules,
): SupervisorToolAvailability {
  const link = SUPERVISOR_LIRA_LINKS[capability.name];
  if (!link || !isSafeWorkerLiraHref(link.href)) return "no_screen";
  if (SUPERVISOR_SHIFTS_READS.has(capability.name) && !modules.shifts) return "switched_off";
  if (SUPERVISOR_PEOPLE_READS.has(capability.name) && !modules.people) return "switched_off";
  // The summary counts days (Shifts) and leave (People): offered while either is on.
  if (capability.name === "crew_team.summary" && !modules.shifts && !modules.people) {
    return "switched_off";
  }
  return "offered";
}

let cached: readonly Capability[] | null = null;

/** The supervisor's reads from the registry (read on first use: the registry imports Lira). */
export function supervisorCapabilities(): readonly Capability[] {
  cached ??= CAPABILITIES.filter(isSupervisorTool);
  return cached;
}

export function supervisorCapabilitiesFor(modules: Modules): Capability[] {
  return supervisorCapabilities().filter(
    (c) => supervisorToolAvailability(c, modules) === "offered",
  );
}

const NO_INPUT = z.object({});

/** Runs one read for the supervisor: tool, switch, schema, then the read as them. */
export async function runSupervisorRead(
  ctx: SupervisorToolContext,
  capability: Capability,
  rawInput: unknown,
): Promise<ToolOutput> {
  if (!isSupervisorTool(capability)) return { ok: false, refusal: "Lira can't use that." };
  const availability = supervisorToolAvailability(capability, ctx.modules);
  if (availability === "no_screen") return { ok: false, refusal: "Lira can't use that." };
  if (availability === "switched_off") {
    return { ok: false, refusal: "That part of the app is switched off for your company." };
  }
  const parsed = (capability.input ?? NO_INPUT).safeParse(rawInput ?? {});
  if (!parsed.success) {
    return { ok: false, refusal: "That lookup needs different input." };
  }
  try {
    const data = await capability.read!(
      { supabase: ctx.supabase, organisationId: ctx.organisationId },
      parsed.data,
    );
    return { ok: true, data: cleanResult(data) };
  } catch (error) {
    if (error instanceof MutationError && error.code !== "failed") {
      return { ok: false, refusal: cleanModelText(error.message) };
    }
    // Never log the error: it may carry the read's data.
    return { ok: false, refusal: "That lookup didn't work just now." };
  }
}

/** Providers accept only letters, digits, `_` and `-` in tool names. */
export function supervisorToolName(capabilityName: string): string {
  return capabilityName.replace(/\./g, "__");
}

export interface SupervisorToolbox {
  tools: ToolSet;
  links: () => LiraLink[];
}

/** The tools for one supervisor question. `run` is the seam the eval replay replaces. */
export function createSupervisorToolbox(
  ctx: SupervisorToolContext,
  run: (capability: Capability, input: unknown) => Promise<ToolOutput> = (capability, input) =>
    runSupervisorRead(ctx, capability, input),
): SupervisorToolbox {
  const used: string[] = [];
  const tools: ToolSet = {};
  for (const capability of supervisorCapabilitiesFor(ctx.modules)) {
    tools[supervisorToolName(capability.name)] = tool({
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
      const out: LiraLink[] = [];
      for (const name of used) {
        const link = SUPERVISOR_LIRA_LINKS[name];
        if (!link || seen.has(link.href) || !isSafeWorkerLiraHref(link.href)) continue;
        seen.add(link.href);
        out.push(link);
      }
      return out;
    },
  };
}
