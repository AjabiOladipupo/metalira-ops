import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { toKobo, type Kobo } from "@/lib/money";
import { PERSONAL_NUMBER_MESSAGE, hasPersonalNumber } from "@/lib/personal-number";
import {
  MAX_PROJECT_WORK_DAYS,
  PROJECT_KINDS,
  PROJECT_READERS,
  PROJECT_RUNNERS,
  PROJECT_STATUSES,
  PROJECT_TYPES,
  daysInclusive,
  isProjectKind,
  isProjectStatus,
  isProjectType,
  type ProjectKind,
  type ProjectStatus,
  type ProjectType,
} from "@/lib/projects";
import { refusalText } from "@/lib/refusals";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import { simpleRefusal } from "@/server/projects/simple-refusal";
import { compareByTime, readAllPages } from "@/server/supabase/read-all";
import type { Database } from "@/types/db";

/**
 * Slice 8.0: projects core (docs/PHASE_8.md "What 8.0 built"; migration
 * 20261211100000_projects_core.sql).
 *
 * - Every write goes through `mutate()` (PROJECT_RUNNERS, the Projects area, Zod) and one definer
 *   function: `save_project`, `set_project_member`, `set_project_work`. Rows are audited by the
 *   database's row triggers. Registered with `agent: false`: Lira's project assistant is 8.6.
 * - Reads are under the person's own RLS (projects, members, tagged costs and stock movements),
 *   plus two definer reads for project readers: `project_people` (managers by name, no contact
 *   details) and `project_work_summary` (tagged work in days and minutes, never pay).
 * - No amounts are set here: budgets and costing are 8.4. Costs and materials shown on a project
 *   are the ones already logged on Costs and Stores, as their own pages show them.
 */

type Client = SupabaseClient<Database>;

const NO_CONTROL = /^[^\p{Cc}<>]*$/u;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const blankToNull = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);

const plainText = (min: number, max: number, what: string) =>
  z
    .string()
    .trim()
    .min(min, `Say ${what}`)
    .max(max, `Keep it to ${max.toLocaleString("en-NG")} characters`)
    .regex(NO_CONTROL, "Remove the special characters")
    .refine((v) => !/(:\/\/|www\.)/i.test(v), "Leave out web addresses")
    .refine((v) => !hasPersonalNumber(v), PERSONAL_NUMBER_MESSAGE);

const realDate = z
  .string()
  .trim()
  .regex(DATE, "Use a date like 2026-12-01.")
  .refine((v) => {
    const t = Date.parse(`${v}T00:00:00Z`);
    return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === v;
  }, "Use a real date.")
  .refine((v) => v >= "2000-01-01" && v <= "2100-12-31", "Use a date from 2000 to 2100.");

const optionalDate = z.preprocess(blankToNull, realDate.nullable().default(null));
const optionalId = (message: string) =>
  z.preprocess(blankToNull, z.uuid(message).nullable().default(null));

// ---------------------------------------------------------------------------
// Refusals
// ---------------------------------------------------------------------------

const FIELD_OF: Readonly<Record<string, string>> = {
  MLPJ2: "clientId",
  MLPJ3: "siteId",
  MLPJ4: "managerMembershipId",
  MLPJ7: "name",
};

/** Database refusals in plain English. */
export function fromProjectDbError(error: { code: string; message: string }): never {
  // Slice PJ.S: an Advanced project tool while the company uses Simple (MLJS1).
  simpleRefusal(error);
  if (/^MLPJ[1-9A-C]$/.test(error.code) || error.code === "22023" || error.code === "P0002") {
    const field = FIELD_OF[error.code];
    throw new MutationError(
      "invalid",
      error.message,
      field && error.code !== "MLPJ2" ? { [field]: error.message } : {},
    );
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
  throw new Error(`Project write failed (${error.code})`);
}

// ---------------------------------------------------------------------------
// Saving a project
// ---------------------------------------------------------------------------

export const saveProjectSchema = z
  .object({
    projectId: optionalId("Choose the project."),
    name: plainText(2, 120, "the project's name"),
    projectType: z.preprocess(
      blankToNull,
      z.enum(PROJECT_TYPES, "Choose a client project or an internal one.").nullable().default(null),
    ),
    kind: z.enum(PROJECT_KINDS, "Choose physical or digital."),
    clientId: optionalId("Choose the client."),
    contractId: optionalId("Choose the contract."),
    siteId: optionalId("Choose the site."),
    managerMembershipId: optionalId("Choose the project manager."),
    description: z.preprocess(
      blankToNull,
      plainText(1, 1000, "what the project is").nullable().default(null),
    ),
    startDate: optionalDate,
    targetDate: optionalDate,
    // Slice PJ.S: "New project" asks only for a name, the client and dates; a new one starts
    // active. The edit form always sends the status.
    status: z.preprocess(
      blankToNull,
      z.enum(PROJECT_STATUSES, "Choose the status.").nullable().default(null),
    ),
  })
  .superRefine((v, ctx) => {
    if (v.projectId === null) {
      if (v.projectType === null) {
        ctx.addIssue({
          code: "custom",
          path: ["projectType"],
          message: "Choose a client project or an internal one.",
        });
      } else if (v.projectType === "client" && v.clientId === null) {
        ctx.addIssue({ code: "custom", path: ["clientId"], message: "Choose the client." });
      } else if (v.projectType === "internal" && v.clientId !== null) {
        ctx.addIssue({
          code: "custom",
          path: ["clientId"],
          message: "An internal project has no client.",
        });
      }
    }
    if (v.kind === "digital" && v.siteId !== null) {
      ctx.addIssue({
        code: "custom",
        path: ["siteId"],
        message: "A digital project has no site. Choose physical to give it one.",
      });
    }
    if (v.startDate !== null && v.targetDate !== null && v.targetDate < v.startDate) {
      ctx.addIssue({
        code: "custom",
        path: ["targetDate"],
        message: "The end date is on or after the start date.",
      });
    }
  });

export type SaveProjectInput = z.output<typeof saveProjectSchema>;

export const saveProjectSpec: MutationSpec<typeof saveProjectSchema, { id: string }> = {
  area: "projects",
  schema: saveProjectSchema,
  roles: PROJECT_RUNNERS,
  run: async ({ supabase, organisationId, data }) => {
    const editing = data.projectId !== null;
    if (editing && data.status === null) {
      throw new MutationError("invalid", "Choose the status.", { status: "Choose the status." });
    }
    // Slice PJ.S: a new client project with no contract chosen bills under the client's only live
    // contract, if it has exactly one (read as the person; a role that can't read contracts gets
    // none and chooses it later).
    let contractId = data.contractId;
    if (!editing && contractId === null && data.projectType === "client" && data.clientId) {
      const { data: live } = await supabase
        .from("contracts")
        .select("id")
        .eq("organisation_id", organisationId)
        .eq("client_id", data.clientId)
        .eq("status", "active")
        .limit(2);
      if (live && live.length === 1) contractId = live[0]!.id;
    }
    const { data: saved, error } = await supabase.rpc("save_project", {
      p_organisation_id: organisationId,
      p_project_id: data.projectId ?? undefined,
      p_name: data.name,
      // Client and type are set once, when the project is added (MLPJ1).
      p_project_type: editing ? undefined : (data.projectType ?? undefined),
      p_client_id: editing ? undefined : (data.clientId ?? undefined),
      p_kind: data.kind,
      p_contract_id: contractId ?? undefined,
      p_site_id: data.siteId ?? undefined,
      p_manager_membership_id: data.managerMembershipId ?? undefined,
      p_description: data.description ?? undefined,
      p_start_date: data.startDate ?? undefined,
      p_target_date: data.targetDate ?? undefined,
      p_status: data.status ?? "active",
    });
    if (error) fromProjectDbError(error);
    return { id: String((saved as { id?: string } | null)?.id ?? "") };
  },
};

// ---------------------------------------------------------------------------
// Members
// ---------------------------------------------------------------------------

export const setProjectMemberSchema = z.object({
  projectId: z.uuid("Choose the project."),
  membershipId: z.uuid("Choose who to add."),
  remove: z
    .preprocess((v) => v === true || v === "yes" || v === "true", z.boolean())
    .default(false),
});

export const setProjectMemberSpec: MutationSpec<
  typeof setProjectMemberSchema,
  { id: string; removed: boolean }
> = {
  area: "projects",
  schema: setProjectMemberSchema,
  roles: PROJECT_RUNNERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: saved, error } = await supabase.rpc("set_project_member", {
      p_organisation_id: organisationId,
      p_project_id: data.projectId,
      p_membership_id: data.membershipId,
      p_remove: data.remove,
    });
    if (error) fromProjectDbError(error);
    const row = (saved ?? {}) as { id?: string; removed?: boolean };
    return { id: String(row.id ?? ""), removed: row.removed === true };
  },
};

// ---------------------------------------------------------------------------
// Tagging work units
// ---------------------------------------------------------------------------

export const setProjectWorkSchema = z
  .object({
    projectId: z.uuid("Choose the project."),
    from: realDate,
    to: realDate,
    untag: z
      .preprocess((v) => v === true || v === "yes" || v === "true", z.boolean())
      .default(false),
  })
  .superRefine((v, ctx) => {
    if (v.to < v.from) {
      ctx.addIssue({
        code: "custom",
        path: ["to"],
        message: "The last day is on or after the first.",
      });
    } else if (daysInclusive(v.from, v.to) > MAX_PROJECT_WORK_DAYS) {
      ctx.addIssue({ code: "custom", path: ["to"], message: "Choose up to a year of days." });
    }
  });

export const setProjectWorkSpec: MutationSpec<
  typeof setProjectWorkSchema,
  { count: number; untagged: boolean; skipped: number }
> = {
  area: "projects",
  schema: setProjectWorkSchema,
  roles: PROJECT_RUNNERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: saved, error } = await supabase.rpc("set_project_work", {
      p_organisation_id: organisationId,
      p_project_id: data.projectId,
      p_from: data.from,
      p_to: data.to,
      p_untag: data.untag,
    });
    if (error) fromProjectDbError(error);
    const row = (saved ?? {}) as { count?: number; untagged?: boolean; skipped?: number };
    return {
      count: Number(row.count ?? 0),
      untagged: row.untagged === true,
      // 8.7 re-review L1: days paid in a released run are left as they are.
      skipped: Number(row.skipped ?? 0),
    };
  },
};

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export interface ProjectView {
  id: string;
  name: string;
  projectType: ProjectType;
  kind: ProjectKind;
  clientId: string | null;
  contractId: string | null;
  siteId: string | null;
  managerMembershipId: string | null;
  description: string | null;
  startDate: string | null;
  targetDate: string | null;
  status: ProjectStatus;
  createdAt: string;
}

const PROJECT_COLUMNS =
  "id, name, project_type, kind, client_id, contract_id, site_id, manager_membership_id, description, start_date, target_date, status, created_at";

type ProjectRow = Pick<
  Database["public"]["Tables"]["projects"]["Row"],
  | "id"
  | "name"
  | "project_type"
  | "kind"
  | "client_id"
  | "contract_id"
  | "site_id"
  | "manager_membership_id"
  | "description"
  | "start_date"
  | "target_date"
  | "status"
  | "created_at"
>;

function toProject(r: ProjectRow): ProjectView {
  return {
    id: r.id,
    name: r.name,
    projectType: isProjectType(r.project_type) ? r.project_type : "client",
    kind: isProjectKind(r.kind) ? r.kind : "physical",
    clientId: r.client_id,
    contractId: r.contract_id,
    siteId: r.site_id,
    managerMembershipId: r.manager_membership_id,
    description: r.description,
    startDate: r.start_date,
    targetDate: r.target_date,
    status: isProjectStatus(r.status) ? r.status : "active",
    createdAt: r.created_at,
  };
}

/** The company's projects under the person's RLS, newest first, read page by page. */
export async function loadProjects(
  supabase: Client,
  organisationId: string,
): Promise<ProjectView[]> {
  const { data, error } = await readAllPages(
    (after, limit) => {
      let q = supabase
        .from("projects")
        .select(PROJECT_COLUMNS)
        .eq("organisation_id", organisationId);
      if (after !== null) q = q.gt("id", after);
      return q.order("id").limit(limit);
    },
    (row) => row.id,
  );
  if (error) throw new Error(`Could not read projects (${error.code})`);
  return data
    .map(toProject)
    .sort((a, b) => compareByTime({ at: b.createdAt, key: a.id }, { at: a.createdAt, key: b.id }));
}

/** Every client's name, page by page, for the list and its Client filter (slice 13.13). */
export async function loadProjectClientNames(
  supabase: Client,
  organisationId: string,
): Promise<Map<string, string>> {
  const { data, error } = await readAllPages(
    (after, limit) => {
      let q = supabase.from("clients").select("id, name").eq("organisation_id", organisationId);
      if (after !== null) q = q.gt("id", after);
      return q.order("id").limit(limit);
    },
    (row) => row.id,
  );
  if (error) throw new Error(`Could not read the clients (${error.code})`);
  return new Map(data.map((c) => [c.id, c.name]));
}

/** One project the person may read now, or null. */
export async function loadProject(
  supabase: Client,
  organisationId: string,
  projectId: string,
): Promise<ProjectView | null> {
  if (!z.uuid().safeParse(projectId).success) return null;
  const { data, error } = await supabase
    .from("projects")
    .select(PROJECT_COLUMNS)
    .eq("organisation_id", organisationId)
    .eq("id", projectId)
    .maybeSingle();
  if (error) throw new Error(`Could not read the project (${error.code})`);
  return data ? toProject(data) : null;
}

/** Projects a cost or a stock movement may be tagged to: the company's, never cancelled. */
export async function loadTaggableProjects(
  supabase: Client,
  organisationId: string,
): Promise<{ value: string; label: string }[]> {
  const { data, error } = await supabase
    .from("projects")
    .select("id, name, status")
    .eq("organisation_id", organisationId)
    .neq("status", "cancelled")
    .order("name")
    .limit(1000);
  if (error) throw new Error(`Could not read projects (${error.code})`);
  return (data ?? []).map((p) => ({ value: p.id, label: p.name }));
}

export interface ProjectPerson {
  membershipId: string;
  name: string;
  runsProjects: boolean;
}

/** The company's managers by name for the pickers (`project_people`), or [] when refused. */
export async function loadProjectPeople(
  supabase: Client,
  organisationId: string,
): Promise<ProjectPerson[]> {
  const { data, error } = await supabase.rpc("project_people", {
    p_organisation_id: organisationId,
  });
  if (error) {
    if (error.code === "42501" || error.code === "MLAR1") return [];
    throw new Error(`Could not read the team (${error.code})`);
  }
  return (data ?? []).map((r) => ({
    membershipId: r.membership_id,
    name: r.full_name,
    runsProjects: r.runs_projects,
  }));
}

export interface ProjectMemberView {
  id: string;
  membershipId: string;
  addedAt: string;
}

/** A project's current members (removed ones left out). */
export async function loadProjectMembers(
  supabase: Client,
  organisationId: string,
  projectId: string,
): Promise<ProjectMemberView[]> {
  const { data, error } = await supabase
    .from("project_members")
    .select("id, membership_id, added_at")
    .eq("organisation_id", organisationId)
    .eq("project_id", projectId)
    .is("removed_at", null)
    .order("added_at");
  if (error) throw new Error(`Could not read the project's members (${error.code})`);
  return (data ?? []).map((r) => ({
    id: r.id,
    membershipId: r.membership_id,
    addedAt: r.added_at,
  }));
}

/** Member counts per project, for the list. */
export async function loadMemberCounts(
  supabase: Client,
  organisationId: string,
): Promise<Map<string, number>> {
  const { data, error } = await supabase
    .from("project_members")
    .select("project_id")
    .eq("organisation_id", organisationId)
    .is("removed_at", null)
    .limit(10000);
  if (error) throw new Error(`Could not read the project members (${error.code})`);
  const counts = new Map<string, number>();
  for (const r of data ?? []) counts.set(r.project_id, (counts.get(r.project_id) ?? 0) + 1);
  return counts;
}

export interface ProjectWorkSummary {
  units: number;
  days: number;
  workers: number;
  minutes: number;
  otMinutes: number;
  jobs: number;
  first: string | null;
  last: string | null;
}

/** The work tagged to a project (`project_work_summary`), or null when refused. */
export async function loadProjectWorkSummary(
  supabase: Client,
  organisationId: string,
  projectId: string,
): Promise<ProjectWorkSummary | null> {
  const { data, error } = await supabase.rpc("project_work_summary", {
    p_organisation_id: organisationId,
    p_project_id: projectId,
  });
  if (error) {
    if (error.code === "42501" || error.code === "MLAR1" || error.code === "P0002") return null;
    throw new Error(`Could not read the project's work (${error.code})`);
  }
  const r = (data ?? {}) as Record<string, unknown>;
  const n = (v: unknown) => (typeof v === "number" ? v : Number(v ?? 0) || 0);
  const d = (v: unknown) => (typeof v === "string" ? v : null);
  return {
    units: n(r.units),
    days: n(r.days),
    workers: n(r.workers),
    minutes: n(r.minutes),
    otMinutes: n(r.ot_minutes),
    jobs: n(r.jobs),
    first: d(r.first),
    last: d(r.last),
  };
}

export interface ProjectCostView {
  id: string;
  categoryId: string;
  amountKobo: Kobo;
  schedule: string;
  entryDate: string;
  description: string;
  reversesId: string | null;
}

/**
 * The costs tagged to a project, as logged (reversals included), under the person's RLS: a role
 * that doesn't read costs, or hides Costs, gets none (null tells the page to say so).
 */
export async function loadProjectCosts(
  supabase: Client,
  organisationId: string,
  projectId: string,
  canRead: boolean,
): Promise<ProjectCostView[] | null> {
  if (!canRead) return null;
  const { data, error } = await supabase
    .from("cost_entries")
    .select("id, category_id, amount_kobo, schedule, entry_date, description, reverses_id")
    .eq("organisation_id", organisationId)
    .eq("project_id", projectId)
    .order("entry_date", { ascending: false })
    .order("id")
    .limit(500);
  if (error) throw new Error(`Could not read the project's costs (${error.code})`);
  return (data ?? []).map((r) => ({
    id: r.id,
    categoryId: r.category_id,
    amountKobo: toKobo(r.amount_kobo),
    schedule: r.schedule,
    entryDate: r.entry_date,
    description: r.description,
    reversesId: r.reverses_id,
  }));
}

export interface ProjectMovementView {
  id: string;
  kind: "issue" | "return";
  itemId: string;
  storeId: string;
  qtyMilli: bigint;
  valueKobo: Kobo;
  movementDate: string;
  costEntryId: string | null;
}

/**
 * The stock issued to and returned from a project, under the person's RLS: a role that doesn't
 * read stores, or hides Stores, gets none (null tells the page to say so).
 */
export async function loadProjectMovements(
  supabase: Client,
  organisationId: string,
  projectId: string,
  canRead: boolean,
): Promise<ProjectMovementView[] | null> {
  if (!canRead) return null;
  const { data, error } = await supabase
    .from("stock_movements")
    .select("id, kind, item_id, store_id, qty_milli, value_kobo, movement_date, cost_entry_id")
    .eq("organisation_id", organisationId)
    .eq("project_id", projectId)
    .order("movement_date", { ascending: false })
    .order("id")
    .limit(500);
  if (error) throw new Error(`Could not read the project's materials (${error.code})`);
  return (data ?? []).map((r) => ({
    id: r.id,
    kind: r.kind === "return" ? "return" : "issue",
    itemId: r.item_id,
    storeId: r.store_id,
    qtyMilli: BigInt(r.qty_milli),
    valueKobo: toKobo(r.value_kobo),
    movementDate: r.movement_date,
    costEntryId: r.cost_entry_id,
  }));
}

export interface ProjectChoice {
  value: string;
  label: string;
  /** The client a contract or a site belongs to; null for an office. */
  clientId: string | null;
  /** A contract that is live (slice PJ.S: one live contract is picked for a new project). */
  live?: boolean;
}

export interface ProjectChoices {
  /** Active clients, for a new client project. */
  clients: { value: string; label: string }[];
  /** Contracts not ended, by client. */
  contracts: ProjectChoice[];
  /** Client sites and offices in use, never a placeholder ("No fixed site"). */
  sites: ProjectChoice[];
  /** Every client, contract and site's name by id (archived and ended too), for display. */
  names: Map<string, string>;
}

/** The form's choices and the names a project shows, under the person's RLS. */
export async function loadProjectChoices(
  supabase: Client,
  organisationId: string,
): Promise<ProjectChoices> {
  const [clients, contracts, sites] = await Promise.all([
    readAllPages(
      (after, limit) => {
        let q = supabase
          .from("clients")
          .select("id, name, status")
          .eq("organisation_id", organisationId);
        if (after !== null) q = q.gt("id", after);
        return q.order("id").limit(limit);
      },
      (row) => row.id,
    ),
    readAllPages(
      (after, limit) => {
        let q = supabase
          .from("contracts")
          .select("id, name, reference, client_id, status")
          .eq("organisation_id", organisationId);
        if (after !== null) q = q.gt("id", after);
        return q.order("id").limit(limit);
      },
      (row) => row.id,
    ),
    readAllPages(
      (after, limit) => {
        let q = supabase
          .from("sites")
          .select("id, name, client_id, kind, status, is_placeholder")
          .eq("organisation_id", organisationId);
        if (after !== null) q = q.gt("id", after);
        return q.order("id").limit(limit);
      },
      (row) => row.id,
    ),
  ]);
  for (const r of [clients, contracts, sites]) {
    if (r.error) throw new Error(`Could not read the project choices (${r.error.code})`);
    // Read by id, past the API's 1,000 rows; offered by name.
    r.data.sort((x, y) => x.name.localeCompare(y.name));
  }
  const names = new Map<string, string>();
  for (const c of clients.data) names.set(c.id, c.name);
  for (const c of contracts.data) names.set(c.id, `${c.name} (${c.reference})`);
  for (const s of sites.data) names.set(s.id, s.name);
  return {
    clients: clients.data
      .filter((c) => c.status === "active")
      .map((c) => ({ value: c.id, label: c.name })),
    contracts: contracts.data
      .filter((c) => c.status !== "ended")
      .map((c) => ({
        value: c.id,
        label: `${c.name} (${c.reference})`,
        clientId: c.client_id,
        live: c.status === "active",
      })),
    sites: sites.data
      .filter(
        (s) =>
          s.status === "active" &&
          !s.is_placeholder &&
          ((s.kind === "client" && s.client_id !== null) || s.kind === "office"),
      )
      .map((s) => ({
        value: s.id,
        label: s.kind === "office" ? `${s.name} (office)` : s.name,
        clientId: s.kind === "office" ? null : s.client_id,
      })),
    names,
  };
}

export { PROJECT_READERS, PROJECT_RUNNERS };
