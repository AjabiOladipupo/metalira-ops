import "server-only";

import { z } from "zod";

import type { LiraLink } from "@/lib/lira";
import { siteCoverage, type Coverage } from "@/lib/roster-coverage";
import type { ReadContext } from "@/server/capabilities/types";
import { organisationToday } from "@/server/business/contracts-data";
import { MutationError } from "@/server/identity/mutate";
import { loadRosterSiteWeeks } from "@/server/workforce/roster-data";

import {
  distinctLinks,
  mayRead,
  registryLookup,
  screenFor,
  withViewer,
  type CapabilityLookup,
  type CompositeContext,
} from "./context";

/**
 * `coverage.vs_contract`: the people the contracts' posts require against the people rostered,
 * by site and day (docs/LIRA.md stage 2 decision 27). From the Roster screen's own week grid
 * (`loadRosterSiteWeeks`), for the roles that read `roster.summary`. Site names and counts only.
 * Offices are left out (slice HO.2): an office post has no contract to cover.
 */

export const coverageInput = z.object({ weekStart: z.iso.date("Choose a week").optional() });

export interface CoverageResult extends Coverage {
  links: LiraLink[];
}

export async function coverageVsContract(
  readCtx: ReadContext,
  input: z.input<typeof coverageInput>,
  deps: {
    lookup?: CapabilityLookup;
    today?: (c: CompositeContext) => Promise<string>;
    weeks?: typeof loadRosterSiteWeeks;
  } = {},
): Promise<CoverageResult> {
  const ctx = withViewer(readCtx);
  const lookup = deps.lookup ?? (await registryLookup());
  const rosterRead = lookup("roster.summary");
  if (!rosterRead || !(await mayRead(ctx, rosterRead))) {
    throw new MutationError("forbidden", "Your role can't see the roster.");
  }
  const { weekStart } = coverageInput.parse(input ?? {});
  const today = await (deps.today ?? ((c) => organisationToday(c.supabase, c.organisationId)))(
    ctx,
  );
  const weeks = await (deps.weeks ?? loadRosterSiteWeeks)(
    ctx.supabase,
    ctx.organisationId,
    today,
    weekStart,
  );
  const coverage = siteCoverage(
    weeks.weekStart,
    weeks.sites.filter((s) => s.kind !== "office"),
  );
  return {
    ...coverage,
    links: distinctLinks(coverage.open > 0 ? [screenFor(ctx, "roster.summary")] : []),
  };
}
