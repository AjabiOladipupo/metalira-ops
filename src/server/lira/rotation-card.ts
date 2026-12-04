import "server-only";

import { z } from "zod";

import type { ManagerRole } from "@/lib/roles";
import { ROTATION_MAX_WEEKS } from "@/lib/roster/rotation";
import type { MutationContext } from "@/server/identity/mutate";
import {
  applyRotationsSpec,
  prepareRotationPlan,
  type ApplyRotationsInput,
  type ApplyRotationsResult,
} from "@/server/workforce/rotation-apply";

import type { CardConfig } from "./cards";
import { resolveRosterSite } from "./onboarding-cards";

/**
 * Lira's "apply rotations to the next 6 weeks" card (slice L2.19): a pick card, as decision 28's.
 * The model names only how many weeks and, if the person did, one site; the server works out the
 * plan as the person (src/server/workforce/rotation-apply.ts). The card lists one row per person
 * with every shift it adds and every day it skips with the reason; the person unticks anyone;
 * Confirm assigns the ticked rows only, each checked again and each shift run through
 * roster.assign's own spec. Ids never come from the model.
 */

type Raw = Record<string, unknown>;
type Ctx = Omit<MutationContext, "role"> & { role: ManagerRole };

function text(raw: Raw, key: string): string {
  const value = Object.hasOwn(raw, key) ? raw[key] : undefined;
  return typeof value === "string" ? value.trim().slice(0, 201) : "";
}

export const APPLY_ROTATIONS_INPUT = z.object({
  weeks: z
    .number()
    .int()
    .min(1)
    .max(ROTATION_MAX_WEEKS)
    .optional()
    .describe("How many weeks ahead, from tomorrow (1 to 6). Leave it out for 6."),
  site: z
    .string()
    .optional()
    .describe("One site by name, only when the person named one. Leave it out for every site."),
  client: z
    .string()
    .optional()
    .describe("The site's client, when two sites share a name."),
});

/** The window and the site, found on the server as the person, then the rows. */
export async function prepareApplyRotations(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const weeksRaw = Object.hasOwn(raw, "weeks") ? raw.weeks : undefined;
  const weeks = weeksRaw === undefined ? ROTATION_MAX_WEEKS : Number(weeksRaw);
  if (!Number.isInteger(weeks) || weeks < 1 || weeks > ROTATION_MAX_WEEKS) {
    return `Say 1 to ${ROTATION_MAX_WEEKS} weeks.`;
  }
  const siteName = text(raw, "site");
  const clientName = text(raw, "client");
  let siteId: string | null = null;
  if (siteName) {
    const site = await resolveRosterSite(ctx, siteName, clientName);
    if (typeof site === "string") return site;
    siteId = site.id;
  } else if (clientName) {
    return "Name the site too, or leave both out for every site.";
  }
  const prepared = await prepareRotationPlan(ctx, weeks, siteId);
  if (!prepared.ok) return prepared.reason;
  return prepared.input as unknown as Raw;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function applyRotationsDone(result: unknown) {
  const r = (
    typeof result === "object" && result !== null ? result : {}
  ) as Partial<ApplyRotationsResult>;
  const rows = Array.isArray(r.rows) ? r.rows : [];
  const assigned = typeof r.assigned === "number" ? r.assigned : 0;
  const unticked = typeof r.unticked === "number" ? r.unticked : 0;
  const parts = [`${plural(assigned, "shift", "shifts")} assigned.`];
  const missed = rows.filter((row) => row.outcome !== "assigned").length;
  if (missed > 0) parts.push(`${plural(missed, "person", "people")} not fully assigned: see why below.`);
  if (unticked > 0) parts.push(`${plural(unticked, "unticked person", "unticked people")} left as they were.`);
  parts.push("Nothing is published yet.");
  return {
    message: parts.join(" "),
    link: { href: "/app/roster/rotations", label: "Open rotations" },
    rows: rows.map((row) => ({
      label: row.person,
      after:
        row.outcome === "assigned"
          ? `${row.assigned} of ${row.planned} assigned`
          : `${row.assigned} of ${row.planned} assigned. ${row.reason ?? ""}`.trim(),
    })),
  };
}

export const ROTATION_CARDS: Readonly<Record<string, CardConfig>> = {
  "roster.apply_rotations": {
    spec: applyRotationsSpec,
    title: "Apply rotations",
    toolInput: APPLY_ROTATIONS_INPUT,
    fields: { weeks: null, site: null, client: null },
    refuse: {
      rows: "Lira works out the rotations itself. Name the weeks and, if you like, a site.",
      selected: "The person unticks rows on the card.",
      from: "Rotations fill the roster from tomorrow.",
      siteId: "Name the site; Lira finds it.",
    },
    prepare: prepareApplyRotations,
    pick: { keys: (data: ApplyRotationsInput) => data.rows.map((r) => r.key) },
    // Counts only to the model; names, shifts and skipped days stay on the card.
    forModel: (_data: unknown, shown) =>
      `${shown.summary} The person sees each person's shifts and skipped days on the card, and can untick anyone before Confirm.`,
    toolDescription:
      "Lists, for each worker on a rotation pattern, the shifts their rotation adds over the next weeks (6 unless the person says fewer) and the days it skips with the reason (approved leave, full shift, overlap, post not staffed, a leaver); the person unticks anyone, and Confirm assigns the ticked people's shifts only, each checked again. Nothing is published.",
    done: applyRotationsDone,
    revalidate: [{ path: "/app/roster", type: "layout" }],
  },
};
