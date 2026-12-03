import "server-only";

import { createHash } from "node:crypto";

import { z } from "zod";

import { addDays, formatDate, todayIn } from "@/lib/dates";
import type { ManagerRole } from "@/lib/roles";
import {
  billingText,
  days as dayCount,
  fillPinText,
  leftText,
  selectFillDays,
  type FillDay,
  type FillSelection,
  type PlannedDay,
} from "@/lib/timesheets/fill";
import { correctionReasonOk, formatMinutes, periodFor } from "@/lib/timesheets/minutes";
import type { CapabilityPreview, PreviewFn } from "@/server/capabilities/types";
import {
  MutationError,
  runMutation,
  type MutationContext,
  type MutationSpec,
} from "@/server/identity/mutate";

import { addCorrectionSpec } from "./timesheets";
import { approveLineSpec } from "./timesheet-approval";
import { toReviewDay, type ReviewDay } from "./timesheet-review-data";
import { loadTimesheetSettings, refreshTimesheetRange } from "./timesheets-data";

/**
 * The timesheet fill-and-approve card (slice L2.7; owner's answers of 3 Dec 2026, docs/LIRA.md
 * "Timesheet fill-and-approve"). Lira only proposes it; the person's Confirm click runs it.
 *
 * - **Plan** (`planFillApprove`), as the person, with their own client: the screen's own refresh
 *   and read of the days (`timesheet_review_days`, the same rows /app/timesheets shows), the
 *   person's own worker records, and the days in a posted pay period
 *   (`lira_timesheet_posted_days`, migration 20261204140000). Names the model gave (site,
 *   client, team) are resolved here; the model never sends an id. The selection itself is the
 *   pure, tested `selectFillDays`.
 * - **Pin**: the exact days, their punches, status and minutes, and what the card does to each.
 *   Confirm plans again as the person and refuses if the pin moved.
 * - **Write** (`writeFillApprove`): every correction first, then every approval, each through the
 *   screen's own spec (`addCorrectionSpec`, a `set_minutes` correction to the rostered minutes
 *   with 0 overtime; `approveLineSpec`), so the database checks the person again on each day
 *   (never their own day, their reportees only unless owner or ops_manager, the shift finished,
 *   the day unchanged since it was read). Punches are never touched (rule 4).
 *
 * Who: owner, hr and ops_manager (the owner's answer 4). The database still narrows hr to their
 * reportees, as on the screen; line managers keep approving on the screen.
 */

/** The roles that may ask for this card (owner's answer 4, 3 Dec 2026). */
export const FILL_APPROVERS: readonly ManagerRole[] = ["owner", "hr", "ops_manager"];

/** The widest range the screen's read allows. */
export const FILL_MAX_RANGE_DAYS = 62;
/** Rows a card holds (src/server/lira/cards.ts MAX_ROWS). */
export const FILL_MAX_ROWS = 30;

const blank = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);
const name = z.preprocess(
  blank,
  z.string().trim().min(1).max(120, "120 characters or fewer").optional(),
);
const date = z.preprocess(blank, z.iso.date("Give a date as YYYY-MM-DD").optional());

/**
 * What the model may send: a date range and names, never ids. Each is shown on the card. Without
 * dates the card covers the current pay period up to today.
 */
export const fillApproveSchema = z
  .object({
    from: date,
    to: date,
    site: name,
    client: name,
    team: name,
  })
  .refine((v) => !v.from || !v.to || v.from <= v.to, {
    path: ["to"],
    message: "The end date is before the start date",
  });
export type FillApproveInput = z.output<typeof fillApproveSchema>;

type ReadCtx = Pick<MutationContext, "supabase" | "organisationId"> &
  Partial<Pick<MutationContext, "userId" | "role">>;

const NARROW =
  "That covers more days than a card can show (30 rows at most). Ask again for one site, one team or fewer dates.";

export interface FillPlan {
  range: { from: string; to: string };
  scope: { site: string | null; client: string | null; team: string | null };
  selection: FillSelection;
  /** The correction's and approval's reason, with the person's name. */
  reason: string;
  approveReason: string;
}

function refuse(message: string): never {
  throw new MutationError("invalid", message);
}

const keyOf = (text: string) => text.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");

async function personName(ctx: ReadCtx): Promise<string> {
  if (!ctx.userId) return "";
  const { data } = await ctx.supabase
    .from("profiles")
    .select("full_name")
    .eq("user_id", ctx.userId)
    .maybeSingle();
  return (data?.full_name ?? "").replace(/\s+/g, " ").trim();
}

/** The reason on each correction: "Filled to rostered hours via Lira on request of Ada Obi". */
export function fillReasons(person: string): { reason: string; approveReason: string } {
  const who = person && correctionReasonOk(person) && person.length <= 120 ? person : "the manager";
  return {
    reason: `Filled to rostered hours via Lira on request of ${who}`,
    approveReason: `Approved via Lira on request of ${who}`,
  };
}

interface Scope {
  siteIds: Set<string> | null;
  workerIds: Set<string> | null;
  site: string | null;
  client: string | null;
  team: string | null;
}

/** Resolves the names the model gave to this company's rows, as the person. */
async function resolveScope(ctx: ReadCtx, data: FillApproveInput): Promise<Scope> {
  const org = ctx.organisationId;
  let siteIds: Set<string> | null = null;
  let clientLabel: string | null = null;
  let siteLabel: string | null = null;
  let clientId: string | null = null;
  if (data.client) {
    const { data: rows, error } = await ctx.supabase
      .from("clients")
      .select("id, name")
      .eq("organisation_id", org)
      .limit(5000);
    if (error)
      throw new MutationError("failed", "Could not read the clients.", {}, { cause: error });
    const found = (rows ?? []).filter((c) => keyOf(c.name) === keyOf(data.client!));
    if (found.length === 0) refuse(`No client is called "${data.client}".`);
    if (found.length > 1) refuse(`More than one client is called "${data.client}".`);
    clientId = found[0]!.id;
    clientLabel = found[0]!.name;
  }
  if (data.site || clientId) {
    let query = ctx.supabase.from("sites").select("id, name, client_id").eq("organisation_id", org);
    if (clientId) query = query.eq("client_id", clientId);
    const { data: rows, error } = await query.limit(5000);
    if (error) throw new MutationError("failed", "Could not read the sites.", {}, { cause: error });
    let found = rows ?? [];
    if (data.site) {
      found = found.filter((s) => keyOf(s.name) === keyOf(data.site!));
      if (found.length === 0) {
        refuse(
          clientLabel
            ? `${clientLabel} has no site called "${data.site}".`
            : `No site is called "${data.site}".`,
        );
      }
      // Two clients can each have a site with the same name (the pilot's "Apapa Warehouse 1").
      if (found.length > 1) {
        refuse(`More than one site is called "${data.site}". Say which client's site it is.`);
      }
      siteLabel = found[0]!.name;
    }
    siteIds = new Set(found.map((s) => s.id));
  }
  let workerIds: Set<string> | null = null;
  let teamLabel: string | null = null;
  if (data.team) {
    const { data: rows, error } = await ctx.supabase
      .from("departments")
      .select("id, name")
      .eq("organisation_id", org)
      .limit(1000);
    if (error) throw new MutationError("failed", "Could not read the teams.", {}, { cause: error });
    const found = (rows ?? []).filter((d) => keyOf(d.name) === keyOf(data.team!));
    if (found.length !== 1) refuse(`No team (department) is called "${data.team}".`);
    teamLabel = found[0]!.name;
    const { data: members, error: membersError } = await ctx.supabase
      .from("workers")
      .select("id")
      .eq("organisation_id", org)
      .eq("department_id", found[0]!.id)
      .limit(5000);
    if (membersError) {
      throw new MutationError("failed", "Could not read the team.", {}, { cause: membersError });
    }
    workerIds = new Set((members ?? []).map((w) => w.id));
  }
  return { siteIds, workerIds, site: siteLabel, client: clientLabel, team: teamLabel };
}

/** The client of each site, read as the person (names only). */
async function clientNames(ctx: ReadCtx, siteIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (siteIds.length === 0) return out;
  const { data: sites, error } = await ctx.supabase
    .from("sites")
    .select("id, client_id")
    .eq("organisation_id", ctx.organisationId)
    .in("id", siteIds);
  if (error) throw new MutationError("failed", "Could not read the sites.", {}, { cause: error });
  const clientIds = [...new Set((sites ?? []).map((s) => s.client_id).filter(Boolean))] as string[];
  if (clientIds.length === 0) return out;
  const { data: clients, error: clientError } = await ctx.supabase
    .from("clients")
    .select("id, name")
    .eq("organisation_id", ctx.organisationId)
    .in("id", clientIds);
  if (clientError) {
    throw new MutationError("failed", "Could not read the clients.", {}, { cause: clientError });
  }
  const byId = new Map((clients ?? []).map((c) => [c.id, c.name]));
  for (const s of sites ?? []) {
    const n = s.client_id ? byId.get(s.client_id) : undefined;
    if (n) out.set(s.id, n);
  }
  return out;
}

export function toFillDay(
  day: ReviewDay,
  extra: { clientName: string | null; own: boolean; posted: boolean },
): FillDay {
  const punch = (p: ReviewDay["inPunch"]) =>
    p ? { id: p.id, geofence: p.geofence, source: p.source } : null;
  return {
    id: day.id,
    workerId: day.workerId,
    workerName: day.workerName,
    staffId: day.staffId,
    workDate: day.workDate,
    status: day.status,
    hasShift: day.hasShift,
    siteId: null,
    siteName: day.siteName,
    clientName: extra.clientName,
    contractType: day.contractType,
    postUnit: day.postUnit,
    scheduledMinutes: day.scheduledMinutes,
    workedMinutes: day.workedMinutes,
    otMinutes: day.otMinutes,
    exceptions: day.exceptions,
    needsReview: day.needsReview,
    running: day.running,
    canDecide: day.canDecide,
    inPunch: punch(day.inPunch),
    outPunch: punch(day.outPunch),
    own: extra.own,
    posted: extra.posted,
  };
}

/** Plans the card as the person: the days, what it does to each, and the totals. */
export async function planFillApprove(ctx: ReadCtx, data: FillApproveInput): Promise<FillPlan> {
  if (!ctx.userId) refuse("Sign in again to do this.");
  const org = ctx.organisationId;
  const settings = await loadTimesheetSettings(ctx.supabase, org);
  const today = todayIn(settings.timeZone);
  const from = data.from ?? periodFor(today, settings.payCycleStartDay).start;
  const to = data.to ?? today;
  if (to > today) refuse("Choose days up to today: future days have nothing to fill or approve.");
  if (from > to) refuse("The start date is after the end date.");
  if (addDays(from, FILL_MAX_RANGE_DAYS) < to) {
    refuse(`Choose at most ${FILL_MAX_RANGE_DAYS} days at a time.`);
  }
  const scope = await resolveScope(ctx, data);

  // As opening the Timesheets screen does: the days are rebuilt from the punches first, so the
  // card never fills a day whose missing punch has since arrived.
  try {
    await refreshTimesheetRange(ctx.supabase, org, from, to);
  } catch {
    refuse("The timesheet days couldn't be brought up to date just now. Try again in a minute.");
  }
  const [review, own, posted, person] = await Promise.all([
    ctx.supabase.rpc("timesheet_review_days", { p_organisation_id: org, p_from: from, p_to: to }),
    ctx.supabase
      .from("memberships")
      .select("worker_id")
      .eq("organisation_id", org)
      .eq("user_id", ctx.userId),
    ctx.supabase.rpc("lira_timesheet_posted_days", {
      p_organisation_id: org,
      p_from: from,
      p_to: to,
    }),
    personName(ctx),
  ]);
  if (review.error) {
    throw new MutationError(
      "failed",
      "Could not read the timesheet days.",
      {},
      { cause: review.error },
    );
  }
  if (own.error) {
    throw new MutationError("failed", "Could not read your membership.", {}, { cause: own.error });
  }
  if (posted.error) {
    throw new MutationError(
      "failed",
      "Could not read the pay periods.",
      {},
      { cause: posted.error },
    );
  }
  const ownIds = new Set((own.data ?? []).map((m) => m.worker_id).filter(Boolean));
  const postedDays = new Set((posted.data ?? []).map((d) => String(d)));
  const rows = (review.data ?? []).filter(
    (r) =>
      (!scope.siteIds || (r.site_id !== null && scope.siteIds.has(r.site_id))) &&
      (!scope.workerIds || scope.workerIds.has(r.worker_id)),
  );
  const clients = await clientNames(ctx, [
    ...new Set(rows.map((r) => r.site_id).filter((s): s is string => Boolean(s))),
  ]);
  const days = rows.map((r) =>
    toFillDay(toReviewDay(r), {
      clientName: r.site_id ? (clients.get(r.site_id) ?? null) : null,
      own: ownIds.has(r.worker_id),
      posted: postedDays.has(r.work_date),
    }),
  );
  const reasons = fillReasons(person);
  return {
    range: { from, to },
    scope: { site: scope.site, client: scope.client, team: scope.team },
    selection: selectFillDays(days),
    ...reasons,
  };
}

export function fillPlanPin(plan: FillPlan): string {
  return createHash("sha256").update(fillPinText(plan.selection), "utf8").digest("hex");
}

function dayLabel(p: PlannedDay): string {
  const who = p.day.staffId ? `${p.day.workerName} (${p.day.staffId})` : p.day.workerName;
  const where = p.day.siteName ? `, ${p.day.siteName}` : "";
  return `${who}, ${formatDate(p.day.workDate)}${where}`;
}

const STATE_TEXT: Record<string, string> = {
  no_clock_out: "no clock-out",
  out_without_in: "no clock-in",
  late: "late",
  early_out: "left early",
};

function beforeText(p: PlannedDay): string {
  const flags = p.day.exceptions.map((e) => STATE_TEXT[e]).filter((t): t is string => Boolean(t));
  const missing = p.day.inPunch === null && !flags.includes("no clock-in") ? ["no clock-in"] : [];
  return [formatMinutes(p.day.workedMinutes), ...flags, ...missing, "pending"].join(", ");
}

/** The sentence: counts only, never a name (it is also what the model reads). */
export function fillSummary(plan: FillPlan): string {
  const s = plan.selection;
  const parts: string[] = [];
  if (s.filled.days > 0) {
    parts.push(
      `Fills ${dayCount(s.filled.days)} to their rostered hours (${formatMinutes(s.filled.addedMinutes)} added, no overtime)`,
    );
  }
  parts.push(
    `${parts.length > 0 ? "then approves" : "Approves"} ${dayCount(s.approved.days)} (${s.filled.days} filled, ${s.cleans.length} clean)`,
  );
  let text = `${parts.join(", ")}, ${formatDate(plan.range.from)} to ${formatDate(plan.range.to)}.`;
  if (s.leftTotal > 0) {
    text += ` ${dayCount(s.leftTotal)} left for a person on the Timesheets screen: ${leftText(s.left)}.`;
  }
  return text;
}

/** The card: every day changed (names for the person), billing per client and the totals. */
export function fillPreviewOf(plan: FillPlan): CapabilityPreview {
  const s = plan.selection;
  if (s.approved.days === 0) {
    const why =
      s.leftTotal > 0 ? ` ${dayCount(s.leftTotal)} need a person: ${leftText(s.left)}.` : "";
    return {
      summary: `No timesheet days to fill or approve from ${formatDate(plan.range.from)} to ${formatDate(plan.range.to)}.${why}`,
      changes: [],
    };
  }
  const changes: CapabilityPreview["changes"] = [
    {
      label: "Days",
      after: `${formatDate(plan.range.from)} to ${formatDate(plan.range.to)}`,
    },
  ];
  if (plan.scope.client) changes.push({ label: "Client", after: plan.scope.client });
  if (plan.scope.site) changes.push({ label: "Site", after: plan.scope.site });
  if (plan.scope.team) changes.push({ label: "Team", after: plan.scope.team });
  for (const p of [...s.fills, ...s.cleans]) {
    changes.push({
      label: dayLabel(p),
      before: p.kind === "fill" ? beforeText(p) : `${formatMinutes(p.day.workedMinutes)}, pending`,
      after:
        p.kind === "fill"
          ? `${formatMinutes(p.afterMinutes)}, filled and approved`
          : `${formatMinutes(p.afterMinutes)}, approved (clean)`,
    });
  }
  for (const b of s.billing) {
    changes.push({ label: `Filled hours billed: ${b.clientName}`, after: billingText(b) });
  }
  if (s.filled.days > 0) {
    changes.push({
      label: "Filled",
      after: `${dayCount(s.filled.days)}, ${formatMinutes(s.filled.addedMinutes)} added, ${formatMinutes(s.filled.afterMinutes)} in all`,
    });
    changes.push({ label: "Reason on each correction", after: plan.reason });
    changes.push({
      label: "Workers told",
      after: "Each filled worker gets the usual hours-corrected message, as from the screen",
    });
  }
  changes.push({
    label: "Approved",
    after: `${dayCount(s.approved.days)}, ${formatMinutes(s.approved.minutes)}`,
  });
  if (s.leftTotal > 0) {
    changes.push({
      label: "Left for a person",
      after: `${dayCount(s.leftTotal)}: ${leftText(s.left)}`,
    });
  }
  if (changes.length > FILL_MAX_ROWS) refuse(NARROW);
  return { summary: fillSummary(plan), changes };
}

export interface FillApproveResult {
  filled: number;
  approved: number;
}

/**
 * Confirm: every correction, then every approval, through the screen's own specs as the person.
 * Stops at the first refusal and says what was saved: the days before it keep their change (each
 * is a complete, audited change of its own) and the rest are untouched.
 */
export async function writeFillApprove(
  ctx: MutationContext,
  plan: FillPlan,
): Promise<FillApproveResult> {
  const s = plan.selection;
  let filled = 0;
  let approved = 0;
  const stop = (error: unknown): never => {
    const why =
      error instanceof MutationError && error.code !== "failed"
        ? (Object.values(error.fieldErrors).find(Boolean) ?? error.message)
        : "a day couldn't be saved";
    if (!(error instanceof MutationError) || error.code === "failed") {
      const cause = error instanceof MutationError ? error.cause : error;
      const code =
        cause && typeof cause === "object" && "code" in cause ? String(cause.code) : "unknown";
      console.error(`lira.fill_approve_stopped: ${code}`);
    }
    throw new MutationError(
      "invalid",
      `Stopped after ${filled} of ${s.fills.length} fills and ${approved} of ${s.approved.days} approvals: ${why} The days done are saved; open Timesheets for the rest.`,
    );
  };
  for (const p of s.fills) {
    try {
      await runMutation(ctx, addCorrectionSpec, {
        lineId: p.day.id,
        kind: "set_minutes",
        minutes: String(p.afterMinutes),
        otMinutes: "0",
        reason: plan.reason,
      });
      filled += 1;
    } catch (error) {
      stop(error);
    }
  }
  for (const p of [...s.fills, ...s.cleans]) {
    try {
      await runMutation(ctx, approveLineSpec, { lineId: p.day.id, reason: plan.approveReason });
      approved += 1;
    } catch (error) {
      stop(error);
    }
  }
  return { filled, approved };
}

/**
 * The spec the card runs. Lira's card replaces `run` with plan, pin check and write
 * (src/server/lira/cards.ts); called any other way it refuses, so the days are always shown
 * before anything changes.
 */
export const fillApproveSpec: MutationSpec<typeof fillApproveSchema, FillApproveResult> = {
  module: "shifts",
  schema: fillApproveSchema,
  roles: FILL_APPROVERS,
  run: async () => {
    throw new MutationError(
      "forbidden",
      "Ask Lira to fill and approve timesheet days: it shows every day before you confirm.",
    );
  },
};

/** The registry's preview: the plan as the person, shown, nothing saved but the screen's refresh. */
export const previewFillApprove: PreviewFn<typeof fillApproveSchema> = async (ctx) =>
  fillPreviewOf(await planFillApprove(ctx, ctx.data));
