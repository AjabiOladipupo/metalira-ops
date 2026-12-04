import "server-only";

import { createHash } from "node:crypto";

import { z } from "zod";

import { formatDate } from "@/lib/dates";
import { days as dayCount } from "@/lib/timesheets/fill";
import { formatMinutes } from "@/lib/timesheets/minutes";
import {
  selectStrictDays,
  strictLeftText,
  strictPinText,
  type StrictSelection,
  type StrictSite,
} from "@/lib/timesheets/strict";
import type { CapabilityPreview, PreviewFn } from "@/server/capabilities/types";
import {
  MutationError,
  runMutation,
  type MutationContext,
  type MutationSpec,
} from "@/server/identity/mutate";

import { CLEAN_BATCH_MAX, TIMESHEET_DECIDERS, runApproveCleanStrict } from "./timesheet-approval";
import { fillApproveSchema, loadCardDays, type FillApproveInput } from "./timesheet-fill";

/**
 * Lira's strictly clean days card (slice L2.15; owner decision 44 and answer 1 of 3 Dec 2026,
 * docs/LIRA.md "L2.15 HR cards" and "What L2.15 built"). "Approve the clean days for my sites"
 * gives one card: the days with no flag at all, by site, and the days left for a person by reason.
 * Lira only proposes it; the person's Confirm click approves.
 *
 * This reverses the Phase 4 rule that kept timesheet approval away from Lira (docs/PHASE_4.md
 * "Lira groundwork"), for this card only: a person still confirms, the approver rules are the
 * screen's, and every flagged day stays on the screen.
 *
 * - **Plan** (`planStrictClean`), as the person, with their own client: the same days the
 *   fill-and-approve card reads (`loadCardDays`: the screen's refresh and read, the person's own
 *   records, posted pay periods), sorted by the pure, tested `selectStrictDays`.
 * - **Pin**: the exact days approved and their state (status, minutes, flags, punches, shift).
 *   Confirm plans again as the person and refuses the card if any of them moved, or if a day
 *   joined or left the set.
 * - **Write**: one call to the screen's own `approve_clean_timesheet_lines` with `p_strict`, as
 *   the person: the database checks every day again under the worker's lock (never their own day,
 *   their reportees only unless owner, admin or ops_manager, the shift finished), and skips with a
 *   code any day that is no longer strictly clean or is in a posted pay period. Each approval
 *   makes the day's Work Unit, exactly as on the screen.
 *
 * Who: the screen's approvers (TIMESHEET_DECIDERS; line managers for their reportees). The model
 * gets counts only: never a name, a site or a date of a day.
 */

/** A card holds at most this many rows (src/server/lira/cards.ts MAX_ROWS). */
export const STRICT_MAX_ROWS = 30;

/** The model's input: a date range and names, never ids (as the fill-and-approve card). */
export const strictCleanSchema = fillApproveSchema;
export type StrictCleanInput = FillApproveInput;

type ReadCtx = Pick<MutationContext, "supabase" | "organisationId"> &
  Partial<Pick<MutationContext, "userId" | "role">>;

export interface StrictPlan {
  range: { from: string; to: string };
  scope: { site: string | null; client: string | null; team: string | null };
  selection: StrictSelection;
}

function refuse(message: string): never {
  throw new MutationError("invalid", message);
}

const causeCode = (error: MutationError): string | null => {
  const cause = error.cause;
  return cause && typeof cause === "object" && "code" in cause ? String(cause.code) : null;
};

/** Plans the card as the person: the strictly clean days by site, and the days left. */
export async function planStrictClean(ctx: ReadCtx, data: StrictCleanInput): Promise<StrictPlan> {
  try {
    const { range, scope, days } = await loadCardDays(ctx, data);
    return { range, scope, selection: selectStrictDays(days) };
  } catch (error) {
    if (error instanceof MutationError && error.code === "failed" && causeCode(error) === "42501") {
      refuse(
        "Your role can't approve those timesheet days. Approve them on the Timesheets screen.",
      );
    }
    throw error;
  }
}

export function strictPlanPin(plan: StrictPlan): string {
  return createHash("sha256").update(strictPinText(plan.selection), "utf8").digest("hex");
}

function sites(n: number): string {
  return `${n} ${n === 1 ? "site" : "sites"}`;
}

/** The sentence: counts only, never a name, a site or a date of a day (the model reads it). */
export function strictSummary(plan: StrictPlan): string {
  const s = plan.selection;
  const range = `${formatDate(plan.range.from)} to ${formatDate(plan.range.to)}`;
  const leftPart =
    s.leftTotal > 0
      ? ` ${dayCount(s.leftTotal)} need a look on the Timesheets screen: ${strictLeftText(s.left)}.`
      : "";
  if (s.approved.days === 0) {
    return `No strictly clean timesheet days to approve from ${range}.${leftPart}`;
  }
  return `Approves ${dayCount(s.approved.days)} with no flag at all at ${sites(s.bySite.length)} (${formatMinutes(s.approved.minutes)}), ${range}.${leftPart}`;
}

function siteAfter(site: StrictSite): string {
  const base = `${dayCount(site.days)}, ${formatMinutes(site.minutes)}`;
  if (site.office) return `${base}, office: paid, never billed`;
  const parts: string[] = [];
  if (site.billable > 0) {
    parts.push(`${site.billable} billable Work ${site.billable === 1 ? "Unit" : "Units"}`);
  }
  if (site.withContract > 0) parts.push(`${site.withContract} billed with the contract`);
  return parts.length > 0 ? `${base}, ${parts.join(", ")}` : base;
}

/** The card: the range, the days by site, the Work Units they make, and the days left. */
export function strictPreviewOf(plan: StrictPlan): CapabilityPreview {
  const s = plan.selection;
  if (s.approved.days === 0) return { summary: strictSummary(plan), changes: [] };
  if (s.approved.days > CLEAN_BATCH_MAX) {
    refuse(
      `That is ${s.approved.days} days, more than one card approves (${CLEAN_BATCH_MAX}). Ask again for one site, one team or fewer dates.`,
    );
  }
  const changes: CapabilityPreview["changes"] = [
    { label: "Days", after: `${formatDate(plan.range.from)} to ${formatDate(plan.range.to)}` },
  ];
  if (plan.scope.client) changes.push({ label: "Client", after: plan.scope.client });
  if (plan.scope.site) changes.push({ label: "Site", after: plan.scope.site });
  if (plan.scope.team) changes.push({ label: "Team", after: plan.scope.team });
  for (const site of s.bySite) {
    changes.push({
      label: site.office ? `${site.siteName} (office)` : site.siteName,
      before: `${dayCount(site.days)} pending`,
      after: `Approved: ${siteAfter(site)}`,
    });
  }
  const units: string[] = [];
  if (s.workUnits.billable > 0) units.push(`${s.workUnits.billable} billable`);
  if (s.workUnits.withContract > 0)
    units.push(`${s.workUnits.withContract} billed with the contract`);
  if (s.workUnits.office > 0) units.push(`${s.workUnits.office} office days, never billed`);
  changes.push({
    label: "Approved",
    after: `${dayCount(s.approved.days)}, ${formatMinutes(s.approved.minutes)}${units.length > 0 ? ` (${units.join("; ")})` : ""}`,
  });
  changes.push({
    label: "Clean means",
    after:
      "No flag at all: rostered, clocked in and out on the worker's own phone inside the site, no late, early, missing punch, overtime or phone-time warning",
  });
  changes.push({
    label: "At Confirm",
    after: "Each day is checked again; a day that changed is skipped and stays on Timesheets",
  });
  if (s.leftTotal > 0) {
    changes.push({
      label: "Left for a person",
      after: `${dayCount(s.leftTotal)}: ${strictLeftText(s.left)}`,
    });
  }
  if (changes.length > STRICT_MAX_ROWS) {
    refuse(
      `Those days are at ${sites(s.bySite.length)}, more than a card shows. Ask again for one client, one site or one team.`,
    );
  }
  return { summary: strictSummary(plan), changes };
}

export interface StrictCleanResult {
  approved: number;
  /** Days the database skipped at Confirm, by code (changed, posted and the rest). */
  skipped: Partial<Record<string, number>>;
}

/** One call with the days the card showed: the database checks each again and skips by code. */
export const strictWriteSchema = z.object({
  lineIds: z
    .array(z.uuid("Choose the days"))
    .min(1, "Choose at least one day")
    .max(CLEAN_BATCH_MAX, `At most ${CLEAN_BATCH_MAX} days at a time`),
});

export const strictWriteSpec: MutationSpec<typeof strictWriteSchema, StrictCleanResult> = {
  area: "timesheets",
  module: "shifts",
  schema: strictWriteSchema,
  roles: TIMESHEET_DECIDERS,
  run: async ({ supabase, organisationId, data }) => {
    const result = await runApproveCleanStrict(supabase, organisationId, data.lineIds);
    const skipped: Partial<Record<string, number>> = {};
    for (const r of result.refused) skipped[r.code] = (skipped[r.code] ?? 0) + 1;
    return { approved: result.approved.length, skipped };
  },
};

/** Confirm: the planned days, approved in one call as the person. */
export async function writeStrictClean(
  ctx: MutationContext,
  plan: StrictPlan,
): Promise<StrictCleanResult> {
  return runMutation(ctx, strictWriteSpec, {
    lineIds: plan.selection.cleans.map((d) => d.id),
  });
}

/**
 * The spec the card runs. Lira's card replaces `run` with plan, pin check and write
 * (src/server/lira/cards.ts); called any other way it refuses, so the days are always shown
 * before anything changes. The screen's "Approve N clean" is unchanged.
 */
export const strictCleanSpec: MutationSpec<typeof strictCleanSchema, StrictCleanResult> = {
  area: "timesheets",
  module: "shifts",
  schema: strictCleanSchema,
  roles: TIMESHEET_DECIDERS,
  run: async () => {
    throw new MutationError(
      "forbidden",
      "Ask Lira to approve the clean days: it shows them by site before you confirm.",
    );
  },
};

/** The registry's preview: the plan as the person, shown; nothing saved but the screen's refresh. */
export const previewStrictClean: PreviewFn<typeof strictCleanSchema> = async (ctx) =>
  strictPreviewOf(await planStrictClean(ctx, ctx.data));
