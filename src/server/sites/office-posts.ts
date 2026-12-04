import "server-only";

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { parseRequirementInput, type PostVersion } from "@/lib/live-changes";
import { hasAnyPack, type Access } from "@/lib/access";
import type { ManagerRole, Role } from "@/lib/roles";
import { MutationError, mutate, type MutationSpec } from "@/server/identity/mutate";
import type { Database } from "@/types/db";

/**
 * Office posts (slice HO.2, owner decisions 3 Dec 2026): non-billable posts at the company's own
 * offices ("Front desk"), set up on the office's page in Settings. Each write is one SQL function
 * run with the signed-in user's own client (`add_office_post`, `change_office_post_requirement`,
 * `close_office_post`, `cancel_office_requirement_change`): owner, admin, ops_manager and HR,
 * trusted sessions only, under the office's lock, audited as `office_post.*`. An office post has
 * no contract and is never billed. Screen only: the four capabilities are `agent: false`
 * (owner decision 9).
 */

type Client = SupabaseClient<Database>;

/** Who sets up office posts and their hours (owner decision 3). */
export const OFFICE_POST_EDITORS: readonly ManagerRole[] = [
  "owner",
  "super_admin",
  "admin",
  "ops_manager",
  "hr",
];

export function canEditOfficePosts(who: Access | Role): boolean {
  return hasAnyPack(who, OFFICE_POST_EDITORS);
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const NO_URL = /:\/\/|www\./i;
const PLAIN = /^[^\p{Cc}<>]*$/u;

const date = (message: string) => z.string().trim().regex(ISO_DATE, message);
const days = z.array(z.string().max(2)).max(14).optional().default([]);
const text = (max: number) => z.string().max(max).optional().default("");

const note = z
  .string()
  .max(2000)
  .optional()
  .transform((v) => (v ?? "").replace(/\s+/g, " ").trim())
  .refine((v) => v.length <= 500, "500 characters or fewer")
  .refine((v) => PLAIN.test(v), "Plain text only")
  .refine((v) => !NO_URL.test(v), "Leave out web addresses");

/** Days, hours and people, with the headcount editor's rules and messages. */
function withRequirement<
  T extends { days: string[]; startTime: string; endTime: string; requiredCount: string },
>(value: T, ctx: z.RefinementCtx) {
  const parsed = parseRequirementInput(value);
  if (!parsed.ok) {
    for (const [field, message] of Object.entries(parsed.errors)) {
      ctx.addIssue({ code: "custom", path: [field], message });
    }
    return null;
  }
  return parsed.values;
}

export const addOfficePostSchema = z
  .object({
    siteId: z.uuid("Choose an office"),
    name: z
      .string()
      .max(200)
      .transform((v) => v.replace(/\s+/g, " ").trim())
      .refine((v) => v.length >= 1, "Name the post, for example Front desk")
      .refine((v) => v.length <= 80, "80 characters or fewer")
      .refine((v) => PLAIN.test(v), "Plain text only")
      .refine((v) => !NO_URL.test(v), "Leave out web addresses"),
    from: date("Choose the date the post starts"),
    days,
    startTime: text(10),
    endTime: text(10),
    requiredCount: text(10),
    note,
  })
  .transform((value, ctx) => {
    const values = withRequirement(value, ctx);
    if (!values) return z.NEVER;
    return {
      siteId: value.siteId,
      name: value.name,
      from: value.from,
      note: value.note,
      ...values,
    };
  });

export const changeOfficePostSchema = z
  .object({
    siteId: z.uuid("Choose an office"),
    postId: z.uuid("Choose a post"),
    from: date("Choose the date the change starts"),
    days,
    startTime: text(10),
    endTime: text(10),
    requiredCount: text(10),
    note,
  })
  .transform((value, ctx) => {
    const values = withRequirement(value, ctx);
    if (!values) return z.NEVER;
    return {
      siteId: value.siteId,
      postId: value.postId,
      from: value.from,
      note: value.note,
      ...values,
    };
  });

export const closeOfficePostSchema = z.object({
  siteId: z.uuid("Choose an office"),
  postId: z.uuid("Choose a post"),
  lastDay: date("Choose the last day the post is staffed"),
  reason: z
    .string()
    .trim()
    .min(1, "Say why the post is closing")
    .max(500, "500 characters or fewer")
    .regex(PLAIN, "Plain text only")
    .refine((v) => !NO_URL.test(v), "Leave out web addresses"),
});

export const cancelOfficeChangeSchema = z.object({
  siteId: z.uuid("Choose an office"),
  requirementId: z.uuid("Choose a change"),
  note,
});

/** Which form field each refusal belongs under. */
const FIELD: Record<string, string> = {
  MLPC2: "from",
  MLPC3: "from",
  MLPC5: "name",
  MLPC6: "from",
  MLPC7: "reason",
  MLPC8: "name",
  MLPC9: "requiredCount",
};

/** Database refusals in plain English, under the field they belong to. */
export function fromOfficePostDbError(
  error: PostgrestError,
  fields: Record<string, string> = {},
): never {
  if (error.code === "42501") {
    throw new MutationError("forbidden", "Your role can't change office posts.");
  }
  if (error.code === "P0002") {
    throw new MutationError("invalid", `${error.message} Reload the page.`);
  }
  if (error.code === "40P01" || error.code === "40001") {
    throw new MutationError(
      "invalid",
      "Someone else changed this office at the same time. Try again.",
    );
  }
  if (/^MLPC\d$/.test(error.code)) {
    const field = fields[error.code] ?? FIELD[error.code];
    throw new MutationError("invalid", error.message, field ? { [field]: error.message } : {});
  }
  if (error.code === "23505") {
    throw new MutationError("invalid", "There's already an open post with that name here.", {
      name: "There's already an open post with that name here.",
    });
  }
  // MLHO4 / MLHO8: a contract on an office's post, or none at a client's site (never offered).
  if (/^MLHO\d$/.test(error.code)) {
    throw new MutationError("invalid", error.message);
  }
  throw new Error(`Database refused the change (${error.code}): ${error.message}`);
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

export interface AddOfficePostResult {
  siteId: string;
  postId: string;
  name: string;
}

export const addOfficePostSpec: MutationSpec<typeof addOfficePostSchema, AddOfficePostResult> = {
  area: "settings",
  module: "shifts",
  schema: addOfficePostSchema,
  roles: OFFICE_POST_EDITORS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: result, error } = await supabase.rpc("add_office_post", {
      p_organisation_id: organisationId,
      p_site_id: data.siteId,
      p_name: data.name,
      p_from: data.from,
      p_days: [...data.daysOfWeek],
      p_start: data.startTime,
      p_end: data.endTime,
      p_count: data.requiredCount,
      ...(data.note ? { p_note: data.note } : {}),
    });
    if (error) fromOfficePostDbError(error);
    const r = record(result);
    return { siteId: data.siteId, postId: String(r.post_id ?? ""), name: String(r.name ?? "") };
  },
};

export function addOfficePost(input: unknown) {
  return mutate(addOfficePostSpec, input);
}

export interface OfficePostChangeResult {
  siteId: string;
  postId: string;
}

/**
 * The post's own office, from the database's answer (security review, slice HO.2): the form's
 * siteId is never trusted for which office's pages to refresh.
 */
export function officeOf(result: unknown): string {
  const site = record(result).site_id;
  if (typeof site !== "string" || site === "") {
    throw new Error("The office post change didn't say which office it was at.");
  }
  return site;
}

export const changeOfficePostSpec: MutationSpec<
  typeof changeOfficePostSchema,
  OfficePostChangeResult
> = {
  area: "settings",
  module: "shifts",
  schema: changeOfficePostSchema,
  roles: OFFICE_POST_EDITORS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: result, error } = await supabase.rpc("change_office_post_requirement", {
      p_organisation_id: organisationId,
      p_post_id: data.postId,
      p_from: data.from,
      p_days: [...data.daysOfWeek],
      p_start: data.startTime,
      p_end: data.endTime,
      p_count: data.requiredCount,
      ...(data.note ? { p_note: data.note } : {}),
    });
    if (error) fromOfficePostDbError(error);
    return { siteId: officeOf(result), postId: data.postId };
  },
};

export function changeOfficePost(input: unknown) {
  return mutate(changeOfficePostSpec, input);
}

export const closeOfficePostSpec: MutationSpec<
  typeof closeOfficePostSchema,
  OfficePostChangeResult & { closedOn: string }
> = {
  area: "settings",
  module: "shifts",
  schema: closeOfficePostSchema,
  roles: OFFICE_POST_EDITORS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: result, error } = await supabase.rpc("close_office_post", {
      p_organisation_id: organisationId,
      p_post_id: data.postId,
      p_last_day: data.lastDay,
      p_reason: data.reason,
    });
    if (error) fromOfficePostDbError(error, { MLPC2: "lastDay", MLPC6: "lastDay" });
    return { siteId: officeOf(result), postId: data.postId, closedOn: data.lastDay };
  },
};

export function closeOfficePost(input: unknown) {
  return mutate(closeOfficePostSpec, input);
}

export const cancelOfficeChangeSpec: MutationSpec<
  typeof cancelOfficeChangeSchema,
  OfficePostChangeResult
> = {
  area: "settings",
  module: "shifts",
  schema: cancelOfficeChangeSchema,
  roles: OFFICE_POST_EDITORS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: result, error } = await supabase.rpc("cancel_office_requirement_change", {
      p_organisation_id: organisationId,
      p_requirement_id: data.requirementId,
      ...(data.note ? { p_note: data.note } : {}),
    });
    if (error) fromOfficePostDbError(error, { MLPC2: "requirementId", MLPC3: "requirementId" });
    return { siteId: officeOf(result), postId: String(record(result).post_id ?? "") };
  },
};

export function cancelOfficeChange(input: unknown) {
  return mutate(cancelOfficeChangeSpec, input);
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export interface OfficePost {
  id: string;
  name: string;
  status: "open" | "closed";
  openedOn: string;
  closedOn: string | null;
  /** Every requirement version, oldest first. */
  versions: PostVersion[];
}

/**
 * The posts at one office (open, and closed in the last 60 days), with their requirement versions.
 * Office posts only (no contract); RLS lets every manager role read posts.
 */
export async function loadOfficePosts(
  supabase: Client,
  organisationId: string,
  siteId: string,
  today: string,
): Promise<OfficePost[]> {
  const since = new Date(`${today}T00:00:00Z`);
  since.setUTCDate(since.getUTCDate() - 60);
  const { data, error } = await supabase
    .from("posts")
    .select(
      "id, name, status, opened_on, closed_on, roster_requirements!roster_requirements_post_site_fkey(id, effective_from, effective_to, days_of_week, start_time, end_time, required_count)",
    )
    .eq("organisation_id", organisationId)
    .eq("site_id", siteId)
    .is("contract_id", null)
    .or(`closed_on.is.null,closed_on.gte.${since.toISOString().slice(0, 10)}`)
    .order("opened_on")
    .limit(200);
  if (error) throw new Error(`Could not read the office's posts: ${error.message}`);
  return (data ?? [])
    .map((p) => ({
      id: p.id,
      name: p.name,
      status: (p.status === "closed" ? "closed" : "open") as OfficePost["status"],
      openedOn: p.opened_on,
      closedOn: p.closed_on,
      versions: [...(p.roster_requirements ?? [])]
        .sort((a, b) => (a.effective_from < b.effective_from ? -1 : 1))
        .map((r) => ({
          id: r.id,
          effectiveFrom: r.effective_from,
          effectiveTo: r.effective_to,
          daysOfWeek: r.days_of_week,
          startTime: r.start_time.slice(0, 5),
          endTime: r.end_time.slice(0, 5),
          requiredCount: r.required_count,
        })),
    }))
    .sort(
      (a, b) =>
        Number(a.status === "closed") - Number(b.status === "closed") ||
        a.name.localeCompare(b.name, "en", { sensitivity: "base" }),
    );
}

/** The version in force on `day`, and the one scheduled after it (if any). */
export function officePostVersions(
  post: OfficePost,
  day: string,
): { current: PostVersion | null; next: PostVersion | null } {
  const current =
    post.versions.find(
      (v) => v.effectiveFrom <= day && (v.effectiveTo === null || v.effectiveTo >= day),
    ) ?? null;
  const next = post.versions.find((v) => v.effectiveFrom > day) ?? null;
  return { current, next };
}
