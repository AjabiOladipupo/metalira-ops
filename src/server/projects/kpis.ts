import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import {
  KPI_DIRECTIONS,
  RISK_KINDS,
  RISK_LEVELS,
  RISK_STATUSES,
  amberProblem,
  isKpiDirection,
  isKpiStatus,
  isRiskKind,
  isRiskLevel,
  isRiskStatus,
  kpiLabelProblem,
  logTextProblem,
  normaliseLogLine,
  normaliseLogText,
  parseKpiNumber,
  type KpiDirection,
  type KpiStatus,
  type RiskKind,
  type RiskLevel,
  type RiskStatus,
} from "@/lib/project-kpis";
import { PROJECT_RUNNERS } from "@/lib/projects";
import { refusalText } from "@/lib/refusals";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import { simpleRefusal } from "@/server/projects/simple-refusal";
import type { Database } from "@/types/db";

/**
 * Slice 8.3: KPIs, metrics, risks (docs/PHASE_8.md "What 8.3 built"; migration
 * 20261211130000_project_kpis_risks.sql).
 *
 * - KPIs: name, unit, direction, target and an optional amber threshold, in whole thousandths
 *   (never floats). Name, target and threshold change (audited); unit and direction are fixed; a
 *   KPI is retired, never deleted.
 * - Readings are insert-only, each with the red, amber or green status from `kpiStatus` (the
 *   database works it out again and checks it on every row). A wrong reading is corrected by a
 *   new one naming it, with a reason.
 * - Risks and issues: every change is a new update row with the whole state and a reason.
 * - Every write goes through `mutate()` (PROJECT_RUNNERS, the Projects area, Zod) and one
 *   definer; rows are audited by the row triggers. Registered with `agent: false` until 8.6.
 * - Two definer reads for project readers (runners and Finance): names only, no amounts.
 */

type Client = SupabaseClient<Database>;

const blankToNull = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);

const line = (min: number, max: number, what: string, problem = logTextProblem) =>
  z
    .string()
    .transform(normaliseLogLine)
    .pipe(
      z
        .string()
        .min(min, `Say ${what}`)
        .max(max, `Keep it to ${max.toLocaleString("en-NG")} characters`)
        .superRefine((v, ctx) => {
          const found = problem(v);
          if (found) ctx.addIssue({ code: "custom", message: found });
        }),
    );

const lines = (max: number, what: string) =>
  z.preprocess(
    (v) => (typeof v === "string" && normaliseLogText(v) === "" ? null : v),
    z
      .string()
      .transform(normaliseLogText)
      .pipe(
        z
          .string()
          .min(1, `Say ${what}`)
          .max(max, `Keep it to ${max.toLocaleString("en-NG")} characters`)
          .superRefine((v, ctx) => {
            const found = logTextProblem(v);
            if (found) ctx.addIssue({ code: "custom", message: found });
          }),
      )
      .nullable()
      .default(null),
  );

const kpiNumber = (what: string) =>
  z
    .string()
    .trim()
    .min(1, `Give ${what}`)
    .refine(
      (v) => parseKpiNumber(v) !== null,
      `Give ${what} as a number, with up to 3 decimal places`,
    );

const optionalId = (message: string) =>
  z.preprocess(blankToNull, z.uuid(message).nullable().default(null));
const optionalLevel = z.preprocess(blankToNull, z.enum(RISK_LEVELS).nullable().default(null));

// ---------------------------------------------------------------------------
// Refusals
// ---------------------------------------------------------------------------

const FIELD_OF: Readonly<Record<string, string>> = {
  MLKP2: "unit",
  MLKP4: "amber",
  MLKP7: "kind",
  MLKP8: "ownerMembershipId",
  MLKPA: "correctsId",
  MLKPC: "name",
  MLKPD: "measuredOn",
  MLKPE: "name",
  MLKPF: "measuredOn",
  MLKPG: "ownerMembershipId",
};

/** Database refusals in plain English. */
export function fromKpiDbError(error: { code: string; message: string }): never {
  // Slice PJ.S: an Advanced project tool while the company uses Simple (MLJS1).
  simpleRefusal(error);
  if (
    /^MLKP[1-9A-G]$/.test(error.code) ||
    // Review L2: a date or time the database can't read is the caller's input, not a fault.
    error.code === "22007" ||
    error.code === "22008" ||
    error.code === "22023" ||
    error.code === "P0002"
  ) {
    const field = FIELD_OF[error.code];
    throw new MutationError("invalid", error.message, field ? { [field]: error.message } : {});
  }
  if (error.code === "MLAR1") throw new MutationError("forbidden", error.message);
  if (error.code === "42501") {
    throw new MutationError(
      "forbidden",
      "Only an owner, a super admin, an admin, an operations manager or someone with Projects changes a project's KPIs, risks and issues.",
    );
  }
  if (error.code === "23505") {
    throw new MutationError("invalid", "That was already saved. Refresh the page.");
  }
  // Slice 11.0: any other refusal of ours says why in the central map (src/lib/refusals.ts).
  const plain = refusalText(error.code);
  if (plain) throw new MutationError("invalid", plain);
  throw new Error(`Project KPI or risk write failed (${error.code})`);
}

// ---------------------------------------------------------------------------
// KPIs
// ---------------------------------------------------------------------------

export const saveKpiSchema = z
  .object({
    projectId: z.uuid("Choose the project."),
    kpiId: optionalId("Choose the KPI."),
    name: line(2, 120, "what the KPI measures", kpiLabelProblem),
    // Unit and direction are set when the KPI is added; an edit leaves them out.
    unit: z.preprocess(
      blankToNull,
      line(1, 20, "the unit, such as %, days or doors", kpiLabelProblem).nullable().default(null),
    ),
    direction: z.preprocess(
      blankToNull,
      z.enum(KPI_DIRECTIONS, "Choose whether higher or lower is better.").nullable().default(null),
    ),
    target: kpiNumber("the target"),
    amber: z.preprocess(blankToNull, kpiNumber("the amber threshold").nullable().default(null)),
    expectedUpdatedAt: z.preprocess(
      blankToNull,
      z.iso
        .datetime({ offset: true, error: "Refresh the page and try again." })
        .nullable()
        .default(null),
    ),
  })
  .superRefine((v, ctx) => {
    if (v.kpiId === null) {
      if (v.unit === null) {
        ctx.addIssue({
          code: "custom",
          path: ["unit"],
          message: "Say the unit, such as %, days or doors",
        });
      }
      if (v.direction === null) {
        ctx.addIssue({
          code: "custom",
          path: ["direction"],
          message: "Choose whether higher or lower is better.",
        });
      }
    } else if (v.expectedUpdatedAt === null) {
      ctx.addIssue({ code: "custom", message: "Refresh the page and try again." });
    }
    const target = parseKpiNumber(v.target);
    const amber = v.amber === null ? null : parseKpiNumber(v.amber);
    if (v.direction && target !== null && amber !== null) {
      const problem = amberProblem({
        direction: v.direction,
        targetMilli: target,
        amberMilli: amber,
      });
      if (problem) ctx.addIssue({ code: "custom", path: ["amber"], message: problem });
    }
  });

export const saveKpiSpec: MutationSpec<typeof saveKpiSchema, { id: string }> = {
  area: "projects",
  schema: saveKpiSchema,
  roles: PROJECT_RUNNERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: saved, error } = await supabase.rpc("save_project_kpi", {
      p_organisation_id: organisationId,
      p_project_id: data.projectId,
      p_kpi_id: data.kpiId ?? undefined,
      p_name: data.name,
      p_unit: data.kpiId ? undefined : (data.unit ?? undefined),
      p_direction: data.kpiId ? undefined : (data.direction ?? undefined),
      p_target: data.target,
      p_amber: data.amber ?? undefined,
      p_expected_updated_at: data.expectedUpdatedAt ?? undefined,
    });
    if (error) fromKpiDbError(error);
    return { id: String((saved as { id?: string } | null)?.id ?? "") };
  },
};

export const retireKpiSchema = z.object({
  projectId: z.uuid("Choose the project."),
  kpiId: z.uuid("Choose the KPI."),
});

export const retireKpiSpec: MutationSpec<typeof retireKpiSchema, { id: string }> = {
  area: "projects",
  schema: retireKpiSchema,
  roles: PROJECT_RUNNERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("retire_project_kpi", {
      p_organisation_id: organisationId,
      p_kpi_id: data.kpiId,
    });
    if (error) fromKpiDbError(error);
    return { id: data.kpiId };
  },
};

export const recordReadingSchema = z
  .object({
    projectId: z.uuid("Choose the project."),
    kpiId: z.uuid("Choose the KPI."),
    measuredOn: z.iso.date("Use a real date like 2026-12-01."),
    value: kpiNumber("the reading"),
    note: z.preprocess(
      blankToNull,
      line(3, 500, "a note of 3 characters or more").nullable().default(null),
    ),
    correctsId: optionalId("Choose the reading to correct."),
  })
  .superRefine((v, ctx) => {
    if (v.correctsId !== null && v.note === null) {
      ctx.addIssue({
        code: "custom",
        path: ["note"],
        message: "Say why the reading is corrected.",
      });
    }
  });

export const recordReadingSpec: MutationSpec<
  typeof recordReadingSchema,
  { id: string; status: KpiStatus | null }
> = {
  area: "projects",
  schema: recordReadingSchema,
  roles: PROJECT_RUNNERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: saved, error } = await supabase.rpc("record_project_kpi_measurement", {
      p_organisation_id: organisationId,
      p_kpi_id: data.kpiId,
      p_measured_on: data.measuredOn,
      p_value: data.value,
      p_note: data.note ?? undefined,
      p_corrects_id: data.correctsId ?? undefined,
    });
    if (error) fromKpiDbError(error);
    const row = (saved ?? {}) as { id?: string; status?: string };
    return { id: String(row.id ?? ""), status: isKpiStatus(row.status) ? row.status : null };
  },
};

// ---------------------------------------------------------------------------
// Risks and issues
// ---------------------------------------------------------------------------

function ratingIssues(
  v: {
    kind: RiskKind;
    likelihood: RiskLevel | null;
    impact: RiskLevel | null;
    severity: RiskLevel | null;
  },
  ctx: z.RefinementCtx,
) {
  if (v.kind === "risk") {
    if (v.likelihood === null) {
      ctx.addIssue({ code: "custom", path: ["likelihood"], message: "Choose the likelihood." });
    }
    if (v.impact === null) {
      ctx.addIssue({ code: "custom", path: ["impact"], message: "Choose the impact." });
    }
  } else if (v.severity === null) {
    ctx.addIssue({ code: "custom", path: ["severity"], message: "Choose the severity." });
  }
}

/** Keeps only the ratings that fit the kind (a form may send all three). */
function fitRatings<
  T extends {
    kind: RiskKind;
    likelihood: RiskLevel | null;
    impact: RiskLevel | null;
    severity: RiskLevel | null;
  },
>(v: T): T {
  return v.kind === "risk" ? { ...v, severity: null } : { ...v, likelihood: null, impact: null };
}

export const logRiskSchema = z
  .object({
    projectId: z.uuid("Choose the project."),
    kind: z.enum(RISK_KINDS, "Choose risk or issue."),
    title: line(3, 160, "what it is"),
    description: lines(2000, "more about it"),
    likelihood: optionalLevel,
    impact: optionalLevel,
    severity: optionalLevel,
    ownerMembershipId: optionalId("Choose the owner."),
    mitigation: lines(2000, "the mitigation"),
  })
  .transform(fitRatings)
  .superRefine(ratingIssues);

export const logRiskSpec: MutationSpec<typeof logRiskSchema, { id: string }> = {
  area: "projects",
  schema: logRiskSchema,
  roles: PROJECT_RUNNERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: saved, error } = await supabase.rpc("log_project_risk", {
      p_organisation_id: organisationId,
      p_project_id: data.projectId,
      p_kind: data.kind,
      p_title: data.title,
      p_description: data.description ?? undefined,
      p_likelihood: data.likelihood ?? undefined,
      p_impact: data.impact ?? undefined,
      p_severity: data.severity ?? undefined,
      p_owner_membership_id: data.ownerMembershipId ?? undefined,
      p_mitigation: data.mitigation ?? undefined,
    });
    if (error) fromKpiDbError(error);
    return { id: String((saved as { id?: string } | null)?.id ?? "") };
  },
};

export const updateRiskSchema = z
  .object({
    projectId: z.uuid("Choose the project."),
    riskId: z.uuid("Choose the risk or issue."),
    kind: z.enum(RISK_KINDS, "Refresh the page and try again."),
    expectedSeq: z.coerce.number().int().min(1).max(10000),
    status: z.enum(RISK_STATUSES, "Choose open, being handled or closed."),
    likelihood: optionalLevel,
    impact: optionalLevel,
    severity: optionalLevel,
    ownerMembershipId: optionalId("Choose the owner."),
    mitigation: lines(2000, "the mitigation"),
    reason: line(3, 500, "why it changes"),
  })
  .transform(fitRatings)
  .superRefine(ratingIssues);

export const updateRiskSpec: MutationSpec<typeof updateRiskSchema, { id: string; seq: number }> = {
  area: "projects",
  schema: updateRiskSchema,
  roles: PROJECT_RUNNERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: saved, error } = await supabase.rpc("update_project_risk", {
      p_organisation_id: organisationId,
      p_risk_id: data.riskId,
      p_expected_seq: data.expectedSeq,
      p_status: data.status,
      p_reason: data.reason,
      p_likelihood: data.likelihood ?? undefined,
      p_impact: data.impact ?? undefined,
      p_severity: data.severity ?? undefined,
      p_owner_membership_id: data.ownerMembershipId ?? undefined,
      p_mitigation: data.mitigation ?? undefined,
    });
    if (error) fromKpiDbError(error);
    const row = (saved ?? {}) as { id?: string; seq?: number };
    return { id: String(row.id ?? data.riskId), seq: Number(row.seq ?? data.expectedSeq + 1) };
  },
};

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export interface KpiReadingView {
  id: string;
  measuredOn: string;
  valueMilli: bigint;
  targetMilli: bigint;
  amberMilli: bigint | null;
  status: KpiStatus;
  note: string | null;
  correctsId: string | null;
  /** A later reading corrects this one. */
  corrected: boolean;
  recordedAt: string;
  recordedByName: string;
}

export interface KpiView {
  id: string;
  name: string;
  unit: string;
  direction: KpiDirection;
  targetMilli: bigint;
  amberMilli: bigint | null;
  retiredAt: string | null;
  updatedAt: string;
  /** All readings on the KPI; `readings` holds the latest 24. */
  readingCount: number;
  /** Newest first. */
  readings: KpiReadingView[];
}

export interface RiskUpdateView {
  seq: number;
  status: RiskStatus;
  likelihood: RiskLevel | null;
  impact: RiskLevel | null;
  severity: RiskLevel | null;
  ownerMembershipId: string | null;
  ownerName: string | null;
  mitigation: string | null;
  reason: string | null;
  createdAt: string;
  createdByName: string;
}

export interface RiskView {
  id: string;
  kind: RiskKind;
  title: string;
  description: string | null;
  createdAt: string;
  createdByName: string;
  /** Newest first; the first is the current state. */
  updates: RiskUpdateView[];
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
const strOrNull = (v: unknown) => (typeof v === "string" ? v : null);
const big = (v: unknown) => (typeof v === "string" && /^-?\d+$/.test(v) ? BigInt(v) : 0n);
const bigOrNull = (v: unknown) => (typeof v === "string" && /^-?\d+$/.test(v) ? BigInt(v) : null);
const level = (v: unknown) => (isRiskLevel(v) ? v : null);
const list = (v: unknown) =>
  (Array.isArray(v) ? v : []).filter(
    (x): x is Record<string, unknown> => typeof x === "object" && x !== null,
  );

/** Parses `project_kpi_overview`'s JSON. Pure; exported for tests. */
export function toKpiViews(data: unknown): KpiView[] {
  const root = (data ?? {}) as Record<string, unknown>;
  return list(root.kpis)
    .filter((r) => isKpiDirection(r.direction))
    .map((r) => ({
      id: str(r.id),
      name: str(r.name),
      unit: str(r.unit),
      direction: r.direction as KpiDirection,
      targetMilli: big(r.target_milli),
      amberMilli: bigOrNull(r.amber_milli),
      retiredAt: strOrNull(r.retired_at),
      updatedAt: str(r.updated_at),
      readingCount: typeof r.readings === "number" ? r.readings : 0,
      readings: list(r.measurements)
        .filter((m) => isKpiStatus(m.status))
        .map((m) => ({
          id: str(m.id),
          measuredOn: str(m.measured_on),
          valueMilli: big(m.value_milli),
          targetMilli: big(m.target_milli),
          amberMilli: bigOrNull(m.amber_milli),
          status: m.status as KpiStatus,
          note: strOrNull(m.note),
          correctsId: strOrNull(m.corrects_id),
          corrected: m.corrected === true,
          recordedAt: str(m.recorded_at),
          recordedByName: str(m.recorded_by_name) || "A team member",
        })),
    }));
}

/** The reading in force: the newest one not corrected since. Pure. */
export function latestReading(kpi: Pick<KpiView, "readings">): KpiReadingView | null {
  return kpi.readings.find((r) => !r.corrected) ?? null;
}

/** Parses `project_risk_log`'s JSON. Pure; exported for tests. */
export function toRiskViews(data: unknown): RiskView[] {
  const root = (data ?? {}) as Record<string, unknown>;
  return list(root.risks)
    .filter((r) => isRiskKind(r.kind))
    .map((r) => ({
      id: str(r.id),
      kind: r.kind as RiskKind,
      title: str(r.title),
      description: strOrNull(r.description),
      createdAt: str(r.created_at),
      createdByName: str(r.created_by_name) || "A team member",
      updates: list(r.updates)
        .filter((u) => isRiskStatus(u.status))
        .map((u) => ({
          seq: typeof u.seq === "number" ? u.seq : 0,
          status: u.status as RiskStatus,
          likelihood: level(u.likelihood),
          impact: level(u.impact),
          severity: level(u.severity),
          ownerMembershipId: strOrNull(u.owner_membership_id),
          ownerName: strOrNull(u.owner_name),
          mitigation: strOrNull(u.mitigation),
          reason: strOrNull(u.reason),
          createdAt: str(u.created_at),
          createdByName: str(u.created_by_name) || "A team member",
        })),
    }))
    .filter((r) => r.updates.length > 0);
}

/** A project's KPIs with their latest readings, or null when the reader's role doesn't read them. */
export async function loadProjectKpis(
  supabase: Client,
  organisationId: string,
  projectId: string,
): Promise<KpiView[] | null> {
  const { data, error } = await supabase.rpc("project_kpi_overview", {
    p_organisation_id: organisationId,
    p_project_id: projectId,
  });
  if (error) {
    if (error.code === "42501" || error.code === "MLAR1" || error.code === "P0002") return null;
    throw new Error(`Could not read the project's KPIs (${error.code})`);
  }
  return toKpiViews(data);
}

/** A project's risks and issues with their history, or null when refused. */
export async function loadProjectRisks(
  supabase: Client,
  organisationId: string,
  projectId: string,
): Promise<RiskView[] | null> {
  const { data, error } = await supabase.rpc("project_risk_log", {
    p_organisation_id: organisationId,
    p_project_id: projectId,
  });
  if (error) {
    if (error.code === "42501" || error.code === "MLAR1" || error.code === "P0002") return null;
    throw new Error(`Could not read the project's risks and issues (${error.code})`);
  }
  return toRiskViews(data);
}

/**
 * The members a risk may name as owner (review L5), by the database's own rule
 * (`project_risk_owner_ids`: a manager on the project or its manager, with Projects shown), or an
 * empty list when refused.
 */
export async function loadRiskOwnerIds(
  supabase: Client,
  organisationId: string,
  projectId: string,
): Promise<Set<string>> {
  const { data, error } = await supabase.rpc("project_risk_owner_ids", {
    p_organisation_id: organisationId,
    p_project_id: projectId,
  });
  if (error) {
    if (error.code === "42501" || error.code === "MLAR1" || error.code === "P0002")
      return new Set();
    throw new Error(`Could not read who may own a risk (${error.code})`);
  }
  return new Set(
    (Array.isArray(data) ? data : []).filter((v): v is string => typeof v === "string"),
  );
}
