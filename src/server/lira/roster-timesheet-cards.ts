import "server-only";

import { days as dayCount } from "@/lib/timesheets/fill";
import {
  fillApproveSpec,
  fillPlanPin,
  fillPreviewOf,
  planFillApprove,
  writeFillApprove,
  type FillApproveInput,
  type FillApproveResult,
  type FillPlan,
} from "@/server/workforce/timesheet-fill";

import type { CardConfig, CardPlan } from "./cards";

/**
 * Slice L2.7's cards (docs/LIRA.md decisions 28, 29, 35, 36 and the owner's timesheet
 * fill-and-approve request of 3 Dec 2026). Kept in their own file so cards.ts only spreads them.
 */

const FILL_PLAN: CardPlan<FillPlan> = {
  make: (ctx, data: FillApproveInput) => planFillApprove(ctx, data),
  preview: async (_ctx, _data, plan) => fillPreviewOf(plan),
  pin: fillPlanPin,
  write: (ctx, plan) => writeFillApprove(ctx, plan),
};

export const ROSTER_TIMESHEET_CARDS: Readonly<Record<string, CardConfig>> = {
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
};
