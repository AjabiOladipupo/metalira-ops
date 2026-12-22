/**
 * A company with its own shop, people based there, shifts, worked days and pay runs, for the tests
 * of slice 12.7 (rotas at the company's own premises decide pay). Call `openRotaPay` first.
 */
import { randomUUID } from "node:crypto";

import { createClient } from "@supabase/supabase-js";
import type pg from "pg";
import { expect } from "vitest";

import { addDays } from "@/lib/dates";
import { isoWeekday } from "@/lib/headcount";
import { runMutation } from "@/server/identity/mutate";
import {
  approveRunSpec,
  createRunSpec,
  recalculateRunSpec,
  submitRunSpec,
} from "@/server/payroll/runs";
import type { Database } from "@/types/db";

import { giveBankDetails } from "./payout";
import { addPayrollWorker } from "./payroll";
import {
  adminClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  loadLocalEnv,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./supabase";

export type Role = Database["public"]["Enums"]["membership_role"];
export interface Cycle {
  start: string;
  end: string;
}
export interface Co {
  owner: TenantUser;
  hr: TestUser;
  finance: TestUser;
  shop: string;
  post: string;
}

export let admin: Client;
export let db: pg.Client;
export let last: Cycle;
export let current: Cycle;
export let next: Cycle;

export function months(date: string, n: number, days = 0): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1 + n, d + days)).toISOString().slice(0, 10);
}
export const cycleFrom = (start: string): Cycle => ({ start, end: months(start, 1, -1) });
export const code = (r: { error: { code: string } | null }) => r.error?.code ?? null;
export const ctxOf = (user: TestUser, role: Role, orgId: string) => ({
  supabase: user.client,
  userId: user.id,
  organisationId: orgId,
  role,
});
export const TUE_SAT = [2, 3, 4, 5, 6];
export const tueSat = (c: Cycle) => {
  const out: string[] = [];
  for (let d = c.start; d <= c.end; d = addDays(d, 1))
    if (TUE_SAT.includes(isoWeekday(d))) out.push(d);
  return out;
};
export const saturdays = (c: Cycle) => tueSat(c).filter((d) => isoWeekday(d) === 6);

/** As the table's owner with ordinary triggers off (as the other payroll tests seed). */
export async function raw(run: () => Promise<void>) {
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    await run();
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

export async function office(orgId: string, name: string): Promise<string> {
  const { data, error } = await admin
    .from("sites")
    .insert({ organisation_id: orgId, kind: "office", name })
    .select("id")
    .single();
  expect(error).toBeNull();
  return data!.id;
}

export async function company(tag: string): Promise<Co> {
  const owner = await createTenantUser(`orp-${tag}`, `Rota Pay ${tag}`);
  const hr = await createTestUser(`orp-${tag}-hr`);
  const finance = await createTestUser(`orp-${tag}-fin`);
  for (const [user, role] of [
    [hr, "hr"],
    [finance, "finance"],
  ] as const) {
    const made = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: user.id,
      role,
    });
    expect(made.error).toBeNull();
  }
  const shop = await office(owner.orgId, "Ikeja shop");
  const post = randomUUID();
  await raw(async () => {
    await db.query(
      `insert into public.posts (id, organisation_id, contract_id, site_id, name, role, band, unit, opened_on)
       values ($1, $2, null, $3, 'Counter', 'Assistant', 'Day', 'shift', '2025-01-01')`,
      [post, owner.orgId, shop],
    );
  });
  return { owner, hr, finance, shop, post };
}

export const set = (
  co: Co,
  by: Client,
  follows: "usual" | "rota",
  from: string,
  over: { site?: string; dryRun?: boolean; known?: boolean; orgId?: string } = {},
) =>
  by.rpc("set_office_pay_rule", {
    p_organisation_id: over.orgId ?? co.owner.orgId,
    p_site_id: over.site ?? co.shop,
    p_follows: follows,
    p_effective_from: from,
    p_dry_run: over.dryRun ?? false,
    p_no_approver_known: over.known ?? false,
  });

export async function based(co: Co, workerId: string, site: string, from = "2025-01-06") {
  await raw(async () => {
    await db.query(
      `update public.worker_assignments set effective_to = $3::date - 1
       where organisation_id = $1 and worker_id = $2 and effective_to is null`,
      [co.owner.orgId, workerId, from],
    );
    await db.query(
      `insert into public.worker_assignments (organisation_id, worker_id, site_id, effective_from)
       values ($1, $2, $3, $4)`,
      [co.owner.orgId, workerId, site, from],
    );
  });
}

/** ₦120,000 a month, so an extra day is ₦6,000. */
export async function assistant(co: Co, name: string): Promise<string> {
  const { workerId } = await addPayrollWorker(admin, co.owner.orgId, { first_name: name });
  await giveBankDetails(admin, co.owner.orgId, workerId);
  await based(co, workerId, co.shop);
  return workerId;
}

/** Rostered at the shop on each day, worked and approved. */
export async function work(co: Co, workerId: string, days: readonly string[]) {
  await raw(async () => {
    for (const d of days) {
      await db.query(
        `insert into public.shifts (organisation_id, post_id, contract_id, site_id, shift_date,
           starts_at, ends_at, required_count)
         values ($1, $2, null, $3, $4, $4::date + time '08:00', $4::date + time '16:00', 9)
         on conflict (post_id, shift_date) do nothing`,
        [co.owner.orgId, co.post, co.shop, d],
      );
      const { rows } = await db.query<{ id: string }>(
        `insert into public.shift_assignments (organisation_id, shift_id, site_id, shift_date,
           worker_id, starts_at, ends_at, status)
         select $1, s.id, $3, $4, $5, s.starts_at, s.ends_at, 'assigned'
         from public.shifts s where s.post_id = $2 and s.shift_date = $4 returning id::text`,
        [co.owner.orgId, co.post, co.shop, d, workerId],
      );
      await db.query(
        `insert into public.timesheets (organisation_id, worker_id, period_start, period_end)
         values ($1, $2, private.timesheet_period_start($3::date, 20),
                 private.timesheet_period_end(private.timesheet_period_start($3::date, 20)))
         on conflict (organisation_id, worker_id, period_start) do nothing`,
        [co.owner.orgId, workerId, d],
      );
      await db.query(
        `insert into public.timesheet_lines (organisation_id, timesheet_id, worker_id, work_date,
           shift_assignment_id, shift_id, post_id, site_id, scheduled_minutes, worked_minutes, ot_minutes, status, exceptions)
         select $1, t.id, $2, $3::date, $4,
           (select a.shift_id from public.shift_assignments a where a.id = $4), $5, $6, 480, 480, 0, 'pending', '{}'
         from public.timesheets t
         where t.organisation_id = $1 and t.worker_id = $2
           and t.period_start = private.timesheet_period_start($3::date, 20)`,
        [co.owner.orgId, workerId, d, rows[0]!.id, co.post, co.shop],
      );
    }
    await db.query(
      `update public.timesheet_lines set status = 'approved'
       where organisation_id = $1 and worker_id = $2`,
      [co.owner.orgId, workerId],
    );
  });
}

/** Those days were worked without a shift behind them: only the clock-in remains. */
export async function withoutShift(co: Co, workerId: string, days: readonly string[]) {
  for (const day of days) {
    await raw(async () => {
      const punch = randomUUID();
      await db.query(
        `insert into public.punches (id, organisation_id, worker_id, kind, source, recorded_by_user,
           client_event_id, site_id, device_time, received_at, recorded_at, time_source,
           clock_drift_seconds, geofence_result, flags, payload_hash, created_at)
         select $1, $2, $3, 'in', 'self', $4, $5, $6, d, d, d, 'elapsed', 0, 'inside', '{}',
           md5(gen_random_uuid()::text), d
         from (select $7::date + time '08:00' as d) t`,
        [punch, co.owner.orgId, workerId, randomUUID(), randomUUID(), co.shop, day],
      );
      await db.query(
        `update public.timesheet_lines
         set shift_assignment_id = null, shift_id = null, post_id = null, scheduled_minutes = 0,
             no_shift_punch_id = $4
         where organisation_id = $1 and worker_id = $2 and work_date = $3`,
        [co.owner.orgId, workerId, day, punch],
      );
      await db.query(
        `delete from public.shift_assignments
         where organisation_id = $1 and worker_id = $2 and shift_date = $3`,
        [co.owner.orgId, workerId, day],
      );
    });
  }
}

export const create = async (co: Co, start: string) =>
  (await runMutation(ctxOf(co.hr, "hr", co.owner.orgId), createRunSpec, { periodStart: start }))
    .runId;
export const recalculate = (co: Co, runId: string) =>
  runMutation(ctxOf(co.hr, "hr", co.owner.orgId), recalculateRunSpec, { runId });
export async function submit(co: Co, runId: string) {
  const { data } = await admin.from("payroll_anomalies").select("id").eq("run_id", runId);
  if (data!.length > 0) {
    const ack = await co.hr.client.rpc("acknowledge_payroll_anomalies", {
      p_organisation_id: co.owner.orgId,
      p_run_id: runId,
      p_anomaly_ids: data!.map((a) => a.id),
    });
    expect(ack.error).toBeNull();
  }
  await runMutation(ctxOf(co.hr, "hr", co.owner.orgId), submitRunSpec, { runId });
}
export const approve = (co: Co, runId: string, by = co.finance, role: Role = "finance") =>
  runMutation(ctxOf(by, role, co.owner.orgId), approveRunSpec, { runId });

export async function gross(runId: string, workerId: string): Promise<bigint> {
  const { data } = await admin
    .from("payslips")
    .select("gross_kobo::text")
    .eq("run_id", runId)
    .eq("worker_id", workerId)
    .single();
  return BigInt((data as unknown as { gross_kobo: string }).gross_kobo);
}

export interface RawWorker {
  worker_id: string;
  office_days?: unknown[];
  rota_days?: { site_id: string; from: string; to: string; last_rostered: string | null }[];
}
export async function read(co: Co, start: string): Promise<RawWorker[]> {
  const { data, error } = await co.hr.client.rpc("payroll_inputs", {
    p_organisation_id: co.owner.orgId,
    p_period_start: start,
  });
  expect(error).toBeNull();
  return (data as unknown as { workers: RawWorker[] }).workers;
}

export async function withCard(user: TestUser): Promise<Client> {
  const { data } = await user.client.auth.getSession();
  const env = loadLocalEnv();
  return createClient<Database>(env.apiUrl, env.publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      headers: {
        Authorization: `Bearer ${data.session!.access_token}`,
        "x-metalira-lira-card": randomUUID(),
      },
    },
  });
}

export async function openRotaPay(): Promise<void> {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  admin = adminClient();
  db = await pgClient();
  const { rows } = await db.query<{ s: string }>(
    "select private.timesheet_period_start((now() at time zone 'Africa/Lagos')::date, 20)::text as s",
  );
  current = cycleFrom(rows[0]!.s);
  last = cycleFrom(months(current.start, -1));
  next = cycleFrom(months(current.start, 1));
}

export async function closeRotaPay(): Promise<void> {
  await db?.end();
}
