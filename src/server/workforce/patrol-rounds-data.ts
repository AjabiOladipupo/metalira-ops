import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { addDays, todayIn } from "@/lib/dates";
import {
  addCounts,
  emptyCounts,
  formatRoundsRule,
  scanRangeFor,
  scorePatrolNights,
  versionForNight,
  type PatrolNight,
  type PatrolScheduleVersion,
  type RoundCheckpoint,
  type RoundCounts,
  type RoundScan,
  type RoundStatus,
} from "@/lib/patrols/rounds";
import { timeIn } from "@/lib/roster";
import { clientSitesOffered } from "@/server/sites/billing-scope";
import type { Database } from "@/types/db";

import { loadPatrolSettings } from "./patrol-data";
import { loadPatrolSchedules, loadPatrolSchedulesBetween } from "./patrol-schedules";

/**
 * Patrol rounds scored against scans (slice L2.11), read with the person's own session, so RLS
 * decides: the rounds (`patrol_schedules`), the site's checkpoints with when each was added and
 * retired, and the checkpoint scans in the nights' windows. Scored by the pure
 * `src/lib/patrols/rounds.ts`. Only for roles that read every scan (`PATROL_SCORERS`); the
 * caller checks the role.
 *
 * Nothing here returns a place: no coordinates, no distance, no worker. Lira gets site names,
 * night dates, round times and checkpoint names.
 */

type Client = SupabaseClient<Database>;

const PAGE = 1000;
/** The most scans one read takes (31 nights of a busy company). */
const MAX_SCANS = 50_000;
/** The most sites one Lira answer scores. */
const MAX_SITES = 50;
/** The most rounds listed per site for Lira (the counts cover them all). */
const MAX_LISTED = 20;
/** The longest range Lira reads, in nights. */
export const MAX_PATROL_NIGHTS = 31;

async function loadRoundCheckpoints(
  supabase: Client,
  organisationId: string,
  siteIds: string[],
): Promise<Map<string, RoundCheckpoint[]>> {
  const bySite = new Map<string, RoundCheckpoint[]>();
  if (siteIds.length === 0) return bySite;
  const { data, error } = await supabase
    .from("site_checkpoints")
    .select("id, site_id, name, sort_order, created_at, retired_at")
    .eq("organisation_id", organisationId)
    .in("site_id", siteIds)
    .limit(10_000);
  if (error) throw new Error(`Could not read checkpoints (${error.code})`);
  for (const c of data ?? []) {
    const list = bySite.get(c.site_id) ?? [];
    list.push({
      id: c.id,
      name: c.name,
      sortOrder: c.sort_order,
      createdAt: c.created_at,
      retiredAt: c.retired_at,
    });
    bySite.set(c.site_id, list);
  }
  return bySite;
}

async function loadRoundScans(
  supabase: Client,
  organisationId: string,
  siteIds: string[],
  range: { from: Date; to: Date },
): Promise<Map<string, RoundScan[]>> {
  const bySite = new Map<string, RoundScan[]>();
  if (siteIds.length === 0) return bySite;
  for (let offset = 0; offset < MAX_SCANS; offset += PAGE) {
    const { data, error } = await supabase
      .from("punches")
      .select("id, site_id, checkpoint_id, recorded_at, flags")
      .eq("organisation_id", organisationId)
      .in("site_id", siteIds)
      .eq("kind", "checkpoint")
      .gte("recorded_at", range.from.toISOString())
      .lt("recorded_at", range.to.toISOString())
      .order("recorded_at")
      .order("id")
      .range(offset, offset + PAGE - 1);
    if (error) throw new Error(`Could not read scans (${error.code})`);
    for (const p of data ?? []) {
      if (p.checkpoint_id === null || p.site_id === null) continue;
      const list = bySite.get(p.site_id) ?? [];
      list.push({
        id: p.id,
        checkpointId: p.checkpoint_id,
        recordedAt: p.recorded_at,
        flags: p.flags,
      });
      bySite.set(p.site_id, list);
    }
    if ((data ?? []).length < PAGE) break;
  }
  return bySite;
}

export interface SiteRoundsNight {
  /** The rounds in force that night, or null when the site expects none. */
  version: PatrolScheduleVersion | null;
  night: PatrolNight | null;
}

/** One site's rounds on one night (the night its window starts on), scored. */
export async function loadSiteRoundsNight(
  supabase: Client,
  organisationId: string,
  siteId: string,
  nightDay: string,
  timeZone: string,
  now: Date = new Date(),
): Promise<SiteRoundsNight> {
  const versions = await loadPatrolSchedules(supabase, organisationId, siteId);
  const version = versionForNight(versions, nightDay);
  if (!version) return { version: null, night: null };
  const range = scanRangeFor([version], nightDay, nightDay, timeZone);
  if (!range) return { version, night: null };
  const [checkpoints, scans] = await Promise.all([
    loadRoundCheckpoints(supabase, organisationId, [siteId]),
    loadRoundScans(supabase, organisationId, [siteId], range),
  ]);
  const [night] = scorePatrolNights({
    versions: [version],
    checkpoints: checkpoints.get(siteId) ?? [],
    scans: scans.get(siteId) ?? [],
    from: nightDay,
    to: nightDay,
    timeZone,
    now,
  });
  return { version, night: night ?? null };
}

// ---------------------------------------------------------------------------------------------
// Lira: patrols.missed
// ---------------------------------------------------------------------------------------------

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export const patrolsMissedInput = z.object({
  from: z
    .string()
    .regex(ISO_DATE, "A date like 2026-12-04")
    .optional()
    .describe("The first night (the date its rounds start), YYYY-MM-DD. Default: last night."),
  to: z
    .string()
    .regex(ISO_DATE, "A date like 2026-12-04")
    .optional()
    .describe("The last night, YYYY-MM-DD, at most 31 nights after from. Default: from."),
  site: z
    .string()
    .max(200)
    .optional()
    .describe("One site, by name, as the person said it. Default: every site with rounds."),
});

export interface MissedRound {
  night: string;
  /** "22:00 to 00:00" in the company's time zone. */
  round: string;
  status: Extract<RoundStatus, "part" | "missed">;
  /** Checkpoints with no scan that counted, at most 10. */
  missing: string[];
  missingCount: number;
  toCheck: boolean;
}

export interface PatrolsMissedSite {
  siteName: string;
  rounds: string;
  nights: number;
  counts: RoundCounts;
  /** Part done and missed rounds, latest first, at most 20. */
  notDone: MissedRound[];
  more: number;
}

export interface PatrolsMissed {
  from: string;
  to: string;
  totals: RoundCounts;
  sites: PatrolsMissedSite[];
  /** Sites with rounds and a clean record over the range (all done), by name. */
  allDone: string[];
  /** Sites with checkpoints but no rounds set: "not scanned" only, never "missed". */
  sitesWithoutRounds: number;
  note?: string;
}

function nameKey(name: string): string {
  return name
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

/**
 * Sites and rounds part done or missed over a range of nights (at most 31). Counts per site;
 * only part done and missed rounds are listed, with the checkpoints missed by name.
 */
export async function loadMissedPatrols(
  supabase: Client,
  organisationId: string,
  input: z.output<typeof patrolsMissedInput>,
  now: Date = new Date(),
): Promise<PatrolsMissed> {
  const { timeZone } = await loadPatrolSettings(supabase, organisationId, now);
  const today = todayIn(timeZone, now);
  const from = input.from ?? addDays(today, -1);
  const to = input.to ?? from;
  if (to < from) throw new RangeError("to before from");
  if (addDays(from, MAX_PATROL_NIGHTS - 1) < to) {
    return {
      from,
      to,
      totals: emptyCounts(),
      sites: [],
      allDone: [],
      sitesWithoutRounds: 0,
      note: `Ask about ${MAX_PATROL_NIGHTS} nights or fewer at a time.`,
    };
  }
  const lastNight = to > today ? today : to;

  const bySite = await loadPatrolSchedulesBetween(supabase, organisationId, from, lastNight);
  let siteQuery = supabase
    .from("sites")
    .select("id, name, status, site_checkpoints(status)")
    .eq("organisation_id", organisationId);
  if (!(await clientSitesOffered(supabase, organisationId)))
    siteQuery = siteQuery.eq("kind", "office");
  const { data: sites, error } = await siteQuery.limit(5000);
  if (error) throw new Error(`Could not read sites (${error.code})`);
  const named = new Map((sites ?? []).map((s) => [s.id, s.name]));
  const withCheckpoints = (sites ?? []).filter(
    (s) => s.status === "active" && (s.site_checkpoints ?? []).some((c) => c.status === "active"),
  );
  const sitesWithoutRounds = withCheckpoints.filter((s) => !bySite.has(s.id)).length;

  let siteIds = [...bySite.keys()].filter((id) => named.has(id));
  if (input.site) {
    const key = nameKey(input.site);
    const exact = siteIds.filter((id) => nameKey(named.get(id) ?? "") === key);
    siteIds =
      exact.length > 0 ? exact : siteIds.filter((id) => nameKey(named.get(id) ?? "").includes(key));
    if (siteIds.length === 0) {
      return {
        from,
        to,
        totals: emptyCounts(),
        sites: [],
        allDone: [],
        sitesWithoutRounds,
        note: `No site called ${input.site} has patrol rounds set for those nights.`,
      };
    }
  }
  siteIds = siteIds
    .sort((a, b) => (named.get(a) ?? "").localeCompare(named.get(b) ?? ""))
    .slice(0, MAX_SITES);

  let range: { from: Date; to: Date } | null = null;
  for (const id of siteIds) {
    const r = scanRangeFor(bySite.get(id) ?? [], from, lastNight, timeZone);
    if (!r) continue;
    range = range
      ? {
          from: new Date(Math.min(range.from.getTime(), r.from.getTime())),
          to: new Date(Math.max(range.to.getTime(), r.to.getTime())),
        }
      : r;
  }
  const [checkpoints, scans] = range
    ? await Promise.all([
        loadRoundCheckpoints(supabase, organisationId, siteIds),
        loadRoundScans(supabase, organisationId, siteIds, range),
      ])
    : [new Map<string, RoundCheckpoint[]>(), new Map<string, RoundScan[]>()];

  let totals = emptyCounts();
  const out: PatrolsMissedSite[] = [];
  const allDone: string[] = [];
  for (const id of siteIds) {
    const versions = bySite.get(id) ?? [];
    const nights = scorePatrolNights({
      versions,
      checkpoints: checkpoints.get(id) ?? [],
      scans: scans.get(id) ?? [],
      from,
      to: lastNight,
      timeZone,
      now,
    });
    if (nights.length === 0) continue;
    const counts = nights.reduce((sum, n) => addCounts(sum, n.counts), emptyCounts());
    totals = addCounts(totals, counts);
    const notDone: MissedRound[] = [];
    for (const n of [...nights].reverse()) {
      for (const r of n.rounds) {
        if (r.status !== "part" && r.status !== "missed") continue;
        notDone.push({
          night: n.night,
          round: `${timeIn(r.startsAt, timeZone)} to ${timeIn(r.endsAt, timeZone)}`,
          status: r.status,
          missing: r.missing.slice(0, 10).map((m) => m.name),
          missingCount: r.missing.length,
          toCheck: r.flagged,
        });
      }
    }
    const name = named.get(id) ?? "A site";
    if (notDone.length === 0) {
      allDone.push(name);
      continue;
    }
    const latest = versions.at(-1)!;
    out.push({
      siteName: name,
      rounds: formatRoundsRule(latest),
      nights: nights.length,
      counts,
      notDone: notDone.slice(0, MAX_LISTED),
      more: Math.max(0, notDone.length - MAX_LISTED),
    });
  }
  out.sort((a, b) => b.counts.missed - a.counts.missed || b.counts.part - a.counts.part);
  return { from, to, totals, sites: out, allDone, sitesWithoutRounds };
}

// ---------------------------------------------------------------------------------------------
// The client service report (slice L2.12): rounds per site over a month
// ---------------------------------------------------------------------------------------------

export interface SiteRoundTotals {
  siteId: string;
  /** The latest rule in force over the range, in words. */
  rule: string;
  /** Nights with rounds expected. */
  nights: number;
  counts: RoundCounts;
}

/**
 * Each of `siteIds`' rounds over the nights `from` to `to` (at most 31, the last night no later
 * than today), scored by the same pure scorer as `patrols.missed`. Sites with no rounds set are
 * left out. Read with the person's own session; the caller checks `PATROL_SCORERS`.
 */
export async function loadSiteRoundTotals(
  supabase: Client,
  organisationId: string,
  siteIds: readonly string[],
  from: string,
  to: string,
  now: Date = new Date(),
): Promise<SiteRoundTotals[]> {
  if (siteIds.length === 0) return [];
  const { timeZone } = await loadPatrolSettings(supabase, organisationId, now);
  const today = todayIn(timeZone, now);
  const lastNight = to > today ? today : to;
  if (lastNight < from || addDays(from, MAX_PATROL_NIGHTS - 1) < lastNight) return [];
  const bySite = await loadPatrolSchedulesBetween(supabase, organisationId, from, lastNight);
  const ids = siteIds.filter((id) => bySite.has(id)).slice(0, MAX_SITES);
  let range: { from: Date; to: Date } | null = null;
  for (const id of ids) {
    const r = scanRangeFor(bySite.get(id) ?? [], from, lastNight, timeZone);
    if (!r) continue;
    range = range
      ? {
          from: new Date(Math.min(range.from.getTime(), r.from.getTime())),
          to: new Date(Math.max(range.to.getTime(), r.to.getTime())),
        }
      : r;
  }
  if (!range) return [];
  const [checkpoints, scans] = await Promise.all([
    loadRoundCheckpoints(supabase, organisationId, ids),
    loadRoundScans(supabase, organisationId, ids, range),
  ]);
  const out: SiteRoundTotals[] = [];
  for (const id of ids) {
    const versions = bySite.get(id) ?? [];
    const nights = scorePatrolNights({
      versions,
      checkpoints: checkpoints.get(id) ?? [],
      scans: scans.get(id) ?? [],
      from,
      to: lastNight,
      timeZone,
      now,
    });
    if (nights.length === 0) continue;
    out.push({
      siteId: id,
      rule: formatRoundsRule(versions.at(-1)!),
      nights: nights.length,
      counts: nights.reduce((sum, n) => addCounts(sum, n.counts), emptyCounts()),
    });
  }
  return out;
}
