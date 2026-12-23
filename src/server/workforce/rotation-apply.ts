import "server-only";

import { createHash } from "node:crypto";

import { z } from "zod";

import { addDays, formatDate } from "@/lib/dates";
import { formatLeaveRange } from "@/lib/leave/requests";
import type { LiraPickRow } from "@/lib/lira";
import { formatShortDay } from "@/lib/roster";
import {
  ROTATION_MAX_ASSIGNMENTS,
  ROTATION_MAX_ROWS,
  ROTATION_MAX_WEEKS,
  SKIP_TEXT,
  dateRuns,
  planFingerprint,
  planRotations,
  type PlanState,
  type RotationVersion,
  type SkipReason,
  type WorkerPlan,
} from "@/lib/roster/rotation";
import type { CapabilityPreview, PreviewFn } from "@/server/capabilities/types";
import { MutationError, type MutationContext, type MutationSpec } from "@/server/identity/mutate";
import { loadRosterCertificateNotes } from "@/server/people/certificates-data";
import { loadOwnWorkerIds } from "@/server/people/own-records";

import { ROSTER_EDITORS, assignShiftSchema, assignShiftSpec } from "./roster";
import { loadRosterSites } from "./roster-data";
import { siteLabel } from "./roster-fill-gaps";

/**
 * "Apply rotations" (slice L2.19, docs/LIRA.md "L2.19 Rotation patterns"): the roster fills
 * ahead from each worker's rotation. The plan (src/lib/roster/rotation.ts) lists, one row per
 * worker, every assignment the window adds and every day it skips with the reason (approved
 * leave wins; a post not staffed, a full shift, an overlap, a leaver). The person unticks any
 * worker; Confirm works every row out again and assigns the ticked rows' shifts one by one, each
 * through `roster.assign`'s own spec (`assign_worker_to_shift`, as the person, under their own
 * RLS), so every check the screen's assign makes still applies, and the certificate warning (L2.16)
 * is shown on the row, never blocking. A ticked row whose pin moved is reported and never
 * assigned; an unticked row is never touched. Nothing is published.
 *
 * Who: the roster editors (owner, admin, super admin, ops_manager): rotations are at clients'
 * sites only.
 */

const KEY = /^r([1-9]|[12][0-9]|30)$/;
const SHA = /^[0-9a-f]{64}$/;

const rowSchema = z
  .object({ key: z.string().regex(KEY), workerId: z.uuid(), pin: z.string().regex(SHA) })
  .strict();

export const applyRotationsSchema = z.object({
  from: z.iso.date("Choose the first day"),
  weeks: z.coerce.number().int().min(1).max(ROTATION_MAX_WEEKS),
  siteId: z
    .union([z.uuid(), z.literal(""), z.null()])
    .optional()
    .transform((v) => (v ? v : null)),
  rows: z
    .array(rowSchema)
    .min(1)
    .max(ROTATION_MAX_ROWS)
    .refine((rows) => rows.every((r, i) => r.key === `r${i + 1}`), "Rows in order"),
  selected: z
    .array(z.string().regex(KEY))
    .min(1, "Tick at least one person")
    .max(ROTATION_MAX_ROWS)
    .refine((keys) => new Set(keys).size === keys.length, "Each row once")
    .optional(),
});

export type ApplyRotationsInput = z.output<typeof applyRotationsSchema>;

type ReadCtx = Pick<MutationContext, "supabase" | "organisationId" | "userId">;

export interface PlanContext {
  today: string;
  state: PlanState;
  /** Post id -> "Gate A · Day, Apapa Warehouse 1". */
  posts: ReadonlyMap<string, string>;
}

const iso = z.iso.date();
const contextSchema = z.object({
  today: iso,
  versions: z.array(
    z.object({
      id: z.uuid(),
      worker_id: z.uuid(),
      pattern_id: z.uuid(),
      pattern_name: z.string(),
      cycle: z.string().regex(/^[DNO]{1,84}$/),
      post_id: z.uuid(),
      night_post_id: z.uuid().nullable(),
      anchor_date: iso,
      effective_from: iso,
      effective_to: iso.nullable(),
    }),
  ),
  workers: z.array(
    z.object({
      id: z.uuid(),
      first_name: z.string(),
      last_name: z.string(),
      staff_id: z.string().nullable(),
      start_date: iso,
      end_date: iso.nullable(),
      ended: z.boolean(),
    }),
  ),
  posts: z.array(
    z.object({ id: z.uuid(), name: z.string(), site_id: z.uuid(), site_name: z.string() }),
  ),
  post_days: z.array(
    z.object({
      post_id: z.uuid(),
      site_id: z.uuid(),
      date: iso,
      starts_at: z.string(),
      ends_at: z.string(),
      required: z.number().int(),
      assigned: z.array(z.uuid()),
    }),
  ),
  booked: z.array(
    z.object({
      worker_id: z.uuid(),
      date: iso,
      starts_at: z.string(),
      ends_at: z.string(),
      post_id: z.uuid(),
    }),
  ),
  leave: z.array(z.object({ worker_id: z.uuid(), start_date: iso, end_date: iso })),
  // Slice 12.9: days each person doesn't clock in.
  attendance_off: z
    .array(z.object({ worker_id: z.uuid(), start_date: iso, end_date: iso }))
    .default([]),
});

/** A Postgres timestamp as an ISO instant, so the same shift always pins the same way. */
function instant(text: string): string {
  return new Date(text).toISOString();
}

/** The last day of a window of `weeks` weeks from `from`. */
export function windowEnd(from: string, weeks: number): string {
  return addDays(from, weeks * 7 - 1);
}

/** What the plan needs, read as the person (`public.rotation_plan_context`). */
export async function loadPlanContext(
  ctx: ReadCtx,
  from: string,
  weeks: number,
  siteId: string | null,
): Promise<PlanContext> {
  const [{ data, error }, ownWorkerIds] = await Promise.all([
    ctx.supabase.rpc("rotation_plan_context", {
      p_organisation_id: ctx.organisationId,
      p_from: from,
      p_to: windowEnd(from, weeks),
      ...(siteId ? { p_site_id: siteId } : {}),
    }),
    loadOwnWorkerIds(ctx.supabase, ctx.organisationId, ctx.userId),
  ]);
  if (error) {
    if (error.code === "42501") {
      throw new MutationError("forbidden", "Your role can't apply rotations.");
    }
    if (error.code === "22023" || error.code === "MLAR1") {
      throw new MutationError("invalid", error.message);
    }
    throw new Error(`Could not read rotations (${error.code})`);
  }
  const raw = contextSchema.parse(data);
  const versions: RotationVersion[] = raw.versions.map((v) => ({
    id: v.id,
    workerId: v.worker_id,
    patternId: v.pattern_id,
    patternName: v.pattern_name,
    cycle: v.cycle,
    postId: v.post_id,
    nightPostId: v.night_post_id,
    anchorDate: v.anchor_date,
    effectiveFrom: v.effective_from,
    effectiveTo: v.effective_to,
  }));
  const state: PlanState = {
    from,
    to: windowEnd(from, weeks),
    versions,
    workers: raw.workers.map((w) => {
      const name = `${w.first_name} ${w.last_name}`.trim();
      return {
        id: w.id,
        name: w.staff_id ? `${name} (${w.staff_id})` : name,
        startDate: w.start_date,
        endDate: w.end_date,
        ended: w.ended,
      };
    }),
    postDays: raw.post_days.map((p) => ({
      postId: p.post_id,
      siteId: p.site_id,
      date: p.date,
      startsAt: instant(p.starts_at),
      endsAt: instant(p.ends_at),
      required: p.required,
      assigned: p.assigned,
    })),
    booked: raw.booked.map((b) => ({
      workerId: b.worker_id,
      date: b.date,
      startsAt: instant(b.starts_at),
      endsAt: instant(b.ends_at),
      postId: b.post_id,
    })),
    leave: raw.leave.map((l) => ({
      workerId: l.worker_id,
      startDate: l.start_date,
      endDate: l.end_date,
    })),
    attendanceOff: raw.attendance_off.map((l) => ({
      workerId: l.worker_id,
      startDate: l.start_date,
      endDate: l.end_date,
    })),
    ownWorkerIds,
  };
  const posts = new Map(raw.posts.map((p) => [p.id, `${p.name}, ${p.site_name}`]));
  return { today: raw.today, state, posts };
}

/** The sha256 of everything a row showed. */
export function rotationPin(plan: WorkerPlan): string {
  return createHash("sha256").update(planFingerprint(plan), "utf8").digest("hex");
}

/** The rows a card or the screen stores. */
export function storedRotationRows(plans: readonly WorkerPlan[]) {
  return plans.map((p) => ({ key: p.key, workerId: p.workerId, pin: rotationPin(p) }));
}

const shifts = (n: number) => `${n} ${n === 1 ? "shift" : "shifts"}`;
const people = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;

/** Why a plan can't be offered, in plain words, or null. */
export function noPlanReason(plans: readonly WorkerPlan[], weeks: number): string | null {
  const total = plans.reduce((n, p) => n + p.shifts.length, 0);
  if (plans.length === 0) {
    return `Nothing to add: nobody has a rotation in the next ${weeks} ${weeks === 1 ? "week" : "weeks"}, or their shifts are already on the rota.`;
  }
  if (total === 0) {
    return `Every rotation day in the next ${weeks} ${weeks === 1 ? "week" : "weeks"} is already on the rota or can't be filled. Look on the rota.`;
  }
  if (plans.length > ROTATION_MAX_ROWS) {
    return `${people(plans.length)} have rotation days to add: more than one list shows (${ROTATION_MAX_ROWS}). Name one site.`;
  }
  if (total > ROTATION_MAX_ASSIGNMENTS) {
    return `That adds ${shifts(total)}, more than ${ROTATION_MAX_ASSIGNMENTS} at once. Choose fewer weeks or one site.`;
  }
  return null;
}

/** "8 to 12 Dec: on approved leave; 14 Dec: the shift already has the people it needs". */
export function skippedText(plan: WorkerPlan): string {
  const byReason = new Map<SkipReason, string[]>();
  for (const s of plan.skipped) byReason.set(s.reason, [...(byReason.get(s.reason) ?? []), s.date]);
  return [...byReason.entries()]
    .map(([reason, dates]) => {
      const runs = dateRuns(dates);
      const shown = runs
        .slice(0, 3)
        .map((r) => formatLeaveRange(r.from, r.to, false))
        .join(", ");
      const more = runs.length > 3 ? ` and ${runs.length - 3} more` : "";
      return `${shown}${more}: ${SKIP_TEXT[reason]}`;
    })
    .join("; ");
}

function placesText(plan: WorkerPlan, posts: ReadonlyMap<string, string>): string {
  const ids = [...new Set(plan.shifts.map((s) => s.postId))];
  return ids.map((id) => posts.get(id) ?? "a post").join(" and ");
}

/** The certificate warnings (L2.16) for the planned shifts, per row key. Warn only. */
async function certificateWarnings(
  ctx: ReadCtx,
  today: string,
  plans: readonly WorkerPlan[],
): Promise<Map<string, string>> {
  const assignments = plans.flatMap((p) =>
    p.shifts.map((s) => ({
      id: `${p.key}|${s.postId}|${s.date}`,
      postId: s.postId,
      workerId: p.workerId,
      date: s.date,
    })),
  );
  const notes = await loadRosterCertificateNotes(
    ctx.supabase,
    ctx.organisationId,
    today,
    assignments,
  );
  const out = new Map<string, string>();
  for (const plan of plans) {
    const mine = Object.entries(notes).filter(([id]) => id.startsWith(`${plan.key}|`));
    if (mine.length === 0) continue;
    out.set(
      plan.key,
      `Certificate: ${mine[0]![1]}${mine.length > 1 ? ` (${shifts(mine.length)})` : ""}`,
    );
  }
  return out;
}

/** The pick row for one worker. */
function pickRow(
  plan: WorkerPlan,
  posts: ReadonlyMap<string, string>,
  warning?: string,
): LiraPickRow {
  const first = plan.shifts[0]?.date;
  const last = plan.shifts[plan.shifts.length - 1]?.date;
  const after =
    plan.shifts.length > 0 && first && last
      ? `${shifts(plan.shifts.length)}, ${formatLeaveRange(first, last, false)}, ${placesText(plan, posts)}`
      : "No shifts to add";
  const notes = [
    plan.patternName,
    plan.already > 0 ? `${plan.already} already on the rota` : "",
    plan.skipped.length > 0 ? `Skips ${skippedText(plan)}` : "",
    warning ?? "",
  ].filter(Boolean);
  return { key: plan.key, label: plan.name, after, note: notes.join(" · ").slice(0, 400) };
}

/** The site the list is for, with its client, or every client site the person rosters. */
async function siteText(ctx: ReadCtx, siteId: string | null): Promise<string> {
  if (!siteId) return "Every client site whose rota you plan";
  const site = (await loadRosterSites(ctx.supabase, ctx.organisationId)).find(
    (s) => s.id === siteId,
  );
  return site ? siteLabel(site) : "A site whose rota you plan";
}

/**
 * The preview for stored rows against the roster as it is now. Every row must still be what it
 * was (same pin); otherwise the card isn't made.
 */
export async function applyRotationsPreviewOf(
  ctx: ReadCtx,
  data: ApplyRotationsInput,
  context: PlanContext,
): Promise<CapabilityPreview> {
  const plans = planRotations(context.state);
  const byKey = new Map(plans.map((p) => [p.key, p]));
  for (const row of data.rows) {
    const plan = byKey.get(row.key);
    if (!plan || plan.workerId !== row.workerId || rotationPin(plan) !== row.pin) {
      return {
        summary: "The rota or a rotation changed while the list was being made. Ask again.",
        changes: [],
      };
    }
  }
  const listed = data.rows.map((r) => byKey.get(r.key)!);
  const warnings = await certificateWarnings(ctx, context.today, listed);
  const total = listed.reduce((n, p) => n + p.shifts.length, 0);
  const skipped = listed.reduce((n, p) => n + p.skipped.length, 0);
  const to = windowEnd(data.from, data.weeks);
  return {
    summary: [
      `Assigns ${shifts(total)} for ${people(listed.length)} on their rotations from ${formatShortDay(data.from)} to ${formatShortDay(to)}; untick anyone you don't want.`,
      skipped > 0
        ? `${skipped} rotation ${skipped === 1 ? "day is" : "days are"} skipped, with the reason on each row.`
        : "",
      "Nothing is published.",
    ]
      .filter(Boolean)
      .join(" "),
    changes: [
      {
        label: "Weeks",
        after: `${data.weeks} ${data.weeks === 1 ? "week" : "weeks"}, ${formatDate(data.from)} to ${formatDate(to)}`,
      },
      { label: "Site", after: await siteText(ctx, data.siteId) },
      {
        label: "Who is told",
        after: "Nobody yet: people see the new shifts when each week is published",
      },
    ],
    pick: {
      label: "People on rotations",
      rows: listed.map((p) => pickRow(p, context.posts, warnings.get(p.key))),
    },
  };
}

export const previewApplyRotations: PreviewFn<typeof applyRotationsSchema> = async (ctx) =>
  applyRotationsPreviewOf(
    ctx,
    ctx.data,
    await loadPlanContext(ctx, ctx.data.from, ctx.data.weeks, ctx.data.siteId),
  );

/** The plan for a window, ready to store, or the reason there's none. */
export async function prepareRotationPlan(
  ctx: ReadCtx,
  weeks: number,
  siteId: string | null,
  from?: string,
): Promise<
  | { ok: true; input: ApplyRotationsInput; plans: WorkerPlan[]; context: PlanContext }
  | { ok: false; reason: string }
> {
  if (!Number.isInteger(weeks) || weeks < 1 || weeks > ROTATION_MAX_WEEKS) {
    return { ok: false, reason: `Rotations are applied 1 to ${ROTATION_MAX_WEEKS} weeks ahead.` };
  }
  const start = from ?? addDays(await orgToday(ctx), 1);
  const context = await loadPlanContext(ctx, start, weeks, siteId);
  const plans = planRotations(context.state);
  const why = noPlanReason(plans, weeks);
  if (why) return { ok: false, reason: why };
  return {
    ok: true,
    input: { from: start, weeks, siteId, rows: storedRotationRows(plans) },
    plans,
    context,
  };
}

async function orgToday(ctx: ReadCtx): Promise<string> {
  const { data, error } = await ctx.supabase
    .from("organisations")
    .select("timezone")
    .eq("id", ctx.organisationId)
    .maybeSingle();
  if (error) throw new Error(`Could not read the company (${error.code})`);
  const zone = data?.timezone ?? "Africa/Lagos";
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

export type ApplyOutcome = "assigned" | "partly" | "changed" | "refused" | "not_tried";

export interface ApplyRowResult {
  key: string;
  person: string;
  outcome: ApplyOutcome;
  assigned: number;
  planned: number;
  /** Why some or all of a ticked row's shifts weren't assigned. */
  reason?: string;
}

export interface ApplyRotationsResult {
  from: string;
  weeks: number;
  assigned: number;
  unticked: number;
  rows: ApplyRowResult[];
}

const ONLY_THE_LIST =
  "Apply rotations from the list: it shows each person's shifts and the days it skips, and you untick anyone before you confirm.";

/**
 * Runs only with the keys still ticked. Every row is worked out again before anything is
 * written; then each ticked, unchanged row's shifts go to the database one by one through
 * `roster.assign`'s spec (its own transaction). A refusal is counted with its reason and the next
 * shift is tried; an unexpected failure stops there.
 */
export async function runApplyRotations(
  ctx: MutationContext & { data: ApplyRotationsInput },
  load: typeof loadPlanContext = loadPlanContext,
  assign: (
    ctx: MutationContext,
    row: { postId: string; date: string; workerId: string },
  ) => Promise<unknown> = (c, row) =>
    assignShiftSpec.run({ ...c, data: assignShiftSchema.parse(row) }),
): Promise<ApplyRotationsResult> {
  const { data } = ctx;
  if (!data.selected) throw new MutationError("forbidden", ONLY_THE_LIST);
  const ticked = new Set(data.selected);
  if ([...ticked].some((key) => !data.rows.some((r) => r.key === key))) {
    throw new MutationError("invalid", "That list can't be confirmed. Make it again.");
  }
  const context = await load(ctx, data.from, data.weeks, data.siteId);
  const plans = new Map(planRotations(context.state).map((p) => [p.key, p]));

  const rows: ApplyRowResult[] = [];
  const todo: { row: ApplyRowResult; plan: WorkerPlan }[] = [];
  for (const stored of data.rows) {
    if (!ticked.has(stored.key)) continue;
    const plan = plans.get(stored.key);
    const name =
      context.state.workers.find((w) => w.id === stored.workerId)?.name ?? "The person on the list";
    const row: ApplyRowResult = {
      key: stored.key,
      person: name,
      outcome: "assigned",
      assigned: 0,
      planned: plan?.shifts.length ?? 0,
    };
    if (!plan || plan.workerId !== stored.workerId || rotationPin(plan) !== stored.pin) {
      row.outcome = "changed";
      row.reason = "Their rotation or the rota changed since the list was made. Nothing assigned.";
    } else {
      todo.push({ row, plan });
    }
    rows.push(row);
  }

  // The caps again at Confirm (security S1): the ticked plans as they are now, never more than
  // one list's people or ROTATION_MAX_ASSIGNMENTS shifts at once.
  if (todo.length > 0) {
    const reason = noPlanReason(
      todo.map((t) => t.plan),
      data.weeks,
    );
    if (reason) throw new MutationError("invalid", reason);
  }

  let assigned = 0;
  outer: for (const [n, { row, plan }] of todo.entries()) {
    const refusals: string[] = [];
    for (const shift of plan.shifts) {
      try {
        await assign(ctx, { postId: shift.postId, date: shift.date, workerId: plan.workerId });
        row.assigned += 1;
        assigned += 1;
      } catch (error) {
        if (
          error instanceof MutationError &&
          (error.code === "invalid" || error.code === "forbidden")
        ) {
          refusals.push(`${formatShortDay(shift.date)}: ${error.message}`);
          continue;
        }
        if (assigned === 0) throw error;
        row.outcome = row.assigned > 0 ? "partly" : "not_tried";
        row.reason = "Stopped: a change didn't save. The rest weren't tried.";
        for (const later of todo.slice(n + 1)) {
          later.row.outcome = "not_tried";
          later.row.reason = "Not tried: the change before it didn't save.";
        }
        break outer;
      }
    }
    if (refusals.length > 0) {
      row.outcome = row.assigned > 0 ? "partly" : "refused";
      row.reason = `${refusals.slice(0, 3).join("; ")}${refusals.length > 3 ? ` and ${refusals.length - 3} more` : ""}`;
    }
  }
  return {
    from: data.from,
    weeks: data.weeks,
    assigned,
    unticked: data.rows.length - ticked.size,
    rows,
  };
}

/** The app event for one apply: counts only, never names or reasons. */
export function applyRotationsEvent(result: ApplyRotationsResult) {
  const count = (o: ApplyOutcome) => result.rows.filter((r) => r.outcome === o).length;
  return {
    action: "roster.apply_rotations_run",
    entity: "shift_assignments",
    after: {
      from: result.from,
      weeks: result.weeks,
      ticked: result.rows.length,
      assigned: result.assigned,
      unticked: result.unticked,
      changed: count("changed"),
      refused: count("refused"),
      partly: count("partly"),
      not_tried: count("not_tried"),
    },
  };
}

/** `roster.apply_rotations`: the roster editors, Shifts on, the Roster shown. */
export const applyRotationsSpec: MutationSpec<typeof applyRotationsSchema, ApplyRotationsResult> = {
  area: "roster",
  module: "shifts",
  schema: applyRotationsSchema,
  roles: ROSTER_EDITORS,
  run: (ctx) => runApplyRotations(ctx),
  event: ({ result }) => applyRotationsEvent(result),
};

export { ONLY_THE_LIST as APPLY_ROTATIONS_ONLY_THE_LIST };
