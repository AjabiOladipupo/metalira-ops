import "server-only";

import { createHash } from "node:crypto";

import { SEVERITY_LABELS, instantFromLocal } from "@/lib/incidents";
import { MutationError, type MutationContext } from "@/server/identity/mutate";
import { incidentTimeZone, type logIncidentSchema } from "@/server/workforce/incidents";

import { loadSiteDetailById } from "./ops-card-data";
import { siteLabel } from "./ops-card-previews";
import type { CapabilityPreview, PreviewFn } from "./types";

/**
 * The preview and pin of Lira's "log an incident" card (slice L2.17, `incidents.log`), read as
 * the person. The card shows everything that will be saved, the description in full, so what the
 * person confirms is what is written. Never a place on the map. The pin is the site's name and
 * status and the kind's name and status: Confirm refuses if either moved.
 */

type ReadCtx = Pick<MutationContext, "supabase" | "organisationId">;

const sha = (value: unknown) =>
  createHash("sha256")
    .update(JSON.stringify(value ?? null), "utf8")
    .digest("hex");

async function loadKind(ctx: ReadCtx, kindId: string) {
  const { data, error } = await ctx.supabase
    .from("incident_kinds")
    .select("id, name, status")
    .eq("organisation_id", ctx.organisationId)
    .eq("id", kindId)
    .maybeSingle();
  if (error)
    throw new MutationError("failed", "Could not read the incident kind.", {}, { cause: error });
  return data;
}

/** The site and the kind as the card showed them. */
export async function incidentLogPin(
  ctx: ReadCtx,
  data: { siteId: string; kindId: string },
): Promise<string> {
  const [site, kind] = await Promise.all([
    loadSiteDetailById(ctx, data.siteId),
    loadKind(ctx, data.kindId),
  ]);
  return sha({
    site: site && { id: site.id, name: site.name, status: site.status },
    kind: kind && { id: kind.id, name: kind.name, status: kind.status },
  });
}

function formatWhen(local: string, timeZone: string): string {
  const at = instantFromLocal(local, timeZone);
  if (!at) return local;
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  })
    .format(at)
    .replace(" at ", ", ");
}

export const previewLogIncident: PreviewFn<typeof logIncidentSchema> = async (ctx) => {
  const data = ctx.data;
  const [site, kind, timeZone] = await Promise.all([
    loadSiteDetailById(ctx, data.siteId),
    loadKind(ctx, data.kindId),
    incidentTimeZone(ctx.supabase, ctx.organisationId),
  ]);
  if (!site) throw new MutationError("invalid", "That site wasn't found.");
  if (!kind || kind.status !== "active") {
    throw new MutationError("invalid", "That incident kind isn't in use.");
  }
  const when = formatWhen(data.occurredAt, timeZone);
  const changes: CapabilityPreview["changes"] = [
    { label: site.kind === "office" ? "Office" : "Site", after: siteLabel(site) },
    { label: "When", after: when },
    { label: "Kind", after: kind.name },
    { label: "Severity", after: SEVERITY_LABELS[data.severity] },
    { label: "Title", after: data.title },
    { label: "Description", after: data.description },
    { label: "Shared with the client", after: "No. Share it from the incident's page." },
  ];
  if (data.severity === "high") {
    changes.push({
      label: "Email",
      after: "Ops managers get one email with the site, kind and time",
    });
  }
  return {
    summary: `Logs a ${SEVERITY_LABELS[data.severity].toLowerCase()}-severity ${kind.name.toLowerCase()} incident at ${site.name}, ${when}.`,
    changes,
  };
};
