import "server-only";

import { createHash } from "node:crypto";

import type { PostgrestError } from "@supabase/supabase-js";
import { z } from "zod";

import { formatShiftHours, formatShortDay, timeIn } from "@/lib/roster";
import { formatMinutes } from "@/lib/timesheets/minutes";
import {
  MutationError,
  runMutation,
  type MutationContext,
  type MutationSpec,
} from "@/server/identity/mutate";
import {
  fullName,
  loadCrewToday,
  placeOf,
  type CrewToday,
  type CrewTodayMember,
} from "@/server/lira/supervisor/reads";
import { decideLeaveSchema } from "@/server/people/leave-request-schemas";
import { rejectLineSchema } from "@/server/workforce/timesheet-approval";
import {
  crewApproveSpec,
  loadCrewQueueWith,
  readCrewLeave,
  type CrewDay,
  type CrewLeave,
} from "@/server/workforce/crew-team";
import { loadTimesheetSettings } from "@/server/workforce/timesheets-data";

import type { CapabilityPreview, PreviewFn } from "./types";

/**
 * A crew supervisor's Lira cards (slice L2.21 S.2, docs/LIRA.md "What L2.21 built"): the
 * schemas, specs, plans and previews the registry and the card table share. Every read runs
 * with the supervisor's own client, so the database narrows it to their own crew; every write
 * goes through the worker app's own spec or SQL function as them. The model never sees an id:
 * the cards find days, requests and people by name on the server.
 */

type ReadCtx = Pick<MutationContext, "supabase" | "organisationId">;
type Change = CapabilityPreview["changes"][number];

/** At most this many people or days on one card (owner's plan for L2.21). */
export const CREW_CARD_MAX = 30;
/** A card value's limit (src/server/lira/cards.ts MAX_VALUE). */
const MAX_VALUE = 200;

function sha256(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");
}

const optionalName = z
  .string()
  .trim()
  .max(120, "Use a shorter name")
  .nullish()
  .transform((v) => (v ? v : null));

const optionalDate = z
  .union([z.iso.date("Use a date like 2026-12-01"), z.literal("")])
  .nullish()
  .transform((v) => (v ? v : null));

/** "kola  ADEBAYO" and "Kola Adebayo" are the same name. */
function norm(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

/** One member of the supervisor's whole crew, as crew_today lists them. */
export interface CrewPerson {
  workerId: string;
  name: string;
  staffId: string | null;
}

/** The whole crew, for name matching (security review L1). */
export function crewRoster(crew: CrewToday): CrewPerson[] {
  return crew.crew.map((m) => ({ workerId: m.workerId, name: fullName(m), staffId: m.staffId }));
}

export async function loadCrewRoster(ctx: ReadCtx): Promise<CrewPerson[]> {
  return crewRoster(await loadCrewToday(ctx.supabase, ctx.organisationId));
}

/**
 * Who `wanted` names in the supervisor's whole crew, before anything is narrowed to the days
 * or requests waiting (security review L1): a staff ID, else a full name, else a first name.
 * Returns the one worker's id, null when nobody in the crew has that name, or why not when the
 * name is shared, so "Musa" is never taken to mean the only Musa with a day waiting.
 */
export function resolveCrewPerson(
  roster: readonly CrewPerson[],
  wanted: string,
): { workerId: string } | string | null {
  const w = norm(wanted);
  const one = (found: CrewPerson[], clash: string) => {
    const ids = new Set(found.map((p) => p.workerId));
    if (ids.size === 1) return { workerId: found[0]!.workerId };
    return ids.size > 1 ? clash : null;
  };
  const byStaffId = one(
    roster.filter((p) => p.staffId !== null && norm(p.staffId) === w),
    `More than one of your crew has the staff ID ${wanted}. Ask HR to correct it.`,
  );
  if (byStaffId) return byStaffId;
  const byName = one(
    roster.filter((p) => norm(p.name) === w),
    `More than one of your crew is called ${wanted}. Say their staff ID.`,
  );
  if (byName) return byName;
  return one(
    roster.filter((p) => norm(p.name).split(" ")[0] === w),
    `More than one of your crew is called ${wanted}. Say their full name or staff ID.`,
  );
}

/**
 * The items (days or requests) of the person `wanted` names, matched against the whole crew
 * first. Someone not on the crew list (a leaver with a day still waiting) is matched by full
 * name or staff ID only, never a first name. A string is the refusal.
 */
export function matchPeople<T>(
  items: readonly T[],
  wanted: string,
  roster: readonly CrewPerson[],
  of: { workerId: (p: T) => string; name: (p: T) => string; staffId: (p: T) => string | null },
): T[] | string {
  const person = resolveCrewPerson(roster, wanted);
  if (typeof person === "string") return person;
  if (person) return items.filter((p) => of.workerId(p) === person.workerId);
  const w = norm(wanted);
  const exact = items.filter((p) => {
    const staffId = of.staffId(p);
    return norm(of.name(p)) === w || (staffId !== null && norm(staffId) === w);
  });
  if (new Set(exact.map(of.workerId)).size > 1) {
    return `More than one of your crew is called ${wanted}. Say their staff ID.`;
  }
  return exact;
}

const DAY_OF = {
  workerId: (d: CrewDay) => d.workerId,
  name: (d: CrewDay) => d.workerName,
  staffId: (d: CrewDay) => d.staffId,
};

/**
 * Rows naming people, one row per reason: as many names as fit in a card value, then "and N
 * more". These rows are never written: they say what the card leaves alone.
 */
export function groupedRows(label: string, groups: Map<string, string[]>): Change[] {
  const rows: Change[] = [];
  for (const [reason, names] of groups) {
    if (names.length === 0) continue;
    let text = "";
    let shown = 0;
    for (const name of names) {
      const rest = names.length - shown - 1;
      const next = text ? `${text}, ${name}` : name;
      const tail = rest > 0 ? ` and ${rest} more` : "";
      if ((next + tail).length > MAX_VALUE) break;
      text = next;
      shown += 1;
    }
    const left = names.length - shown;
    rows.push({
      label: `${label} · ${reason}`,
      after: left > 0 ? `${text}${text ? " and " : ""}${left} more` : text,
    });
  }
  return rows;
}

function crewDbError(error: PostgrestError, what: string): never {
  // The crew functions' own refusals are written for the person; anything else is a failure.
  if (/^(MLCR|MLPU|MLTA|MLLR)/.test(error.code ?? "") || error.code === "42501") {
    throw new MutationError("invalid", error.message);
  }
  throw new MutationError("failed", `${what} didn't work just now.`, {}, { cause: error });
}

// ---------------------------------------------------------------------------
// Clock in the crew at the site (crew.lira_clock_in)
// ---------------------------------------------------------------------------

export const liraClockInSchema = z
  .object({
    siteId: z.uuid("Choose a site"),
    batchId: z.uuid(),
    workerIds: z.array(z.uuid()).min(1, "Choose someone").max(CREW_CARD_MAX),
    eventIds: z.array(z.uuid()).min(1).max(CREW_CARD_MAX),
  })
  .strict()
  .refine((v) => v.workerIds.length === v.eventIds.length, { message: "Check the crew" })
  .refine((v) => new Set(v.workerIds).size === v.workerIds.length, { message: "Check the crew" });

export type LiraClockInInput = z.output<typeof liraClockInSchema>;

/** The model's input for the clock-in card: at most the site's name. */
export const liraClockInToolInput = z
  .object({
    site: z
      .string()
      .max(120)
      .optional()
      .describe("The site's name, only if the supervisor named one: their shift's site is used."),
  })
  .strict();

/** The phone's location, bound into the input at Confirm only (never stored or hashed). */
export interface BoundLocation {
  lat: number;
  lng: number;
  accuracyM: number;
  deviceTime: number;
}

export interface LiraClockInResult {
  count: number;
  batchId: string;
}

/** Why a crew member is not on the clock-in card, or null when they are. */
export function clockInSkip(crew: CrewToday, m: CrewTodayMember): string | null {
  const site = crew.myShift?.siteId;
  if (m.onLeave) return "On leave";
  if (m.lastPunch?.kind === "in") return "Already clocked in";
  if (!m.shift || !m.shift.now || m.shift.siteId !== site) return "Not on a shift here now";
  return null;
}

/**
 * Who the card clocks in, as the supervisor, now: everyone in their crew with a shift at the
 * site of the supervisor's own shift, inside its clock-in window, not on leave and not already
 * in. A string is the refusal.
 */
export function clockInSelection(
  crew: CrewToday,
  siteName: string | null,
): { siteId: string; members: CrewTodayMember[] } | string {
  if (!crew.shiftsEnabled) return "Clock-in is switched off for your company.";
  const own = crew.myShift;
  if (!own) {
    return "You aren't on a shift now. Lira clocks in your crew only at the site you're on shift at.";
  }
  if (siteName) {
    const w = norm(siteName);
    const names = [own.siteName, `${own.siteName} (${own.clientName})`].map(norm);
    if (!names.includes(w)) {
      return `You can only clock in your crew at ${placeOf(null, own.siteName, own.clientName)}, where you're on shift now.`;
    }
  }
  if (!own.hasGeofence) return "This site has no geofence. Use Crew clock-in.";
  if (!crew.locationConsent) {
    return "Read the location notice first (Me, then Location and selfie). Lira's clock-in needs it.";
  }
  const members = crew.crew.filter((m) => clockInSkip(crew, m) === null);
  if (members.length === 0) {
    return `Nobody in your crew is waiting to clock in at ${placeOf(null, own.siteName, own.clientName)}.`;
  }
  if (members.length > CREW_CARD_MAX) {
    return `More than ${CREW_CARD_MAX} people are waiting to clock in. Use Crew clock-in.`;
  }
  return { siteId: own.siteId, members };
}

/** What the clock-in card depends on: the site and each person's shift and last punch. */
export function clockInPin(crew: CrewToday, data: Pick<LiraClockInInput, "siteId" | "workerIds">) {
  const byId = new Map(crew.crew.map((m) => [m.workerId, m]));
  return sha256({
    site: data.siteId,
    own: crew.myShift?.siteId ?? null,
    people: data.workerIds.map((id) => {
      const m = byId.get(id);
      return [
        id,
        m?.shift?.assignmentId ?? null,
        m?.lastPunch?.id ?? null,
        m?.lastPunch?.kind ?? null,
        m?.onLeave ?? null,
      ];
    }),
  });
}

/** The card the supervisor checks: the site, each person, who is left out and how it is recorded. */
export function clockInPreviewOf(
  crew: CrewToday,
  data: Pick<LiraClockInInput, "siteId" | "workerIds">,
  timeZone: string,
): CapabilityPreview {
  const own = crew.myShift;
  if (!own || own.siteId !== data.siteId) {
    throw new MutationError("invalid", "You aren't on shift at that site now. Ask Lira again.");
  }
  const byId = new Map(crew.crew.map((m) => [m.workerId, m]));
  const rows: Change[] = [{ label: "Site", after: placeOf(null, own.siteName, own.clientName) }];
  for (const id of data.workerIds) {
    const m = byId.get(id);
    if (!m || clockInSkip(crew, m) !== null) {
      throw new MutationError(
        "invalid",
        "Someone on this card can't be clocked in now. Ask Lira again.",
      );
    }
    rows.push({
      label: "Clock in",
      after: [
        `${fullName(m)}${m.staffId ? ` (${m.staffId})` : ""}`,
        formatShiftHours(m.shift!.startsAt, m.shift!.endsAt, timeZone),
        m.shift!.postName || null,
      ]
        .filter(Boolean)
        .join(" · "),
    });
  }
  const chosen = new Set(data.workerIds);
  const skipped = new Map<string, string[]>();
  for (const m of crew.crew) {
    if (chosen.has(m.workerId)) continue;
    const why = clockInSkip(crew, m) ?? "Not on this card";
    const detail =
      why === "Already clocked in" && m.lastPunch
        ? `${fullName(m)} (${timeIn(m.lastPunch.at, timeZone)})`
        : fullName(m);
    skipped.set(why, [...(skipped.get(why) ?? []), detail]);
  }
  rows.push(...groupedRows("Skipped", skipped));
  rows.push(
    {
      label: "Location",
      after:
        "Taken from your phone when you press Confirm. It must be inside the site's geofence, 100 m accuracy or better.",
    },
    { label: "Group photo", after: "None" },
    {
      label: "Recorded as",
      after: "Clocked in by supervisor, now. Clock-ins are never edited; a wrong one is corrected.",
    },
  );
  const n = data.workerIds.length;
  return {
    summary: `Clocks in ${n} ${n === 1 ? "person" : "people"} of your crew at ${placeOf(null, own.siteName, own.clientName)}.`,
    changes: rows,
  };
}

export const liraClockInSpec: MutationSpec<typeof liraClockInSchema, LiraClockInResult> = {
  area: null,
  module: "shifts",
  schema: liraClockInSchema,
  roles: ["worker"],
  channel: "worker_app",
  run: async ({ supabase, organisationId, data }) => {
    // Only Lira's card binds the phone's location here, at Confirm, after the pin check.
    const location = (data as LiraClockInInput & { location?: BoundLocation }).location;
    if (!location) {
      throw new MutationError(
        "forbidden",
        "Ask Lira to clock in your crew: the card shows everyone, and Confirm takes your location.",
      );
    }
    const { data: result, error } = await supabase.rpc("record_crew_punch_on_site", {
      p_organisation_id: organisationId,
      p_client_batch_id: data.batchId,
      p_site_id: data.siteId,
      p_device_time: new Date(location.deviceTime).toISOString(),
      p_worker_ids: data.workerIds,
      p_client_event_ids: data.eventIds,
      p_latitude: location.lat,
      p_longitude: location.lng,
      p_accuracy_m: location.accuracyM,
    });
    if (error) crewDbError(error, "Clocking in");
    const r = (result ?? {}) as Record<string, unknown>;
    return {
      count: typeof r.count === "number" ? r.count : data.workerIds.length,
      batchId: typeof r.batch_id === "string" ? r.batch_id : data.batchId,
    };
  },
};

export const previewLiraClockIn: PreviewFn<typeof liraClockInSchema> = async (ctx) => {
  const [crew, settings] = await Promise.all([
    loadCrewToday(ctx.supabase, ctx.organisationId),
    loadTimesheetSettings(ctx.supabase, ctx.organisationId),
  ]);
  return clockInPreviewOf(crew, ctx.data, settings.timeZone);
};

// ---------------------------------------------------------------------------
// Approve crew days (crew_team.approve_days)
// ---------------------------------------------------------------------------

export const approveDaysSchema = z
  .object({
    worker: optionalName.describe("A crew member's name or staff ID, to approve only their days."),
    date: optionalDate.describe("A day (YYYY-MM-DD), to approve only that day's days."),
  })
  .strict();

export type ApproveDaysInput = z.output<typeof approveDaysSchema>;

/** What the server knows about a crew day beyond the queue (crew_day_clients). */
export interface CrewDayFacts {
  client: string | null;
  /** In an approved or released run's pay period (private.timesheet_period_posted). */
  posted: boolean;
}

const has = (flag: string) => (d: CrewDay) => d.exceptions.includes(flag);

/**
 * The days Lira's bulk approve leaves for My team, each with the reason the card shows, in
 * order: the first that applies is shown. A rule is one line, so the list is easy to extend.
 * - A posted pay period: as L2.7's manager card (src/lib/timesheets/fill.ts, money review M2).
 * - Owner decision 4 (3 Dec 2026): disputed, needs review, running, no location, outside.
 * - Owner's answer to money review M1 (3 Dec 2026): clocked in by a supervisor, overtime,
 *   no-show, no clock-out, clock-out without clock-in, near the site and no shift.
 */
export const APPROVE_SKIP_RULES: readonly {
  reason: string;
  applies: (day: CrewDay, facts: CrewDayFacts) => boolean;
}[] = [
  { reason: "In a paid pay period", applies: (_d, f) => f.posted },
  { reason: "Disputed", applies: (d) => d.status === "disputed" },
  { reason: "Needs review", applies: (d) => d.needsReview },
  { reason: "Still running", applies: (d) => d.running },
  { reason: "No location", applies: has("no_location") },
  { reason: "Outside the site", applies: has("outside") },
  { reason: "Clocked in by a supervisor", applies: has("supervisor") },
  { reason: "Overtime", applies: (d) => d.otMinutes > 0 || d.exceptions.includes("overtime") },
  { reason: "No-show", applies: has("no_show") },
  { reason: "No clock-out", applies: has("no_clock_out") },
  { reason: "Clock-out without clock-in", applies: has("out_without_in") },
  { reason: "Near the site, not inside", applies: has("near") },
  { reason: "No shift", applies: has("no_shift") },
];

const NO_FACTS: CrewDayFacts = { client: null, posted: false };

/** Why a day is left for My team, or null when the card may approve it. */
export function approveSkip(day: CrewDay, facts: CrewDayFacts = NO_FACTS): string | null {
  return APPROVE_SKIP_RULES.find((r) => r.applies(day, facts))?.reason ?? null;
}

export interface ApprovePlan {
  approve: (CrewDay & { client: string | null })[];
  skipped: { day: CrewDay; reason: string }[];
  timeZone: string;
}

/** The days a supervisor asked to approve, split into the card's and those left for My team. */
export function selectApproveDays(
  days: readonly CrewDay[],
  data: ApproveDaysInput,
  facts: ReadonlyMap<string, CrewDayFacts>,
  timeZone: string,
  roster: readonly CrewPerson[],
): ApprovePlan {
  let matching = [...days];
  if (data.worker) {
    const theirs = matchPeople(matching, data.worker, roster, DAY_OF);
    if (typeof theirs === "string") throw new MutationError("invalid", theirs);
    if (theirs.length === 0) {
      throw new MutationError("invalid", `No day of ${data.worker} is waiting for you.`);
    }
    matching = theirs;
  }
  if (data.date) matching = matching.filter((d) => d.workDate === data.date);
  const approve: ApprovePlan["approve"] = [];
  const skipped: ApprovePlan["skipped"] = [];
  for (const day of matching) {
    const f = facts.get(day.id) ?? NO_FACTS;
    const reason = approveSkip(day, f);
    if (reason) skipped.push({ day, reason });
    else approve.push({ ...day, client: f.client });
  }
  if (approve.length > CREW_CARD_MAX) {
    throw new MutationError(
      "invalid",
      `${approve.length} days match: a card approves at most ${CREW_CARD_MAX}. Name a person or a date.`,
    );
  }
  approve.sort(
    (a, b) => a.workDate.localeCompare(b.workDate) || a.workerName.localeCompare(b.workerName),
  );
  return { approve, skipped, timeZone };
}

/** Each crew day's client and whether its pay period is posted. */
async function dayFacts(ctx: ReadCtx): Promise<Map<string, CrewDayFacts>> {
  const { data, error } = await ctx.supabase.rpc("crew_day_clients", {
    p_organisation_id: ctx.organisationId,
  });
  // Without the facts nothing can be checked against a posted period: approve nothing.
  if (error)
    throw new MutationError(
      "failed",
      "Your crew's days didn't load just now.",
      {},
      { cause: error },
    );
  return new Map(
    (data ?? []).map((r) => [
      r.line_id,
      {
        // A day with no site has no client (null from the database despite the generated type).
        client: typeof r.client_name === "string" && r.client_name !== "" ? r.client_name : null,
        posted: r.posted === true,
      },
    ]),
  );
}

export async function planApproveDays(ctx: ReadCtx, data: ApproveDaysInput): Promise<ApprovePlan> {
  const queue = await loadCrewQueueWith(ctx.supabase, ctx.organisationId, "worker");
  if (!queue.shiftsEnabled) {
    throw new MutationError("invalid", "Clock-in is switched off for your company.");
  }
  const [facts, roster] = await Promise.all([dayFacts(ctx), loadCrewRoster(ctx)]);
  return selectApproveDays(queue.days, data, facts, queue.timeZone, roster);
}

/** One day's figures as the card pins them. */
function dayPin(d: CrewDay) {
  return [
    d.id,
    d.status,
    d.workedMinutes,
    d.otMinutes,
    [...d.exceptions].sort(),
    d.needsReview,
    d.running,
  ];
}

/** The days the card approves, as pinned; the days it leaves are shown, not pinned. */
export function approvePlanPin(plan: ApprovePlan): string {
  return sha256(plan.approve.map(dayPin));
}

function dayText(d: CrewDay, client: string | null): string {
  return [
    `${d.workerName}${d.staffId ? ` (${d.staffId})` : ""}`,
    formatShortDay(d.workDate),
    formatMinutes(d.workedMinutes),
    d.otMinutes > 0 ? `${formatMinutes(d.otMinutes)} overtime` : null,
    placeOf(d.postName, d.siteName, client) || null,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function approvePreviewOf(plan: ApprovePlan): CapabilityPreview {
  const n = plan.approve.length;
  const k = plan.skipped.length;
  const left = k > 0 ? ` ${k} ${k === 1 ? "day is" : "days are"} left for you on My team.` : "";
  if (n === 0) {
    return {
      summary: `None of those days can be approved by Lira.${left}`.trim(),
      changes: [],
    };
  }
  const groups = new Map<string, string[]>();
  for (const s of plan.skipped) {
    groups.set(s.reason, [
      ...(groups.get(s.reason) ?? []),
      `${s.day.workerName} ${formatShortDay(s.day.workDate)}`,
    ]);
  }
  return {
    summary: `Approves ${n} crew ${n === 1 ? "day" : "days"}, one at a time.${left}`,
    changes: [
      ...plan.approve.map((d) => ({ label: "Approve", after: dayText(d, d.client) })),
      ...groupedRows("Left for My team", groups),
    ],
  };
}

export interface ApproveDaysResult {
  approved: number;
  /** Set when a day was refused part way: what the card says, with the count approved. */
  stopped?: string;
}

/** One day per transaction, through the screen's own spec; stops at the first refusal. */
export async function writeApproveDays(
  ctx: MutationContext,
  plan: ApprovePlan,
): Promise<ApproveDaysResult> {
  let approved = 0;
  for (const day of plan.approve) {
    try {
      await runMutation(ctx, crewApproveSpec, { lineId: day.id });
      approved += 1;
    } catch (error) {
      const why =
        error instanceof MutationError && error.code !== "failed"
          ? (Object.values(error.fieldErrors).find(Boolean) ?? error.message)
          : "that day couldn't be saved.";
      if (!(error instanceof MutationError) || error.code === "failed") {
        const cause = error instanceof MutationError ? error.cause : error;
        const code =
          cause && typeof cause === "object" && "code" in cause ? String(cause.code) : "unknown";
        console.error(`lira.crew_approve_stopped: ${code}`);
      }
      const stopped = `Stopped at ${day.workerName} on ${formatShortDay(day.workDate)}: ${why} The rest are untouched; they are on My team.`;
      // Nothing saved: the card is refused. Some saved: the card is done, with the count
      // approved and why it stopped (money review L1).
      if (approved === 0) throw new MutationError("invalid", stopped);
      return { approved, stopped };
    }
  }
  return { approved };
}

export const approveDaysSpec: MutationSpec<typeof approveDaysSchema, ApproveDaysResult> = {
  area: null,
  module: "shifts",
  schema: approveDaysSchema,
  roles: ["worker"],
  channel: "worker_app",
  // Lira's card replaces `run` with plan, pin check and write (src/server/lira/cards.ts); called
  // any other way it refuses, so every day is shown before anything changes.
  run: async () => {
    throw new MutationError(
      "forbidden",
      "Ask Lira to approve your crew's days: it shows every day before you confirm.",
    );
  },
};

export const previewApproveDays: PreviewFn<typeof approveDaysSchema> = async (ctx) =>
  approvePreviewOf(await planApproveDays(ctx, ctx.data));

// ---------------------------------------------------------------------------
// Reject one crew day (crew_team.reject_day)
// ---------------------------------------------------------------------------

/** The model's input for the reject card: the person and day by name, and the reason. */
export const rejectDayToolInput = z
  .object({
    worker: z.string().max(120).describe("The crew member's name or staff ID."),
    date: z
      .string()
      .max(10)
      .optional()
      .describe("The day (YYYY-MM-DD); needed when they have more than one day waiting."),
    reason: z.string().max(500).describe("The supervisor's reason, in their words."),
  })
  .strict();

/** The one waiting day of `worker` (on `date`), or why not. */
export function findCrewDay(
  days: readonly CrewDay[],
  worker: string,
  date: string | null,
  roster: readonly CrewPerson[],
): CrewDay | string {
  const theirs = matchPeople(days, worker, roster, DAY_OF);
  if (typeof theirs === "string") return theirs;
  if (theirs.length === 0) return `No day of ${worker} is waiting for you.`;
  const on = date ? theirs.filter((d) => d.workDate === date) : theirs;
  if (on.length === 0) return `${theirs[0]!.workerName} has no day waiting on ${date}.`;
  if (on.length > 1)
    return `${theirs[0]!.workerName} has ${on.length} days waiting. Say which date.`;
  return on[0]!;
}

async function crewDay(ctx: ReadCtx, lineId: string) {
  const queue = await loadCrewQueueWith(ctx.supabase, ctx.organisationId, "worker");
  return { day: queue.days.find((d) => d.id === lineId) ?? null, timeZone: queue.timeZone };
}

export async function crewDayPin(ctx: ReadCtx, data: { lineId: string }): Promise<string> {
  const { day } = await crewDay(ctx, data.lineId);
  return sha256(day ? dayPin(day) : null);
}

export const previewRejectDay: PreviewFn<typeof rejectLineSchema> = async (ctx) => {
  const { day } = await crewDay(ctx, ctx.data.lineId);
  if (!day) throw new MutationError("invalid", "That day isn't waiting for you any more.");
  const facts = await dayFacts(ctx);
  return {
    summary: `Rejects ${day.workerName}'s day on ${formatShortDay(day.workDate)}. They are told, with your reason.`,
    changes: [
      { label: "Reject", after: dayText(day, facts.get(day.id)?.client ?? null) },
      { label: "Reason", after: ctx.data.reason },
      {
        label: "Then",
        after: "The worker is told in their inbox and can say the day is wrong.",
      },
    ],
  };
};

// ---------------------------------------------------------------------------
// Leave at step 1 (crew_team.decide_leave)
// ---------------------------------------------------------------------------

/** The model's input for the leave card: the person by name, the decision and a note. */
export const decideLeaveToolInput = z
  .object({
    worker: z.string().max(120).describe("The crew member's name or staff ID."),
    decision: z.enum(["approved", "declined"]),
    note: z
      .string()
      .max(500)
      .optional()
      .describe("A note to the worker, in the supervisor's words; needed to decline."),
    from: z
      .string()
      .max(10)
      .optional()
      .describe("The leave's first day (YYYY-MM-DD); needed when they have more than one request."),
  })
  .strict();

/** The one waiting request of `worker` (a name or staff ID; from `from`), or why not. */
export function findCrewLeave(
  leave: readonly CrewLeave[],
  worker: string,
  from: string | null,
  roster: readonly CrewPerson[],
): CrewLeave | string {
  const theirs = matchPeople(leave, worker, roster, {
    workerId: (l) => l.workerId,
    name: (l) => l.workerName,
    staffId: () => null,
  });
  if (typeof theirs === "string") return theirs;
  if (theirs.length === 0) return `No leave of ${worker} is waiting for you.`;
  const on = from ? theirs.filter((l) => l.startDate === from) : theirs;
  if (on.length === 0) return `${theirs[0]!.workerName} has no leave starting ${from} waiting.`;
  if (on.length > 1) {
    return `${theirs[0]!.workerName} has ${on.length} requests waiting. Say the first day of the one you mean.`;
  }
  return on[0]!;
}

async function crewLeave(ctx: ReadCtx, requestId: string): Promise<CrewLeave | null> {
  const leave = await readCrewLeave(ctx.supabase, ctx.organisationId);
  return leave.find((l) => l.id === requestId) ?? null;
}

export async function crewLeavePin(ctx: ReadCtx, data: { requestId: string }): Promise<string> {
  const l = await crewLeave(ctx, data.requestId);
  return sha256(
    l
      ? [l.id, l.startDate, l.endDate, l.days, l.balance, l.otherPending, l.openShifts.length]
      : null,
  );
}

function days(n: number): string {
  return `${n} ${n === 1 ? "day" : "days"}`;
}

export const previewDecideLeave: PreviewFn<typeof decideLeaveSchema> = async (ctx) => {
  const l = await crewLeave(ctx, ctx.data.requestId);
  if (!l) throw new MutationError("invalid", "That leave request isn't waiting for you any more.");
  const approve = ctx.data.decision === "approved";
  const after = Math.max(l.balance - l.otherPending - l.days, 0);
  const rows: Change[] = [
    { label: "Step 1", after: approve ? "Approve" : "Decline" },
    {
      label: "Leave",
      after: `${l.workerName} · ${l.leaveTypeName} · ${formatShortDay(l.startDate)} to ${formatShortDay(l.endDate)} · ${days(l.days)}`,
    },
    {
      label: "Balance",
      after: `${days(l.balance)}${l.otherPending > 0 ? `, ${days(l.otherPending)} in other requests` : ""}; ${days(after)} after this`,
    },
  ];
  if (approve) {
    rows.push({
      label: "Shifts that would open",
      after:
        l.openShifts.length === 0
          ? "None"
          : `${l.openShifts.length}: ${l.openShifts
              .slice(0, 3)
              .map((s) => `${formatShortDay(s.date)} ${s.siteName}`)
              .join(", ")}${l.openShifts.length > 3 ? ` and ${l.openShifts.length - 3} more` : ""}`,
    });
  }
  if (ctx.data.note) rows.push({ label: "Note to the worker", after: ctx.data.note });
  if (l.needsCertificate) {
    rows.push({ label: "Certificate", after: "Not checked here; HR checks it at step 2." });
  }
  rows.push({
    label: "Next",
    after: approve ? "HR decides next. The worker is told." : "The worker is told, with your note.",
  });
  return {
    summary: approve
      ? `Approves step 1 of ${l.workerName}'s ${days(l.days)} of ${l.leaveTypeName.toLowerCase()}. HR decides next.`
      : `Declines ${l.workerName}'s ${days(l.days)} of ${l.leaveTypeName.toLowerCase()}, with your note.`,
    changes: rows,
  };
};
