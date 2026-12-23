import "server-only";

import type { PostgrestError } from "@supabase/supabase-js";
import { z } from "zod";

import { inAppWords } from "@/lib/db-words";
import { isoWeekday } from "@/lib/headcount";
import { hasAnyPack, type Access } from "@/lib/access";
import type { ManagerRole, Role } from "@/lib/roles";
import { toPublishResult, type PublishResult } from "@/lib/roster-publish";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";

/**
 * Roster writes (slice 3.2), as `mutate()` specs. Each is one SQL function run with the signed-in
 * user's own client: `assign_worker_to_shift`, `remove_assignment` and `copy_last_week` check the
 * caller's role in the database (owner, admin, ops_manager everywhere; HR and line managers at
 * offices since slice HO.2; trusted sessions only), and the
 * guard on `shift_assignments` refuses, for every path, an ended worker, a worker on approved
 * leave (slice 4.5), a closed post, an archived site, a day that has passed, a full shift and an
 * overlapping shift. Shifts and
 * assignments have no write grants; the audit triggers record every row change.
 */

/** Who builds every site's roster (clients' sites and offices). */
export const ROSTER_EDITORS: readonly ManagerRole[] = [
  "owner",
  "super_admin",
  "admin",
  "ops_manager",
];

export function canEditRoster(who: Access | Role): boolean {
  return hasAnyPack(who, ROSTER_EDITORS);
}

/**
 * Who may try the roster at a site (slice HO.2, owner decisions 3 Dec 2026), as NAV "Roster":
 * ROSTER_EDITORS everywhere; HR at every office; a line manager for their own team at their
 * team's offices. The database narrows it per site (private.roster_site_scope): HR has no client
 * roster, and a line manager's publish with people outside their team is refused (MLRPT) and a
 * copy skips them (MLRSM). A finance user who line-manages rosters their team at offices like
 * any line manager (owner, 3 Dec 2026); finance with no team has no site to roster. They also
 * keep assigning their reportees from My team (src/server/people/team-roster.ts).
 */
export const ROSTER_SITE_ROLES: readonly ManagerRole[] = [
  ...ROSTER_EDITORS,
  "hr",
  "line_manager",
  "finance",
];

const NO_URL = /:\/\/|www\./i;

export const assignShiftSchema = z.object({
  postId: z.uuid("Choose a post"),
  date: z.iso.date("Choose a day"),
  workerId: z.uuid("Choose an employee"),
});

export const removeAssignmentSchema = z.object({
  assignmentId: z.uuid("Choose an assignment"),
  reason: z
    .string()
    .max(2000)
    .optional()
    .transform((v) => (v ?? "").replace(/\s+/g, " ").trim())
    .refine((v) => v.length <= 500, "500 characters or fewer")
    .refine((v) => /^[^\p{Cc}<>]*$/u.test(v), "Plain text only")
    .refine((v) => !NO_URL.test(v), "Leave out web addresses"),
});

export const copyLastWeekSchema = z.object({
  siteId: z.uuid("Choose a site"),
  weekStart: z.iso
    .date("Choose a week")
    .refine((v) => isoWeekday(v) === 1, "A rota week starts on a Monday"),
});

/** The database's own 42501 lines that say whose rota a site is (slice HO.2), in the app's words. */
const SCOPE_REFUSALS = new Set([
  "You can change only your team's office rotas. Ask HR.",
  "HR changes office rotas only. Ask ops about a client's site.",
  "Copying and publishing a client's rota is for ops. Ask your operations manager.",
  "You can assign only people who report to you, at your team's sites.",
  "You can't change your own shifts. Ask your operations manager.",
]);

/** Database refusals in plain English. */
export function fromRosterDbError(error: PostgrestError): never {
  if (error.code === "42501") {
    // Slice HO.2: the database says which roster is whose ("HR changes office rosters only. Ask
    // ops about a client's site."); other refusals keep the general line.
    const said = inAppWords(error.message);
    throw new MutationError(
      "forbidden",
      SCOPE_REFUSALS.has(said) ? said : "Your role can't change rotas.",
    );
  }
  if (error.code === "P0002") {
    throw new MutationError("invalid", `${error.message} Reload the page.`);
  }
  if (error.code === "40P01" || error.code === "40001") {
    throw new MutationError(
      "invalid",
      "Someone else changed this rota at the same time. Try again.",
    );
  }
  if (error.code === "23P01") {
    throw new MutationError("invalid", "This employee is already on an overlapping shift.");
  }
  if (error.code === "23505") {
    throw new MutationError("invalid", "This employee is already on this shift.");
  }
  // MLPOW (slice 12.7): one's own shift at a place where the rota decides pay ("The rota decides
  // your own pay at Head office, so someone else must change your shifts.").
  if (error.code === "MLPOW") throw new MutationError("forbidden", error.message);
  // MLRPT (slice HO.2): a line manager's publish with people outside their team ("This week has
  // people outside your team. Ask HR to publish it.").
  // MLRSL (slice 4.5): the worker is on approved leave that day ("On approved leave 4 to 6 Nov.").
  // MLHO6 (slice 6.11): the person is mapped to an office that day ("This person is mapped to
  // Head office. Map them to the client site first.").
  if (
    /^MLR[SP]\d$/.test(error.code) ||
    error.code === "MLRPT" ||
    // MLRSA and MLRSP (slice HO.2, security review L1): the day's timesheet is approved, or the
    // day is in a submitted, approved or released payroll run.
    error.code === "MLRSA" ||
    error.code === "MLRSP" ||
    error.code === "MLRSL" ||
    error.code === "MLHO6" ||
    // MLTG9 (slice 12.9): they don't clock in that day, so they can't go on a shift.
    error.code === "MLTG9" ||
    error.code === "22023"
  ) {
    throw new MutationError("invalid", error.message);
  }
  throw new Error(`Database refused the change (${error.code}): ${error.message}`);
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

export interface AssignResult {
  assignmentId: string;
  shiftId: string;
  mapped: boolean;
}

export const assignShiftSpec: MutationSpec<typeof assignShiftSchema, AssignResult> = {
  area: "roster",
  module: "shifts",
  schema: assignShiftSchema,
  roles: ROSTER_SITE_ROLES,
  run: async ({ supabase, organisationId, data }) => {
    const { data: result, error } = await supabase.rpc("assign_worker_to_shift", {
      p_organisation_id: organisationId,
      p_post_id: data.postId,
      p_shift_date: data.date,
      p_worker_id: data.workerId,
    });
    if (error) fromRosterDbError(error);
    const r = record(result);
    return {
      assignmentId: String(r.assignment_id ?? ""),
      shiftId: String(r.shift_id ?? ""),
      mapped: r.mapped === true,
    };
  },
};

export const removeAssignmentSpec: MutationSpec<
  typeof removeAssignmentSchema,
  { assignmentId: string }
> = {
  area: "roster",
  module: "shifts",
  schema: removeAssignmentSchema,
  roles: ROSTER_SITE_ROLES,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("remove_assignment", {
      p_organisation_id: organisationId,
      p_assignment_id: data.assignmentId,
      ...(data.reason ? { p_reason: data.reason } : {}),
    });
    if (error) fromRosterDbError(error);
    return { assignmentId: data.assignmentId };
  },
};

export interface CopySkip {
  postId: string;
  postName: string;
  date: string;
  workerId: string;
  workerName: string;
  code: string;
  reason: string;
}

export interface CopyWeekResult {
  weekStart: string;
  /** Assignments in the week before. */
  source: number;
  copied: number;
  /** Already on the roster this week (not copied twice). */
  already: number;
  skipped: CopySkip[];
  /**
   * Slice HO.2 (security review L2): a line manager's copy skips people outside their team
   * (MLRSM) and says only how many shifts; never who.
   */
  outsideTeam: number;
  dryRun: boolean;
}

export function toCopyWeekResult(value: unknown, weekStart: string): CopyWeekResult {
  const r = record(value);
  const skipped = Array.isArray(r.skipped) ? r.skipped : [];
  return {
    weekStart: typeof r.week_start === "string" ? r.week_start : weekStart,
    source: Number(r.source ?? 0),
    copied: Number(r.copied ?? 0),
    already: Number(r.already ?? 0),
    outsideTeam: Number(r.outside_team ?? 0),
    dryRun: r.dry_run === true,
    skipped: skipped.map((item) => {
      const s = record(item);
      return {
        postId: String(s.post_id ?? ""),
        postName: String(s.post_name ?? ""),
        date: String(s.shift_date ?? ""),
        workerId: String(s.worker_id ?? ""),
        workerName: String(s.worker_name ?? ""),
        code: String(s.code ?? ""),
        reason: inAppWords(String(s.reason ?? "")),
      };
    }),
  };
}

export const copyLastWeekSpec: MutationSpec<typeof copyLastWeekSchema, CopyWeekResult> = {
  area: "roster",
  module: "shifts",
  schema: copyLastWeekSchema,
  roles: ROSTER_SITE_ROLES,
  run: async ({ supabase, organisationId, data }) => {
    const { data: result, error } = await supabase.rpc("copy_last_week", {
      p_organisation_id: organisationId,
      p_site_id: data.siteId,
      p_week_start: data.weekStart,
      p_dry_run: false,
    });
    if (error) fromRosterDbError(error);
    return toCopyWeekResult(result, data.weekStart);
  },
};

export const publishRosterSchema = z.object({
  siteId: z.uuid("Choose a site"),
  weekStart: z.iso
    .date("Choose a week")
    .refine((v) => isoWeekday(v) === 1, "A rota week starts on a Monday"),
});

/**
 * Publishes one site's week (slice 3.3): `publish_roster` checks the role, refuses a week that has
 * passed or a republish with nothing changed, takes the site's roster lock and inserts the next
 * version. The result carries the organisation from the verified session, so the action can tell
 * each affected worker (src/server/workforce/roster-notify.ts) without trusting request input.
 */
export const publishRosterSpec: MutationSpec<
  typeof publishRosterSchema,
  PublishResult & { organisationId: string }
> = {
  area: "roster",
  schema: publishRosterSchema,
  roles: ROSTER_SITE_ROLES,
  module: "shifts",
  run: async ({ supabase, organisationId, data }) => {
    const { data: result, error } = await supabase.rpc("publish_roster", {
      p_organisation_id: organisationId,
      p_site_id: data.siteId,
      p_week_start: data.weekStart,
      p_dry_run: false,
    });
    if (error) fromRosterDbError(error);
    return { ...toPublishResult(result), organisationId };
  },
};

/**
 * "Send notices again" for the latest version of a site's week (slice 3.3): when a publish's
 * notices died part-way, `roster_notice_targets` lists the workers that version affected who have
 * no inbox item for it yet (owner, admin, ops_manager). The action tells only them, under the
 * same caps; the database refuses a second item per worker per version. Audited as
 * `roster.notices_resent`.
 */
export const resendPublishNoticesSpec: MutationSpec<
  typeof publishRosterSchema,
  PublishResult & { organisationId: string }
> = {
  area: "roster",
  schema: publishRosterSchema,
  roles: ROSTER_SITE_ROLES,
  module: "shifts",
  run: async ({ supabase, organisationId, data }) => {
    const { data: result, error } = await supabase.rpc("roster_notice_targets", {
      p_organisation_id: organisationId,
      p_site_id: data.siteId,
      p_week_start: data.weekStart,
    });
    if (error) fromRosterDbError(error);
    return { ...toPublishResult(result), organisationId };
  },
  event: ({ result }) =>
    result.publicationId
      ? {
          action: "roster.notices_resent",
          entity: "roster_publications",
          entityId: result.publicationId,
          after: { version: result.version, workers: result.affected.length },
        }
      : null,
};
