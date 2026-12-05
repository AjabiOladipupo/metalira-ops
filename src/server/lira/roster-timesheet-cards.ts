import "server-only";

import { days as dayCount } from "@/lib/timesheets/fill";
import { teamAssignShiftSpec, teamRemoveAssignmentSpec } from "@/server/people/team-roster";
import { assignShiftSpec, removeAssignmentSpec } from "@/server/workforce/roster";
import {
  adjustDaySpec,
  adjustPlanPin,
  adjustPreviewOf,
  planAdjustDay,
  writeAdjustDay,
  fillApproveSpec,
  fillPlanPin,
  fillPreviewOf,
  planFillApprove,
  writeFillApprove,
  type AdjustDayInput,
  type AdjustPlan,
  type FillApproveInput,
  type FillApproveResult,
  type FillDayResult,
  type FillPlan,
} from "@/server/workforce/timesheet-fill";

import {
  planStrictClean,
  strictCleanSpec,
  strictPlanPin,
  strictPreviewOf,
  writeStrictClean,
  type StrictCleanInput,
  type StrictCleanResult,
  type StrictPlan,
} from "@/server/workforce/timesheet-strict";

import type { CardConfig, CardPlan } from "./cards";
import { FILL_GAPS_CARDS } from "./fill-gaps-card";
import { ROTATION_CARDS } from "./rotation-card";

/**
 * Slice L2.7's cards (docs/LIRA.md decisions 28, 29, 35, 36 and the owner's timesheet
 * fill-and-approve request of 3 Dec 2026). Kept in their own file so cards.ts only spreads them.
 */

const ROSTER_PAGES = [{ path: "/app/roster" }] as const;
const TEAM_PAGES = [{ path: "/app/team" }, { path: "/app/roster" }] as const;

/** One person onto one post-day, or off one shift: the preview names both, so no extra rows. */
const ASSIGN_FIELDS = { postId: null, date: null, workerId: null } as const;
const REMOVE_FIELDS = { assignmentId: null, reason: null } as const;

const FILL_PLAN: CardPlan<FillPlan> = {
  make: (ctx, data: FillApproveInput) => planFillApprove(ctx, data),
  preview: async (_ctx, _data, plan) => fillPreviewOf(plan),
  pin: fillPlanPin,
  write: (ctx, plan) => writeFillApprove(ctx, plan),
};

const ADJUST_PLAN: CardPlan<AdjustPlan> = {
  make: (ctx, data: AdjustDayInput) => planAdjustDay(ctx, data),
  preview: async (_ctx, _data, plan) => adjustPreviewOf(plan),
  pin: adjustPlanPin,
  write: (ctx, plan) => writeAdjustDay(ctx, plan),
};

const STRICT_PLAN: CardPlan<StrictPlan> = {
  make: (ctx, data: StrictCleanInput) => planStrictClean(ctx, data),
  preview: async (_ctx, _data, plan) => strictPreviewOf(plan),
  pin: strictPlanPin,
  write: (ctx, plan) => writeStrictClean(ctx, plan),
};

/** "3 days skipped at Confirm because they changed", or "" when none were. */
function skippedText(skipped: StrictCleanResult["skipped"] | undefined): string {
  const n = Object.values(skipped ?? {}).reduce<number>((t, v) => t + (v ?? 0), 0);
  if (n === 0) return "";
  return ` ${dayCount(n)} changed or couldn't be approved at Confirm and stay on Timesheets.`;
}

export const ROSTER_TIMESHEET_CARDS: Readonly<Record<string, CardConfig>> = {
  // Slice L2.15 (owner decision 44): the days with no flag at all, by site. The model gets the
  // card's sentence, counts only; the sites are in the rows the person sees.
  "timesheets.approve_clean_strict": {
    spec: strictCleanSpec,
    title: "Approve the clean timesheet days",
    fields: { from: null, to: null, site: null, client: null, team: null },
    plan: STRICT_PLAN,
    pinMessage: "Those timesheet days changed since the card was made. Ask Lira again.",
    forModel: (_data: unknown, shown) =>
      `${shown.summary} The person sees the days by site on the card and decides there.`,
    done: (result) => {
      const r = result as Partial<StrictCleanResult> | null;
      const approved = typeof r?.approved === "number" ? r.approved : 0;
      return {
        message: `${dayCount(approved)} approved.${skippedText(r?.skipped)} Flagged days are on Timesheets for a person.`,
        link: { href: "/app/timesheets", label: "Open timesheets" },
      };
    },
    revalidate: [{ path: "/app/timesheets" }, { path: "/app/unbilled" }],
  },
  // Decision 28 (fill tomorrow's gaps): the pick card, in its own file.
  ...FILL_GAPS_CARDS,
  // Slice L2.19 (rotations): apply each worker's rotation to the next weeks, a pick card.
  ...ROTATION_CARDS,
  // Owner's decision of 3 Dec 2026: a no-show (no clock-in) stays for a person, who may ask Lira
  // to adjust that one day. The person's reason and "approve too" are shown on the card.
  "timesheets.adjust_day": {
    spec: adjustDaySpec,
    title: "Adjust a timesheet day",
    // worker and date in the day's row, reason and approve in their own rows.
    fields: { worker: null, date: null, reason: null, approve: null },
    plan: ADJUST_PLAN,
    pinMessage: "That timesheet day changed since the card was made. Ask Lira again.",
    // The model gets the card's sentence (one day, its rostered hours, whether it is approved),
    // never the worker's name, the date, the site or the reason.
    forModel: (_data: unknown, shown) =>
      `${shown.summary} The person sees the day, the reason and whether it is approved on the card.`,
    done: (result) => {
      const r = result as Partial<FillDayResult> | null;
      return {
        message: r?.approved
          ? "The day is set to its rostered hours and approved."
          : "The day is set to its rostered hours. It is still waiting for approval on Timesheets.",
        link: { href: "/app/timesheets", label: "Open timesheets" },
      };
    },
    revalidate: [{ path: "/app/timesheets" }, { path: "/app/unbilled" }],
  },

  "timesheets.fill_and_approve": {
    spec: fillApproveSpec,
    title: "Fill and approve timesheet days",
    // Each is shown on the card: the Days row, and the Client, Site and Team rows.
    fields: { from: null, to: null, site: null, client: null, team: null },
    plan: FILL_PLAN,
    pinMessage: "Those timesheet days changed since the card was made. Ask Lira again.",
    // The card's sentence is counts and reasons only (fillSummary); names, sites, clients and
    // hours per day stay in the rows the person sees.
    forModel: (_data: unknown, shown) =>
      `${shown.summary} The person sees each day and the hours billed per client on the card.`,
    done: (result) => {
      const r = result as Partial<FillApproveResult> | null;
      const filled = typeof r?.filled === "number" ? r.filled : 0;
      const approved = typeof r?.approved === "number" ? r.approved : 0;
      return {
        message: `${dayCount(filled)} filled and ${dayCount(approved)} approved. Days left for a person are on Timesheets.`,
        link: { href: "/app/timesheets", label: "Open timesheets" },
      };
    },
    revalidate: [{ path: "/app/timesheets" }, { path: "/app/unbilled" }],
  },

  // Decision 29 (sick call): two cards, one per write. Take the person off with the reason, then
  // assign the cover the person picks from roster.suggestions.
  "roster.remove_assignment": {
    spec: removeAssignmentSpec,
    title: "Take someone off a shift",
    fields: REMOVE_FIELDS,
    done: () => ({
      message: "Taken off the shift. It shows as uncovered on the roster.",
      link: { href: "/app/roster", label: "Open the roster" },
    }),
    revalidate: ROSTER_PAGES,
  },
  "roster.assign": {
    spec: assignShiftSpec,
    title: "Assign someone to a shift",
    fields: ASSIGN_FIELDS,
    done: () => ({
      message: "Assigned. The roster shows the change.",
      link: { href: "/app/roster", label: "Open the roster" },
    }),
    revalidate: ROSTER_PAGES,
  },
  // Decision 35: a line manager's own team, at their team's sites (the database checks both).
  "team.assign_shift": {
    spec: teamAssignShiftSpec,
    title: "Assign a team member to a shift",
    fields: ASSIGN_FIELDS,
    done: () => ({
      message: "Assigned. My team shows the change.",
      link: { href: "/app/team", label: "Open My team" },
    }),
    revalidate: TEAM_PAGES,
  },
  "team.remove_shift": {
    spec: teamRemoveAssignmentSpec,
    title: "Take a team member off a shift",
    fields: REMOVE_FIELDS,
    done: () => ({
      message: "Taken off the shift. It shows as open on My team.",
      link: { href: "/app/team", label: "Open My team" },
    }),
    revalidate: TEAM_PAGES,
  },
};
