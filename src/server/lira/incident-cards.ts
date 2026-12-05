import "server-only";

import { after } from "next/server";
import { z } from "zod";

import { INCIDENT_SEVERITIES, parseIncidentWhen } from "@/lib/incidents";
import { findSiteRef, loadSiteRefs, nameKey } from "@/server/capabilities/ops-card-data";
import { incidentLogPin } from "@/server/capabilities/incident-previews";
import { notifyHighIncident } from "@/server/workforce/incident-notify";
import { incidentTimeZone, logIncidentSpec } from "@/server/workforce/incidents";
import { loadIncidentKinds } from "@/server/workforce/incidents-data";

import type { CardConfig } from "./cards";
import { text } from "./onboarding-cards";

/**
 * Slice L2.17 (docs/LIRA.md "What L2.17 built"): log an incident as one card, "log a high
 * security incident at Apapa Warehouse 3 last night at 23:40: gate forced". The card runs the
 * Incidents page's own `mutate()` spec (`logIncidentSpec`) as the person through cards.ts, so the
 * roles (owner, admin, ops manager, and a line manager only at their own
 * sites, checked in the database), Shifts on, the Attendance area, Zod, the plain-text rules, the
 * 31-day limit, the daily cap and the `lira` audit channel all apply. The capability's own action
 * refuses (src/server/lira/incident-actions.ts): only the card writes.
 *
 * - The model names the site (and its client, or "office") and the kind as the person did; the
 *   prepare step finds them as the person. Ids never come from the model.
 * - The card shows every field, the description in full; nothing is shared with a client from a
 *   card (sharing needs a summary written by a person on the incident's page).
 * - The card pins the site's name and status and the kind's: Confirm refuses if either moved.
 * - A high-severity incident sends the one email to the ops managers after Confirm, as the page
 *   does (the site, kind and time only).
 */

type Raw = Record<string, unknown>;
type Ctx = Parameters<NonNullable<CardConfig["prepare"]>>[0];

const INCIDENT_INPUT = z.object({
  site: z.string().describe("The site or office where it happened, by name."),
  client: z
    .string()
    .optional()
    .describe('The site\'s client, when two clients have a site with that name, or "office".'),
  when: z
    .string()
    .optional()
    .describe(
      'When it happened: "now" (default), "22:30", "yesterday 23:40" or "2026-12-03 23:40". Never in the future.',
    ),
  kind: z
    .string()
    .describe("The company's incident kind by name, like Security, Safety, Property or Other."),
  severity: z.enum(INCIDENT_SEVERITIES).describe("low, medium or high, as the person said."),
  title: z.string().describe("A short title in the person's words, up to 120 characters."),
  description: z
    .string()
    .describe(
      "What happened, in the person's words, up to 4000 characters. Plain text; no phone or ID numbers.",
    ),
});

async function prepareLogIncident(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const ref = findSiteRef(await loadSiteRefs(ctx), text(raw, "site"), text(raw, "client"));
  if (typeof ref === "string") return ref;
  const wanted = text(raw, "kind");
  if (!wanted) return "Say what kind of incident it is.";
  const kinds = (await loadIncidentKinds(ctx.supabase, ctx.organisationId)).filter(
    (k) => k.status === "active",
  );
  const kind = kinds.find((k) => nameKey(k.name) === nameKey(wanted));
  if (!kind) {
    return `There's no incident kind called ${wanted}. The kinds are ${kinds.map((k) => k.name).join(", ")}.`;
  }
  const timeZone = await incidentTimeZone(ctx.supabase, ctx.organisationId);
  const occurredAt = parseIncidentWhen(text(raw, "when"), new Date(), timeZone);
  if (!occurredAt) {
    return 'Say when it happened, like "22:30", "yesterday 23:40" or "2026-12-03 23:40", not in the future.';
  }
  return {
    siteId: ref.id,
    occurredAt,
    kindId: kind.id,
    severity: text(raw, "severity"),
    title: text(raw, "title", 200),
    description: text(raw, "description", 5000),
  };
}

export const INCIDENT_CARDS: Readonly<Record<string, CardConfig>> = {
  "incidents.log": {
    spec: logIncidentSpec,
    title: "Log an incident",
    toolInput: INCIDENT_INPUT,
    // Slice L2.20b: the live model offered this card for a finished job at a company whose jobs
    // aren't logged through Lira. An incident is an event, never work done.
    toolDescription:
      "Logs an incident at a site or office: when, kind, severity, a title and what happened. Not shared. Only for an event such as a theft, an injury, damage or a security breach; never for work done, a job or a visit.",
    fields: {
      site: null,
      client: null,
      when: null,
      kind: null,
      severity: null,
      title: null,
      description: null,
    },
    refuse: {
      siteId: "Name the site (and its client if needed); Lira finds it.",
      kindId: "Name the kind; Lira finds it.",
      occurredAt: 'Say when it happened in words, like "yesterday 23:40".',
      clientVisible: "Sharing with a client is done on the incident's page, with a summary.",
      clientSummary: "Sharing with a client is done on the incident's page, with a summary.",
    },
    prepare: prepareLogIncident,
    pin: incidentLogPin,
    pinMessage: "That site or incident kind changed since the card was made. Ask Lira again.",
    follow: (result, session) => {
      const saved = result as { id: string; severity: string };
      if (saved.severity === "high") {
        after(() => notifyHighIncident(session.organisationId, saved.id));
        return "Ops managers get one email about it.";
      }
      return null;
    },
    done: (result) => {
      const saved = result as { id: string };
      return {
        message: "Incident logged. Add notes, close it or share it with the client from its page.",
        link: { href: `/app/incidents/${saved.id}`, label: "Open the incident" },
      };
    },
    revalidate: [
      { path: "/app/incidents", type: "layout" },
      { path: "/app/attendance" },
      { path: "/app/clients", type: "layout" },
      { path: "/app/settings/offices", type: "layout" },
    ],
  },
};
