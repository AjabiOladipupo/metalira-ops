import "server-only";

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { addDays } from "@/lib/dates";
import {
  PROBATION_PRESETS,
  PROBATION_REMINDER_DAYS,
  probationState,
  type ProbationDecision,
  type ProbationPresetId,
  type ProbationState,
} from "@/lib/probation";
import type { ManagerRole } from "@/lib/roles";
import { organisationToday } from "@/server/business/contracts-data";
import { plainText } from "@/server/identity/names";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import type { Database } from "@/types/db";

import { isoDateSchema } from "./schemas";

/**
 * Probation dates (slice L2.18; docs/LIRA.md "What L2.18 built"; docs/RULES_NIGERIA.md
 * "Probation presets", confirm with an adviser).
 *
 * - The company's preset is a dated version (`probation_policies`): preset A (3 months, no
 *   extension) or no probation. Owner and HR set it on Settings > Probation.
 * - The database gives each new permanent or contract employee a probation from the preset in
 *   force that day (`worker_probations`), from their start date.
 * - A person confirms it, or ends the employment with a reason (`probation_decisions`,
 *   insert-only). The app never decides on its own: past the end date it says "Decision overdue".
 *
 * Every write runs through `mutate()` with the person's own client, so the role, the People
 * module, the area, Zod, the database's guards and the audit triggers all apply.
 */

type Client = SupabaseClient<Database>;

/** Who decides a probation and sets the preset (owner and HR; super admins hold the hr pack). */
export const PROBATION_DECIDERS = [
  "owner",
  "super_admin",
  "hr",
] as const satisfies readonly ManagerRole[];

/** Who reads probations: the deciders and admins (the database's own read policy). */
export const PROBATION_READERS = [
  "owner",
  "super_admin",
  "admin",
  "hr",
] as const satisfies readonly ManagerRole[];

/**
 * Who reads a decision's note: owner and HR only (security review L3). Admins see the decision
 * and its day, not the person's words; the database grants no note column and the notes come
 * only through `probation_decision_notes`.
 */
export const PROBATION_NOTE_READERS = PROBATION_DECIDERS;

const NOTE_MAX = 500;

/** A note or reason: plain words, no long numbers (the database checks the same, MLPB6). */
function noteSchema(label: string) {
  return plainText(
    z.string().trim().max(NOTE_MAX, `${label} must be ${NOTE_MAX} characters or fewer`),
    label,
  ).refine((value) => !/\d[\d\s./()-]{8,}\d/.test(value), {
    message: `${label} can't hold phone, account or ID numbers`,
  });
}

// ---------------------------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------------------------

export const setProbationPolicySchema = z.object({
  preset: z.enum(
    PROBATION_PRESETS.map((p) => p.id) as [ProbationPresetId, ...ProbationPresetId[]],
    "Choose a preset",
  ),
  effectiveFrom: isoDateSchema,
});

export const confirmProbationSchema = z.object({
  workerId: z.uuid("Choose an employee"),
  note: z
    .preprocess(
      (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
      noteSchema("Note").optional(),
    )
    .transform((v) => v ?? null),
});

export const endProbationSchema = z.object({
  workerId: z.uuid("Choose an employee"),
  endDate: isoDateSchema,
  reason: noteSchema("Reason").pipe(z.string().min(1, "Give a reason")),
});

// ---------------------------------------------------------------------------------------------
// Database refusals
// ---------------------------------------------------------------------------------------------

function fromDbError(error: PostgrestError, field: string): never {
  switch (error.code) {
    case "42501":
      throw new MutationError("forbidden", "Only an owner or HR can make this change.");
    case "P0002":
    case "MLPB2":
    case "MLPB3":
    case "MLPB4":
    case "MLPB5":
    case "MLPB7":
      throw new MutationError("invalid", error.message);
    case "MLPB6":
    case "MLPB8":
    case "22023":
    case "23P01":
      throw new MutationError("invalid", error.message, { [field]: error.message });
    default:
      throw new Error(`Probation change failed (${error.code})`);
  }
}

// ---------------------------------------------------------------------------------------------
// Specs
// ---------------------------------------------------------------------------------------------

export const setProbationPolicySpec: MutationSpec<
  typeof setProbationPolicySchema,
  { id: string; preset: ProbationPresetId; effectiveFrom: string }
> = {
  area: "settings",
  module: "people",
  schema: setProbationPolicySchema,
  roles: PROBATION_DECIDERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: id, error } = await supabase.rpc("set_probation_policy", {
      p_organisation_id: organisationId,
      p_preset: data.preset,
      p_effective_from: data.effectiveFrom,
    });
    if (error) fromDbError(error, "effectiveFrom");
    return { id: id!, preset: data.preset, effectiveFrom: data.effectiveFrom };
  },
};

export interface ProbationDecisionResult {
  id: string;
  workerId: string;
}

export const confirmProbationSpec: MutationSpec<
  typeof confirmProbationSchema,
  ProbationDecisionResult
> = {
  area: "people",
  module: "people",
  schema: confirmProbationSchema,
  roles: PROBATION_DECIDERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: id, error } = await supabase.rpc("confirm_probation", {
      p_organisation_id: organisationId,
      p_worker_id: data.workerId,
      p_note: data.note ?? "",
    });
    if (error) fromDbError(error, "note");
    return { id: id!, workerId: data.workerId };
  },
};

export const endProbationSpec: MutationSpec<typeof endProbationSchema, ProbationDecisionResult> = {
  area: "people",
  module: "people",
  schema: endProbationSchema,
  roles: PROBATION_DECIDERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: id, error } = await supabase.rpc("end_probation_employment", {
      p_organisation_id: organisationId,
      p_worker_id: data.workerId,
      p_end_date: data.endDate,
      p_reason: data.reason,
    });
    if (error) fromDbError(error, "reason");
    return { id: id!, workerId: data.workerId };
  },
  // The same event as Ending employment on the employee's page (endEmploymentSpec) (security
  // review L2), without the reason: it stays only in probation_decisions, read by owner, super
  // admin and HR (owner, 4 Dec 2026, FU.1). The database hides it in the audit log too
  // (private.audit_log_hide_probation_notes), whatever the caller sends. The row changes are
  // audited by trigger.
  event: ({ data, result }) => ({
    action: "people.employment_ended",
    entity: "workers",
    entityId: data.workerId,
    after: { end_date: data.endDate, probation_decision_id: result.id, reason_hidden: true },
  }),
};

// ---------------------------------------------------------------------------------------------
// Reads (the person's own client: RLS gives owner, admin and HR)
// ---------------------------------------------------------------------------------------------

export interface PolicyVersion {
  id: string;
  preset: ProbationPresetId;
  months: number | null;
  effectiveFrom: string;
  effectiveTo: string | null;
}

export async function loadProbationPolicies(
  supabase: Client,
  organisationId: string,
): Promise<PolicyVersion[]> {
  const { data, error } = await supabase
    .from("probation_policies")
    .select("id, preset, months, effective_from, effective_to")
    .eq("organisation_id", organisationId)
    .order("effective_from", { ascending: false })
    .limit(100);
  if (error) throw new Error(`Could not read the probation preset (${error.code})`);
  return (data ?? []).map((row) => ({
    id: row.id,
    preset: row.preset === "three_months" ? "three_months" : "none",
    months: row.months,
    effectiveFrom: row.effective_from,
    effectiveTo: row.effective_to,
  }));
}

/** The version in force on `day`, or null (no probation). */
export function policyOn(versions: readonly PolicyVersion[], day: string): PolicyVersion | null {
  return (
    versions.find(
      (v) => v.effectiveFrom <= day && (v.effectiveTo === null || v.effectiveTo >= day),
    ) ?? null
  );
}

export interface DecisionView {
  decision: ProbationDecision;
  note: string | null;
  decidedOn: string;
}

export interface ProbationView {
  id: string;
  workerId: string;
  name: string;
  staffId: string;
  jobTitle: string | null;
  workerActive: boolean;
  startsOn: string;
  endsOn: string;
  months: number;
  decision: DecisionView | null;
  state: ProbationState;
}

const MAX_ROWS = 5000;

function finalDecision(rows: readonly DecisionView[]): DecisionView | null {
  return rows.find((d) => d.decision === "confirmed" || d.decision === "ended") ?? null;
}

/** Ids per `.in()` filter, so a large company's read never makes an over-long request. */
export const ID_CHUNK = 200;

export function chunks<T>(items: readonly T[], size = ID_CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * The decisions on these probations, newest first. Notes only with `withNotes` (owner and HR):
 * the database refuses the note column to everyone and returns notes only to owner and HR.
 */
async function loadDecisions(
  supabase: Client,
  organisationId: string,
  probationIds: readonly string[],
  withNotes = false,
): Promise<Map<string, DecisionView[]>> {
  const out = new Map<string, DecisionView[]>();
  if (probationIds.length === 0) return out;
  const rows: {
    id: string;
    probation_id: string;
    decision: string;
    decided_on: string;
    created_at: string;
  }[] = [];
  for (const ids of chunks([...new Set(probationIds)])) {
    const { data, error } = await supabase
      .from("probation_decisions")
      .select("id, probation_id, decision, decided_on, created_at")
      .eq("organisation_id", organisationId)
      .in("probation_id", ids)
      .order("created_at", { ascending: false })
      .limit(MAX_ROWS);
    if (error) throw new Error(`Could not read probation decisions (${error.code})`);
    rows.push(...(data ?? []));
  }
  const notes = new Map<string, string>();
  if (withNotes && rows.length > 0) {
    const { data, error } = await supabase.rpc("probation_decision_notes", {
      p_organisation_id: organisationId,
      p_probation_ids: [...new Set(rows.map((r) => r.probation_id))],
    });
    if (error) throw new Error(`Could not read probation notes (${error.code})`);
    for (const n of data ?? []) notes.set(n.id, n.note);
  }
  rows.sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0));
  for (const row of rows) {
    const list = out.get(row.probation_id) ?? [];
    list.push({
      decision: row.decision as ProbationDecision,
      note: notes.get(row.id) ?? null,
      decidedOn: row.decided_on,
    });
    out.set(row.probation_id, list);
  }
  return out;
}

async function loadWorkers(supabase: Client, organisationId: string, workerIds: readonly string[]) {
  const out: {
    id: string;
    first_name: string;
    last_name: string;
    staff_id: string;
    job_title: string | null;
    status: string;
  }[] = [];
  for (const ids of chunks([...new Set(workerIds)])) {
    const { data, error } = await supabase
      .from("workers")
      .select("id, first_name, last_name, staff_id, job_title, status")
      .eq("organisation_id", organisationId)
      .in("id", ids)
      .limit(ID_CHUNK);
    if (error) throw new Error(`Could not read employees (${error.code})`);
    out.push(...(data ?? []));
  }
  return out;
}

async function toViews(
  supabase: Client,
  organisationId: string,
  rows: readonly {
    id: string;
    worker_id: string;
    starts_on: string;
    ends_on: string;
    months: number;
  }[],
  today: string,
): Promise<ProbationView[]> {
  if (rows.length === 0) return [];
  const [workers, decisions] = await Promise.all([
    loadWorkers(
      supabase,
      organisationId,
      rows.map((r) => r.worker_id),
    ),
    loadDecisions(
      supabase,
      organisationId,
      rows.map((r) => r.id),
    ),
  ]);
  const byId = new Map(workers.map((w) => [w.id, w]));
  const views: ProbationView[] = [];
  for (const row of rows) {
    const worker = byId.get(row.worker_id);
    if (!worker) continue;
    const decision = finalDecision(decisions.get(row.id) ?? []);
    const workerActive = worker.status === "active";
    views.push({
      id: row.id,
      workerId: row.worker_id,
      name: `${worker.first_name} ${worker.last_name}`.trim(),
      staffId: worker.staff_id,
      jobTitle: worker.job_title,
      workerActive,
      startsOn: row.starts_on,
      endsOn: row.ends_on,
      months: row.months,
      decision,
      state: probationState(
        { endsOn: row.ends_on, decision: decision?.decision ?? null, workerActive },
        today,
      ),
    });
  }
  return views;
}

/**
 * One employee's probation, or null when they have none (or the role can't read it). Notes only
 * with `withNotes` (owner and HR; the database returns none to anyone else).
 */
export async function loadWorkerProbation(
  supabase: Client,
  organisationId: string,
  workerId: string,
  today: string,
  withNotes = false,
): Promise<(ProbationView & { decisions: DecisionView[] }) | null> {
  const { data, error } = await supabase
    .from("worker_probations")
    .select("id, worker_id, starts_on, ends_on, months")
    .eq("organisation_id", organisationId)
    .eq("worker_id", workerId)
    .maybeSingle();
  if (error) throw new Error(`Could not read the probation (${error.code})`);
  if (!data) return null;
  const [view] = await toViews(supabase, organisationId, [data], today);
  if (!view) return null;
  const decisions =
    (await loadDecisions(supabase, organisationId, [data.id], withNotes)).get(data.id) ?? [];
  return { ...view, decisions };
}

/** At most this many undecided probations by row; the rest are counted. */
export const OPEN_ROWS = 500;

export interface OpenCounts {
  /** Ended before today with no decision. */
  overdue: number;
  /** Ending from `from` (or today, whichever is later) to `until`. */
  inWindow: number;
  /** Not overdue, ending before `from` (a month asked for ahead). */
  beforeWindow: number;
  /** Ending after `until`. */
  later: number;
}

/**
 * Undecided probations of employees still working here whose end date is on or before `until`
 * (the overdue ones included), soonest first, at most OPEN_ROWS, with the counts worked out in
 * the database (security review L1: never a short or empty list in a large company).
 */
export async function loadOpenProbations(
  supabase: Client,
  organisationId: string,
  today: string,
  until: string,
  from: string = today,
): Promise<{ due: ProbationView[]; counts: OpenCounts }> {
  const [rows, counts] = await Promise.all([
    supabase.rpc("open_probations", {
      p_organisation_id: organisationId,
      p_until: until,
      p_limit: OPEN_ROWS,
    }),
    supabase.rpc("open_probation_counts", {
      p_organisation_id: organisationId,
      p_today: today,
      p_from: from,
      p_until: until,
    }),
  ]);
  if (rows.error) throw new Error(`Could not read probations (${rows.error.code})`);
  if (counts.error) throw new Error(`Could not count probations (${counts.error.code})`);
  const c = counts.data?.[0];
  const due: ProbationView[] = (rows.data ?? []).map((r) => ({
    id: r.id,
    workerId: r.worker_id,
    name: `${r.first_name} ${r.last_name}`.trim(),
    staffId: r.staff_id,
    jobTitle: r.job_title,
    workerActive: true,
    startsOn: r.starts_on,
    endsOn: r.ends_on,
    months: r.months,
    decision: null,
    state: probationState({ endsOn: r.ends_on, decision: null, workerActive: true }, today),
  }));
  return {
    due,
    counts: {
      overdue: Number(c?.overdue ?? 0),
      inWindow: Number(c?.in_window ?? 0),
      beforeWindow: Number(c?.before_window ?? 0),
      later: Number(c?.later ?? 0),
    },
  };
}

/** Every probation, newest start first (the Probation page's history). */
export async function loadRecentProbations(
  supabase: Client,
  organisationId: string,
  today: string,
  limit = 200,
): Promise<ProbationView[]> {
  const { data, error } = await supabase
    .from("worker_probations")
    .select("id, worker_id, starts_on, ends_on, months")
    .eq("organisation_id", organisationId)
    .order("starts_on", { ascending: false })
    .limit(limit);
  if (error) throw new Error(`Could not read probations (${error.code})`);
  return toViews(supabase, organisationId, data ?? [], today);
}

/** How many undecided probations end within the reminder window or are overdue (the badge). */
export async function countProbationsToDecide(
  supabase: Client,
  organisationId: string,
  today: string,
): Promise<number> {
  const { counts } = await loadOpenProbations(
    supabase,
    organisationId,
    today,
    addDays(today, PROBATION_REMINDER_DAYS),
  );
  return counts.overdue + counts.inWindow;
}

// ---------------------------------------------------------------------------------------------
// Lira's read: who is due for a decision (`probation.due`)
// ---------------------------------------------------------------------------------------------

export const probationDueInput = z.object({
  days: z.coerce
    .number()
    .int()
    .min(1)
    .max(92)
    .optional()
    .describe("Probations ending in the next N days (default 31), plus every overdue one."),
  month: z
    .string()
    .regex(/^\d{4}-\d{2}$/)
    .optional()
    .describe('A calendar month as "2026-12": probations ending in it, plus every overdue one.'),
});

/** At most this many people by name; the rest are counted. */
const DUE_NAMES = 30;

function monthEnd(month: string): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${month}-${String(last).padStart(2, "0")}`;
}

/**
 * "Who is due for confirmation this month?" Names, staff IDs, job titles and dates only: no pay,
 * contact details or personal numbers (rule 9; docs/LIRA.md L2.R decision B). Never says anyone
 * is confirmed unless a person recorded it.
 */
export async function loadProbationDue(
  supabase: Client,
  organisationId: string,
  input: z.output<typeof probationDueInput>,
) {
  const today = await organisationToday(supabase, organisationId);
  const versions = await loadProbationPolicies(supabase, organisationId);
  const current = policyOn(versions, today);
  const until = input.month ? monthEnd(input.month) : addDays(today, input.days ?? 31);
  const from = input.month ? `${input.month}-01` : today;
  const { due, counts } = await loadOpenProbations(supabase, organisationId, today, until, from);
  const listed = due.filter((v) => v.endsOn < today || v.endsOn >= from);
  const total = counts.overdue + counts.inWindow;
  const people = listed.slice(0, DUE_NAMES).map((v) => ({
    name: v.name,
    staffId: v.staffId,
    jobTitle: v.jobTitle,
    started: v.startsOn,
    probationEnds: v.endsOn,
    status: v.state === "overdue" ? "decision overdue" : "due",
  }));
  return {
    today,
    preset:
      current?.preset === "three_months"
        ? "3 months, no extension (preset A; confirmed by the employment lawyer, 4 Dec 2026)"
        : "no probation preset in force",
    window: { from, until },
    overdue: counts.overdue,
    dueInWindow: counts.inWindow,
    people,
    more: Math.max(0, total - people.length),
    otherUndecided: counts.later + counts.beforeWindow,
    note: "Nobody is confirmed until a person records it. Lira can offer a card to confirm one person; ending employment stays on the employee's page.",
  };
}
