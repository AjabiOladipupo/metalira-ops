import "server-only";

import { z } from "zod";

import { areaHiddenMessage, canSeeArea } from "@/lib/access";
import { addDays } from "@/lib/dates";
import { parseClock, parseDays, parseMinutes } from "@/lib/patrols/rounds";
import {
  findSiteRef,
  loadSiteDetailById,
  loadSiteRefs,
  nameKey,
} from "@/server/capabilities/ops-card-data";
import { patrolSchedulePin } from "@/server/capabilities/patrol-previews";
import { accessOf } from "@/server/identity/mutate";
import type { SiteDetail } from "@/server/sites/sites-data";
import { loadPatrolSettings } from "@/server/workforce/patrol-data";
import { setPatrolScheduleSpec } from "@/server/workforce/patrol-schedules";

import type { CardConfig } from "./cards";
import { text } from "./onboarding-cards";

/**
 * Slice L2.11 (docs/LIRA.md "What L2.11 built"): set a site's patrol rounds as one card, "every 2
 * hours, 22:00 to 06:00, all checkpoints, every day at Apapa Warehouse 3". The card runs the site
 * page's own `mutate()` spec (`setPatrolScheduleSpec`) as the person through cards.ts, so roles
 * (owner, admin, ops_manager), Shifts on, the site's area, Zod, the database's guard (versions
 * are never edited once started) and the `lira` audit channel all apply. The capability's own
 * action refuses (src/server/lira/patrol-actions.ts): only the card writes.
 *
 * - The model names the site (and its client, or "office") and the checkpoints as the person did;
 *   the prepare step finds them as the person. Ids never come from the model.
 * - The card pins the site's rounds, status and active checkpoints: Confirm refuses if any moved.
 * - Nothing about a place reaches the model: the site's name and the rule in words only.
 * - Rounds change from tomorrow at the earliest, the default too, so tonight's rounds never
 *   change once the day has begun (security review L1; Claude default under the owner's
 *   delegation, 4 Dec 2026). The database refuses an earlier start from a signed-in member.
 * - The card's area is the site's (security review, card area): Clients for a client's site,
 *   Settings for an office, as `assertSiteArea` checks on the page. The spec names no area; the
 *   card is offered to a role that shows either (`anyArea`), the prepare step checks the site's
 *   own, and the spec's `assertSiteArea` checks it again at Confirm.
 */

type Raw = Record<string, unknown>;
type Ctx = Parameters<NonNullable<CardConfig["prepare"]>>[0];

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const SITE_ID = "Name the site (and its client if needed); Lira finds it.";

const PATROL_INPUT = z.object({
  site: z.string().describe("The site or office, by name."),
  client: z
    .string()
    .optional()
    .describe('The site\'s client, when two clients have a site with that name, or "office".'),
  from: z
    .string()
    .optional()
    .describe(
      "The first night of the new rounds, YYYY-MM-DD, tomorrow or later. Leave out for tomorrow.",
    ),
  days: z
    .string()
    .optional()
    .describe(
      'The nights rounds start on: "every day" (default), "weekdays", "Mon-Fri", "Fri, Sat".',
    ),
  start: z.string().describe("When the first round starts, like 22:00."),
  end: z.string().describe("When the last round ends, like 06:00 (the next morning is fine)."),
  every: z
    .string()
    .describe('Time between rounds, like "2 hours" or "90 minutes" (30 min to 12 h).'),
  grace: z
    .string()
    .optional()
    .describe("Minutes a scan may be early or late and still count, 0 to 120. Default 15."),
  checkpoints: z
    .string()
    .optional()
    .describe(
      '"all" (default), or the checkpoints each round must scan, by name, comma separated.',
    ),
});

/** One active site or office by name, as the person; an office needs the Settings area. */
async function findSite(ctx: Ctx, raw: Raw): Promise<SiteDetail | string> {
  const ref = findSiteRef(await loadSiteRefs(ctx), text(raw, "site"), text(raw, "client"));
  if (typeof ref === "string") return ref;
  const area = ref.clientId === null ? "settings" : "clients";
  if (!canSeeArea(accessOf(ctx), area)) return areaHiddenMessage(area, accessOf(ctx));
  const site = await loadSiteDetailById(ctx, ref.id);
  return site ?? `No site called ${ref.name} was found.`;
}

/** The checkpoints the person named, found among the site's active ones. */
function findCheckpoints(site: SiteDetail, value: string): string[] | null | string {
  const v = value.trim();
  if (!v || ["all", "all checkpoints", "every checkpoint", "every one"].includes(v.toLowerCase())) {
    return null;
  }
  const names = [
    ...new Set(
      v
        .split(/\s*(?:,|\band\b|&)\s*/i)
        .map((n) => n.trim())
        .filter(Boolean),
    ),
  ];
  const ids: string[] = [];
  for (const name of names) {
    const found = site.checkpoints.filter((c) => nameKey(c.name) === nameKey(name));
    if (found.length !== 1) {
      return found.length === 0
        ? `${site.name} has no active checkpoint called ${name}.`
        : `${site.name} has more than one checkpoint called ${name}. Set the rounds on the site page.`;
    }
    ids.push(found[0]!.id);
  }
  return ids;
}

async function preparePatrolSchedule(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const site = await findSite(ctx, raw);
  if (typeof site === "string") return site;
  if (site.checkpoints.length === 0) {
    return `${site.name} has no checkpoints yet. Add them on the site page before setting rounds.`;
  }
  const { today } = await loadPatrolSettings(ctx.supabase, ctx.organisationId);
  const from = text(raw, "from") || addDays(today, 1);
  if (!ISO_DATE.test(from)) return "Say the first night as a date, like 2026-12-05.";
  if (from <= today)
    return "Rounds change from tomorrow at the earliest: tonight's rounds never change.";
  const days = parseDays(text(raw, "days") || "every day");
  if (!days) return 'Say the nights, like "every day", "weekdays" or "Mon, Wed, Fri".';
  const start = parseClock(text(raw, "start"));
  const end = parseClock(text(raw, "end"));
  if (!start || !end) return "Say when rounds start and end, like 22:00 to 06:00.";
  const every = parseMinutes(text(raw, "every"));
  if (every === null) return 'Say the time between rounds, like "2 hours".';
  const graceText = text(raw, "grace");
  const grace = graceText ? parseMinutes(graceText) : 15;
  if (grace === null) return "Say the grace in minutes, 0 to 120.";
  const checkpoints = findCheckpoints(site, text(raw, "checkpoints", 2000));
  if (typeof checkpoints === "string") return checkpoints;
  return {
    siteId: site.id,
    effectiveFrom: from,
    days: days.join(","),
    startTime: start,
    endTime: end,
    everyMinutes: String(every),
    graceMinutes: String(grace),
    checkpointIds: checkpoints === null ? "all" : checkpoints.join(","),
  };
}

export const PATROL_CARDS: Readonly<Record<string, CardConfig>> = {
  "patrols.set_schedule": {
    // The site page's own spec, which checks the area per site (assertSiteArea): Clients for a
    // client's site, Settings for an office. Offered to a role that shows either.
    spec: setPatrolScheduleSpec,
    anyArea: ["clients", "settings"],
    title: "Set patrol rounds",
    toolInput: PATROL_INPUT,
    fields: {
      site: null,
      client: null,
      from: null,
      days: null,
      start: null,
      end: null,
      every: null,
      grace: null,
      checkpoints: null,
    },
    refuse: {
      siteId: SITE_ID,
      checkpointIds: "Name the checkpoints; Lira finds them.",
      effectiveTo: "Rounds are never edited once started. Stop them on the site page.",
    },
    prepare: preparePatrolSchedule,
    pin: patrolSchedulePin,
    pinMessage:
      "That site's patrol rounds or checkpoints changed since the card was made. Ask Lira again.",
    done: () => ({
      message: "Patrol rounds saved. Patrols marks each round done, part done or missed.",
      link: { href: "/app/attendance/patrols", label: "Open patrols" },
    }),
    revalidate: [
      { path: "/app/clients", type: "layout" },
      { path: "/app/settings", type: "layout" },
      { path: "/app/attendance/patrols" },
    ],
  },
};
