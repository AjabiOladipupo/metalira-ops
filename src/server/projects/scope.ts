import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import {
  MAX_SCOPE_NOTE,
  MAX_SCOPE_PART,
  MAX_SCOPE_SUMMARY,
  isScopeDecision,
  normaliseScopeText,
  scopeTextProblem,
  type ScopeDecision,
  type ScopeStatement,
} from "@/lib/project-scope";
import { PROJECT_RUNNERS } from "@/lib/projects";
import { refusalText } from "@/lib/refusals";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import { simpleRefusal } from "@/server/projects/simple-refusal";
import type { Database } from "@/types/db";

/**
 * Slice 8.2: scope and change control (docs/PHASE_8.md "What 8.2 built"; migration
 * 20261211120000_project_scope.sql).
 *
 * - A project's scope statement is insert-only numbered versions. The first is written directly
 *   by someone who runs projects (`set_project_scope`); every later one comes from an approved
 *   change request (`raise_project_scope_change`, `decide_project_scope_change`).
 * - The project's manager recorded when the request was raised (review M1), an owner or a super
 *   admin approves or rejects; never the person who raised it. The person who raised it may withdraw it. The database checks all of it again.
 * - Every write goes through `mutate()` (PROJECT_RUNNERS, the Projects area, Zod); rows are
 *   audited by the database's row triggers. Registered with `agent: false` until 8.6.
 * - One definer read, `project_scope_history`, for project readers (runners and Finance): names
 *   only, no contact details, and no amounts anywhere.
 */

type Client = SupabaseClient<Database>;

const blankToNull = (v: unknown) =>
  typeof v === "string" && normaliseScopeText(v) === "" ? null : v;

/** Multi-line plain text, normalised as the database keeps it. */
const scopeText = (min: number, max: number, what: string) =>
  z
    .string()
    .transform(normaliseScopeText)
    .pipe(
      z
        .string()
        .min(min, `Say ${what}`)
        .max(max, `Keep it to ${max.toLocaleString("en-NG")} characters`)
        .superRefine((v, ctx) => {
          const problem = scopeTextProblem(v);
          if (problem) ctx.addIssue({ code: "custom", message: problem });
        }),
    );

const optionalPart = (what: string) =>
  z.preprocess(blankToNull, scopeText(1, MAX_SCOPE_PART, what).nullable().default(null));

const statementShape = {
  deliverables: scopeText(1, MAX_SCOPE_PART, "what the project hands over"),
  inScope: optionalPart("what is in scope"),
  outOfScope: optionalPart("what is out of scope"),
  acceptanceCriteria: optionalPart("the acceptance criteria"),
};

// ---------------------------------------------------------------------------
// Refusals
// ---------------------------------------------------------------------------

const FIELD_OF: Readonly<Record<string, string>> = {
  MLSC8: "deliverables",
};

/** Database refusals in plain English. */
export function fromScopeDbError(error: { code: string; message: string }): never {
  // Slice PJ.S: an Advanced project tool while the company uses Simple (MLJS1).
  simpleRefusal(error);
  // Review L4: deciding one's own request, not being a decider, or withdrawing someone else's
  // request is a permission refusal.
  if (error.code === "MLSC4" || error.code === "MLSC5" || error.code === "MLSCA") {
    throw new MutationError("forbidden", error.message);
  }
  if (/^MLSC[1-9AB]$/.test(error.code) || error.code === "22023" || error.code === "P0002") {
    const field = FIELD_OF[error.code];
    throw new MutationError("invalid", error.message, field ? { [field]: error.message } : {});
  }
  if (error.code === "MLAR1") throw new MutationError("forbidden", error.message);
  if (error.code === "42501") {
    throw new MutationError(
      "forbidden",
      "Only an owner, a super admin, an admin, an operations manager or someone with Projects runs projects.",
    );
  }
  if (error.code === "23505") {
    throw new MutationError("invalid", "That was already saved. Refresh the page.");
  }
  // Slice 11.0: any other refusal of ours says why in the central map (src/lib/refusals.ts).
  const plain = refusalText(error.code);
  if (plain) throw new MutationError("invalid", plain);
  throw new Error(`Project scope write failed (${error.code})`);
}

// ---------------------------------------------------------------------------
// The first statement
// ---------------------------------------------------------------------------

export const setProjectScopeSchema = z.object({
  projectId: z.uuid("Choose the project."),
  ...statementShape,
});

export const setProjectScopeSpec: MutationSpec<
  typeof setProjectScopeSchema,
  { id: string; version: number }
> = {
  area: "projects",
  schema: setProjectScopeSchema,
  roles: PROJECT_RUNNERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: saved, error } = await supabase.rpc("set_project_scope", {
      p_organisation_id: organisationId,
      p_project_id: data.projectId,
      p_deliverables: data.deliverables,
      p_in_scope: data.inScope ?? undefined,
      p_out_of_scope: data.outOfScope ?? undefined,
      p_acceptance_criteria: data.acceptanceCriteria ?? undefined,
    });
    if (error) fromScopeDbError(error);
    const row = (saved ?? {}) as { id?: string; version?: number };
    return { id: String(row.id ?? ""), version: Number(row.version ?? 1) };
  },
};

// ---------------------------------------------------------------------------
// Change requests
// ---------------------------------------------------------------------------

export const raiseScopeChangeSchema = z.object({
  projectId: z.uuid("Choose the project."),
  baseVersionId: z.uuid("Refresh the page and try again."),
  summary: scopeText(3, MAX_SCOPE_SUMMARY, "what changes"),
  reason: scopeText(3, MAX_SCOPE_NOTE, "why it changes"),
  impact: scopeText(3, MAX_SCOPE_NOTE, "the impact on the work, dates or people"),
  ...statementShape,
});

export const raiseScopeChangeSpec: MutationSpec<
  typeof raiseScopeChangeSchema,
  { id: string; baseVersion: number }
> = {
  area: "projects",
  schema: raiseScopeChangeSchema,
  roles: PROJECT_RUNNERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: saved, error } = await supabase.rpc("raise_project_scope_change", {
      p_organisation_id: organisationId,
      p_project_id: data.projectId,
      p_base_version_id: data.baseVersionId,
      p_summary: data.summary,
      p_reason: data.reason,
      p_impact: data.impact,
      p_deliverables: data.deliverables,
      p_in_scope: data.inScope ?? undefined,
      p_out_of_scope: data.outOfScope ?? undefined,
      p_acceptance_criteria: data.acceptanceCriteria ?? undefined,
    });
    if (error) fromScopeDbError(error);
    const row = (saved ?? {}) as { id?: string; base_version?: number };
    return { id: String(row.id ?? ""), baseVersion: Number(row.base_version ?? 0) };
  },
};

export const decideScopeChangeSchema = z
  .object({
    projectId: z.uuid("Choose the project."),
    changeId: z.uuid("Choose the change request."),
    decision: z.enum(["approved", "rejected", "withdrawn"], "Choose approve, reject or withdraw."),
    reason: z.preprocess(
      blankToNull,
      scopeText(3, MAX_SCOPE_NOTE, "the reason").nullable().default(null),
    ),
  })
  .superRefine((v, ctx) => {
    if (v.decision === "rejected" && v.reason === null) {
      ctx.addIssue({ code: "custom", path: ["reason"], message: "Say why it is rejected." });
    }
  });

export const decideScopeChangeSpec: MutationSpec<
  typeof decideScopeChangeSchema,
  { decision: ScopeDecision; version: number | null }
> = {
  area: "projects",
  schema: decideScopeChangeSchema,
  roles: PROJECT_RUNNERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: saved, error } = await supabase.rpc("decide_project_scope_change", {
      p_organisation_id: organisationId,
      p_change_id: data.changeId,
      p_decision: data.decision,
      p_reason: data.reason ?? undefined,
    });
    if (error) fromScopeDbError(error);
    const row = (saved ?? {}) as { decision?: string; version?: number | null };
    return {
      decision: isScopeDecision(row.decision) ? row.decision : data.decision,
      version: typeof row.version === "number" ? row.version : null,
    };
  },
};

// ---------------------------------------------------------------------------
// The read
// ---------------------------------------------------------------------------

export interface ScopeVersionView extends ScopeStatement {
  id: string;
  version: number;
  changeId: string | null;
  createdAt: string;
  createdByName: string;
}

export interface ScopeChangeView extends ScopeStatement {
  id: string;
  baseVersion: number;
  summary: string;
  reason: string;
  impact: string;
  raisedAt: string;
  raisedByName: string;
  raisedByYou: boolean;
  /**
   * Whether the reader decides this request: an owner, a super admin or the manager recorded when
   * it was raised (review M1), never the person who raised it.
   */
  youDecide: boolean;
  /** Null while waiting. */
  decision: ScopeDecision | null;
  decisionReason: string | null;
  decidedAt: string | null;
  decidedByName: string | null;
  /** The scope version an approval made. */
  newVersion: number | null;
}

export interface ScopeHistory {
  /** Newest first; the first is the scope in force. */
  versions: ScopeVersionView[];
  /** Newest first. */
  changes: ScopeChangeView[];
  /** Whether the reader would decide a request raised now (the manager now, an owner or a super admin). */
  youDecide: boolean;
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
const strOrNull = (v: unknown) => (typeof v === "string" ? v : null);
const num = (v: unknown) => (typeof v === "number" ? v : Number(v ?? 0) || 0);
const numOrNull = (v: unknown) => (typeof v === "number" ? v : null);

function statementOf(r: Record<string, unknown>): ScopeStatement {
  return {
    deliverables: str(r.deliverables),
    inScope: strOrNull(r.in_scope),
    outOfScope: strOrNull(r.out_of_scope),
    acceptanceCriteria: strOrNull(r.acceptance_criteria),
  };
}

/** Parses `project_scope_history`'s JSON. Pure; exported for tests. */
export function toScopeHistory(data: unknown): ScopeHistory {
  const root = (data ?? {}) as Record<string, unknown>;
  const list = (v: unknown) =>
    (Array.isArray(v) ? v : []).filter(
      (x): x is Record<string, unknown> => typeof x === "object" && x !== null,
    );
  return {
    versions: list(root.versions).map((r) => ({
      ...statementOf(r),
      id: str(r.id),
      version: num(r.version),
      changeId: strOrNull(r.change_id),
      createdAt: str(r.created_at),
      createdByName: str(r.created_by_name) || "A team member",
    })),
    changes: list(root.changes).map((r) => ({
      ...statementOf(r),
      id: str(r.id),
      baseVersion: num(r.base_version),
      summary: str(r.summary),
      reason: str(r.reason),
      impact: str(r.impact),
      raisedAt: str(r.raised_at),
      raisedByName: str(r.raised_by_name) || "A team member",
      raisedByYou: r.raised_by_you === true,
      youDecide: r.you_decide === true,
      decision: isScopeDecision(r.decision) ? r.decision : null,
      decisionReason: strOrNull(r.decision_reason),
      decidedAt: strOrNull(r.decided_at),
      decidedByName: strOrNull(r.decided_by_name),
      newVersion: numOrNull(r.new_version),
    })),
    youDecide: root.you_decide === true,
  };
}

/** A project's scope history (`project_scope_history`), or null when refused. */
export async function loadProjectScope(
  supabase: Client,
  organisationId: string,
  projectId: string,
): Promise<ScopeHistory | null> {
  const { data, error } = await supabase.rpc("project_scope_history", {
    p_organisation_id: organisationId,
    p_project_id: projectId,
  });
  if (error) {
    if (error.code === "42501" || error.code === "MLAR1" || error.code === "P0002") return null;
    throw new Error(`Could not read the project's scope (${error.code})`);
  }
  return toScopeHistory(data);
}
