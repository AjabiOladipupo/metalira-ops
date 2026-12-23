import "server-only";

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { refusalText } from "@/lib/refusals";
import { needsNightPost, parseCycle, type RotationVersion } from "@/lib/roster/rotation";
import { MutationError, mutate, type MutationSpec } from "@/server/identity/mutate";
import type { Database } from "@/types/db";

import { ROSTER_EDITORS } from "./roster";

/**
 * Rotation patterns and each worker's rotation (slice L2.19, docs/LIRA.md "L2.19 Rotation
 * patterns"), as `mutate()` specs. Patterns are inserted and archived through the table (its
 * guard keeps a pattern as it was); a worker's rotation changes through
 * `public.set_worker_rotation` and `public.stop_worker_rotation` (security invoker: the person's
 * own RLS, one transaction, a started version never edited). The table triggers write the audit
 * rows. Owner, admin (super admins hold it) and ops_manager; Shifts must be on.
 *
 * A rotation never adds a shift by itself: the roster fills ahead when a person applies it
 * (`roster.apply_rotations`, src/server/workforce/rotation-apply.ts).
 */

type Client = SupabaseClient<Database>;

/** Who sets patterns and rotations: the roster editors. */
export const ROTATION_WRITERS = ROSTER_EDITORS;

const NO_URL = /:\/\/|www\./i;

export const createPatternSchema = z.object({
  name: z
    .string()
    .max(200)
    .transform((v) => v.replace(/\s+/g, " ").trim())
    .refine((v) => v.length >= 1, "Name the pattern")
    .refine((v) => v.length <= 80, "80 characters or fewer")
    .refine((v) => /^[^\p{Cc}<>]*$/u.test(v), "Plain text only")
    .refine((v) => !NO_URL.test(v), "Leave out web addresses"),
  cycle: z
    .string()
    .max(200)
    .transform((v) => v.replace(/\s+/g, "").toUpperCase())
    .refine(
      (v) => parseCycle(v) !== null,
      "Use D (day on), N (night on) and O (off), 1 to 84 days, at least one day on",
    ),
});

export const archivePatternSchema = z.object({ patternId: z.uuid("Choose a pattern") });

const optionalUuid = z
  .union([z.uuid(), z.literal(""), z.null()])
  .optional()
  .transform((v) => (v ? v : null));

export const setWorkerRotationSchema = z.object({
  workerId: z.uuid("Choose an employee"),
  patternId: z.uuid("Choose a pattern"),
  postId: z.uuid("Choose a post"),
  nightPostId: optionalUuid,
  anchorDate: z.iso.date("Choose the day the cycle starts"),
  effectiveFrom: z.iso.date("Choose the first day"),
  noApproverKnown: z.literal("on").optional(),
});

export const stopWorkerRotationSchema = z.object({
  workerId: z.uuid("Choose an employee"),
  lastDay: z.iso.date("Choose the last day"),
  noApproverKnown: z.literal("on").optional(),
});

/** Slice 12.8 (security check M1): said on one's own page, and when the database refuses. */
export const OWN_ROTATION =
  "This is your own rotation. It can decide your pay, so someone else must set or stop it.";

/** Slice 12.8d: said when nobody could approve the pay a rotation change touches. */
export const ROTATION_NO_APPROVER =
  "After this, nobody could approve payroll: whoever changes a rotation can't approve the pay it changes. Tick that you know, or ask someone who doesn't approve payroll to do it.";

const DB_REFUSALS: Record<string, { message: string; field?: string }> = {
  MLRT1: { message: "A rotation that has started is never changed. Set a new one from a date." },
  MLRT2: { message: "A rotation starts from tomorrow at the earliest.", field: "effectiveFrom" },
  MLRT3: { message: "Choose one of the company's rotation patterns.", field: "patternId" },
  MLRT4: {
    message: "A pattern with days and nights needs a night post; any other pattern one post.",
    field: "nightPostId",
  },
  MLRT5: { message: "Choose an open post at one of your clients' active sites.", field: "postId" },
  MLRT6: { message: "This employee has left by then.", field: "effectiveFrom" },
  MLRT8: { message: "This employee has no rotation to stop after that day.", field: "lastDay" },
  MLRT9: { message: "There's already a pattern with that name.", field: "name" },
  MLAR1: { message: "This part of the app is hidden for your role." },
  // Slice 12.8d: the form asks for a tick (field) and is sent again.
  MLRTA: { message: ROTATION_NO_APPROVER, field: "noApproverKnown" },
};

const STOP_REFUSALS: Record<string, { message: string; field?: string }> = {
  MLRT2: { message: "A rotation stops from today at the earliest.", field: "lastDay" },
};

/** Database refusals in plain English, under the field they belong to. */
export function fromRotationDbError(
  error: PostgrestError,
  overrides: Readonly<Record<string, { message: string; field?: string }>> = {},
): never {
  if (error.code === "42501") {
    throw new MutationError("forbidden", "Your role can't change rotations.");
  }
  if (error.code === "MLPOW") throw new MutationError("forbidden", OWN_ROTATION);
  const known = overrides[error.code] ?? DB_REFUSALS[error.code];
  if (known) {
    throw new MutationError(
      "invalid",
      known.message,
      known.field ? { [known.field]: known.message } : {},
    );
  }
  if (error.code === "23505") {
    throw new MutationError("invalid", "There's already a pattern with that name.", {
      name: "There's already a pattern with that name.",
    });
  }
  if (error.code === "23P01") {
    throw new MutationError("invalid", "This employee already has a rotation then.");
  }
  if (error.code === "23514") throw new MutationError("invalid", "Check the rotation's details.");
  if (error.code === "23503") throw new MutationError("invalid", "That record wasn't found.");
  // Slice 11.0: any other refusal of ours says why in the central map (src/lib/refusals.ts).
  const plain = refusalText(error.code);
  if (plain) throw new MutationError("invalid", plain);
  throw new Error(`Database refused the change (${error.code})`);
}

export const createPatternSpec: MutationSpec<typeof createPatternSchema, { id: string }> = {
  schema: createPatternSchema,
  roles: ROTATION_WRITERS,
  module: "shifts",
  area: ["settings", "roster"],
  run: async ({ supabase, organisationId, data }) => {
    const { data: row, error } = await supabase
      .from("rotation_patterns")
      .insert({ organisation_id: organisationId, name: data.name, cycle: data.cycle })
      .select("id")
      .single();
    if (error) fromRotationDbError(error);
    return { id: row.id };
  },
};

export const archivePatternSpec: MutationSpec<typeof archivePatternSchema, { id: string }> = {
  schema: archivePatternSchema,
  roles: ROTATION_WRITERS,
  module: "shifts",
  area: ["settings", "roster"],
  run: async ({ supabase, organisationId, data }) => {
    const { data: rows, error } = await supabase
      .from("rotation_patterns")
      .update({ archived_at: new Date().toISOString() })
      .eq("organisation_id", organisationId)
      .eq("id", data.patternId)
      .is("archived_at", null)
      .select("id");
    if (error) fromRotationDbError(error);
    if (!rows || rows.length === 0) {
      throw new MutationError("invalid", "That pattern is already archived. Reload the page.");
    }
    return { id: data.patternId };
  },
};

export const setWorkerRotationSpec: MutationSpec<
  typeof setWorkerRotationSchema,
  { id: string; workerId: string }
> = {
  schema: setWorkerRotationSchema,
  roles: ROTATION_WRITERS,
  module: "shifts",
  area: ["roster", "people"],
  run: async ({ supabase, organisationId, data }) => {
    const { data: id, error } = await supabase.rpc("set_worker_rotation", {
      p_organisation_id: organisationId,
      p_worker_id: data.workerId,
      p_pattern_id: data.patternId,
      p_post_id: data.postId,
      // The generated type has no null; the function takes null for "no night post".
      p_night_post_id: data.nightPostId as string,
      p_anchor_date: data.anchorDate,
      p_effective_from: data.effectiveFrom,
      ...(data.noApproverKnown ? { p_no_approver_known: true } : {}),
    });
    if (error) fromRotationDbError(error);
    if (typeof id !== "string") throw new MutationError("failed", "The rotation was not saved.");
    return { id, workerId: data.workerId };
  },
};

export const stopWorkerRotationSpec: MutationSpec<
  typeof stopWorkerRotationSchema,
  { changed: number; workerId: string }
> = {
  schema: stopWorkerRotationSchema,
  roles: ROTATION_WRITERS,
  module: "shifts",
  area: ["roster", "people"],
  run: async ({ supabase, organisationId, data }) => {
    const { data: changed, error } = await supabase.rpc("stop_worker_rotation", {
      p_organisation_id: organisationId,
      p_worker_id: data.workerId,
      p_last_day: data.lastDay,
      ...(data.noApproverKnown ? { p_no_approver_known: true } : {}),
    });
    if (error) fromRotationDbError(error, STOP_REFUSALS);
    return { changed: changed ?? 0, workerId: data.workerId };
  },
};

export const createPattern = (input: unknown) => mutate(createPatternSpec, input);
export const archivePattern = (input: unknown) => mutate(archivePatternSpec, input);
export const setWorkerRotation = (input: unknown) => mutate(setWorkerRotationSpec, input);
export const stopWorkerRotation = (input: unknown) => mutate(stopWorkerRotationSpec, input);

// ---------------------------------------------------------------------------------------------
// Reads (the person's own client: RLS decides)
// ---------------------------------------------------------------------------------------------

export interface RotationPattern {
  id: string;
  name: string;
  cycle: string;
  archived: boolean;
  createdAt: string;
  /** Rotations on it now or later. */
  inUse: number;
  needsNightPost: boolean;
}

/** The company's patterns, open ones first, by name. */
export async function loadRotationPatterns(
  supabase: Client,
  organisationId: string,
  today: string,
): Promise<RotationPattern[]> {
  const [patterns, rotations] = await Promise.all([
    supabase
      .from("rotation_patterns")
      .select("id, name, cycle, archived_at, created_at")
      .eq("organisation_id", organisationId)
      .order("name")
      .limit(500),
    supabase
      .from("worker_rotations")
      .select("pattern_id")
      .eq("organisation_id", organisationId)
      .or(`effective_to.is.null,effective_to.gte.${today}`)
      .limit(5000),
  ]);
  if (patterns.error) throw new Error(`Could not read rotation patterns (${patterns.error.code})`);
  if (rotations.error) throw new Error(`Could not read rotations (${rotations.error.code})`);
  const uses = new Map<string, number>();
  for (const r of rotations.data ?? []) uses.set(r.pattern_id, (uses.get(r.pattern_id) ?? 0) + 1);
  return (patterns.data ?? [])
    .map((p) => ({
      id: p.id,
      name: p.name,
      cycle: p.cycle,
      archived: p.archived_at !== null,
      createdAt: p.created_at,
      inUse: uses.get(p.id) ?? 0,
      needsNightPost: needsNightPost(p.cycle),
    }))
    .sort((a, b) => Number(a.archived) - Number(b.archived) || a.name.localeCompare(b.name));
}

export interface WorkerRotationRow extends RotationVersion {
  postName: string;
  nightPostName: string | null;
  siteName: string;
}

type RotationRow = {
  id: string;
  worker_id: string;
  pattern_id: string;
  post_id: string;
  night_post_id: string | null;
  anchor_date: string;
  effective_from: string;
  effective_to: string | null;
};

async function withNames(
  supabase: Client,
  organisationId: string,
  rows: readonly RotationRow[],
): Promise<WorkerRotationRow[]> {
  if (rows.length === 0) return [];
  const patternIds = [...new Set(rows.map((r) => r.pattern_id))];
  const postIds = [
    ...new Set(rows.flatMap((r) => (r.night_post_id ? [r.post_id, r.night_post_id] : [r.post_id]))),
  ];
  const [patterns, posts] = await Promise.all([
    supabase
      .from("rotation_patterns")
      .select("id, name, cycle")
      .eq("organisation_id", organisationId)
      .in("id", patternIds),
    supabase
      .from("posts")
      .select("id, name, site_id")
      .eq("organisation_id", organisationId)
      .in("id", postIds),
  ]);
  if (patterns.error) throw new Error(`Could not read rotation patterns (${patterns.error.code})`);
  if (posts.error) throw new Error(`Could not read posts (${posts.error.code})`);
  // posts has no foreign key to sites (only through contract_sites): read the sites on their own.
  const siteNames = await loadSiteRows(
    supabase,
    organisationId,
    (posts.data ?? []).map((p) => p.site_id),
  );
  const patternOf = new Map((patterns.data ?? []).map((p) => [p.id, p]));
  const postOf = new Map(
    (posts.data ?? []).map((p) => [
      p.id,
      { name: p.name, siteName: siteNames.get(p.site_id)?.name ?? "" },
    ]),
  );
  return rows.map((r) => ({
    id: r.id,
    workerId: r.worker_id,
    patternId: r.pattern_id,
    patternName: patternOf.get(r.pattern_id)?.name ?? "A pattern",
    cycle: patternOf.get(r.pattern_id)?.cycle ?? "O",
    postId: r.post_id,
    nightPostId: r.night_post_id,
    anchorDate: r.anchor_date,
    effectiveFrom: r.effective_from,
    effectiveTo: r.effective_to,
    postName: postOf.get(r.post_id)?.name ?? "A post",
    nightPostName: r.night_post_id ? (postOf.get(r.night_post_id)?.name ?? "A post") : null,
    siteName: postOf.get(r.post_id)?.siteName ?? "",
  }));
}

const ROTATION_COLUMNS =
  "id, worker_id, pattern_id, post_id, night_post_id, anchor_date, effective_from, effective_to" as const;

/** One worker's rotations, every version, earliest first. */
export async function loadWorkerRotations(
  supabase: Client,
  organisationId: string,
  workerId: string,
): Promise<WorkerRotationRow[]> {
  const { data, error } = await supabase
    .from("worker_rotations")
    .select(ROTATION_COLUMNS)
    .eq("organisation_id", organisationId)
    .eq("worker_id", workerId)
    .order("effective_from")
    .limit(200);
  if (error) throw new Error(`Could not read rotations (${error.code})`);
  return withNames(supabase, organisationId, data ?? []);
}

/** Rotations in force at some point between two days (the roster grid's badges), by worker. */
export async function loadRotationsBetween(
  supabase: Client,
  organisationId: string,
  from: string,
  to: string,
): Promise<Map<string, WorkerRotationRow[]>> {
  const { data, error } = await supabase
    .from("worker_rotations")
    .select(ROTATION_COLUMNS)
    .eq("organisation_id", organisationId)
    .lte("effective_from", to)
    .or(`effective_to.is.null,effective_to.gte.${from}`)
    .order("effective_from")
    .limit(5000);
  // A role that can't read rotations (line managers) simply sees no badges.
  if (error) return new Map();
  const rows = await withNames(supabase, organisationId, data ?? []);
  const out = new Map<string, WorkerRotationRow[]>();
  for (const r of rows) out.set(r.workerId, [...(out.get(r.workerId) ?? []), r]);
  return out;
}

/** Sites by id (name, kind, status, placeholder), in chunks. */
async function loadSiteRows(
  supabase: Client,
  organisationId: string,
  siteIds: readonly string[],
): Promise<Map<string, { name: string; kind: string; status: string; is_placeholder: boolean }>> {
  const ids = [...new Set(siteIds)];
  const out = new Map<
    string,
    { name: string; kind: string; status: string; is_placeholder: boolean }
  >();
  for (let i = 0; i < ids.length; i += 300) {
    const { data, error } = await supabase
      .from("sites")
      .select("id, name, kind, status, is_placeholder")
      .eq("organisation_id", organisationId)
      .in("id", ids.slice(i, i + 300));
    if (error) throw new Error(`Could not read sites (${error.code})`);
    for (const s of data ?? []) out.set(s.id, s);
  }
  return out;
}

/** The posts a rotation can use: open posts at clients' active sites, by site and post name. */
export async function loadRotationPosts(
  supabase: Client,
  organisationId: string,
): Promise<{ id: string; label: string }[]> {
  const { data, error } = await supabase
    .from("posts")
    .select("id, name, site_id")
    .eq("organisation_id", organisationId)
    .eq("status", "open")
    .limit(2000);
  if (error) throw new Error(`Could not read posts (${error.code})`);
  const sites = await loadSiteRows(
    supabase,
    organisationId,
    (data ?? []).map((p) => p.site_id),
  );
  return (data ?? [])
    .flatMap((p) => {
      const site = sites.get(p.site_id);
      if (!site || site.kind !== "client" || site.status !== "active" || site.is_placeholder) {
        return [];
      }
      return [{ id: p.id, label: `${p.name} · ${site.name}` }];
    })
    .sort((a, b) => a.label.localeCompare(b.label));
}
