import "server-only";

import { workRulesOn, type WorkRules } from "@/lib/work-rules";
import { workRuleVersions } from "@/server/payroll/work-rules";
import { createHash } from "node:crypto";

import { z } from "zod";

import { addDays, formatDate, todayIn } from "@/lib/dates";
import { departmentPaths, isDepartmentNamed, pathLabel, withUnderLabel } from "@/lib/departments";
import type { ManagerRole } from "@/lib/roles";
import {
  billingText,
  days as dayCount,
  fillPinText,
  leftText,
  pinnedDayOf,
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
import { loadDepartments } from "@/server/people/people-data";
import { readAllPages, readAllById } from "@/server/supabase/read-all";
import type { PostgrestError } from "@supabase/supabase-js";

import { TIMESHEET_CORRECTORS } from "./timesheets";
import { adjustedNotice, fromApprovalDbError, tellWorker } from "./timesheet-approval";
import {
  loadOfficeSiteIds,
  loadReviewRows,
  toReviewDay,
  type ReviewDay,
} from "./timesheet-review-data";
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
 * - **Write** (`writeFillApprove`): one day at a time, each in one database transaction
 *   (`lira_fill_approve_day`, migration 20261204140000; review of PR #129, 3 Dec 2026). Under the
 *   worker's lock it refuses a day in a posted pay period or a day that is not exactly what the
 *   card showed (status, minutes, flags, punch ids), then runs the screen's own correction (a
 *   `set_minutes` row to the rostered minutes with 0 overtime, reason and actor) and approval as
 *   the person, so the database checks them again on each day (never their own day, their
 *   reportees only unless owner or ops_manager, the shift finished). A refused day saves nothing
 *   and stops the card. Punches are never touched (rule 4). On this bulk card the worker hears
 *   "hours corrected" only once their day is both filled and approved. The adjust-day card
 *   (below) without "approve" tells the worker once the correction is saved, as the screen does.
 *
 * Who: owner, hr and ops_manager (the owner's answer 4). The database still narrows hr to their
 * reportees, as on the screen; line managers keep approving on the screen.
 */

/** The roles that may ask for this card (owner's answer 4, 3 Dec 2026). */
export const FILL_APPROVERS: readonly ManagerRole[] = ["owner", "super_admin", "hr", "ops_manager"];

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
    // Descriptions for Lira's tool (slice L2.9): every field is optional, so the model proposes
    // the card straight away instead of asking for a scope.
    from: date.describe(
      "First day, YYYY-MM-DD. Leave out for the start of the current pay period.",
    ),
    to: date.describe("Last day, YYYY-MM-DD. Leave out for today."),
    site: name.describe("Only this site, by name, if the person named one. Leave out for all."),
    client: name.describe("Only this client's sites, by name, if named. Leave out for all."),
    team: name.describe(
      "Only this team (a department and any under it), by name, if named. Leave out for all.",
    ),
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

/** The reason on each correction: "Filled to rota hours via Lira on request of Ada Obi". */
export function fillReasons(person: string): { reason: string; approveReason: string } {
  const who = person && correctionReasonOk(person) && person.length <= 120 ? person : "the manager";
  return {
    reason: `Filled to rota hours via Lira on request of ${who}`,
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
    const { data: rows, error } = await readAllById(() =>
      ctx.supabase.from("clients").select("id, name").eq("organisation_id", org),
    );
    if (error)
      throw new MutationError("failed", "Could not read the clients.", {}, { cause: error });
    const found = (rows ?? []).filter((c) => keyOf(c.name) === keyOf(data.client!));
    if (found.length === 0) refuse(`No client is called "${data.client}".`);
    if (found.length > 1) refuse(`More than one client is called "${data.client}".`);
    clientId = found[0]!.id;
    clientLabel = found[0]!.name;
  }
  if (data.site || clientId) {
    const { data: rows, error } = await readAllById(() => {
      const query = ctx.supabase
        .from("sites")
        .select("id, name, client_id")
        .eq("organisation_id", org);
      return clientId ? query.eq("client_id", clientId) : query;
    });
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
  const team = data.team ? await resolveTeam(ctx, data.team) : null;
  return {
    siteIds,
    workerIds: team?.workerIds ?? null,
    site: siteLabel,
    client: clientLabel,
    team: team?.label ?? null,
  };
}

/**
 * Slice 12.6: a team is a department, by its own name or with what it sits under ("Operations >
 * Warehouse"), and everything under it; the label says so (reviews L1, L4). Its people are read
 * page by page: the API answers at most 1,000 rows whatever is asked for (review L2).
 */
export async function resolveTeam(
  ctx: ReadCtx,
  name: string,
): Promise<{ label: string; workerIds: Set<string> }> {
  const org = ctx.organisationId;
  const departments = await loadDepartments(ctx.supabase, org).catch((cause: unknown) => {
    throw new MutationError("failed", "Could not read the teams.", {}, { cause });
  });
  const paths = departmentPaths(departments);
  const found = departments.filter((d) =>
    isDepartmentNamed({ name: d.name, path: pathLabel(paths.get(d.id) ?? [d]) }, name),
  );
  if (found.length === 0) refuse(`No team (department) is called "${name}".`);
  if (found.length > 1) refuse(`More than one team (department) is called "${name}".`);
  const { data: under, error: underError } = await ctx.supabase.rpc("department_subtree", {
    p_organisation_id: org,
    p_department_id: found[0]!.id,
  });
  if (underError) {
    throw new MutationError("failed", "Could not read the team.", {}, { cause: underError });
  }
  const ids = under ?? [];
  const { data: members, error: membersError } = await readAllPages(
    (after, limit) => {
      const query = ctx.supabase
        .from("workers")
        .select("id")
        .eq("organisation_id", org)
        .in("department_id", ids);
      return (after ? query.gt("id", after) : query).order("id").limit(limit);
    },
    (w) => w.id,
  );
  if (membersError) {
    throw new MutationError("failed", "Could not read the team.", {}, { cause: membersError });
  }
  return {
    label: withUnderLabel(found[0]!.name, Math.max(ids.length - 1, 0)),
    workerIds: new Set(members.map((w) => w.id)),
  };
}

/** The client of each site (id and name), read as the person. */
async function clientsOf(
  ctx: ReadCtx,
  siteIds: string[],
): Promise<Map<string, { id: string; name: string }>> {
  const out = new Map<string, { id: string; name: string }>();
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
    if (s.client_id && n !== undefined) out.set(s.id, { id: s.client_id, name: n });
  }
  return out;
}

/** Each day's post, read as the person (the review read doesn't return it). For the pins of the
 * fill-and-approve and strictly clean cards. */
export async function postsOf(
  ctx: ReadCtx,
  lineIds: string[],
): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  if (lineIds.length === 0) return out;
  const { data, error } = await ctx.supabase
    .from("timesheet_lines")
    .select("id, post_id")
    .eq("organisation_id", ctx.organisationId)
    .in("id", lineIds);
  if (error) {
    throw new MutationError("failed", "Could not read the timesheet days.", {}, { cause: error });
  }
  for (const l of data ?? []) out.set(l.id, l.post_id);
  return out;
}

/**
 * The dates from `from` to `to` in a period whose regular payroll run is in review, read as the
 * person (`lira_timesheet_review_days`, dates only). The strictly clean card still approves those
 * days, as the screen does, and says the run needs recalculating (L2.15 review L4).
 */
export async function reviewRunDaysOf(
  ctx: ReadCtx,
  range: { from: string; to: string },
): Promise<Set<string>> {
  const { data, error } = await ctx.supabase.rpc("lira_timesheet_review_days", {
    p_organisation_id: ctx.organisationId,
    p_from: range.from,
    p_to: range.to,
  });
  if (error) {
    throw new MutationError("failed", "Could not read the pay periods.", {}, { cause: error });
  }
  return new Set((data ?? []).map((d) => String(d)));
}

/**
 * Slice 3.5: each day in the range with a break taken off or a manager's record of it, read as the
 * person.
 */
async function breakMinutesOf(
  ctx: ReadCtx,
  range: { from: string; to: string },
): Promise<Map<string, { minutes: number; managed: boolean }>> {
  const out = new Map<string, { minutes: number; managed: boolean }>();
  for (let start = 0; ; start += 1000) {
    const { data, error } = await ctx.supabase
      .from("timesheet_lines")
      .select("id, break_minutes, break_state")
      .eq("organisation_id", ctx.organisationId)
      .gte("work_date", range.from)
      .lte("work_date", range.to)
      .or("break_minutes.gt.0,break_state.in.(taken,not_taken)")
      .order("id")
      .range(start, start + 999);
    if (error) {
      throw new MutationError("failed", "Could not read the timesheet days.", {}, { cause: error });
    }
    for (const l of data ?? []) {
      const managed = l.break_state === "taken" || l.break_state === "not_taken";
      out.set(l.id, { minutes: l.break_minutes, managed });
    }
    if ((data ?? []).length < 1000) return out;
  }
}

/** Slice 3.5: what a company's break rules mean for filling a day rostered this long. */
function breakFlags(
  rules: WorkRules | null,
  scheduledMinutes: number,
): Pick<FillDay, "autoBreakMinutes" | "billedBreakMinutes" | "breakUnchecked"> {
  if (!rules || rules.breakPaid || scheduledMinutes < rules.breakAfterMinutes) return {};
  if (rules.breakMode === "auto") {
    return {
      autoBreakMinutes: rules.breakMinutes,
      ...(rules.breakBilling === "on_site" ? { billedBreakMinutes: rules.breakMinutes } : {}),
    };
  }
  return rules.breakMode === "off" ? {} : { breakUnchecked: true };
}

export function toFillDay(
  day: ReviewDay,
  extra: {
    shiftAssignmentId: string | null;
    postId: string | null;
    siteId: string | null;
    clientId: string | null;
    clientName: string | null;
    own: boolean;
    posted: boolean;
    halfLeave?: boolean;
    breakMinutes?: number;
    managerBreak?: boolean;
    rules?: WorkRules | null;
  },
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
    shiftAssignmentId: extra.shiftAssignmentId,
    postId: extra.postId,
    siteId: extra.siteId,
    siteName: day.siteName,
    office: day.office,
    clientId: extra.clientId,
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
    ...(extra.halfLeave ? { halfLeave: true } : {}),
    ...(extra.breakMinutes ? { breakMinutes: extra.breakMinutes } : {}),
    ...(extra.managerBreak ? { managerBreak: true } : {}),
    ...breakFlags(extra.rules ?? null, day.scheduledMinutes),
  };
}

/** The pending days a card looks at, read as the person, before it chooses any. */
export interface CardDays {
  range: { from: string; to: string };
  scope: FillPlan["scope"];
  days: FillDay[];
  /** The person's own name, for the reasons the card records. */
  person: string;
}

/**
 * The days of a date range and scope as the person sees them on Timesheets (refreshed first, as
 * opening the screen does), with their own days, posted pay periods and each day's client marked.
 * Shared by the fill-and-approve card and the strictly clean card (slice L2.15).
 */
export async function loadCardDays(ctx: ReadCtx, data: FillApproveInput): Promise<CardDays> {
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
  const [review, own, posted, person, offices, halves, breaks, rules] = await Promise.all([
    // Every day in the range, past the 1,000 rows one answer holds (slice 13.10).
    loadReviewRows(ctx.supabase, org, { start: from, end: to }, (cause) => {
      throw new MutationError("failed", "Could not read the timesheet days.", {}, { cause });
    }),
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
    loadOfficeSiteIds(ctx.supabase, org),
    halfLeaveDaysOf(ctx, { from, to }),
    breakMinutesOf(ctx, { from, to }),
    workRuleVersions(ctx.supabase, org),
  ]);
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
  const rows = review.filter(
    (r) =>
      (!scope.siteIds || (r.site_id !== null && scope.siteIds.has(r.site_id))) &&
      (!scope.workerIds || scope.workerIds.has(r.worker_id)),
  );
  const clients = await clientsOf(ctx, [
    ...new Set(rows.map((r) => r.site_id).filter((s): s is string => Boolean(s))),
  ]);
  const days = rows.map((r) => {
    const client = r.site_id ? clients.get(r.site_id) : undefined;
    return toFillDay(toReviewDay(r, offices), {
      shiftAssignmentId: r.shift_assignment_id,
      postId: null,
      siteId: r.site_id,
      clientId: client?.id ?? null,
      clientName: client?.name ?? null,
      own: ownIds.has(r.worker_id),
      posted: postedDays.has(r.work_date),
      halfLeave: halves.has(`${r.worker_id}|${r.work_date}`),
      breakMinutes: breaks.get(r.line_id)?.minutes,
      managerBreak: breaks.get(r.line_id)?.managed,
      rules: workRulesOn(rules, r.work_date),
    });
  });
  return {
    range: { from, to },
    scope: { site: scope.site, client: scope.client, team: scope.team },
    days,
    person,
  };
}

/** Slice 3.3: "worker|date" for each approved half-day leave in the range, read as the person. */
export async function halfLeaveDaysOf(
  ctx: ReadCtx,
  range: { from: string; to: string },
): Promise<Set<string>> {
  const { data, error } = await ctx.supabase.rpc("half_leave_days", {
    p_organisation_id: ctx.organisationId,
    p_from: range.from,
    p_to: range.to,
  });
  if (error) {
    throw new MutationError("failed", "Could not read the leave days.", {}, { cause: error });
  }
  return new Set((data ?? []).map((d) => `${d.worker_id}|${d.leave_date}`));
}

/** Plans the card as the person: the days, what it does to each, and the totals. */
export async function planFillApprove(ctx: ReadCtx, data: FillApproveInput): Promise<FillPlan> {
  const { range, scope, days, person } = await loadCardDays(ctx, data);
  const selection = selectFillDays(days);
  // Each planned day's post, for the pin (the review read doesn't return it). A selection too
  // big for a card is refused by its preview, so only a card-sized one is read.
  const planned = [...selection.fills, ...selection.cleans];
  if (planned.length <= FILL_MAX_ROWS) {
    const posts = await postsOf(
      ctx,
      planned.map((p) => p.day.id),
    );
    for (const p of planned) p.day.postId = posts.get(p.day.id) ?? null;
  }
  const reasons = fillReasons(person);
  return { range, scope, selection, ...reasons };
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
      `Fills ${dayCount(s.filled.days)} to their rota hours (${formatMinutes(s.filled.addedMinutes)} added, no overtime)`,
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
  // Slice HO.2: office days are paid like any day and never billed.
  if (s.officeFilled > 0) {
    changes.push({
      label: "Office days filled",
      after: `${s.officeFilled}, never billed`,
    });
  }
  if (s.filled.days > 0) {
    changes.push({
      label: "Filled",
      after: `${dayCount(s.filled.days)}, ${formatMinutes(s.filled.addedMinutes)} added, ${formatMinutes(s.filled.afterMinutes)} in all`,
    });
    const unchecked = s.fills.filter((p) => p.day.breakUnchecked).length;
    if (unchecked > 0) {
      changes.push({
        label: "Breaks not taken off",
        after: `${dayCount(unchecked)} filled to the full rota hours. If a break was taken, adjust the day on Timesheets instead`,
      });
    }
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

const pinnedSchema = z.object({
  status: z.string().min(1).max(20),
  scheduled_minutes: z.number().int().min(0).max(1440),
  worked_minutes: z.number().int().min(0).max(1440),
  ot_minutes: z.number().int().min(0).max(1440),
  needs_review: z.boolean(),
  exceptions: z.array(z.string().min(1).max(40)).max(40),
  in_punch_id: z.uuid().nullable(),
  out_punch_id: z.uuid().nullable(),
  shift_assignment_id: z.uuid().nullable(),
  post_id: z.uuid().nullable(),
});

/** One day of the card: what it does, and what the card showed of it. */
export const fillDaySchema = z.object({
  lineId: z.uuid("Choose a day"),
  kind: z.enum(["fill", "clean"]),
  /** The day's minutes after the card: the rostered minutes for a fill, its own for a clean day. */
  minutes: z.number().int().min(0).max(1440),
  pinned: pinnedSchema,
  reason: z.string().trim().min(1).max(500),
  approveReason: z.string().trim().min(1).max(500),
});

export interface FillDayResult {
  lineId: string;
  filled: boolean;
  approved: boolean;
}

/** The per-day function's own refusals, then the screens' (correction and approval). */
export function fromFillDbError(error: PostgrestError): never {
  if (/^MLTF[1-3]$/.test(error.code)) throw new MutationError("invalid", error.message);
  fromApprovalDbError(error);
}

const text = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

type DayInput = {
  lineId: string;
  kind: "fill" | "clean" | "adjust" | "adjust_approve";
  minutes: number;
  pinned: z.output<typeof pinnedSchema>;
  reason: string;
  approveReason: string;
};

/**
 * One day, in one database transaction, as the person (lira_fill_approve_day): its correction
 * and approval as the kind says, or nothing. The worker is told their hours were corrected only
 * after every step of the day is saved; the worker and the day come from the database's answer,
 * never from the plan.
 */
async function runDay({
  supabase,
  organisationId,
  data,
}: MutationContext & { data: DayInput }): Promise<FillDayResult> {
  const { data: result, error } = await supabase.rpc("lira_fill_approve_day", {
    p_organisation_id: organisationId,
    p_line_id: data.lineId,
    p_kind: data.kind,
    p_minutes: data.minutes,
    p_pinned: data.pinned,
    p_reason: data.reason,
    p_approve_reason: data.approveReason,
  });
  if (error) fromFillDbError(error);
  const r =
    typeof result === "object" && result !== null ? (result as Record<string, unknown>) : {};
  const filled = r.filled === true;
  const workerId = text(r.worker_id);
  const workDate = text(r.work_date);
  if (filled && workerId && workDate) {
    await tellWorker(
      organisationId,
      workerId,
      adjustedNotice(
        workDate,
        Number(r.worked_minutes ?? 0),
        Number(r.ot_minutes ?? 0),
        data.reason,
      ),
    );
  }
  return { lineId: text(r.line_id) ?? data.lineId, filled, approved: r.approved === true };
}

/** One day of the fill-and-approve card. */
export const fillDaySpec: MutationSpec<typeof fillDaySchema, FillDayResult> = {
  area: "timesheets",
  module: "shifts",
  schema: fillDaySchema,
  roles: FILL_APPROVERS,
  run: runDay,
};

/**
 * Confirm: one day at a time (the filled days, then the clean ones, as the card lists them), each
 * in one transaction through `fillDaySpec`. Stops at the first refusal and says what was saved:
 * the days before it are complete (filled and approved, or approved), the refused day and the
 * rest are untouched.
 */
export async function writeFillApprove(
  ctx: MutationContext,
  plan: FillPlan,
): Promise<FillApproveResult> {
  const s = plan.selection;
  const all = [...s.fills, ...s.cleans];
  let filled = 0;
  let approved = 0;
  const stop = (error: unknown): never => {
    const why =
      error instanceof MutationError && error.code !== "failed"
        ? (Object.values(error.fieldErrors).find(Boolean) ?? error.message)
        : "a day couldn't be saved.";
    if (!(error instanceof MutationError) || error.code === "failed") {
      const cause = error instanceof MutationError ? error.cause : error;
      const code =
        cause && typeof cause === "object" && "code" in cause ? String(cause.code) : "unknown";
      console.error(`lira.fill_approve_stopped: ${code}`);
    }
    throw new MutationError(
      "invalid",
      `Stopped after ${approved} of ${all.length} days (${filled} filled, ${approved - filled} clean): ${why} The days done are saved; the rest are untouched. Open Timesheets for them.`,
    );
  };
  for (const p of all) {
    try {
      const done = await runMutation(ctx, fillDaySpec, {
        lineId: p.day.id,
        kind: p.kind,
        minutes: p.afterMinutes,
        pinned: pinnedDayOf(p.day),
        reason: plan.reason,
        approveReason: plan.approveReason,
      });
      if (done.filled) filled += 1;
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
  area: "timesheets",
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

// ---------------------------------------------------------------------------
// The adjust-day card (owner's decision of 3 Dec 2026)
// ---------------------------------------------------------------------------
//
// "A day with no clock-in counts as a no-show and stays for the line manager to check and adjust,
// or the line manager can also prompt Lira to adjust it." The person names the worker and the
// date; the card sets that one day to its rota minutes with 0 overtime, with the person's own
// reason and "(via Lira)", and approves it too only when the person asked for that (shown on the
// card). Same pin and the same write-time check as the fill-and-approve card
// (lira_fill_approve_day, kinds 'adjust' and 'adjust_approve'). Roles: whoever may correct a day
// on the screen (TIMESHEET_CORRECTORS); the database narrows everyone but owner, admin and
// ops_manager to their reportees. Never the person's own day, never a posted pay period.

// The card path sends a ticked box as "on" and an unticked one as "" (src/server/lira/cards.ts).
const yes = (v: unknown) =>
  v === "on" || v === "true" || v === "yes"
    ? true
    : v === "" || v === "false" || v === "no" || v === undefined || v === null
      ? false
      : v;

/** What the model may send: the worker's name or staff ID, the date, the reason, and approve. */
export const adjustDaySchema = z.object({
  worker: z.preprocess(
    blank,
    z.string().trim().min(1, "Name the employee").max(120, "120 characters or fewer"),
  ),
  date: z.preprocess(blank, z.iso.date("Give a date as YYYY-MM-DD")),
  reason: z.preprocess(
    blank,
    z
      .string()
      .trim()
      .min(3, "Give the reason in a few words")
      .max(300, "300 characters or fewer")
      .refine(
        correctionReasonOk,
        "Give a reason in plain text, without web addresses or long numbers",
      ),
  ),
  /** Approve the day too: only when the person asked for it; shown on the card. */
  approve: z.preprocess(yes, z.boolean().default(false)),
});
export type AdjustDayInput = z.output<typeof adjustDaySchema>;

export interface AdjustPlan {
  day: FillDay;
  approve: boolean;
  /** The person's reason with "(via Lira)": what the correction records. */
  reason: string;
  approveReason: string;
}

/** The person's own reason, recorded with "via Lira". */
export function adjustReason(reason: string): string {
  return `${reason.replace(/\s+/g, " ").trim()} (via Lira)`;
}

/** Finds one worker by full name or staff ID, as the person. */
async function resolveWorker(ctx: ReadCtx, given: string): Promise<{ id: string }> {
  // Everybody: two people with one name are told apart only when both are read.
  const { data: rows, error } = await readAllById(() =>
    ctx.supabase
      .from("workers")
      .select("id, first_name, last_name, staff_id")
      .eq("organisation_id", ctx.organisationId),
  );
  if (error)
    throw new MutationError("failed", "Could not read the employees.", {}, { cause: error });
  const key = keyOf(given);
  const byStaffId = (rows ?? []).filter((w) => w.staff_id && keyOf(w.staff_id) === key);
  const found =
    byStaffId.length > 0
      ? byStaffId
      : (rows ?? []).filter(
          (w) => keyOf([w.first_name, w.last_name].filter(Boolean).join(" ")) === key,
        );
  if (found.length === 0) refuse(`No employee is called "${given}".`);
  if (found.length > 1) refuse(`More than one employee is called "${given}". Say their staff ID.`);
  return { id: found[0]!.id };
}

/** Plans the adjust-day card as the person: the one day, as the screen shows it, and its checks. */
export async function planAdjustDay(ctx: ReadCtx, data: AdjustDayInput): Promise<AdjustPlan> {
  if (!ctx.userId) refuse("Sign in again to do this.");
  const org = ctx.organisationId;
  const settings = await loadTimesheetSettings(ctx.supabase, org);
  if (data.date > todayIn(settings.timeZone)) refuse("Choose a day up to today.");
  const reason = adjustReason(data.reason);
  if (!correctionReasonOk(reason)) {
    refuse("Give a reason in plain text, without web addresses or long numbers.");
  }
  const worker = await resolveWorker(ctx, data.worker);
  try {
    await refreshTimesheetRange(ctx.supabase, org, data.date, data.date);
  } catch {
    refuse("The timesheet days couldn't be brought up to date just now. Try again in a minute.");
  }
  const [review, own, posted, person, offices] = await Promise.all([
    ctx.supabase.rpc("timesheet_review_days", {
      p_organisation_id: org,
      p_from: data.date,
      p_to: data.date,
    }),
    ctx.supabase
      .from("memberships")
      .select("worker_id")
      .eq("organisation_id", org)
      .eq("user_id", ctx.userId),
    ctx.supabase.rpc("lira_timesheet_posted_days", {
      p_organisation_id: org,
      p_from: data.date,
      p_to: data.date,
    }),
    personName(ctx),
    loadOfficeSiteIds(ctx.supabase, org),
  ]);
  if (review.error) {
    if (review.error.code === "42501") refuse("Your role can't see that employee's timesheets.");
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
    if (posted.error.code === "42501") refuse("Your role can't see that employee's timesheets.");
    throw new MutationError(
      "failed",
      "Could not read the pay periods.",
      {},
      { cause: posted.error },
    );
  }
  if ((own.data ?? []).some((m) => m.worker_id === worker.id)) {
    refuse("You can't adjust your own timesheet. Ask your manager.");
  }
  const rows = (review.data ?? []).filter((r) => r.worker_id === worker.id);
  if (rows.length === 0)
    refuse(`There is no timesheet day for "${data.worker}" on ${formatDate(data.date)}.`);
  if (rows.length > 1)
    refuse("That employee has more than one day on that date. Adjust it on the Timesheets screen.");
  const row = rows[0]!;
  if ((posted.data ?? []).map(String).includes(row.work_date)) {
    refuse("That day is in a posted pay period. It can't be adjusted.");
  }
  const halves = await halfLeaveDaysOf(ctx, { from: data.date, to: data.date });
  if (halves.has(`${worker.id}|${row.work_date}`)) {
    refuse("That day has half-day leave. Check it by hand and adjust it on the Timesheets screen.");
  }
  const clients = row.site_id ? await clientsOf(ctx, [row.site_id]) : new Map();
  const client = row.site_id ? clients.get(row.site_id) : undefined;
  const posts = await postsOf(ctx, [row.line_id]);
  const day = toFillDay(toReviewDay(row, offices), {
    shiftAssignmentId: row.shift_assignment_id,
    postId: posts.get(row.line_id) ?? null,
    siteId: row.site_id,
    clientId: client?.id ?? null,
    clientName: client?.name ?? null,
    own: false,
    posted: false,
  });
  if (day.status !== "pending" && day.status !== "disputed") {
    refuse("That day is already decided. Reopen it on the Timesheets screen to change it.");
  }
  if (day.running) refuse("That shift hasn't finished yet.");
  if (!day.hasShift || day.scheduledMinutes <= 0 || day.scheduledMinutes > 1440) {
    refuse(
      "That day has no shift on the rota to adjust it to. Adjust it on the Timesheets screen.",
    );
  }
  if (day.otMinutes > 0) {
    refuse("That day has overtime. Adjust it on the Timesheets screen so the overtime is checked.");
  }
  if (data.approve && !day.canDecide) refuse("You can't approve that employee's days.");
  return { day, approve: data.approve, reason, approveReason: fillReasons(person).approveReason };
}

/** The pin: the day as shown, what decides its billing, and what the card writes. */
export function adjustPlanPin(plan: AdjustPlan): string {
  const text = JSON.stringify({
    id: plan.day.id,
    day: pinnedDayOf(plan.day),
    contractType: plan.day.contractType,
    postUnit: plan.day.postUnit,
    clientId: plan.day.clientId,
    siteId: plan.day.siteId,
    office: plan.day.office,
    after: plan.day.scheduledMinutes,
    approve: plan.approve,
    reason: plan.reason,
  });
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** The card: the day, before and after, the reason, and whether it is approved too. */
export function adjustPreviewOf(plan: AdjustPlan): CapabilityPreview {
  const p: PlannedDay = { day: plan.day, kind: "fill", afterMinutes: plan.day.scheduledMinutes };
  const after = formatMinutes(plan.day.scheduledMinutes);
  return {
    summary: `Sets ${dayCount(1)} to the ${after} on the rota, no overtime${plan.approve ? ", then approves it" : ", and leaves it pending"}.`,
    changes: [
      {
        label: dayLabel(p),
        before: beforeText(p).replace(/, pending$/, `, ${plan.day.status}`),
        after: plan.approve
          ? `${after}, adjusted and approved`
          : `${after}, adjusted, ${plan.day.status}`,
      },
      { label: "Reason on the correction", after: plan.reason },
      {
        label: "Also approves the day",
        after: plan.approve ? "Yes, as you asked" : "No: approve it on the Timesheets screen",
      },
      {
        label: "Worker told",
        after: "The usual hours-corrected message, as from the screen",
      },
      // Slice HO.2: an office day makes no Work Unit and is never billed.
      ...(plan.day.office ? [{ label: "Office day", after: "Paid, never billed" }] : []),
    ],
  };
}

/** One day of the adjust-day card. */
export const adjustDayWriteSchema = fillDaySchema.extend({
  kind: z.enum(["adjust", "adjust_approve"]),
});

export const adjustDayWriteSpec: MutationSpec<typeof adjustDayWriteSchema, FillDayResult> = {
  area: "timesheets",
  module: "shifts",
  schema: adjustDayWriteSchema,
  roles: TIMESHEET_CORRECTORS,
  run: runDay,
};

export async function writeAdjustDay(
  ctx: MutationContext,
  plan: AdjustPlan,
): Promise<FillDayResult> {
  return runMutation(ctx, adjustDayWriteSpec, {
    lineId: plan.day.id,
    kind: plan.approve ? "adjust_approve" : "adjust",
    minutes: plan.day.scheduledMinutes,
    pinned: pinnedDayOf(plan.day),
    reason: plan.reason,
    approveReason: plan.approveReason,
  });
}

/** The spec the card runs; called any other way it refuses (the card shows the day first). */
export const adjustDaySpec: MutationSpec<typeof adjustDaySchema, FillDayResult> = {
  area: "timesheets",
  module: "shifts",
  schema: adjustDaySchema,
  roles: TIMESHEET_CORRECTORS,
  run: async () => {
    throw new MutationError(
      "forbidden",
      "Ask Lira to adjust the day: it shows the day before you confirm.",
    );
  },
};

export const previewAdjustDay: PreviewFn<typeof adjustDaySchema> = async (ctx) =>
  adjustPreviewOf(await planAdjustDay(ctx, ctx.data));
