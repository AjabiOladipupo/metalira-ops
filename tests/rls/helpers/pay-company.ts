/**
 * A company with a pay history, for tests of whole pay runs through the app's own server code (slices PS.1, PS.2):
 * monthly-paid people with bank details and approved shifts, earlier runs already released, and the steps HR and
 * Finance take. Call `startPay` before all and `endPay` after all.
 */
import { randomBytes, randomUUID } from "node:crypto";

import type pg from "pg";
import { expect } from "vitest";

import { addDays } from "@/lib/dates";
import { encryptPiiForDb } from "@/server/crypto/pii";
import { runMutation } from "@/server/identity/mutate";
import {
  acknowledgeSpec,
  approveRunSpec,
  createRunSpec,
  recalculateRunSpec,
  submitRunSpec,
} from "@/server/payroll/runs";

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

export let admin: Client;
export let db: pg.Client;

export interface Company {
  owner: TenantUser;
  hr: TestUser;
  fin: TestUser;
  fin2: TestUser;
  org: string;
  people: string[];
}
export const month = (date: string, n: number) => {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1 + n, d)).toISOString().slice(0, 10);
};
export const end = (start: string) => addDays(month(start, 1), -1);
/** The cycle that ended last: the runs here are for it. */
export let now: string;
export const ctx = (c: Company, user: TestUser, role: "hr" | "finance" | "owner") => ({
  supabase: user.client,
  userId: user.id,
  organisationId: c.org,
  role,
});

export async function raw(work: () => Promise<unknown>) {
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    await work();
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

/** As a database from before, with the payroll tables' own guards off and then back exactly as they were. */
export async function asBefore(work: () => Promise<unknown>) {
  await raw(async () => {
    const { rows } = await db.query<{ t: string; name: string; on: string }>(
      `select tgrelid::regclass::text as t, quote_ident(tgname) as name, tgenabled::text as on from pg_trigger
       where not tgisinternal and tgrelid in ('public.payroll_runs'::regclass, 'public.payslips'::regclass,
         'public.payslip_lines'::regclass, 'public.payslip_sources'::regclass, 'public.timesheet_lines'::regclass, 'public.timesheet_decisions'::regclass,
         'public.payroll_adjustments'::regclass, 'public.payroll_opening_balances'::regclass)`,
    );
    for (const x of rows) await db.query(`alter table ${x.t} disable trigger ${x.name}`);
    await work();
    for (const x of rows) {
      await db.query(`alter table ${x.t} enable ${x.on === "A" ? "always" : ""} trigger ${x.name}`);
    }
  });
}

/** `n` monthly-paid people with bank details and a shift every day but Sunday, approved, for `months` cycles. */
export async function company(tag: string, n: number, months: number): Promise<Company> {
  const owner = await createTenantUser(`speed-${tag}`, `Speed ${tag}`);
  const org = owner.orgId;
  const staff = [];
  for (const role of ["hr", "finance", "finance"] as const) {
    const user = await createTestUser(`speed-${tag}-${role}`);
    const made = await insertMembership(admin, { organisation_id: org, user_id: user.id, role });
    expect(made.error).toBeNull();
    staff.push(user);
  }
  const people = Array.from({ length: n }, () => randomUUID());
  const digits = people.map((_, i) => String(1_000_000_000 + i));
  const sealed = people.map((id, i) =>
    encryptPiiForDb(digits[i]!, {
      organisationId: org,
      table: "workers",
      column: "bank_account_enc",
      rowId: id,
    }),
  );
  const [client, site] = [randomUUID(), randomUUID()];
  await raw(async () => {
    await db.query(
      "insert into public.clients (id, organisation_id, name) values ($1, $2, 'Greenfield Foods')",
      [client, org],
    );
    await db.query(
      "insert into public.sites (id, organisation_id, client_id, name) values ($1, $2, $3, 'Gate')",
      [site, org, client],
    );
    await db.query(
      `insert into public.workers (id, organisation_id, staff_id, first_name, last_name, employment_type, start_date,
         tax_state, bank_name, account_name, bank_code, bank_account_last4, bank_account_enc)
       select w, $2, 'SP-' || n, 'Musa', 'Worker' || n, 'permanent', '2025-01-06', 'Lagos', 'GTBank', 'MUSA WORKER',
         '058', right(d, 4), e::bytea
       from unnest($1::uuid[], $3::text[], $4::text[]) with ordinality x(w, d, e, n)`,
      [people, org, digits, sealed],
    );
    await db.query(
      `insert into public.pay_rates (organisation_id, worker_id, pay_type, basic_kobo, housing_kobo, transport_kobo,
         other_allowances_kobo, effective_from)
       select $2, w, 'monthly', 10000000 + n, 0, 0, 0, '2025-01-06' from unnest($1::uuid[]) with ordinality x(w, n)`,
      [people, org],
    );
    await db.query(
      `insert into public.worker_assignments (organisation_id, worker_id, site_id, effective_from)
       select $2, w, $3, '2025-01-06' from unnest($1::uuid[]) w`,
      [people, org, site],
    );
    await db.query(
      `insert into public.shift_assignments (organisation_id, shift_id, site_id, shift_date, worker_id, starts_at,
         ends_at, status, assigned_at)
       select $2, gen_random_uuid(), $3, d::date, w, d + time '07:00', d + time '18:00', 'assigned', d - interval '9 days'
       from unnest($1::uuid[]) w
       cross join generate_series($4::date, $5::date, interval '1 day') d
       where extract(isodow from d) < 7`,
      [people, org, site, month(now, 1 - months), end(now)],
    );
    await db.query(
      `insert into public.timesheets (organisation_id, worker_id, period_start, period_end)
       select $2, w, $3, $4 from unnest($1::uuid[]) w`,
      [people, org, now, end(now)],
    );
    await db.query(
      `insert into public.timesheet_lines (organisation_id, timesheet_id, worker_id, work_date, shift_assignment_id,
         shift_id, post_id, scheduled_minutes, worked_minutes, ot_minutes, status, exceptions, decided_at)
       select $1, t.id, a.worker_id, a.shift_date, a.id, a.shift_id, gen_random_uuid(), 480, 480, 0, 'approved', '{}',
         a.ends_at
       from public.shift_assignments a join public.timesheets t on t.worker_id = a.worker_id
       where a.organisation_id = $1`,
      [org],
    );
  });
  return { owner, hr: staff[0]!, fin: staff[1]!, fin2: staff[2]!, org, people };
}

/** Released runs for the cycles before, each payslip paying a salary (and the week's sixth day), as the engine says it. */
/** What each of those runs carried forward and took of a balance brought in, by how many months ago it was. */
export type Balance = Record<number, { carried?: number; taken?: number }>;

export async function posted(c: Company, months: number, balance: Balance = {}) {
  await db.query("select private.ensure_tax_rule_set_core($1)", [c.org]);
  await asBefore(async () => {
    for (let i = months; i >= 1; i -= 1) {
      const start = month(now, -i);
      const run = randomUUID();
      await db.query(
        `insert into public.payroll_runs (id, organisation_id, kind, status, period_start, period_end, pay_date,
           rule_set_id, prepared_by)
         values ($1, $2, 'regular', 'draft', $3, $4, $5, (
           select id from public.tax_rule_sets where organisation_id = $2 order by effective_from desc limit 1), $6)`,
        [run, c.org, start, end(start), addDays(end(start), 6), c.hr.id],
      );
      await db.query(
        `with slips as (
           insert into public.payslips (organisation_id, run_id, worker_id, gross_kobo, paye_kobo, pension_employee_kobo,
             pension_employer_kobo, nhf_kobo, other_deductions_kobo, net_kobo, carried_forward_kobo, nsitf_kobo, itf_kobo,
             employer_cost_kobo, rule_set_id, employment_type, cycle_days, rostered_days, employed_rostered_days,
             leave_deducted_days, trace, trace_version)
           select $1, $2, w, 10000000, 0, 0, 0, 0, $7::bigint, 10000000 - $7::bigint, $3, 0, 0, 10000000, r.rule_set_id, 'permanent', 30, 22, 22, 0,
             '{"trace_version": 1, "steps": []}', 1
           from unnest($4::uuid[]) w join public.payroll_runs r on r.id = $2
           returning id, worker_id
         ), salary as (
           insert into public.payslip_lines (organisation_id, payslip_id, run_id, position, code, kind, label, amount_kobo,
             pensionable, taxable)
           select $1, id, $2, 1, 'basic', 'earning', 'Basic', 10000000, true, true from slips
           union all
           select $1, id, $2, 2, 'carried_deduction', 'deduction', 'Outstanding deduction from earlier pay', $7::bigint,
             false, false from slips where $7::bigint > 0
         )
         insert into public.payslip_sources (organisation_id, payslip_id, run_id, worker_id, source_kind, source_id,
           from_date, to_date, off_day, line_positions)
         select $1, s.id, $2, s.worker_id, 'pay_rate', k.id, $5::date, $6::date, false, '{1}'::integer[]
         from slips s join public.pay_rates k on k.worker_id = s.worker_id
         union all
         select $1, s.id, $2, s.worker_id, 'timesheet_line', l.id, l.work_date, l.work_date, true, '{1}'::integer[]
         from slips s join public.timesheet_lines l on l.worker_id = s.worker_id
           and l.work_date between $5::date and $6::date and extract(isodow from l.work_date) = 6`,
        [c.org, run, balance[i]?.carried ?? 0, c.people, start, end(start), balance[i]?.taken ?? 0],
      );
      // Only now: a posted run's payslips never change.
      await db.query(
        `update public.payroll_runs set status = 'released', approved_at = $2::date, approved_by = $3, submitted_at = $2::date,
           submitted_by = $4, calculated_at = $2::date, calculated_by = $4, released_at = $2::date, released_by = $3,
           needs_recalculation = false, inputs_sha256 = repeat('a', 64), worker_count = $5
         where id = $1`,
        [run, addDays(end(start), 1), c.fin.id, c.hr.id, c.people.length],
      );
    }
  });
}

export async function prepare(c: Company, start = now) {
  const made = await runMutation(ctx(c, c.hr, "hr"), createRunSpec, { periodStart: start });
  // Not worked out: working it out again says why.
  if (!made.calculated) {
    await runMutation(ctx(c, c.hr, "hr"), recalculateRunSpec, { runId: made.runId });
  }
  return made.runId;
}

export async function warnings(runId: string) {
  const { rows } = await db.query<{ id: string }>(
    "select id::text from public.payroll_anomalies where run_id = $1 and acknowledged_at is null order by id",
    [runId],
  );
  return rows.map((r) => r.id);
}
export async function submit(c: Company, runId: string) {
  const anomalyIds = await warnings(runId);
  if (anomalyIds.length > 0) {
    await runMutation(ctx(c, c.hr, "hr"), acknowledgeSpec, { runId, anomalyIds });
  }
  await runMutation(ctx(c, c.hr, "hr"), submitRunSpec, { runId });
}
export const approve = (c: Company, runId: string) =>
  runMutation(ctx(c, c.fin, "finance"), approveRunSpec, { runId });

export async function startPay() {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  process.env.PII_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
  admin = adminClient();
  db = await pgClient();
  const { rows } = await db.query<{ s: string }>(
    "select private.timesheet_period_start((now() at time zone 'Africa/Lagos')::date, 20)::text as s",
  );
  now = month(rows[0]!.s, -1);
}
export async function endPay() {
  await db?.end();
}
