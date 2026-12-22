import "server-only";

import { readCompanyWords } from "@/server/identity/read-company-words";
import { z } from "zod";

import { shownIn, type AppMode } from "@/lib/app-mode";
import { HELP_PAGES, isHelpIndustry, type HelpIndustry } from "@/lib/help/pages";
import { helpRolesText, searchHelpPages } from "@/lib/help/search";
import type { LiraLink } from "@/lib/lira";
import { canAccessHref } from "@/lib/nav";
import type { SetupIndustry } from "@/lib/setup/answers";
import type { SetupProgress } from "@/lib/setup/progress";
import { viewerAccess, type ReadContext } from "@/server/capabilities/types";
import { readAppMode } from "@/server/identity/app-mode-read";
import { loadSetupAnswers } from "@/server/setup/checklist";
import { loadSetupProgress } from "@/server/setup/progress";

import { withViewer, type CompositeContext } from "./context";

/**
 * Lira as the "what do I do next" guide (slice 11.9, docs/PHASE_11.md "11.9"). Two reads, no cards
 * and no writes:
 *
 * - `setup.progress`: where the company stands on the checklists Home shows (setup, get ready to
 *   bill, get ready for payroll), from the same loaders as Home's cards, so a person who can't
 *   see a card gets nothing about it. Steps, done flags, the next step and its screen link; for a
 *   people gap a count and, only where the card shows names, the first three names. Never pay, a
 *   bank account, an RSA PIN, a NIN or a staff ID.
 * - `help.search`: up to five help pages for a plain question, by a deterministic scorer
 *   (src/lib/help/search.ts), for the person's role and the company's industry. Titles and
 *   one-line summaries only: Lira points to the page rather than retelling it.
 *
 * Both run as the signed-in person (their own client, RLS) and never the secret key. Both are
 * told who is asking (`COMPOSITE_READS`) and return `links` for the panel's buttons, which still
 * shows only the screens the person's role may open.
 */

/** The company's mode: the viewer's when given, else read from the company (Full on any failure). */
async function modeOf(ctx: CompositeContext): Promise<AppMode> {
  return ctx.viewer.appMode ?? (await readAppMode(ctx.supabase, ctx.organisationId));
}

export async function setupProgressRead(readCtx: ReadContext): Promise<SetupProgress> {
  const ctx = withViewer(readCtx);
  return loadSetupProgress({
    supabase: ctx.supabase,
    organisationId: ctx.organisationId,
    userId: ctx.viewer.userId,
    access: viewerAccess(ctx.viewer),
    modules: ctx.viewer.modules,
    appMode: await modeOf(ctx),
    words: await readCompanyWords(ctx.supabase, ctx.organisationId),
  });
}

export const helpSearchInput = z.object({
  question: z
    .string()
    .trim()
    .min(2)
    .max(200)
    .describe(
      "The person's question or the words they used, for example 'invite my first worker'.",
    ),
});

export interface HelpSearchResult {
  /** How many pages matched (at most five are given). */
  found: number;
  pages: {
    title: string;
    summary: string;
    /** False when the page is mainly for other roles: say who it is for. */
    forYourRole: boolean;
    /** Who the page is mainly for, only when it isn't for the person's role. */
    mainlyFor?: string;
  }[];
  note: string;
  /** One button for each page (its title), or Help itself when nothing matched. */
  links: LiraLink[];
}

const HELP_HOME: LiraLink = { href: "/app/help", label: "Help" };

/**
 * The company's kind for the pages written for one only; null when unknown, "Other" or a kind no
 * page is written for yet (slice 12.1, review M2), so the search doesn't call a page someone else's.
 */
export function helpIndustryFor(industry: SetupIndustry | null | undefined): HelpIndustry | null {
  const id = industry === "facility" ? "facility_management" : industry;
  return isHelpIndustry(id) && HELP_PAGES.some((p) => p.industries.includes(id)) ? id : null;
}

async function industryOf(ctx: CompositeContext) {
  try {
    const answers = await loadSetupAnswers(ctx.supabase, ctx.organisationId);
    return helpIndustryFor(answers?.industry);
  } catch {
    return null;
  }
}

export async function helpSearchRead(
  readCtx: ReadContext,
  input: z.output<typeof helpSearchInput>,
): Promise<HelpSearchResult> {
  const ctx = withViewer(readCtx);
  const access = viewerAccess(ctx.viewer);
  const mode = await modeOf(ctx);
  const { hits, kind } = searchHelpPages(HELP_PAGES, input.question, {
    packs: access.packs,
    industry: await industryOf(ctx),
    mode,
  });
  // The pages open for every manager role, but the check stays: a link is offered only for a
  // screen the person may open and Simple mode doesn't hide.
  const open = hits.filter(
    (h) =>
      canAccessHref(access, `/app/help/${h.page.slug}`, ctx.viewer.modules) &&
      shownIn(mode, `/app/help/${h.page.slug}`),
  );
  if (open.length === 0) {
    return {
      found: 0,
      pages: [],
      note: "No help page matches. Say so, don't guess the steps, and point to Help.",
      links: canAccessHref(access, HELP_HOME.href, ctx.viewer.modules) ? [HELP_HOME] : [],
    };
  }
  return {
    found: open.length,
    pages: open.map((h) => ({
      title: h.page.title,
      summary: h.page.summary,
      forYourRole: h.forYou,
      ...(h.forYou ? {} : { mainlyFor: helpRolesText(h.page) }),
    })),
    note:
      kind === "other_roles"
        ? "These pages are mainly for other roles: say who each is for. Point to the page; don't retell it."
        : "Point to the page that fits; don't retell it.",
    links: open.map((h) => ({
      href: `/app/help/${h.page.slug}`,
      label: h.page.title.slice(0, 60),
    })),
  };
}
