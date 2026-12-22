import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { PERSONAL_NUMBER_MESSAGE, hasPersonalNumber } from "@/lib/personal-number";
import {
  PROJECT_RUNNERS,
  PROJECT_TOOLS,
  PROJECT_TOOLS_SETTERS,
  projectToolsOf,
  type ProjectTools,
} from "@/lib/projects";
import { MILESTONE_SERVICE_TYPES } from "@/lib/project-milestones";
import { refusalText } from "@/lib/refusals";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import { fromReviewDbError, naira } from "@/server/projects/reviews";
import { fromTaskDbError } from "@/server/projects/tasks";

import { simpleRefusal } from "./simple-refusal";

export { SIMPLE_REFUSAL, simpleRefusal } from "./simple-refusal";
import type { Database } from "@/types/db";

/**
 * Slice PJ.S: simple projects (docs/PHASE_8.md "What PJ.S built"; migration
 * 20261217120000_simple_projects.sql).
 *
 * - The company's project tools, Simple (default) or Advanced: read from organisations, changed by
 *   an owner or a super admin in Settings, Company (`setProjectToolsSpec`, set_project_tools,
 *   audited). Never through Lira (MLJS0).
 * - "Mark done and bill" (`markStageDoneSpec`, mark_project_stage_done): Simple only; one person
 *   (the project's manager, an owner, a super admin or an operations manager) marks a stage done
 *   and its amount goes to Ready to bill once, through 8.5's own rows.
 * - `simpleRefusal`: the MLJS refusals in plain English, for every project error mapper (an
 *   Advanced write while Simple is refused in the database, MLJS1).
 */

type Client = SupabaseClient<Database>;

/** The company's project tools (Simple when the row can't be read). */
export async function loadProjectTools(
  supabase: Client,
  organisationId: string,
): Promise<ProjectTools> {
  const { data, error } = await supabase
    .from("organisations")
    .select("project_tools")
    .eq("id", organisationId)
    .maybeSingle();
  if (error) throw new Error(`Could not read the project tools (${error.code})`);
  return projectToolsOf(data?.project_tools);
}

// ---------------------------------------------------------------------------
// The setting
// ---------------------------------------------------------------------------

export const setProjectToolsSchema = z.object({
  mode: z.enum(PROJECT_TOOLS, "Choose Simple or Advanced."),
});

export const setProjectToolsSpec: MutationSpec<
  typeof setProjectToolsSchema,
  { mode: ProjectTools; changed: boolean }
> = {
  area: "settings",
  schema: setProjectToolsSchema,
  roles: PROJECT_TOOLS_SETTERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: saved, error } = await supabase.rpc("set_project_tools", {
      p_organisation_id: organisationId,
      p_mode: data.mode,
    });
    if (error) {
      simpleRefusal(error);
      if (error.code === "42501") {
        throw new MutationError(
          "forbidden",
          "Only an owner or a super admin changes project tools.",
        );
      }
      if (error.code === "MLAR1") throw new MutationError("forbidden", error.message);
      if (error.code === "22023") throw new MutationError("invalid", error.message);
      // Slice 11.0: any other refusal of ours says why in the central map (src/lib/refusals.ts).
      const plain = refusalText(error.code);
      if (plain) throw new MutationError("invalid", plain);
      throw new Error(`Could not save the project tools (${error.code})`);
    }
    const row = (saved ?? {}) as { changed?: boolean };
    return { mode: data.mode, changed: row.changed === true };
  },
};

// ---------------------------------------------------------------------------
// Mark done and bill
// ---------------------------------------------------------------------------

const NO_CONTROL = /^[^\p{Cc}<>]*$/u;

export const markStageDoneSchema = z.object({
  projectId: z.uuid("Choose the project."),
  phaseId: z.uuid("Choose the stage."),
  note: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? null : v),
    z
      .string()
      .trim()
      .min(3, "Say what was done in at least 3 characters")
      .max(1000, "Keep it to 1,000 characters")
      .regex(NO_CONTROL, "Remove the special characters")
      .refine((v) => !/(:\/\/|www\.)/i.test(v), "Leave out web addresses")
      .refine((v) => !hasPersonalNumber(v), PERSONAL_NUMBER_MESSAGE)
      .nullable()
      .default(null),
  ),
});

export const markStageDoneSpec: MutationSpec<
  typeof markStageDoneSchema,
  { reviewId: string; billed: boolean }
> = {
  area: "projects",
  schema: markStageDoneSchema,
  roles: PROJECT_RUNNERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: saved, error } = await supabase.rpc("mark_project_stage_done", {
      p_organisation_id: organisationId,
      p_project_id: data.projectId,
      p_phase_id: data.phaseId,
      p_note: data.note ?? undefined,
    });
    if (error) {
      simpleRefusal(error);
      if (error.code === "MLAR1") throw new MutationError("forbidden", error.message);
      if (error.code === "42501") {
        throw new MutationError(
          "forbidden",
          "Only the project's manager, an owner, a super admin or an operations manager marks a stage done.",
        );
      }
      if (/^MLMS[1-9A-I]$/.test(error.code) || error.code === "P0002" || error.code === "22023") {
        throw new MutationError("invalid", error.message);
      }
      if (error.code === "23505") {
        throw new MutationError("invalid", "That was already saved. Refresh the page.");
      }
      // Slice 11.0: any other refusal of ours says why in the central map (src/lib/refusals.ts).
      const plain = refusalText(error.code);
      if (plain) throw new MutationError("invalid", plain);
      throw new Error(`Could not mark the stage done (${error.code})`);
    }
    const row = (saved ?? {}) as { review_id?: string; billed?: boolean };
    return { reviewId: String(row.review_id ?? ""), billed: row.billed === true };
  },
};

/** The reader's own membership in the company (for "Mine" and their own tasks), or null. */
export async function loadMyMembershipId(
  supabase: Client,
  organisationId: string,
  userId: string,
): Promise<string | null> {
  const { data } = await supabase
    .from("memberships")
    .select("id")
    .eq("organisation_id", organisationId)
    .eq("user_id", userId)
    .maybeSingle();
  return data?.id ?? null;
}

export interface ProjectTaskStats {
  /** Every task of the project, with what the list needs. */
  tasks: { status: string; dueDate: string | null; assigneeMembershipId: string | null }[];
}

/** Each project's tasks (status, due date, who) for the list's progress and next due date. */
export async function loadProjectTaskStats(
  supabase: Client,
  organisationId: string,
): Promise<Map<string, ProjectTaskStats["tasks"]>> {
  const { data, error } = await supabase
    .from("project_tasks")
    .select("project_id, status, due_date, assignee_membership_id")
    .eq("organisation_id", organisationId)
    .limit(20000);
  if (error) throw new Error(`Could not read the project tasks (${error.code})`);
  const byProject = new Map<string, ProjectTaskStats["tasks"]>();
  for (const r of data ?? []) {
    const list = byProject.get(r.project_id) ?? [];
    list.push({
      status: r.status,
      dueDate: r.due_date,
      assigneeMembershipId: r.assignee_membership_id,
    });
    byProject.set(r.project_id, list);
  }
  return byProject;
}

/** The projects the reader is on (an active member). */
export async function loadMyProjectIds(
  supabase: Client,
  organisationId: string,
  membershipId: string | null,
): Promise<Set<string>> {
  if (!membershipId) return new Set();
  const { data, error } = await supabase
    .from("project_members")
    .select("project_id")
    .eq("organisation_id", organisationId)
    .eq("membership_id", membershipId)
    .is("removed_at", null)
    .limit(5000);
  if (error) throw new Error(`Could not read the project members (${error.code})`);
  return new Set((data ?? []).map((r) => r.project_id));
}

// ---------------------------------------------------------------------------
// Add a stage with its amount (money review M1: one transaction)
// ---------------------------------------------------------------------------

export const addStageSchema = z.object({
  projectId: z.uuid("Choose the project."),
  name: z
    .string()
    .trim()
    .min(2, "Name the stage")
    .max(120, "Keep it to 120 characters")
    .regex(NO_CONTROL, "Remove the special characters")
    .refine((v) => !/(:\/\/|www\.)/i.test(v), "Leave out web addresses")
    .refine((v) => !hasPersonalNumber(v), PERSONAL_NUMBER_MESSAGE),
  /** Empty for a stage that bills nothing (or a project that doesn't bill). */
  amount: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? null : v),
    naira.nullable().default(null),
  ),
  serviceType: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    z.enum(MILESTONE_SERVICE_TYPES, "Choose what the stage pays for").default("services"),
  ),
});

export const addStageSpec: MutationSpec<typeof addStageSchema, { id: string; billed: boolean }> = {
  area: "projects",
  schema: addStageSchema,
  roles: PROJECT_RUNNERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: saved, error } = await supabase.rpc("add_project_stage", {
      p_organisation_id: organisationId,
      p_project_id: data.projectId,
      p_name: data.name,
      // Whole kobo as text: no number ever holds kobo.
      p_amount_kobo: data.amount === null ? undefined : data.amount.toString(),
      p_service_type: data.amount === null ? undefined : data.serviceType,
    });
    if (error) {
      simpleRefusal(error);
      if (/^MLPT/.test(error.code)) fromTaskDbError(error);
      fromReviewDbError(error);
    }
    const row = (saved ?? {}) as { id?: string; milestone_id?: string | null };
    return { id: String(row.id ?? ""), billed: typeof row.milestone_id === "string" };
  },
};

// ---------------------------------------------------------------------------
// Where each done stage's amount stands (money review L3)
// ---------------------------------------------------------------------------

/** `kept`: Clients and billing is off (12.0) and the stage has an amount still to be billed. */
export type StageBillingState = "unbilled" | "drafted" | "billed" | "returned" | "stopped" | "kept";

/** By stage (phase) id; empty when the reader can't see it. */
export async function loadStageBilling(
  supabase: Client,
  organisationId: string,
  projectId: string,
): Promise<Map<string, StageBillingState>> {
  const { data, error } = await supabase.rpc("project_stage_billing", {
    p_organisation_id: organisationId,
    p_project_id: projectId,
  });
  if (error) {
    if (error.code === "42501" || error.code === "MLAR1") return new Map();
    throw new Error(`Could not read the stages' billing (${error.code})`);
  }
  const states = new Map<string, StageBillingState>();
  for (const row of Array.isArray(data) ? data : []) {
    const r = row as { phase_id?: unknown; state?: unknown };
    if (
      typeof r.phase_id === "string" &&
      (r.state === "unbilled" ||
        r.state === "drafted" ||
        r.state === "billed" ||
        r.state === "returned" ||
        r.state === "stopped" ||
        r.state === "kept")
    ) {
      states.set(r.phase_id, r.state);
    }
  }
  return states;
}
