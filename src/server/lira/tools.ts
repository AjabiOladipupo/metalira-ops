import "server-only";

import { tool, type ToolSet } from "ai";
import { z } from "zod";

import { hasAnyPack, type Access } from "@/lib/access";
import { liraDownloadIn, type LiraDownload, type LiraLink } from "@/lib/lira";
import { shownIn, type AppMode } from "@/lib/app-mode";
import type { BusinessType, ModuleId, Modules } from "@/lib/modules";
import { canAccessHref, moduleForHref } from "@/lib/nav";
import { ROLE_LABELS, type ManagerRole } from "@/lib/roles";
import { CAPABILITIES } from "@/server/capabilities/registry";
import { capabilityPacks, type Capability } from "@/server/capabilities/types";
import { accessOf, MutationError, type MutationContext } from "@/server/identity/mutate";

import { hiddenReadArea, liraAreaRefusal, modelRoleSubject } from "./areas";

import { cleanModelText, cleanResult } from "./clean";
import { LIRA_LINKS } from "./links";
import { COMPOSITE_READS, DOWNLOAD_READS, toldWhoIsAsking } from "./reads/names";

/**
 * Lira's tools (docs/LIRA_STAGE_1.md decision 7): the registry's reads that the agent may use,
 * and nothing else. This file is the one dispatcher the registry rules ask for
 * (src/server/capabilities/types.ts): it checks the person's role against the capability's
 * `roles`, refuses a part the company has switched off, parses the input with the capability's
 * own Zod schema, and calls `read` with the person's own Supabase client, so row-level security
 * applies exactly as on the screens. It never uses the secret key. Results are cleaned
 * (./clean.ts) before the model sees them.
 *
 * Stage 2 (docs/LIRA.md "Stage 2 plan", L2.1): the tool list is built for the company. A read
 * whose screen sits in a part the company has switched off, or that only applies to a company
 * running staff at client sites, is not offered at all (fewer tokens, fewer wrong answers), and
 * the dispatcher refuses it again if it is called anyway. Role is not filtered here: a read the
 * person's role can't see stays listed so Lira can say which roles can (stage 1 decision 10).
 *
 * Slice CR.5 (docs/ROLES.md): checks read the person's access (their packs, from the session),
 * and a read in a part of the app their custom role hides (./areas.ts) is not offered at all and
 * is refused if called anyway.
 */

/** What decides which reads a company is offered. */
export interface LiraCompany {
  /** The company's module switches (a read in a switched-off part is not offered). */
  modules: Modules;
  /** What the company does (src/lib/modules.ts). */
  businessType: BusinessType;
  /**
   * Simple or Full (slice 11.8). In Simple, the links under an answer leave out the screens the
   * menu hides (Costs, Stores, Overhead). Only the offer changes: a read stays allowed by role
   * and area exactly as before. Left out (tests, the eval harness), nothing is left out.
   */
  appMode?: AppMode;
}

export interface LiraToolContext extends Omit<MutationContext, "role">, LiraCompany {
  role: ManagerRole;
  /**
   * The person's access from the session (CR.5): their packs, a custom role's areas and Lira
   * switch. Without it, the access the built-in `role` gives (tests, the eval harness).
   */
  access?: Access;
}

export interface LiraToolbox {
  tools: ToolSet;
  /** Links to the screens behind the tools that answered, in the order first used. */
  links: () => LiraLink[];
  /** Downloads the download reads made (L2.12), newest last; never shown to the model. */
  downloads?: () => LiraDownload[];
}

/**
 * What a tool returns: the cleaned data, or a plain refusal. A download read (L2.12) also
 * carries its signed link in `download`, which the toolbox takes out before the model sees it.
 */
export type ToolOutput =
  | { ok: true; data: unknown; download?: LiraDownload; buttons?: LiraLink[] }
  | { ok: false; refusal: string };

const UUID_SEGMENT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `href` cut back to the path before its first record id (a UUID segment); unchanged without one. */
export function idFreeHref(href: string): string {
  const parts = href.split("/");
  const at = parts.findIndex((part) => UUID_SEGMENT.test(part));
  return at < 0 ? href : parts.slice(0, at).join("/") || "/app";
}

/**
 * The model never needs a record id (slice 11.9 security review, Low 1): a link such as the first
 * client's "Add a site" form carries one in its path. Every `href` in a result is cut back to the
 * id-free path before the model sees it; `changed` says whether any was, so the caller keeps the
 * exact links for the panel's buttons (`linksIn` of the raw result) and gives the model the rest.
 */
export function hideIdLinks(data: unknown): { data: unknown; changed: boolean } {
  let changed = false;
  const walk = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(walk);
    if (!value || typeof value !== "object") return value;
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value)) {
      if (key === "href" && typeof v === "string") {
        const clean = idFreeHref(v);
        if (clean !== v) changed = true;
        out[key] = clean;
      } else {
        out[key] = walk(v);
      }
    }
    return out;
  };
  const result = walk(data);
  return { data: result, changed };
}

/**
 * Splits a download read's result (L2.12): the checked link, and the rest for the model. A link
 * that fails the check is dropped, never passed on.
 */
export function takeDownload(data: unknown): { data: unknown; download: LiraDownload | null } {
  if (!data || typeof data !== "object" || Array.isArray(data)) return { data, download: null };
  const { download, ...rest } = data as Record<string, unknown>;
  return { data: rest, download: liraDownloadIn(download) };
}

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

/**
 * Reads whose screen has no switch of its own (it sits under Settings or Collections) but whose
 * subject belongs to a part: leave types and holidays are People's, payroll payout debits are
 * Payroll's. With that part off they are not offered, even though the screen still opens.
 */
export const READ_MODULE: Readonly<Record<string, ModuleId>> = {
  "leave.setup_summary": "people",
  "calendar.holidays": "people",
  "calendar.official_holidays": "people",
  "payout_matches.summary": "payroll",
  // L2.10 (decision 24): overtime comes from rostered shifts, so the leak needs Shifts on.
  "billing.overtime_leak": "shifts",
};

/**
 * Reads about clock-in, guard posts and headcount: geofences, attendance settings, location
 * consents, posts and shifts a week. Their screens sit in parts with no module switch (Clients,
 * Settings), so the switches alone would offer them to every company. They apply only to a
 * company that runs staff at client sites: the workforce business type, or a services company
 * that has turned Shifts on.
 */
export const SITE_STAFF_READS: ReadonlySet<string> = new Set([
  "checkpoints.for_site",
  "company.attendance_settings",
  "consents.summary",
  "headcount.for_contract",
  "headcount.summary",
  "offices.list",
  "posts.for_contract",
  "posts.history",
  "sites.without_geofence",
]);

/**
 * Slice 13.6: the late and no-show minutes moved to a page that goes with Shifts. Who is offered
 * the read didn't change with it: `SITE_STAFF_READS` still decides, and the link is left out while
 * the page is off.
 */
const NOT_BY_SCREEN: ReadonlySet<string> = new Set(["company.attendance_settings"]);

export type LiraToolAvailability = "offered" | "no_screen" | "switched_off" | "not_applicable";

/** Whether the company is offered one of Lira's reads, and if not, why. */
export function liraToolAvailability(
  capability: Capability,
  company: LiraCompany,
): LiraToolAvailability {
  // Fail closed: a read with no screen has no module switch to check, so Lira doesn't use it.
  const link = LIRA_LINKS[capability.name];
  if (!link) return "no_screen";
  const parts = [
    NOT_BY_SCREEN.has(capability.name) ? null : moduleForHref(link.href),
    READ_MODULE[capability.name],
  ];
  if (parts.some((part) => part && !company.modules[part])) return "switched_off";
  if (
    SITE_STAFF_READS.has(capability.name) &&
    company.businessType !== "workforce" &&
    !company.modules.shifts
  ) {
    return "not_applicable";
  }
  return "offered";
}

/** The reads this company is offered, in registry order. */
export function liraCapabilitiesFor(company: LiraCompany): Capability[] {
  return liraCapabilities().filter((c) => liraToolAvailability(c, company) === "offered");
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
  // "Custom role" is a kind, not a pack: it never names who can (CR.5).
  const labels = roles.filter((r) => r !== "custom").map((r) => ROLE_LABELS[r]);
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
  // By the person's packs (CR.5: a custom role's too), then the parts of the app it shows.
  const access = accessOf(ctx);
  if (!hasAnyPack(access, capabilityPacks(capability))) {
    return {
      ok: false,
      // Never a custom role's typed name: this goes to the model (security review M1, CR.5).
      refusal: `${modelRoleSubject(access)} can't see this. ${roleList(capability.roles)} can.`,
    };
  }
  const hidden = hiddenReadArea(capability.name, access);
  if (hidden) return { ok: false, refusal: liraAreaRefusal(hidden, access) };
  const availability = liraToolAvailability(capability, ctx);
  if (availability === "no_screen") return { ok: false, refusal: "Lira can't use that." };
  if (availability === "switched_off") {
    return { ok: false, refusal: "That part of the app is switched off for this company." };
  }
  if (availability === "not_applicable") {
    return { ok: false, refusal: "That doesn't apply to this company: it doesn't use Shifts." };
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
    // Only a composite read (L2.3) or a pay-aware read (L2.R) is told who is asking, from the
    // session, never from input: a composite read's sections check the role of each read they
    // reuse, and a pay-aware read adds pay only for roles that see it on screen.
    const data = await capability.read!(
      toldWhoIsAsking(capability.name)
        ? {
            supabase: ctx.supabase,
            organisationId: ctx.organisationId,
            viewer: {
              userId: ctx.userId,
              role: ctx.role,
              // CR.5: packs and areas, so each section and the pay checks follow the role.
              access,
              modules: ctx.modules,
              businessType: ctx.businessType,
              // Slice 11.9: the reads that offer screens leave out what Simple hides.
              ...(ctx.appMode ? { appMode: ctx.appMode } : {}),
            },
          }
        : { supabase: ctx.supabase, organisationId: ctx.organisationId },
      parsed.data,
    );
    if (DOWNLOAD_READS.has(capability.name)) {
      // L2.12: the signed link never reaches the model; the panel shows it as a button.
      const split = takeDownload(data);
      return split.download
        ? { ok: true, data: cleanResult(split.data), download: split.download }
        : { ok: true, data: cleanResult(split.data) };
    }
    if (COMPOSITE_READS.has(capability.name)) {
      // Slice 11.9 Low 1: record ids stay out of what the model sees; the exact links go to the
      // panel's buttons through `buttons`, which the toolbox takes out.
      const hidden = hideIdLinks(data);
      if (hidden.changed) {
        return { ok: true, data: cleanResult(hidden.data), buttons: linksIn(data) };
      }
    }
    return { ok: true, data: cleanResult(data) };
  } catch (error) {
    if (error instanceof MutationError && error.code !== "failed") {
      // L2.20 security review L2: a refusal's words go through the same filter as the data.
      return { ok: false, refusal: cleanModelText(error.message) };
    }
    // Never log the error: it may carry the read's data.
    return { ok: false, refusal: "That lookup didn't work just now." };
  }
}

/**
 * The tools for one question, built for the person's company (`liraCapabilitiesFor`). `run` is
 * the seam the eval harness replaces.
 */
export function createLiraToolbox(
  ctx: LiraToolContext,
  run: (capability: Capability, input: unknown) => Promise<ToolOutput> = (capability, input) =>
    runLiraRead(ctx, capability, input),
): LiraToolbox {
  const used: string[] = [];
  // Screens a composite read's sections point at (L2.3), in the order they came.
  const sectionLinks = new Map<string, LiraLink[]>();
  const downloads: LiraDownload[] = [];
  const tools: ToolSet = {};
  const access = accessOf(ctx);
  // CR.5: a read in a part of the app the person's role hides is not offered at all.
  for (const capability of liraCapabilitiesFor(ctx)) {
    if (hiddenReadArea(capability.name, access)) continue;
    tools[toolNameFor(capability.name)] = tool({
      description: capability.description,
      inputSchema: (capability.input ?? NO_INPUT) as z.ZodType<Record<string, unknown>>,
      execute: async (input: unknown) => {
        const output = await run(capability, input);
        if (output.ok && !used.includes(capability.name)) used.push(capability.name);
        if (output.ok && COMPOSITE_READS.has(capability.name)) {
          sectionLinks.set(capability.name, output.buttons ?? linksIn(output.data));
        }
        if (output.ok && DOWNLOAD_READS.has(capability.name)) {
          // L2.12: keep the signed link for the panel; the model gets the rest.
          const download = output.download ?? null;
          if (download && !downloads.some((d) => d.href === download.href)) {
            downloads.push(download);
          }
          return { ok: true, data: output.data } satisfies ToolOutput;
        }
        // The exact links are for the panel only: the model gets the data.
        if (output.ok && output.buttons)
          return { ok: true, data: output.data } satisfies ToolOutput;
        return output;
      },
    });
  }
  return {
    tools,
    links: () => {
      const seen = new Set<string>();
      const links: LiraLink[] = [];
      const add = (link: LiraLink | undefined) => {
        if (!link || seen.has(link.href)) return;
        if (!canAccessHref(access, link.href, ctx.modules)) return;
        // Slice 11.8: Simple mode doesn't point to the screens its menu leaves out.
        if (!shownIn(ctx.appMode ?? "full", link.href)) return;
        seen.add(link.href);
        links.push(link);
      };
      for (const name of used) {
        add(LIRA_LINKS[name]);
        for (const link of sectionLinks.get(name) ?? []) add(link);
      }
      return links;
    },
    // At most 2 a question (the last two made): a report and a pack asked together.
    downloads: () => downloads.slice(-2),
  };
}

/** At most this many links a composite read adds under an answer. */
export const MAX_SECTION_LINKS = 8;

/**
 * The `links` a composite read returned: internal `/app/` paths with a short label only, at most
 * `MAX_SECTION_LINKS`. The read builds them on the server from `LIRA_LINKS` and the nav (never
 * from a record or the model), and the panel still shows only those the role may open.
 */
export function linksIn(data: unknown): LiraLink[] {
  if (!data || typeof data !== "object" || Array.isArray(data)) return [];
  const raw = (data as { links?: unknown }).links;
  if (!Array.isArray(raw)) return [];
  const out: LiraLink[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const { href, label } = item as { href?: unknown; label?: unknown };
    if (typeof href !== "string" || typeof label !== "string") continue;
    if (!/^\/app(\/[a-z0-9-]+)*$/.test(href) || label.length === 0 || label.length > 60) continue;
    out.push({ href, label });
    if (out.length >= MAX_SECTION_LINKS) break;
  }
  return out;
}
