import "server-only";

import { redirect } from "next/navigation";
import { z } from "zod";

import { APP_HOME_PATH, BRANCH_HOME_PATH, SIGN_IN_PATH } from "@/lib/auth/routes";
import { createServerSupabase } from "@/lib/supabase/server";
import { getPageSession } from "@/server/identity/session";
import { redirectIfCodeOwed } from "@/server/identity/two-step";

/**
 * The work of a manager limited to branches (slice 4.3c): rota, today, hours and leave. Every
 * answer comes from a database function that checks the person, the branch and the worker itself
 * (public.branch_*); this only asks. Anyone who isn't limited goes to the app.
 */
export async function requireBranch(path: string = BRANCH_HOME_PATH) {
  const session = await getPageSession();
  if (!session) redirect(`${SIGN_IN_PATH}?next=${path}`);
  if (!session.active && !session.branch) await redirectIfCodeOwed(path);
  if (!session.branch) redirect(APP_HOME_PATH);
  const supabase = await createServerSupabase();
  return { organisationId: session.branch.organisationId, supabase };
}

const placesSchema = z.object({
  today: z.string(),
  time_zone: z.string(),
  shifts: z.boolean(),
  people: z.boolean(),
  places: z.array(z.object({ id: z.string(), name: z.string() })),
});

export async function loadBranchPlaces() {
  const { organisationId, supabase } = await requireBranch();
  const { data, error } = await supabase.rpc("branch_places", {
    p_organisation_id: organisationId,
  });
  if (error) throw new Error(`Could not load your branches: ${error.message}`);
  return placesSchema.parse(data);
}

const rotaSchema = z.object({
  version: z.number().nullable(),
  published_at: z.string().nullable(),
  slots: z.array(
    z.object({
      post_id: z.string(),
      post_name: z.string(),
      date: z.string(),
      required: z.number(),
      others: z.number(),
      people: z.array(
        z.object({
          assignment_id: z.string(),
          worker_id: z.string(),
          name: z.string(),
          starts_at: z.string(),
          ends_at: z.string(),
          mine: z.boolean(),
        }),
      ),
    }),
  ),
});

export async function loadBranchRota(siteId: string, weekStart: string) {
  const { organisationId, supabase } = await requireBranch();
  const { data, error } = await supabase.rpc("branch_rota", {
    p_organisation_id: organisationId,
    p_site_id: siteId,
    p_week_start: weekStart,
  });
  if (error) throw new Error(`Could not load the rota: ${error.message}`);
  return rotaSchema.parse(data);
}

const todaySchema = z.array(
  z.object({
    assignment_id: z.string(),
    name: z.string(),
    place: z.string(),
    post: z.string(),
    starts_at: z.string(),
    ends_at: z.string(),
    in_at: z.string().nullable(),
    out_at: z.string().nullable(),
  }),
);

export async function loadBranchToday() {
  const { organisationId, supabase } = await requireBranch();
  const { data, error } = await supabase.rpc("branch_today", {
    p_organisation_id: organisationId,
  });
  if (error) throw new Error(`Could not load today: ${error.message}`);
  return todaySchema.parse(data);
}

const hoursSchema = z.array(
  z.object({
    id: z.string(),
    name: z.string(),
    date: z.string(),
    place: z.string(),
    worked_minutes: z.number(),
    ot_minutes: z.number(),
    late_minutes: z.number(),
    early_minutes: z.number(),
    exceptions: z.array(z.string()),
    status: z.string(),
    needs_review: z.boolean(),
    mine: z.boolean(),
  }),
);

export async function loadBranchHours(from: string, to: string) {
  const { organisationId, supabase } = await requireBranch();
  const { data, error } = await supabase.rpc("branch_hours", {
    p_organisation_id: organisationId,
    p_from: from,
    p_to: to,
  });
  if (error) throw new Error(`Could not load hours: ${error.message}`);
  return hoursSchema.parse(data);
}

const leaveSchema = z.array(
  z.object({
    id: z.string(),
    name: z.string(),
    type: z.string(),
    start_date: z.string(),
    end_date: z.string(),
    days: z.coerce.number(),
    half: z.string().nullable(),
    status: z.string(),
    can_decide: z.boolean(),
  }),
);

export async function loadBranchLeave() {
  const { organisationId, supabase } = await requireBranch();
  const { data, error } = await supabase.rpc("branch_leave", {
    p_organisation_id: organisationId,
  });
  if (error) throw new Error(`Could not load leave: ${error.message}`);
  return leaveSchema.parse(data);
}
