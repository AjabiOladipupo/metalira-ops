import "server-only";

import { createHash } from "node:crypto";

import { z } from "zod";

import { addDays, formatDate, todayIn } from "@/lib/dates";
import type { LiraPickRow } from "@/lib/lira";
import { formatShortDay, mondayOf, timeIn } from "@/lib/roster";
import {
  FILL_GAPS_MAX_DAYS_AHEAD,
  FILL_GAPS_MAX_ROWS,
  FILL_GAPS_MAX_SITES,
  changedReason,
  checkGapRows,
  openPlaces,
  selectGapRows,
  type GapFingerprint,
  type GapRow,
  type GapSelection,
  type GapSlot,
  type GapState,
  type LeftSlot,
} from "@/lib/roster-fill-gaps";
import type { BookedShift } from "@/lib/roster-suggestions";
import { loadRequiredShifts } from "@/server/business/activation-data";
import type { CapabilityPreview, PreviewFn } from "@/server/capabilities/types";
import { MutationError, type MutationContext, type MutationSpec } from "@/server/identity/mutate";

import { assignShiftSchema, assignShiftSpec, ROSTER_SITE_ROLES } from "./roster";
import {
  loadAssignedOn,
  loadRosterCandidates,
  loadRosterSettings,
  loadRosterSites,
  type RosterSite,
} from "./roster-data";

/**
 * "Fill tomorrow's gaps" (Lira stage 2, decision 28; docs/LIRA.md "What decision 28 built"): one
 * card lists each open place on a day with the person the roster suggests for it, the person
 * unticks any row, and Confirm assigns the ticked rows only, one at a time, each through
 * `roster.assign`'s own spec (`assign_worker_to_shift`, as the person, under their own row-level
 * security), so every check the screen's assign has still applies.
 *
 * Who and where are exactly `roster.assign`'s: the roles in ROSTER_SITE_ROLES, the sites from
 * public.roster_manageable_sites (owner, admin and ops_manager everywhere; HR at offices; a line
 * manager at their team's offices, with their reportees only), and the database narrows again
 * per site. The person asking is never suggested.
 *
 * The card stores, per row, the post, the person and a pin: the sha256 of everything the card
 * showed for that row (the shift, who is on it, and the person's standing). At Confirm the rows
 * are worked out again; a ticked row whose pin moved, or whose person isn't free now, is reported
 * with the reason and never assigned, and an unticked row is never touched.
 */

const KEY = /^r([1-9]|[12][0-9]|30)$/;
const SHA = /^[0-9a-f]{64}$/;

const rowSchema = z
  .object({
    key: z.string().regex(KEY),
    postId: z.uuid(),
    workerId: z.uuid(),
    pin: z.string().regex(SHA),
  })
  .strict();

/**
 * What the card stores (worked out on the server by the card's prepare step; the model names only
 * the day and the site) and, at Confirm, the keys still ticked.
 */
export const fillGapsSchema = z.object({
  date: z.iso.date("Choose a day"),
  siteIds: z
    .array(z.uuid())
    .min(1)
    .max(FILL_GAPS_MAX_SITES)
    .refine((ids) => new Set(ids).size === ids.length, "Each site once"),
  rows: z
    .array(rowSchema)
    .min(1)
    .max(FILL_GAPS_MAX_ROWS)
    .refine((rows) => rows.every((r, i) => r.key === `r${i + 1}`), "Rows in order"),
  selected: z
    .array(z.string().regex(KEY))
    .min(1, "Tick at least one shift")
    .max(FILL_GAPS_MAX_ROWS)
    .refine((keys) => new Set(keys).size === keys.length, "Each row once")
    .optional(),
});

export type FillGapsInput = z.output<typeof fillGapsSchema>;

type ReadCtx = Pick<MutationContext, "supabase" | "organisationId" | "userId">;

/** The sha256 of a row's fingerprint, in a fixed key order. */
export function gapPin(fingerprint: GapFingerprint): string {
  const { shift: s, person: p } = fingerprint;
  const text = JSON.stringify([
    [s.postId, s.date, s.startsAt, s.endsAt, s.required, s.assigned],
    [p.workerId, p.eligible, p.blocked, p.flags, p.weekMinutes, p.reason],
  ]);
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export interface GapContext {
  state: GapState;
  /** The card's sites, by id. */
  sites: ReadonlyMap<string, RosterSite>;
  /** "Musa Ibrahim (EMP-0001)", by worker id. */
  names: ReadonlyMap<string, string>;
}

async function ownWorkerIds(ctx: ReadCtx): Promise<string[]> {
  const { data, error } = await ctx.supabase
    .from("memberships")
    .select("worker_id")
    .eq("organisation_id", ctx.organisationId)
    .eq("user_id", ctx.userId);
  if (error) throw new Error(`Could not read your own records (${error.code})`);
  return (data ?? []).flatMap((m) => (m.worker_id ? [m.worker_id] : []));
}

/** The company's today and the days a card may be for. */
export async function fillGapsDays(
  ctx: Pick<ReadCtx, "supabase" | "organisationId">,
): Promise<{ today: string; tomorrow: string; last: string; timeZone: string }> {
  const settings = await loadRosterSettings(ctx.supabase, ctx.organisationId);
  const today = todayIn(settings.timeZone);
  return {
    today,
    tomorrow: addDays(today, 1),
    last: addDays(today, FILL_GAPS_MAX_DAYS_AHEAD),
    timeZone: settings.timeZone,
  };
}

/**
 * The day at the given sites, as the person may read and roster it: the required shifts, who is
 * on them, and who could cover them. Only sites the person rosters now (refused otherwise, so a
 * card made before a change of role or team can't run). Only sites with an open place load their
 * candidates; at most FILL_GAPS_MAX_SITES of them.
 */
export async function loadGapContext(
  ctx: ReadCtx,
  date: string,
  siteIds: readonly string[],
): Promise<GapContext & { openSiteIds: string[] }> {
  const [settings, manageable, required, own] = await Promise.all([
    loadRosterSettings(ctx.supabase, ctx.organisationId),
    loadRosterSites(ctx.supabase, ctx.organisationId),
    loadRequiredShifts(ctx.supabase, ctx.organisationId, date, date),
    ownWorkerIds(ctx),
  ]);
  const sites = new Map<string, RosterSite>();
  for (const id of siteIds) {
    const site = manageable.find((s) => s.id === id && !s.archived);
    if (!site) {
      throw new MutationError(
        "forbidden",
        "You don't plan the rota for one of those sites any more. Ask Lira again.",
      );
    }
    sites.set(id, site);
  }
  const atSites = required.filter((r) => r.date === date && sites.has(r.siteId));
  const assigned = await loadAssignedOn(ctx.supabase, ctx.organisationId, date, [...sites.keys()]);
  const slots: GapSlot[] = atSites.map((r) => ({
    siteId: r.siteId,
    postId: r.postId,
    postName: r.postName,
    date: r.date,
    startsAt: r.startsAt,
    endsAt: r.endsAt,
    required: r.requiredCount,
    assigned: assigned.get(r.postId) ?? [],
  }));
  const openSiteIds = [
    ...new Set(slots.filter((s) => openPlaces(s) > 0).map((s) => s.siteId)),
  ].sort((a, b) => [...sites.keys()].indexOf(a) - [...sites.keys()].indexOf(b));
  const weekStart = mondayOf(date);
  const base: GapContext & { openSiteIds: string[] } = {
    state: {
      date,
      weekStart,
      slots,
      candidates: {},
      booked: [],
      weeklyStandardMinutes: settings.weeklyStandardMinutes,
      timeZone: settings.timeZone,
      excludeWorkerIds: own,
      now: new Date().toISOString(),
    },
    sites,
    names: new Map(),
    openSiteIds,
  };
  if (openSiteIds.length === 0 || openSiteIds.length > FILL_GAPS_MAX_SITES) return base;

  const loaded = await Promise.all(
    openSiteIds.map((id) =>
      loadRosterCandidates(ctx.supabase, ctx.organisationId, weekStart, sites.get(id)),
    ),
  );
  const candidates: Record<string, GapState["candidates"][string]> = {};
  const booked = new Map<string, BookedShift>();
  const names = new Map<string, string>();
  loaded.forEach((c, i) => {
    candidates[openSiteIds[i]!] = { workers: c.workers, leave: c.leave };
    for (const b of c.booked) booked.set(`${b.shiftId}|${b.workerId}`, b);
    for (const w of c.workers) {
      const name = `${w.firstName} ${w.lastName}`.trim();
      names.set(w.id, w.staffId ? `${name} (${w.staffId})` : name);
    }
  });
  return {
    ...base,
    state: { ...base.state, candidates, booked: [...booked.values()] },
    names,
  };
}

/** "Apapa Warehouse 3 · Coastline Logistics", or "Head office · Your office". */
export function siteLabel(site: Pick<RosterSite, "name" | "clientName" | "kind">): string {
  if (site.kind === "office") return `${site.name} · Your office`;
  return site.clientName ? `${site.name} · ${site.clientName}` : site.name;
}

function hours(slot: Pick<GapSlot, "startsAt" | "endsAt">, timeZone: string): string {
  return `${timeIn(slot.startsAt, timeZone)} to ${timeIn(slot.endsAt, timeZone)}`;
}

const places = (n: number) => `${n} ${n === 1 ? "place" : "places"}`;
const shifts = (n: number) => `${n} ${n === 1 ? "shift" : "shifts"}`;

/** A card's rows as stored: the post, the person and the pin. */
export function storedRows(selection: GapSelection): GapRow[] {
  return selection.rows.map((r) => ({
    key: r.key,
    postId: r.postId,
    workerId: r.workerId,
    pin: gapPin(r.fingerprint),
  }));
}

/** Why the card can't be made, when it can't: in plain words for the person. */
export function noCardReason(
  selection: GapSelection,
  context: Pick<GapContext, "sites" | "state">,
): string | null {
  const day = formatShortDay(context.state.date);
  if (selection.open === 0) return `No open shifts on ${day} at the sites whose rota you plan.`;
  if (selection.rows.length === 0) {
    const started = selection.left.some((l) => l.reason === "started");
    return `${places(selection.open)} open on ${day}, but nobody is free for ${selection.open === 1 ? "it" : "them"}${started ? " or the shift has started" : ""}. Look on the rota.`;
  }
  if (selection.rows.length > FILL_GAPS_MAX_ROWS) {
    return `${places(selection.open)} open on ${day}: more than a card shows (${FILL_GAPS_MAX_ROWS}). Name one site, or fill the rest on the rota.`;
  }
  return null;
}

function leftText(left: LeftSlot, context: GapContext): string {
  const site = context.sites.get(left.slot.siteId);
  const why = left.reason === "started" ? "the shift has started" : "nobody is free";
  return `${left.slot.postName}, ${site?.name ?? "the site"}, ${hours(left.slot, context.state.timeZone)}: ${places(left.places)}, ${why}`;
}

/**
 * The card for the stored rows, worked out again now. Every row must still be what it was when the
 * prepare step picked it (same pin, still free); otherwise the card isn't made.
 */
export function fillGapsPreviewOf(data: FillGapsInput, context: GapContext): CapabilityPreview {
  const checked = checkGapRows(context.state, data.rows);
  const pick: LiraPickRow[] = [];
  for (const [i, row] of checked.entries()) {
    const stored = data.rows[i]!;
    if (changedReason(row, stored, gapPin) !== null || row.status !== "found") {
      return {
        summary: "The rota changed while the card was being made. Ask Lira again.",
        changes: [],
      };
    }
    const site = context.sites.get(row.slot.siteId);
    pick.push({
      key: row.key,
      label: `${row.slot.postName}, ${site?.name ?? "the site"}, ${hours(row.slot, context.state.timeZone)}`,
      after: context.names.get(row.suggestion.workerId) ?? row.suggestion.name,
      note: row.suggestion.reason,
    });
  }
  const selection = selectGapRows(context.state);
  const left = selection.left;
  const leftPlaces = left.reduce((n, l) => n + l.places, 0);
  const day = formatShortDay(data.date);
  const siteRows = data.siteIds.map((id) => {
    const site = context.sites.get(id);
    return { label: "Site", after: site ? siteLabel(site) : "A site whose rota you plan" };
  });
  const leftRows =
    left.length <= 6
      ? left.map((l) => ({ label: "Left open", after: leftText(l, context) }))
      : [
          {
            label: "Left open",
            after: `${places(leftPlaces)} at ${shifts(left.length)}: nobody is free or the shift has started. See the rota.`,
          },
        ];
  const summary = [
    `Assigns ${pick.length} ${pick.length === 1 ? "person" : "people"} to open shifts on ${day}, one per row; untick any you don't want.`,
    leftPlaces > 0 ? `${places(leftPlaces)} stay open.` : "",
    "Nothing is published.",
  ]
    .filter(Boolean)
    .join(" ");
  return {
    summary,
    changes: [
      { label: "Day", after: `${day} (${formatDate(data.date)})` },
      ...siteRows,
      ...leftRows,
      {
        label: "Who is told",
        after: "Nobody yet: people see the new shifts when the week is published",
      },
    ],
    pick: { label: "Shifts to fill", rows: pick },
  };
}

/** The registry's preview: the stored rows against the day as it is now. Changes nothing. */
export const previewFillGaps: PreviewFn<typeof fillGapsSchema> = async (ctx) =>
  fillGapsPreviewOf(ctx.data, await loadGapContext(ctx, ctx.data.date, ctx.data.siteIds));

export type GapOutcome = "assigned" | "changed" | "refused" | "not_tried";

export interface FillGapsRowResult {
  key: string;
  /** "Gate A · Night, Apapa Warehouse 3". */
  place: string;
  person: string;
  outcome: GapOutcome;
  /** Why a ticked row wasn't assigned. */
  reason?: string;
}

export interface FillGapsResult {
  date: string;
  assigned: number;
  /** Rows the person unticked: never touched. */
  unticked: number;
  /** Every ticked row, in the card's order. */
  rows: FillGapsRowResult[];
}

const ONLY_THE_CARD =
  "Ask Lira to fill the day's gaps: it shows each shift and person, and you untick any before you confirm.";

/**
 * Runs only from the card's Confirm, which adds the keys still ticked (`selected`). Every row is
 * worked out again before anything is written; then the ticked rows that are unchanged go to the
 * database one by one, each through `roster.assign`'s spec (its own transaction). A refusal is
 * reported with the database's reason and the next row is tried; an unexpected failure stops
 * there, and the rows after it are not tried.
 */
export async function runFillGaps(
  ctx: MutationContext & { data: FillGapsInput },
  load: typeof loadGapContext = loadGapContext,
  assign: (
    ctx: MutationContext,
    row: { postId: string; date: string; workerId: string },
  ) => Promise<unknown> = (c, row) =>
    assignShiftSpec.run({ ...c, data: assignShiftSchema.parse(row) }),
): Promise<FillGapsResult> {
  const { data } = ctx;
  if (!data.selected) throw new MutationError("forbidden", ONLY_THE_CARD);
  const ticked = new Set(data.selected);
  if ([...ticked].some((key) => !data.rows.some((r) => r.key === key))) {
    throw new MutationError("invalid", "That card can't be confirmed. Ask Lira again.");
  }
  const context = await load(ctx, data.date, data.siteIds);
  const checked = checkGapRows(context.state, data.rows);

  const rows: FillGapsRowResult[] = [];
  const toAssign: { index: number; postId: string; workerId: string }[] = [];
  for (const [i, row] of checked.entries()) {
    const stored = data.rows[i]!;
    if (!ticked.has(stored.key)) continue;
    const slot = row.status === "found" ? row.slot : null;
    const site = slot ? context.sites.get(slot.siteId) : undefined;
    const result: FillGapsRowResult = {
      key: stored.key,
      place: slot ? `${slot.postName}, ${site?.name ?? "the site"}` : "A shift on the card",
      person: context.names.get(stored.workerId) ?? "The person on the card",
      outcome: "assigned",
    };
    const reason = changedReason(row, stored, gapPin);
    if (reason) {
      result.outcome = "changed";
      result.reason = reason;
    } else {
      toAssign.push({ index: rows.length, postId: stored.postId, workerId: stored.workerId });
    }
    rows.push(result);
  }

  let assigned = 0;
  for (const [n, row] of toAssign.entries()) {
    const result = rows[row.index]!;
    try {
      await assign(ctx, { postId: row.postId, date: data.date, workerId: row.workerId });
      assigned += 1;
    } catch (error) {
      if (
        error instanceof MutationError &&
        (error.code === "invalid" || error.code === "forbidden")
      ) {
        result.outcome = "refused";
        result.reason = error.message;
        continue;
      }
      // Something unexpected: stop. With nothing saved, the card fails as a whole.
      if (assigned === 0) throw error;
      for (const later of toAssign.slice(n)) {
        rows[later.index]!.outcome = "not_tried";
        rows[later.index]!.reason = "Not tried: the change before it didn't save.";
      }
      break;
    }
  }
  return { date: data.date, assigned, unticked: data.rows.length - ticked.size, rows };
}

/**
 * `roster.fill_gaps`: the roles of `roster.assign` on the screen. Its Server Action refuses; only
 * Lira's card runs it, after the person has seen and ticked the rows.
 */
export const fillGapsSpec: MutationSpec<typeof fillGapsSchema, FillGapsResult> = {
  area: "roster",
  module: "shifts",
  schema: fillGapsSchema,
  roles: ROSTER_SITE_ROLES,
  run: (ctx) => runFillGaps(ctx),
  event: ({ result }) => fillGapsEvent(result),
};

/**
 * The app event for one confirmed card (security review of decision 28, L3): counts only, never
 * names, places or reasons. Each assignment's own row change is audited by the database.
 */
export function fillGapsEvent(result: FillGapsResult) {
  const count = (outcome: GapOutcome) => result.rows.filter((r) => r.outcome === outcome).length;
  return {
    action: "roster.fill_gaps_run",
    entity: "shift_assignments",
    after: {
      date: result.date,
      ticked: result.rows.length,
      assigned: result.assigned,
      unticked: result.unticked,
      changed: count("changed"),
      refused: count("refused"),
      not_tried: count("not_tried"),
    },
  };
}

export { ONLY_THE_CARD as FILL_GAPS_ONLY_THE_CARD };
