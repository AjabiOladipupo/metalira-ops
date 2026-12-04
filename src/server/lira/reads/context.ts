import "server-only";

import { hasAnyPack } from "@/lib/access";
import type { LiraLink } from "@/lib/lira";
import { canAccessHref, moduleForHref } from "@/lib/nav";
import {
  viewerAccess,
  type Capability,
  type ReadContext,
  type ReadViewer,
} from "@/server/capabilities/types";
import { MutationError } from "@/server/identity/mutate";

import { hiddenReadArea } from "../areas";
import { LIRA_LINKS } from "../links";
import { toldWhoIsAsking } from "./names";

/**
 * The shared plumbing of Lira's composite reads (docs/LIRA.md stage 2, L2.3).
 *
 * A composite read answers across areas ("what needs me", "where is cash stuck") from reads that
 * already exist. Each section runs one of those reads only when the person could run it
 * themselves: their role is in that read's `roles`, and its part of the app is on for the company
 * (`liraToolAvailability`, the same check Lira's dispatcher makes). A section the person can't
 * see is left out, never summarised. The reads run with the person's own Supabase client, so
 * row-level security applies as on the screens; nothing here uses the secret key.
 *
 * Money is never added up here: totals come from the reused reads as whole-kobo text, and the
 * dispatcher formats them once, at the edge (./clean.ts).
 */

export interface CompositeContext extends Omit<ReadContext, "viewer"> {
  viewer: ReadViewer;
}

/** Finds a registry capability by name. The registry is loaded on first use (import cycle). */
export type CapabilityLookup = (name: string) => Capability | undefined;

export async function registryLookup(): Promise<CapabilityLookup> {
  const { findCapability } = await import("@/server/capabilities/registry");
  return findCapability;
}

/** The viewer a composite read needs; refuses when it is called without one. */
export function withViewer(ctx: ReadContext): CompositeContext {
  if (!ctx.viewer) {
    throw new MutationError("forbidden", "Ask Lira for this: it needs to know who is asking.");
  }
  return { supabase: ctx.supabase, organisationId: ctx.organisationId, viewer: ctx.viewer };
}

export type SectionResult<T> =
  /** The read answered. */
  | { status: "ok"; data: T }
  /** The person's role can't run the read, or its part of the app is off: leave it out. */
  | { status: "hidden" }
  /** The read failed; say so without its details. */
  | { status: "failed" };

/**
 * Whether the person may run `capability` for this company: their role is in its `roles`, their
 * role shows its areas (CR.5, ../areas.ts), and Lira's dispatcher would offer it (its screen's
 * part, and READ_MODULE's, are on).
 */
export async function mayRead(ctx: CompositeContext, capability: Capability): Promise<boolean> {
  if (capability.kind !== "read" || typeof capability.read !== "function") return false;
  const access = viewerAccess(ctx.viewer);
  if (!hasAnyPack(access, capability.roles)) return false;
  if (hiddenReadArea(capability.name, access)) return false;
  const { liraToolAvailability } = await import("../tools");
  return (
    liraToolAvailability(capability, {
      modules: ctx.viewer.modules,
      businessType: ctx.viewer.businessType,
    }) === "offered"
  );
}

/**
 * Runs one existing read as a section, after the role and module checks. `input` goes through
 * the read's own schema. Errors are never logged (they may carry the read's data).
 */
export async function readSection<T>(
  ctx: CompositeContext,
  lookup: CapabilityLookup,
  name: string,
  input: unknown = {},
): Promise<SectionResult<T>> {
  const capability = lookup(name);
  if (!capability || !(await mayRead(ctx, capability))) return { status: "hidden" };
  const parsed = capability.input ? capability.input.safeParse(input ?? {}) : null;
  if (parsed && !parsed.success) return { status: "failed" };
  try {
    // Only a composite or pay-aware read is told who is asking (./names.ts); every other read gets the
    // client and the company, as Lira's dispatcher gives it.
    const readCtx: ReadContext = toldWhoIsAsking(capability.name)
      ? { supabase: ctx.supabase, organisationId: ctx.organisationId, viewer: ctx.viewer }
      : { supabase: ctx.supabase, organisationId: ctx.organisationId };
    const data = await capability.read!(readCtx, parsed ? parsed.data : {});
    return { status: "ok", data: data as T };
  } catch {
    return { status: "failed" };
  }
}

/**
 * Whether the person could make the decision `capability` stands for (a write that is not
 * Lira's, such as approving a bank-detail change): their role is in its `roles` and the screen
 * where it is made, `href`, is in a part that is on and opens for their role.
 */
export function mayDecide(
  ctx: CompositeContext,
  capability: Capability | undefined,
  href: string,
): boolean {
  const who = viewerAccess(ctx.viewer);
  if (!capability || !hasAnyPack(who, capability.roles)) return false;
  const part = moduleForHref(href);
  if (part && !ctx.viewer.modules[part]) return false;
  return canAccessHref(who, href, ctx.viewer.modules);
}

/** The screen behind a reused read, if the person's role may open it. */
export function screenFor(ctx: CompositeContext, readName: string): LiraLink | null {
  return screen(ctx, LIRA_LINKS[readName] ?? null);
}

/** `link` if the person's role may open it with the company's parts, else null. */
export function screen(ctx: CompositeContext, link: LiraLink | null): LiraLink | null {
  if (!link) return null;
  return canAccessHref(viewerAccess(ctx.viewer), link.href, ctx.viewer.modules) ? link : null;
}

/** The distinct links, in order, for the result's `links` (the panel shows them). */
export function distinctLinks(links: readonly (LiraLink | null)[]): LiraLink[] {
  const seen = new Set<string>();
  const out: LiraLink[] = [];
  for (const link of links) {
    if (!link || seen.has(link.href)) continue;
    seen.add(link.href);
    out.push(link);
  }
  return out;
}
