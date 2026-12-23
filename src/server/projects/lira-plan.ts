import "server-only";

import { createHash } from "node:crypto";

import { z } from "zod";

import { formatDate } from "@/lib/dates";
import type { LiraPickRow } from "@/lib/lira";
import {
  KPI_DIRECTIONS,
  RISK_KINDS,
  RISK_LEVELS,
  describeAmber,
  describeRating,
  describeTarget,
  parseKpiNumber,
  type KpiDirection,
  type RiskKind,
  type RiskLevel,
} from "@/lib/project-kpis";
import { hasAmount } from "@/lib/project-scope";
import { TASK_PRIORITIES, TASK_PRIORITY_LABELS, type TaskPriority } from "@/lib/project-tasks";
import { PROJECT_RUNNERS, PROJECT_STATUS_LABELS, type ProjectStatus } from "@/lib/projects";
import { organisationToday } from "@/server/business/contracts-data";
import type { CapabilityPreview, PreviewFn } from "@/server/capabilities/types";
import { MutationError, type MutationContext, type MutationSpec } from "@/server/identity/mutate";

import {
  logRiskSchema,
  logRiskSpec,
  recordReadingSchema,
  recordReadingSpec,
  saveKpiSchema,
  saveKpiSpec,
} from "./kpis";
import { loadProjects, type ProjectView } from "./projects";
import { setProjectScopeSchema, setProjectScopeSpec } from "./scope";
import { savePhaseSchema, savePhaseSpec, saveTaskSchema, saveTaskSpec } from "./tasks";

/**
 * Lira's project assistant (slice 8.6, docs/PHASE_8.md "What 8.6 built"): a discussion about a
 * project ends in one plan pick card. Lira drafts scope lines, phases, tasks, KPIs, metric
 * readings and risks or issues; the person unticks anything they don't want; nothing is created
 * until Confirm, and Confirm creates exactly the ticked rows, each through the screen's own spec
 * (8.1 `save_project_phase` and `save_project_task`, 8.2 `set_project_scope`, 8.3
 * `save_project_kpi`, `record_project_kpi_measurement` and `log_project_risk`), as the person,
 * under their own row-level security, so every check the Projects pages make still applies.
 *
 * - Never amounts: no budget, cost, milestone amount, price or rate field exists on the card, and
 *   any text holding an amount (`hasAmount`, the scope's own rules) refuses the card.
 * - Never people: no assignee, owner or member; a person chooses them on the project page.
 * - Never a decision: scope only when the project has none yet (version 1). A scope change, a
 *   phase review, or anything a second person approves stays on the project page.
 * - Each row carries a pin: the sha256 of the row and of what it depends on (the project and its
 *   status, the scope in force, the phases or KPIs it names). Confirm reads the project once,
 *   before writing anything, and a ticked row whose pin moved is reported and never written.
 * - Ids never come from the model: the project is found by name as the person.
 *
 * Who: the project runners (owner, super admin, admin, ops manager, the Projects pack).
 */

export const PLAN_MAX_ROWS = 30;
/** The stored input stays well inside a card's 8,000 characters. */
const PLAN_MAX_JSON = 7600;

const KEY = /^p([1-9]|[12][0-9]|30)$/;
const SHA = /^[0-9a-f]{64}$/;
const ISO = /^\d{4}-\d{2}-\d{2}$/;

export const PLAN_SCOPE_PARTS = [
  "deliverables",
  "inScope",
  "outOfScope",
  "acceptanceCriteria",
] as const;
export type PlanScopePart = (typeof PLAN_SCOPE_PARTS)[number];

const SCOPE_PART_TEXT: Record<PlanScopePart, string> = {
  deliverables: "Deliverable",
  inScope: "In scope",
  outOfScope: "Out of scope",
  acceptanceCriteria: "Acceptance criterion",
};

/** The words the model may use for a scope part. */
export const SCOPE_PART_WORDS: Record<string, PlanScopePart> = {
  deliverable: "deliverables",
  deliverables: "deliverables",
  "in scope": "inScope",
  inscope: "inScope",
  "out of scope": "outOfScope",
  outofscope: "outOfScope",
  acceptance: "acceptanceCriteria",
  "acceptance criteria": "acceptanceCriteria",
  "acceptance criterion": "acceptanceCriteria",
  acceptancecriteria: "acceptanceCriteria",
};

export const NO_AMOUNTS =
  "Lira never puts amounts on a project plan. A person enters costs, budgets and milestone amounts on the project page.";
const NO_PEOPLE =
  "Lira doesn't choose people on a project plan. Assign tasks, owners and members on the project page.";
const SCOPE_IN_FORCE =
  "already has a scope statement. A change to it is a scope change request, which a different person approves on the project page.";

// ---------------------------------------------------------------------------
// The stored input
// ---------------------------------------------------------------------------

const t = (max: number) => z.string().min(1).max(max);
const date = z.string().regex(ISO);
const base = { key: z.string().regex(KEY), pin: z.string().regex(SHA) };
const level = z.enum(RISK_LEVELS).nullable();

const rowSchema = z.discriminatedUnion("kind", [
  z
    .object({ ...base, kind: z.literal("scope"), part: z.enum(PLAN_SCOPE_PARTS), text: t(200) })
    .strict(),
  z
    .object({
      ...base,
      kind: z.literal("phase"),
      name: t(60),
      startDate: date.nullable(),
      endDate: date.nullable(),
    })
    .strict(),
  z
    .object({
      ...base,
      kind: z.literal("task"),
      title: t(160),
      phase: t(60).nullable(),
      startDate: date.nullable(),
      dueDate: date.nullable(),
      priority: z.enum(TASK_PRIORITIES),
      notes: t(80).nullable(),
    })
    .strict(),
  z
    .object({
      ...base,
      kind: z.literal("kpi"),
      name: t(60),
      unit: t(20),
      direction: z.enum(KPI_DIRECTIONS),
      target: t(20),
      amber: t(20).nullable(),
    })
    .strict(),
  z
    .object({ ...base, kind: z.literal("reading"), kpi: t(60), measuredOn: date, value: t(20) })
    .strict(),
  z
    .object({
      ...base,
      kind: z.literal("risk"),
      riskKind: z.enum(RISK_KINDS),
      title: t(160),
      description: t(80).nullable(),
      likelihood: level,
      impact: level,
      severity: level,
      mitigation: t(60).nullable(),
    })
    .strict(),
]);

export type PlanRow = z.output<typeof rowSchema>;
type RowOf<K extends PlanRow["kind"]> = Extract<PlanRow, { kind: K }>;
type Unpinned<R> = R extends PlanRow ? Omit<R, "pin"> : never;
type DraftRow = Unpinned<PlanRow>;

export const projectPlanSchema = z.object({
  projectId: z.uuid("Choose the project."),
  rows: z
    .array(rowSchema)
    .min(1)
    .max(PLAN_MAX_ROWS)
    .refine((rows) => rows.every((r, i) => r.key === `p${i + 1}`), "Rows in order"),
  selected: z
    .array(z.string().regex(KEY))
    .min(1, "Tick at least one row")
    .max(PLAN_MAX_ROWS)
    .refine((keys) => new Set(keys).size === keys.length, "Each row once")
    .optional(),
});

export type ProjectPlanInput = z.output<typeof projectPlanSchema>;

// ---------------------------------------------------------------------------
// What the plan depends on, read as the person
// ---------------------------------------------------------------------------

export interface PlanBasis {
  today: string;
  project: { id: string; name: string; status: ProjectStatus; client: string | null };
  /** The scope version in force, or null when the project has none yet. */
  scopeVersionId: string | null;
  phases: { id: string; name: string }[];
  /** Live KPIs (not retired). */
  kpis: { id: string; name: string; unit: string; updatedAt: string }[];
  /**
   * Slice PJ.S: the company uses Simple project tools, so a card holds stages and tasks only
   * (targets, readings, risks and the work statement are Advanced). Left out means Advanced.
   */
  simple?: boolean;
}

/** Slice PJ.S: the plain refusal for an Advanced item on a Simple company's card. */
export const SIMPLE_PLAN_REFUSAL =
  "Your company uses Simple project tools, so Lira adds only stages and tasks. Targets, risks and the work statement are part of Advanced project tools, which an owner or a super admin can turn on in Settings, App and features.";

type ReadCtx = Pick<MutationContext, "supabase" | "organisationId">;

const fold = (s: string) => s.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");

async function clientNames(ctx: ReadCtx, ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const { data, error } = await ctx.supabase
    .from("clients")
    .select("id, name")
    .eq("organisation_id", ctx.organisationId)
    .in("id", ids);
  // A role that can't read clients sees the project without its client's name.
  if (error) return new Map();
  return new Map((data ?? []).map((c) => [c.id, c.name]));
}

/** The basis for one project, or null when the person can't read it. */
export async function loadPlanBasis(ctx: ReadCtx, projectId: string): Promise<PlanBasis | null> {
  const { data: project, error } = await ctx.supabase
    .from("projects")
    .select("id, name, status, client_id")
    .eq("organisation_id", ctx.organisationId)
    .eq("id", projectId)
    .maybeSingle();
  if (error) throw new Error(`Could not read the project (${error.code})`);
  if (!project) return null;
  const [phases, kpis, scope, today, clients, org] = await Promise.all([
    ctx.supabase
      .from("project_phases")
      .select("id, name")
      .eq("organisation_id", ctx.organisationId)
      .eq("project_id", projectId)
      .order("position"),
    ctx.supabase
      .from("project_kpis")
      .select("id, name, unit, updated_at, retired_at")
      .eq("organisation_id", ctx.organisationId)
      .eq("project_id", projectId)
      .order("created_at"),
    ctx.supabase
      .from("project_scope_versions")
      .select("id")
      .eq("organisation_id", ctx.organisationId)
      .eq("project_id", projectId)
      .order("version", { ascending: false })
      .limit(1),
    organisationToday(ctx.supabase, ctx.organisationId),
    clientNames(ctx, project.client_id ? [project.client_id] : []),
    ctx.supabase
      .from("organisations")
      .select("project_tools")
      .eq("id", ctx.organisationId)
      .maybeSingle(),
  ]);
  for (const r of [phases, kpis, scope]) {
    if (r.error) throw new Error(`Could not read the project's plan (${r.error.code})`);
  }
  return {
    today,
    project: {
      id: project.id,
      name: project.name,
      status: project.status as ProjectStatus,
      client: project.client_id ? (clients.get(project.client_id) ?? null) : null,
    },
    simple: org.data?.project_tools !== "advanced",
    scopeVersionId: scope.data?.[0]?.id ?? null,
    phases: (phases.data ?? []).map((p) => ({ id: p.id, name: p.name })),
    // Live KPIs only: a retired one takes no readings and frees its name.
    kpis: (kpis.data ?? [])
      .filter((k) => k.retired_at === null)
      .map((k) => ({
        id: k.id,
        name: k.name,
        unit: k.unit,
        updatedAt: k.updated_at,
      })),
  };
}

// ---------------------------------------------------------------------------
// Pins
// ---------------------------------------------------------------------------

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

const names = (list: readonly { name: string }[]) =>
  list
    .map((x) => fold(x.name))
    .sort()
    .join("|");

/** What one row depends on in the project as it is now. */
export function rowDependsOn(row: DraftRow, basis: PlanBasis): string {
  const parts = [`project:${basis.project.id}:${basis.project.status}`];
  switch (row.kind) {
    case "scope":
      parts.push(`scope:${basis.scopeVersionId ?? "none"}`);
      break;
    case "phase":
      parts.push(`phases:${names(basis.phases)}`);
      break;
    case "task": {
      if (row.phase !== null) {
        const found = basis.phases.find((p) => fold(p.name) === fold(row.phase!));
        parts.push(found ? `phase:${found.id}` : `newphase:${fold(row.phase)}`);
      }
      break;
    }
    case "kpi":
      parts.push(`kpis:${names(basis.kpis)}`);
      break;
    case "reading": {
      const found = basis.kpis.find((k) => fold(k.name) === fold(row.kpi));
      parts.push(found ? `kpi:${found.id}:${found.updatedAt}` : `newkpi:${fold(row.kpi)}`);
      break;
    }
    case "risk":
      break;
  }
  return parts.join(";");
}

/** The sha256 of a row and of what it depends on. */
export function planRowPin(row: DraftRow | PlanRow, basis: PlanBasis): string {
  const { pin: _pin, ...rest } = row as PlanRow;
  void _pin;
  return createHash("sha256")
    .update(`${canonical(rest)}\n${rowDependsOn(rest as DraftRow, basis)}`, "utf8")
    .digest("hex");
}

// ---------------------------------------------------------------------------
// From the model's words to stored rows
// ---------------------------------------------------------------------------

const modelText = (max: number) => z.string().trim().min(1).max(max);
const modelDate = z.string().trim().regex(ISO, "Use dates like 2027-01-15.");
const modelNumber = z.union([z.string().trim().min(1).max(20), z.number()]);

/** What the model may say, each list strict: any other key is refused by name. */
export const PROJECT_PLAN_INPUT = z
  .object({
    project: modelText(120).describe("The project's name, as the person said it."),
    client: modelText(120)
      .optional()
      .describe("The project's client, only when two projects share a name."),
    scope: z
      .array(
        z
          .object({
            part: z
              .string()
              .describe("deliverable, in scope, out of scope or acceptance (criteria)"),
            text: modelText(200).describe("One line, no amounts."),
          })
          .strict(),
      )
      .optional()
      .describe(
        "Scope lines, only for a project with no scope statement yet; at least one deliverable.",
      ),
    phases: z
      .array(
        z
          .object({
            name: modelText(60),
            start: modelDate.optional(),
            end: modelDate.optional(),
          })
          .strict(),
      )
      .optional(),
    tasks: z
      .array(
        z
          .object({
            title: modelText(160),
            phase: modelText(60)
              .optional()
              .describe("An existing phase's name, or one of the phases on this card."),
            start: modelDate.optional(),
            due: modelDate.optional(),
            priority: z.enum(TASK_PRIORITIES).optional(),
            notes: modelText(80).optional(),
          })
          .strict(),
      )
      .optional(),
    kpis: z
      .array(
        z
          .object({
            name: modelText(60),
            unit: modelText(20).describe("Such as %, days or doors. Never a currency."),
            direction: z.enum(KPI_DIRECTIONS).describe("Whether higher or lower is better."),
            target: modelNumber,
            amber: modelNumber.optional(),
          })
          .strict(),
      )
      .optional(),
    metrics: z
      .array(
        z
          .object({
            kpi: modelText(60).describe("An existing KPI's name, or one of the KPIs on this card."),
            value: modelNumber,
            date: modelDate
              .optional()
              .describe("The day measured, today or earlier. Default today."),
          })
          .strict(),
      )
      .optional()
      .describe("Readings of a KPI the person gave."),
    risks: z
      .array(
        z
          .object({
            kind: z.enum(RISK_KINDS),
            title: modelText(160),
            description: modelText(80).optional(),
            likelihood: z.enum(RISK_LEVELS).optional().describe("A risk's: low, medium or high."),
            impact: z.enum(RISK_LEVELS).optional().describe("A risk's: low, medium or high."),
            severity: z.enum(RISK_LEVELS).optional().describe("An issue's: low, medium or high."),
            mitigation: modelText(60).optional(),
          })
          .strict(),
      )
      .optional(),
  })
  .strict();

type ModelPlan = z.output<typeof PROJECT_PLAN_INPUT>;

/** Words in a key that mean money or a person, refused by name wherever they appear. */
const MONEY_KEY = /(budget|amount|cost|price|rate|naira|kobo|fee|milestone|pay|salary|invoice)/i;
const PEOPLE_KEY = /(assignee|owner|member|person|people|worker|manager|lead)/i;

function nestedKeyRefusal(raw: unknown): string | null {
  const walk = (value: unknown): string | null => {
    if (Array.isArray(value)) {
      for (const v of value) {
        const r = walk(v);
        if (r) return r;
      }
      return null;
    }
    if (value !== null && typeof value === "object") {
      for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
        if (MONEY_KEY.test(key)) return NO_AMOUNTS;
        if (PEOPLE_KEY.test(key)) return NO_PEOPLE;
        if (/^(approve|approval|review|decision|decide)/i.test(key)) {
          return "Lira never approves on a project: phase reviews and scope changes are decided by a person on the project page.";
        }
        const r = walk(v);
        if (r) return r;
      }
    }
    return null;
  };
  return walk(raw);
}

/** Every text a row holds. */
function rowTexts(row: DraftRow): string[] {
  switch (row.kind) {
    case "scope":
      return [row.text];
    case "phase":
      return [row.name];
    case "task":
      return [row.title, row.phase ?? "", row.notes ?? ""];
    case "kpi":
      return [row.name, row.unit, row.target, row.amber ?? ""];
    case "reading":
      return [row.kpi, row.value];
    case "risk":
      return [row.title, row.description ?? "", row.mitigation ?? ""];
  }
}

const numberText = (v: string | number) => (typeof v === "number" ? String(v) : v.trim());

const PLACEHOLDER_ID = "00000000-0000-4000-8000-000000000000";

/** Each row through its screen spec's own schema, so the card shows only what Confirm can save. */
function specProblem(row: DraftRow): string | null {
  const first = (r: { success: boolean; error?: z.ZodError }) =>
    r.success ? null : (r.error?.issues[0]?.message ?? "That doesn't fit the form.");
  switch (row.kind) {
    case "scope":
      return first(
        setProjectScopeSchema.safeParse({ projectId: PLACEHOLDER_ID, deliverables: row.text }),
      );
    case "phase":
      return first(savePhaseSchema.safeParse(phaseInput(PLACEHOLDER_ID, row)));
    case "task":
      return first(saveTaskSchema.safeParse(taskInput(PLACEHOLDER_ID, row, null)));
    case "kpi":
      return first(saveKpiSchema.safeParse(kpiInput(PLACEHOLDER_ID, row)));
    case "reading":
      return first(
        recordReadingSchema.safeParse(readingInput(PLACEHOLDER_ID, PLACEHOLDER_ID, row)),
      );
    case "risk":
      return first(logRiskSchema.safeParse(riskInput(PLACEHOLDER_ID, row)));
  }
}

function phaseInput(projectId: string, row: Unpinned<RowOf<"phase">>) {
  return {
    projectId,
    phaseId: "",
    name: row.name,
    startDate: row.startDate ?? "",
    endDate: row.endDate ?? "",
    status: "",
  };
}

function taskInput(projectId: string, row: Unpinned<RowOf<"task">>, phaseId: string | null) {
  return {
    projectId,
    taskId: "",
    phaseId: phaseId ?? "",
    title: row.title,
    notes: row.notes ?? "",
    assignee: "",
    startDate: row.startDate ?? "",
    dueDate: row.dueDate ?? "",
    priority: row.priority,
    status: "todo",
    expectedUpdatedAt: "",
  };
}

function kpiInput(projectId: string, row: Unpinned<RowOf<"kpi">>) {
  return {
    projectId,
    kpiId: "",
    name: row.name,
    unit: row.unit,
    direction: row.direction,
    target: row.target,
    amber: row.amber ?? "",
    expectedUpdatedAt: "",
  };
}

function readingInput(projectId: string, kpiId: string, row: Unpinned<RowOf<"reading">>) {
  return {
    projectId,
    kpiId,
    measuredOn: row.measuredOn,
    value: row.value,
    note: "",
    correctsId: "",
  };
}

function riskInput(projectId: string, row: Unpinned<RowOf<"risk">>) {
  return {
    projectId,
    kind: row.riskKind,
    title: row.title,
    description: row.description ?? "",
    likelihood: row.likelihood ?? "",
    impact: row.impact ?? "",
    severity: row.severity ?? "",
    ownerMembershipId: "",
    mitigation: row.mitigation ?? "",
  };
}

/**
 * A KPI measured in money, or about money, would carry an amount through its target and readings
 * (review L2, 11 Dec 2026). Lira's card only: a person may still set such a KPI on screen.
 */
const MONEY_UNIT = /^(n|n['’]?0{3}|ngn|naira|kobo|k|m|bn|million|thousand)$/i;
const MONEY_KPI_NAME = /(spend|budget|cost|revenue|price|fee|margin)/i;

function isMoneyKpi(name: string, unit: string): boolean {
  return (
    MONEY_UNIT.test(unit.normalize("NFKC").trim()) || MONEY_KPI_NAME.test(name.normalize("NFKC"))
  );
}

/** The model's plan as draft rows, in the order Confirm writes them, or the refusal. */
export function draftRows(plan: ModelPlan, basis: PlanBasis): DraftRow[] | string {
  const rows: DraftRow[] = [];
  const name = basis.project.name;

  // Slice PJ.S: a Simple company's card holds stages and tasks only.
  if (
    basis.simple === true &&
    ((plan.scope?.length ?? 0) > 0 ||
      (plan.kpis?.length ?? 0) > 0 ||
      (plan.metrics?.length ?? 0) > 0 ||
      (plan.risks?.length ?? 0) > 0)
  ) {
    return SIMPLE_PLAN_REFUSAL;
  }

  if (plan.scope && plan.scope.length > 0) {
    if (basis.scopeVersionId !== null) return `${name} ${SCOPE_IN_FORCE}`;
    for (const s of plan.scope) {
      const part = SCOPE_PART_WORDS[fold(s.part)];
      if (!part)
        return `Say which part each scope line is: deliverable, in scope, out of scope or acceptance.`;
      rows.push({ key: "", kind: "scope", part, text: s.text });
    }
    if (!rows.some((r) => r.kind === "scope" && r.part === "deliverables")) {
      return "A scope statement needs at least one deliverable.";
    }
  }

  const phaseNames = new Set(basis.phases.map((p) => fold(p.name)));
  const newPhases = new Set<string>();
  for (const p of plan.phases ?? []) {
    const n = fold(p.name);
    if (phaseNames.has(n))
      return `${p.name} is already a phase of ${name}. Leave it out or give it another name.`;
    if (newPhases.has(n)) return `${p.name} is on the card twice.`;
    newPhases.add(n);
    rows.push({
      key: "",
      kind: "phase",
      name: p.name,
      startDate: p.start ?? null,
      endDate: p.end ?? null,
    });
  }

  for (const task of plan.tasks ?? []) {
    if (task.phase && !phaseNames.has(fold(task.phase)) && !newPhases.has(fold(task.phase))) {
      return `${name} has no phase called ${task.phase}, and it isn't on the card. Name a phase that exists or add it.`;
    }
    rows.push({
      key: "",
      kind: "task",
      title: task.title,
      phase: task.phase ?? null,
      startDate: task.start ?? null,
      dueDate: task.due ?? null,
      priority: task.priority ?? "normal",
      notes: task.notes ?? null,
    });
  }

  const kpiNames = new Set(basis.kpis.map((k) => fold(k.name)));
  const newKpis = new Map<string, string>();
  for (const k of plan.kpis ?? []) {
    if (isMoneyKpi(k.name, k.unit)) return NO_AMOUNTS;
    const n = fold(k.name);
    if (kpiNames.has(n))
      return `${k.name} is already a KPI of ${name}. Leave it out or give it another name.`;
    if (newKpis.has(n)) return `${k.name} is on the card twice.`;
    newKpis.set(n, k.unit);
    rows.push({
      key: "",
      kind: "kpi",
      name: k.name,
      unit: k.unit,
      direction: k.direction,
      target: numberText(k.target),
      amber: k.amber === undefined ? null : numberText(k.amber),
    });
  }

  for (const m of plan.metrics ?? []) {
    if (!kpiNames.has(fold(m.kpi)) && !newKpis.has(fold(m.kpi))) {
      return `${name} has no KPI called ${m.kpi}, and it isn't on the card. Name a KPI that exists or add it.`;
    }
    const known = basis.kpis.find((k) => fold(k.name) === fold(m.kpi));
    if (known && isMoneyKpi(known.name, known.unit)) return NO_AMOUNTS;
    const measuredOn = m.date ?? basis.today;
    if (measuredOn > basis.today) return "A reading is for today or a day that has passed.";
    rows.push({ key: "", kind: "reading", kpi: m.kpi, measuredOn, value: numberText(m.value) });
  }

  for (const r of plan.risks ?? []) {
    const isRisk = r.kind === "risk";
    rows.push({
      key: "",
      kind: "risk",
      riskKind: r.kind,
      title: r.title,
      description: r.description ?? null,
      likelihood: isRisk ? (r.likelihood ?? null) : null,
      impact: isRisk ? (r.impact ?? null) : null,
      severity: isRisk ? null : (r.severity ?? null),
      mitigation: r.mitigation ?? null,
    });
  }

  if (rows.length === 0)
    return "Say what to add: scope lines, phases, tasks, KPIs, readings or risks.";
  if (rows.length > PLAN_MAX_ROWS) {
    return `That is ${rows.length} items, more than one card holds (${PLAN_MAX_ROWS}). Ask for part of it first.`;
  }
  for (const row of rows) {
    if (rowTexts(row).some(hasAmount)) return NO_AMOUNTS;
    const problem = specProblem(row);
    if (problem) return `${rowLabel(row)} "${rowTitle(row)}": ${problem}`;
  }
  return rows.map((row, i) => ({ ...row, key: `p${i + 1}` }));
}

/** Finds the project by name as the person. A string is why not. */
export async function findPlanProject(
  ctx: ReadCtx,
  projectName: string,
  clientName: string,
  load: (ctx: ReadCtx) => Promise<ProjectView[]> = (c) =>
    loadProjects(c.supabase, c.organisationId),
): Promise<ProjectView | string> {
  const projects = await load(ctx);
  const named = projects.filter((p) => fold(p.name) === fold(projectName));
  if (named.length === 0)
    return `There's no project called ${projectName} that you can see. Check the name on Projects.`;
  let found = named;
  if (named.length > 1 || clientName) {
    const clients = await clientNames(
      ctx,
      named.map((p) => p.clientId).filter((id): id is string => id !== null),
    );
    if (clientName) {
      found = named.filter(
        (p) => p.clientId !== null && fold(clients.get(p.clientId) ?? "") === fold(clientName),
      );
      if (found.length === 0) return `There's no project called ${projectName} for ${clientName}.`;
    }
    if (found.length > 1)
      return `More than one project is called ${projectName}. Name its client too.`;
  }
  const project = found[0]!;
  if (project.status === "cancelled" || project.status === "done") {
    return `${project.name} is ${PROJECT_STATUS_LABELS[project.status].toLowerCase()}: Lira plans only a project that is in planning, active or on hold.`;
  }
  return project;
}

export interface PrepareDeps {
  projects?: (ctx: ReadCtx) => Promise<ProjectView[]>;
  basis?: typeof loadPlanBasis;
}

/** The model's plan, checked and pinned, ready to store; or the refusal. */
export async function prepareProjectPlan(
  ctx: ReadCtx,
  raw: Record<string, unknown>,
  deps: PrepareDeps = {},
): Promise<ProjectPlanInput | string> {
  const nested = nestedKeyRefusal(raw);
  if (nested) return nested;
  const parsed = PROJECT_PLAN_INPUT.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    if (issue?.code === "unrecognized_keys") {
      return `Lira can't set "${issue.keys[0] ?? ""}" on a project plan. Make that change on the project page.`;
    }
    const where = issue?.path.length ? ` (${issue.path.join(" ")})` : "";
    return `That plan needs different input${where}${issue ? `: ${issue.message}` : ""}.`;
  }
  const project = await findPlanProject(
    ctx,
    parsed.data.project,
    parsed.data.client ?? "",
    deps.projects,
  );
  if (typeof project === "string") return project;
  const basis = await (deps.basis ?? loadPlanBasis)(ctx, project.id);
  if (!basis) return `There's no project called ${parsed.data.project} that you can see.`;
  const drafted = draftRows(parsed.data, basis);
  if (typeof drafted === "string") return drafted;
  const rows = drafted.map((row) => ({ ...row, pin: planRowPin(row, basis) }) as PlanRow);
  const input: ProjectPlanInput = { projectId: project.id, rows };
  if (JSON.stringify(input).length > PLAN_MAX_JSON) {
    return "That plan is too long for one card. Ask for part of it first.";
  }
  return input;
}

// ---------------------------------------------------------------------------
// The card's rows
// ---------------------------------------------------------------------------

function rowLabel(row: DraftRow | PlanRow): string {
  switch (row.kind) {
    case "scope":
      return SCOPE_PART_TEXT[row.part];
    case "phase":
      return "Phase";
    case "task":
      return "Task";
    case "kpi":
      return "KPI";
    case "reading":
      return "KPI reading";
    case "risk":
      return row.riskKind === "risk" ? "Risk" : "Issue";
  }
}

function rowTitle(row: DraftRow | PlanRow): string {
  switch (row.kind) {
    case "scope":
      return row.text;
    case "phase":
    case "kpi":
      return row.name;
    case "task":
    case "risk":
      return row.title;
    case "reading":
      return row.kpi;
  }
}

function dateRange(from: string | null, to: string | null): string {
  if (from && to) return `${formatDate(from)} to ${formatDate(to)}`;
  if (from) return `From ${formatDate(from)}`;
  if (to) return `Due ${formatDate(to)}`;
  return "";
}

function rule(row: { direction: KpiDirection; target: string; amber: string | null }) {
  return {
    direction: row.direction,
    targetMilli: parseKpiNumber(row.target) ?? 0n,
    amberMilli: row.amber === null ? null : parseKpiNumber(row.amber),
  };
}

function unitOf(kpi: string, rows: readonly PlanRow[], basis: PlanBasis): string {
  const fresh = rows.find((r): r is RowOf<"kpi"> => r.kind === "kpi" && fold(r.name) === fold(kpi));
  return fresh?.unit ?? basis.kpis.find((k) => fold(k.name) === fold(kpi))?.unit ?? "";
}

function pickRow(row: PlanRow, rows: readonly PlanRow[], basis: PlanBasis): LiraPickRow {
  const note = (parts: (string | null | undefined)[]) => parts.filter(Boolean).join(" · ");
  switch (row.kind) {
    case "scope":
      return { key: row.key, label: rowLabel(row), after: row.text };
    case "phase":
      return {
        key: row.key,
        label: "Phase",
        after: row.name,
        ...(row.startDate || row.endDate ? { note: dateRange(row.startDate, row.endDate) } : {}),
      };
    case "task": {
      const n = note([
        row.phase ? `Phase: ${row.phase}` : "No phase",
        row.startDate && row.dueDate
          ? dateRange(row.startDate, row.dueDate)
          : row.dueDate
            ? `Due ${formatDate(row.dueDate)}`
            : row.startDate
              ? `From ${formatDate(row.startDate)}`
              : null,
        `${TASK_PRIORITY_LABELS[row.priority as TaskPriority]} priority`,
        row.notes,
      ]);
      return { key: row.key, label: "Task", after: row.title, note: n };
    }
    case "kpi": {
      const r = rule(row);
      return {
        key: row.key,
        label: "KPI",
        after: `${row.name}: ${describeTarget(r, row.unit)}`,
        ...(describeAmber(r, row.unit) ? { note: describeAmber(r, row.unit)! } : {}),
      };
    }
    case "reading": {
      const unit = unitOf(row.kpi, rows, basis);
      return {
        key: row.key,
        label: "KPI reading",
        after: `${row.kpi}: ${row.value}${unit === "%" ? "%" : unit ? ` ${unit}` : ""}`,
        note: `Measured ${formatDate(row.measuredOn)}`,
      };
    }
    case "risk":
      return {
        key: row.key,
        label: rowLabel(row),
        after: row.title,
        note: note([
          describeRating({
            kind: row.riskKind as RiskKind,
            likelihood: row.likelihood as RiskLevel | null,
            impact: row.impact as RiskLevel | null,
            severity: row.severity as RiskLevel | null,
          }),
          row.description,
          row.mitigation ? `Mitigation: ${row.mitigation}` : null,
        ]),
      };
  }
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "4 scope lines, 2 phases, 5 tasks, 1 KPI, 1 KPI reading, 2 risks and 1 issue". */
export function planCounts(
  rows: readonly ({ kind: PlanRow["kind"] } & { riskKind?: RiskKind })[],
): string {
  const count = (k: PlanRow["kind"]) => rows.filter((r) => r.kind === k).length;
  const risks = rows.filter((r) => r.kind === "risk" && r.riskKind === "risk").length;
  const issues = rows.filter((r) => r.kind === "risk" && r.riskKind === "issue").length;
  const parts = [
    count("scope") > 0 ? plural(count("scope"), "scope line", "scope lines") : "",
    count("phase") > 0 ? plural(count("phase"), "phase", "phases") : "",
    count("task") > 0 ? plural(count("task"), "task", "tasks") : "",
    count("kpi") > 0 ? plural(count("kpi"), "KPI", "KPIs") : "",
    count("reading") > 0 ? plural(count("reading"), "KPI reading", "KPI readings") : "",
    risks > 0 ? plural(risks, "risk", "risks") : "",
    issues > 0 ? plural(issues, "issue", "issues") : "",
  ].filter(Boolean);
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

export const PLAN_CHANGED = "The project changed while the card was being made. Ask again.";

/** The preview for stored rows against the project as it is now. */
export function projectPlanPreviewOf(
  data: ProjectPlanInput,
  basis: PlanBasis | null,
): CapabilityPreview {
  if (!basis || data.rows.some((row) => planRowPin(row, basis) !== row.pin)) {
    return { summary: PLAN_CHANGED, changes: [] };
  }
  const project = basis.project.client
    ? `${basis.project.name} (${basis.project.client})`
    : basis.project.name;
  return {
    summary: `Adds ${planCounts(data.rows)} to ${basis.project.name}; untick anything you don't want. No amounts, no one assigned, nothing approved.`,
    changes: [
      { label: "Project", after: `${project}, ${PROJECT_STATUS_LABELS[basis.project.status]}` },
      {
        label: "Not on this card",
        after:
          "Amounts, people and approvals: a person enters budgets and milestone amounts, assigns tasks and decides reviews on the project page",
      },
    ],
    pick: {
      label: "Plan items",
      rows: data.rows.map((row) => pickRow(row, data.rows, basis)),
    },
  };
}

export const previewProjectPlan: PreviewFn<typeof projectPlanSchema> = async (ctx) =>
  projectPlanPreviewOf(ctx.data, await loadPlanBasis(ctx, ctx.data.projectId));

// ---------------------------------------------------------------------------
// Confirm
// ---------------------------------------------------------------------------

export type PlanOutcome = "added" | "changed" | "refused" | "not_tried";

export interface PlanRowResult {
  key: string;
  label: string;
  title: string;
  outcome: PlanOutcome;
  reason?: string;
}

export interface ProjectPlanResult {
  projectId: string;
  project: string;
  added: number;
  unticked: number;
  rows: PlanRowResult[];
  /**
   * Slice 8.8: the readings Confirm recorded, so the card's follow can email the manager and
   * owners when one turned a KPI red (as the screen). Never shown to the model.
   */
  readingIds?: string[];
}

type Ctx = MutationContext;

/** The screen specs each kind of row is written through; replaceable in tests. */
export interface PlanWriters {
  scope: (ctx: Ctx, data: z.output<typeof setProjectScopeSchema>) => Promise<unknown>;
  phase: (ctx: Ctx, data: z.output<typeof savePhaseSchema>) => Promise<{ id: string }>;
  task: (ctx: Ctx, data: z.output<typeof saveTaskSchema>) => Promise<unknown>;
  kpi: (ctx: Ctx, data: z.output<typeof saveKpiSchema>) => Promise<{ id: string }>;
  reading: (ctx: Ctx, data: z.output<typeof recordReadingSchema>) => Promise<unknown>;
  risk: (ctx: Ctx, data: z.output<typeof logRiskSchema>) => Promise<unknown>;
}

export const SCREEN_WRITERS: PlanWriters = {
  scope: (ctx, data) => setProjectScopeSpec.run({ ...ctx, data }),
  phase: (ctx, data) => savePhaseSpec.run({ ...ctx, data }),
  task: (ctx, data) => saveTaskSpec.run({ ...ctx, data }),
  kpi: (ctx, data) => saveKpiSpec.run({ ...ctx, data }),
  reading: (ctx, data) => recordReadingSpec.run({ ...ctx, data }),
  risk: (ctx, data) => logRiskSpec.run({ ...ctx, data }),
};

const ONLY_THE_CARD =
  "Lira's project plan is confirmed on its card, where you see each item and untick any. Add items on the project page.";

/**
 * Runs only with the keys still ticked. The project is read once, before anything is written,
 * and every ticked row's pin is checked against it; then the unchanged rows are written in order
 * (scope, phases, tasks, KPIs, readings, risks), each through its screen spec as the person. A
 * refusal is reported with its reason and the next row is tried; an unexpected failure stops
 * there and the rest are not tried.
 */
export async function runProjectPlan(
  ctx: Ctx & { data: ProjectPlanInput },
  load: typeof loadPlanBasis = loadPlanBasis,
  write: PlanWriters = SCREEN_WRITERS,
): Promise<ProjectPlanResult> {
  const { data } = ctx;
  if (!data.selected) throw new MutationError("forbidden", ONLY_THE_CARD);
  const ticked = new Set(data.selected);
  if ([...ticked].some((key) => !data.rows.some((r) => r.key === key))) {
    throw new MutationError("invalid", "That card can't be confirmed. Ask Lira again.");
  }
  const basis = await load(ctx, data.projectId);
  if (!basis) {
    throw new MutationError("invalid", "That project can't be read any more. Open it on Projects.");
  }
  const sctx: Ctx = {
    supabase: ctx.supabase,
    userId: ctx.userId,
    organisationId: ctx.organisationId,
    role: ctx.role,
    ...(ctx.access ? { access: ctx.access } : {}),
  };
  const projectId = basis.project.id;
  const results = new Map<string, PlanRowResult>();
  const todo: PlanRow[] = [];
  for (const row of data.rows) {
    if (!ticked.has(row.key)) continue;
    const result: PlanRowResult = {
      key: row.key,
      label: rowLabel(row),
      title: rowTitle(row),
      outcome: "added",
    };
    if (planRowPin(row, basis) !== row.pin) {
      result.outcome = "changed";
      result.reason = "The project changed since the card was made. Not added.";
    } else {
      todo.push(row);
    }
    results.set(row.key, result);
  }

  let added = 0;
  let stopped = false;
  const phaseIds = new Map(basis.phases.map((p) => [fold(p.name), p.id]));
  const newPhases = new Set<string>();
  const kpiIds = new Map(basis.kpis.map((k) => [fold(k.name), k.id]));
  const readingIds: string[] = [];

  const attempt = async (rows: readonly PlanRow[], fn: () => Promise<void>) => {
    if (stopped) {
      for (const row of rows) {
        const r = results.get(row.key)!;
        r.outcome = "not_tried";
        r.reason = "Not tried: an item before it didn't save.";
      }
      return;
    }
    try {
      await fn();
      for (const row of rows) {
        if (results.get(row.key)!.outcome === "added") added += 1;
      }
    } catch (error) {
      if (
        error instanceof MutationError &&
        (error.code === "invalid" || error.code === "forbidden")
      ) {
        for (const row of rows) {
          const r = results.get(row.key)!;
          r.outcome = "refused";
          r.reason = error.message;
        }
        return;
      }
      if (added === 0) throw error;
      stopped = true;
      for (const row of rows) {
        const r = results.get(row.key)!;
        r.outcome = "not_tried";
        r.reason = "Stopped: this didn't save. The rest weren't tried.";
      }
    }
  };

  // The scope statement: one version 1 from every ticked scope line.
  const scope = todo.filter((r): r is RowOf<"scope"> => r.kind === "scope");
  if (scope.length > 0) {
    const part = (p: PlanScopePart) =>
      scope
        .filter((r) => r.part === p)
        .map((r) => r.text)
        .join("\n");
    if (!scope.some((r) => r.part === "deliverables")) {
      for (const row of scope) {
        const r = results.get(row.key)!;
        r.outcome = "refused";
        r.reason = "The scope needs a deliverable: tick at least one to add the scope.";
      }
    } else {
      await attempt(scope, () =>
        write
          .scope(
            sctx,
            setProjectScopeSchema.parse({
              projectId,
              deliverables: part("deliverables"),
              inScope: part("inScope"),
              outOfScope: part("outOfScope"),
              acceptanceCriteria: part("acceptanceCriteria"),
            }),
          )
          .then(() => undefined),
      );
    }
  }

  for (const row of todo) {
    switch (row.kind) {
      case "scope":
        break;
      case "phase":
        await attempt([row], async () => {
          const saved = await write.phase(sctx, savePhaseSchema.parse(phaseInput(projectId, row)));
          phaseIds.set(fold(row.name), saved.id);
          newPhases.add(fold(row.name));
        });
        break;
      case "task": {
        const phaseId = row.phase ? (phaseIds.get(fold(row.phase)) ?? null) : null;
        await attempt([row], async () => {
          await write.task(sctx, saveTaskSchema.parse(taskInput(projectId, row, phaseId)));
          if (row.phase && phaseId === null) {
            results.get(row.key)!.reason = `Added without a phase: ${row.phase} wasn't added.`;
          }
        });
        break;
      }
      case "kpi":
        await attempt([row], async () => {
          const saved = await write.kpi(sctx, saveKpiSchema.parse(kpiInput(projectId, row)));
          kpiIds.set(fold(row.name), saved.id);
        });
        break;
      case "reading": {
        const kpiId = kpiIds.get(fold(row.kpi)) ?? null;
        if (kpiId === null) {
          const r = results.get(row.key)!;
          if (stopped) {
            r.outcome = "not_tried";
            r.reason = "Not tried: an item before it didn't save.";
          } else {
            r.outcome = "refused";
            r.reason = `Not recorded: the KPI ${row.kpi} wasn't added.`;
          }
          break;
        }
        await attempt([row], async () => {
          const saved = await write.reading(
            sctx,
            recordReadingSchema.parse(readingInput(projectId, kpiId, row)),
          );
          const id = (saved as { id?: unknown } | null | undefined)?.id;
          if (typeof id === "string" && id) readingIds.push(id);
        });
        break;
      }
      case "risk":
        await attempt([row], () =>
          write.risk(sctx, logRiskSchema.parse(riskInput(projectId, row))).then(() => undefined),
        );
        break;
    }
  }

  return {
    projectId,
    project: basis.project.name,
    added,
    unticked: data.rows.length - ticked.size,
    rows: data.rows.filter((r) => results.has(r.key)).map((r) => results.get(r.key)!),
    ...(readingIds.length > 0 ? { readingIds } : {}),
  };
}

/** The app event for one plan: counts only, never the text. */
export function projectPlanEvent(result: ProjectPlanResult) {
  const count = (o: PlanOutcome) => result.rows.filter((r) => r.outcome === o).length;
  return {
    action: "projects.lira_plan_run",
    entity: "projects",
    entityId: result.projectId,
    after: {
      ticked: result.rows.length,
      added: result.added,
      unticked: result.unticked,
      changed: count("changed"),
      refused: count("refused"),
      not_tried: count("not_tried"),
    },
  };
}

/** `projects.plan`: Lira's plan card. The project runners, the Projects area shown. */
export const projectPlanSpec: MutationSpec<typeof projectPlanSchema, ProjectPlanResult> = {
  area: "projects",
  schema: projectPlanSchema,
  roles: PROJECT_RUNNERS,
  run: (ctx) => runProjectPlan(ctx),
  event: ({ result }) => projectPlanEvent(result),
};
