import "server-only";

import { createHash } from "node:crypto";

import { addDays, formatDate } from "@/lib/dates";
import { formatDays } from "@/lib/headcount";
import { formatEvery, formatRoundsRule, formatWindow, roundsPerNight } from "@/lib/patrols/rounds";
import { MutationError, type MutationContext } from "@/server/identity/mutate";
import { loadPatrolSchedules } from "@/server/workforce/patrol-schedules";
import {
  setPatrolScheduleSchema,
  type SetPatrolScheduleInput,
} from "@/server/workforce/patrol-schedule-schemas";

import { loadSiteDetailById } from "./ops-card-data";
import { siteLabel } from "./ops-card-previews";
import type { CapabilityPreview, PreviewFn } from "./types";

/**
 * Previews for a site's patrol rounds (slice L2.11): what `patrols.set_schedule` will change,
 * read as the person. Names the site, the rounds in force now and the new ones in words; never a
 * place on the map. The pin is the site's rounds, status and active checkpoints as the card
 * showed them: Confirm refuses if any of them moved.
 */

type ReadCtx = Pick<MutationContext, "supabase" | "organisationId">;

const sha = (value: unknown) =>
  createHash("sha256")
    .update(JSON.stringify(value ?? null), "utf8")
    .digest("hex");

/** The site's rounds, status and active checkpoints as the card showed them. */
export async function patrolSchedulePin(ctx: ReadCtx, data: { siteId: string }): Promise<string> {
  const [site, versions] = await Promise.all([
    loadSiteDetailById(ctx, data.siteId),
    loadPatrolSchedules(ctx.supabase, ctx.organisationId, data.siteId),
  ]);
  return sha({
    site: site && { id: site.id, name: site.name, status: site.status },
    checkpoints: site?.checkpoints.map((c) => [c.id, c.name]) ?? null,
    versions: versions.map((v) => [
      v.id,
      v.effectiveFrom,
      v.effectiveTo,
      v.daysOfWeek,
      v.startTime,
      v.endTime,
      v.everyMinutes,
      v.graceMinutes,
      v.checkpointIds,
    ]),
  });
}

export const previewSetPatrolSchedule: PreviewFn<typeof setPatrolScheduleSchema> = (ctx) =>
  describeSetPatrolSchedule(ctx, ctx.data);

async function describeSetPatrolSchedule(
  ctx: ReadCtx,
  input: SetPatrolScheduleInput,
): Promise<CapabilityPreview> {
  const data = { ...input, daysOfWeek: input.days };
  const [site, versions] = await Promise.all([
    loadSiteDetailById(ctx, data.siteId),
    loadPatrolSchedules(ctx.supabase, ctx.organisationId, data.siteId),
  ]);
  if (!site) throw new MutationError("invalid", "That site wasn't found.");
  const names = new Map(site.checkpoints.map((c) => [c.id, c.name]));
  const listed =
    data.checkpointIds === null
      ? null
      : data.checkpointIds.map((id) => names.get(id) ?? "A checkpoint that isn't active");

  const before = versions.find(
    (v) =>
      v.effectiveFrom < data.effectiveFrom &&
      (v.effectiveTo === null || v.effectiveTo >= data.effectiveFrom),
  );
  const replaced = versions.filter((v) => v.effectiveFrom >= data.effectiveFrom);
  const rule = formatRoundsRule(data);
  const rounds = roundsPerNight(data);

  const changes: CapabilityPreview["changes"] = [
    { label: site.kind === "office" ? "Office" : "Site", after: siteLabel(site) },
    { label: "From", after: formatDate(data.effectiveFrom) },
    {
      label: "Rounds",
      ...(before ? { before: formatRoundsRule(before) } : { before: "None" }),
      after: rule,
    },
    { label: "Nights", after: formatDays(data.days) },
    { label: "Window", after: formatWindow(data) },
    { label: "A round", after: formatEvery(data.everyMinutes) },
    { label: "Grace", after: `${data.graceMinutes} minutes early or late` },
    {
      label: "Checkpoints",
      after:
        listed === null
          ? `All ${site.checkpoints.length} active checkpoints, as they are each night`
          : listed.join(", "),
    },
  ];
  if (before) {
    changes.push({
      label: "Rounds now",
      after: `End on ${formatDate(addDays(data.effectiveFrom, -1))}`,
    });
  }
  if (replaced.length > 0) {
    changes.push({
      label: "Planned change",
      before: replaced.map((v) => `From ${formatDate(v.effectiveFrom)}`).join(", "),
      after: "Replaced by these rounds",
    });
  }
  const where = site.kind === "office" ? site.name : siteLabel(site);
  return {
    summary: `Sets patrol rounds at ${where} from ${formatDate(data.effectiveFrom)}: ${rule.charAt(0).toLowerCase()}${rule.slice(1)}.${
      rounds > 0 && before
        ? ` The rounds now end on ${formatDate(addDays(data.effectiveFrom, -1))}.`
        : ""
    }`,
    changes,
  };
}
