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
import { LIRA_WORKER_CARDS, LIRA_WORKER_READS, WORKER_SHIFTS_ONLY } from "./names";

/**
 * A worker's own Lira tools (slice 9.7): the registry's worker-audience reads named in ./names.ts,
 * and nothing else. The dispatcher checks what the manager's and supervisor's check (the capability
 * is a worker tool, its part of the app is on, its input passes its own Zod schema) and calls `read`
 * with the worker's own client and their own record id from the session; the database narrows every
 * answer to their own record. It never uses the secret key. Results are cleaned before the model
 * sees them (and, in ./specs.ts, names replaced by codes). Links go only to the worker app.
 */

/** Who asks: a worker login, in their company, with their own record from the session. */
export interface WorkerToolContext extends Omit<MutationContext, "role"> {
  role: "worker";
  workerId: string;
  modules: Modules;
}

/** A read Lira may use for a worker about their own record. */
export function isWorkerTool(c: Capability): boolean {
  return (
    c.kind === "read" &&
    c.audience === "worker" &&
    c.agent &&
    LIRA_WORKER_READS.has(c.name) &&
    typeof c.read === "function"
  );
}

/** A worker's own request Lira may offer as a card (never money, never a decision). */
export function isWorkerCardCapability(c: Capability): boolean {
  return (
    c.kind === "write" &&
    c.audience === "worker" &&
    c.agent &&
    LIRA_WORKER_CARDS.has(c.name) &&
    c.action !== null &&
    typeof c.preview === "function"
  );
}

/** The screens behind the worker's reads. */
export const WORKER_LIRA_LINKS: Readonly<Record<string, LiraLink>> = {
  "me.shifts": { href: "/m/shifts", label: "My shifts" },
  "me.hours": { href: "/m/hours", label: "My hours" },
  "me.leave_balance": { href: "/m/leave", label: "My leave" },
  "me.payslip_explain": { href: "/m/payslips", label: "My pay" },
  "me.pay_estimate": { href: "/m/payslips", label: "My pay" },
  "me.inbox_count": { href: "/m/inbox", label: "Inbox" },
};

export type WorkerToolAvailability = "offered" | "no_screen" | "switched_off";

export function workerToolAvailability(
  capability: Capability,
  modules: Modules,
): WorkerToolAvailability {
  const link = WORKER_LIRA_LINKS[capability.name];
  if (!link || !isSafeWorkerLiraHref(link.href)) return "no_screen";
  if (WORKER_SHIFTS_ONLY.has(capability.name) && !modules.shifts) return "switched_off";
  return "offered";
}

let cached: readonly Capability[] | null = null;

export function workerCapabilities(): readonly Capability[] {
  cached ??= CAPABILITIES.filter(isWorkerTool);
  return cached;
}

export function workerCapabilitiesFor(modules: Modules): Capability[] {
  return workerCapabilities().filter((c) => workerToolAvailability(c, modules) === "offered");
}

const NO_INPUT = z.object({});

/** Runs one read for the worker: tool, switch, schema, then the read as them. */
export async function runWorkerRead(
  ctx: WorkerToolContext,
  capability: Capability,
  rawInput: unknown,
): Promise<ToolOutput> {
  if (!isWorkerTool(capability)) return { ok: false, refusal: "Lira can't use that." };
  const availability = workerToolAvailability(capability, ctx.modules);
  if (availability === "no_screen") return { ok: false, refusal: "Lira can't use that." };
  if (availability === "switched_off") {
    return { ok: false, refusal: "That part of the app is switched off for your company." };
  }
  const parsed = (capability.input ?? NO_INPUT).safeParse(rawInput ?? {});
  if (!parsed.success) return { ok: false, refusal: "That lookup needs different input." };
  try {
    const data = await capability.read!(
      { supabase: ctx.supabase, organisationId: ctx.organisationId, workerId: ctx.workerId },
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
export function workerToolName(capabilityName: string): string {
  return capabilityName.replace(/\./g, "__");
}

export interface WorkerToolbox {
  tools: ToolSet;
  links: () => LiraLink[];
}

/**
 * The tools for one worker question. `run` is the seam the eval replay replaces; `wrap` is where
 * ./specs.ts maps names to codes on the way out and back.
 */
export function createWorkerToolbox(
  ctx: WorkerToolContext,
  run: (capability: Capability, input: unknown) => Promise<ToolOutput> = (capability, input) =>
    runWorkerRead(ctx, capability, input),
  wrap: {
    input: (value: unknown) => unknown;
    output: (value: ToolOutput) => ToolOutput;
  } = { input: (v) => v, output: (v) => v },
): WorkerToolbox {
  const used: string[] = [];
  const tools: ToolSet = {};
  for (const capability of workerCapabilitiesFor(ctx.modules)) {
    tools[workerToolName(capability.name)] = tool({
      description: capability.description,
      inputSchema: (capability.input ?? NO_INPUT) as z.ZodType<Record<string, unknown>>,
      execute: async (input: unknown) => {
        const output = await run(capability, wrap.input(input));
        if (output.ok && !used.includes(capability.name)) used.push(capability.name);
        return wrap.output(output);
      },
    });
  }
  return {
    tools,
    links: () => {
      const seen = new Set<string>();
      const out: LiraLink[] = [];
      for (const name of used) {
        const link = WORKER_LIRA_LINKS[name];
        if (!link || seen.has(link.href) || !isSafeWorkerLiraHref(link.href)) continue;
        seen.add(link.href);
        out.push(link);
      }
      return out;
    },
  };
}
