import "server-only";

import { z } from "zod";

import { isPlatformFeature, type PlatformFeature } from "@/lib/admin/features";
import { createServerSupabase } from "@/lib/supabase/server";

/**
 * Slice AP.4: the admin portal's platform reads, as the signed-in admin (the database checks the
 * role and the aal2 session in every function; docs/ADMIN_PORTAL.md "What AP.4 built"). Counts
 * and company names only: nothing here is about a person but the admins' own addresses.
 */

const count = z.number().int();
const ts = z.string();

const jobSchema = z.object({
  job: z.string(),
  last: z
    .object({
      started_at: ts,
      finished_at: ts.nullable(),
      ok: z.boolean().nullable(),
      http_status: z.number().int().nullable(),
      summary: z.record(z.string(), z.union([z.number(), z.boolean()])).nullable(),
    })
    .nullable(),
  last_ok_at: ts.nullable(),
  runs_7: count,
  failed_7: count,
  unfinished_7: count,
});

const chatFilesSchema = z.object({
  files: count,
  bytes: count,
  removed_bytes: count,
  most_bytes: count,
  company_most_bytes: count,
  trial_most_bytes: count,
  trials_bytes: count.default(0),
  trials_most_bytes: count.default(0),
  // Slice 14.7. Missing between a deploy and its migration.
  signals_today: count.default(0),
  signals_company_today: count.default(0),
  signals_most: count.default(1),
  signals_company_most: count.default(1),
  database_bytes: count.default(0),
  database_most_bytes: count.default(1),
  going: count,
  all_bytes: count,
  all_stop_bytes: count,
  companies_near: count,
});
export type ChatFilesHealth = z.output<typeof chatFilesSchema>;

/** 80% of either: time to raise the limits, or to ask why (docs/OPERATIONS.md "Chat files"). */
export const chatFilesNearlyFull = (c: ChatFilesHealth) =>
  c.bytes >= c.most_bytes * 0.8 || c.all_bytes >= c.all_stop_bytes * 0.8;

/** 80% of today's live signals, for everyone or for one company: past them chat is slower, never lost. */
export const chatSignalsNearlyOut = (c: ChatFilesHealth) =>
  c.signals_today >= c.signals_most * 0.8 ||
  c.signals_company_today >= c.signals_company_most * 0.8;

/** 80% of the plan's database: at the limit the whole app stops saving. */
export const databaseNearlyFull = (c: ChatFilesHealth) =>
  c.database_bytes >= c.database_most_bytes * 0.8;

/** Slice 14.4a: for the overview's alert. Null when it can't be read, and the page goes on without. */
export async function loadChatFilesHealth(): Promise<ChatFilesHealth | null> {
  const supabase = await createServerSupabase();
  const { data, error } = await supabase.rpc("platform_admin_chat_files");
  const read = error ? null : chatFilesSchema.safeParse(data);
  if (read?.success) return read.data;
  console.error("admin.chat_files_read_failed:", error?.code ?? "shape");
  return null;
}

const healthSchema = z.object({
  today: z.string(),
  now: ts,
  jobs: z.array(jobSchema),
  emails: z.object({
    client: z.array(z.object({ kind: z.string(), status: z.string(), count })),
    manager_emails: count,
    subscription_notices: count,
    team_invites: count,
    sign_in_links: count,
    closure_notices: count,
  }),
  webhooks: z.object({
    outcomes: z.record(z.string(), count),
    payments_to_review: count,
  }),
  lira: z.object({
    days: z.array(
      z.object({
        day: z.string(),
        manager: count,
        supervisor: count,
        worker: count,
        failed: count,
        input_tokens: z.number(),
        output_tokens: z.number(),
      }),
    ),
    month_questions: count,
    month_input_tokens: z.number(),
    month_output_tokens: z.number(),
    companies_near_allowance: count,
  }),
  data_requests: z.object({
    open: count,
    oldest_open_at: ts.nullable(),
    open_over_30_days: count,
  }),
  closures: z.object({
    closing: count,
    deletions_due: count,
    deleted_30_days: count,
    companies: z.array(
      z.object({
        name: z.string(),
        closed_on: z.string(),
        deletion_due_on: z.string(),
        banned: z.boolean().nullable(),
      }),
    ),
  }),
  /** Slice 14.4a. Missing between a deploy and its migration. */
  chat_files: chatFilesSchema.optional(),
  /** Slice 2.3: checklists that didn't start by themselves. */
  checklists: z.object({ repaired_7: count, waiting: count, untold: count }).optional(),
  maintenance: z.object({
    active: z.boolean(),
    message: z.string().nullable(),
    ends_at: ts.nullable(),
  }),
  features_paused: count,
  announcements_live: count,
});

export type SystemHealth = z.output<typeof healthSchema>;
export type JobHealth = z.output<typeof jobSchema>;

export async function loadSystemHealth(): Promise<SystemHealth> {
  const supabase = await createServerSupabase();
  const { data, error } = await supabase.rpc("platform_admin_system_health");
  if (error) throw new Error(`Could not load system health: ${error.code}`);
  return healthSchema.parse(data);
}

const chatGroupsHealthSchema = z.object({
  waiting: count,
  oldest_at: ts.nullable(),
  stuck: count,
});
export type ChatGroupsHealth = z.output<typeof chatGroupsHealthSchema>;

/** Slice 14.3: companies whose chat groups wait to be brought up to date, and those that failed. */
export async function loadChatGroupsHealth(): Promise<ChatGroupsHealth> {
  const supabase = await createServerSupabase();
  const { data, error } = await supabase.rpc("platform_admin_chat_groups_health");
  if (error) throw new Error(`Could not load the chat groups' health: ${error.code}`);
  return chatGroupsHealthSchema.parse(data);
}

export interface FeatureState {
  feature: PlatformFeature;
  paused: boolean;
  pausedForAll: boolean;
  setAt: string | null;
  reason: string | null;
  setByEmail: string | null;
}

/** Each feature's switch for a company, or for every company (null). */
export async function loadFeatureKills(organisationId: string | null): Promise<FeatureState[]> {
  const supabase = await createServerSupabase();
  const { data, error } = await supabase.rpc("platform_admin_feature_kills", {
    p_organisation_id: (organisationId ?? null) as unknown as string,
  });
  if (error) throw new Error(`Could not load the feature switches: ${error.code}`);
  return (data ?? [])
    .filter((r) => isPlatformFeature(r.feature))
    .map((r) => ({
      feature: r.feature as PlatformFeature,
      paused: r.paused,
      pausedForAll: r.paused_for_all,
      setAt: r.set_at,
      reason: r.reason,
      setByEmail: r.set_by_email,
    }));
}

export interface MaintenanceChange {
  active: boolean;
  message: string | null;
  endsAt: string | null;
  setByEmail: string | null;
  setAt: string;
}

export async function loadMaintenanceHistory(): Promise<MaintenanceChange[]> {
  const supabase = await createServerSupabase();
  const { data, error } = await supabase.rpc("platform_admin_maintenance_history");
  if (error) throw new Error(`Could not load the maintenance history: ${error.code}`);
  return (data ?? []).map((r) => ({
    active: r.active,
    message: r.message,
    endsAt: r.ends_at,
    setByEmail: r.set_by_email,
    setAt: r.set_at,
  }));
}

const companiesSchema = z.array(z.object({ id: z.string(), name: z.string() }));

export interface AnnouncementRow {
  id: string;
  title: string;
  body: string;
  level: "info" | "warning";
  audience: "all" | "companies";
  companies: { id: string; name: string }[];
  startsAt: string;
  endsAt: string;
  createdByEmail: string | null;
  createdAt: string;
  withdrawnAt: string | null;
  withdrawnByEmail: string | null;
  state: "live" | "scheduled" | "ended" | "withdrawn";
}

export async function loadAnnouncements(): Promise<AnnouncementRow[]> {
  const supabase = await createServerSupabase();
  const { data, error } = await supabase.rpc("platform_admin_announcements_list");
  if (error) throw new Error(`Could not load the announcements: ${error.code}`);
  return (data ?? []).map((r) => ({
    id: r.id,
    title: r.title,
    body: r.body,
    level: r.level === "warning" ? "warning" : "info",
    audience: r.audience === "companies" ? "companies" : "all",
    companies: companiesSchema.catch([]).parse(r.companies),
    startsAt: r.starts_at,
    endsAt: r.ends_at,
    createdByEmail: r.created_by_email,
    createdAt: r.created_at,
    withdrawnAt: r.withdrawn_at,
    withdrawnByEmail: r.withdrawn_by_email,
    state: (["live", "scheduled", "ended", "withdrawn"] as const).includes(
      r.state as AnnouncementRow["state"],
    )
      ? (r.state as AnnouncementRow["state"])
      : "ended",
  }));
}
