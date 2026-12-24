/**
 * Slice PS.1 (docs/PHASE_5.md "Pay run speed (PS.1)"), through the app's own server code and the API: a pay run
 * finishes whatever the company's size or history.
 *
 * - The work the read and the save take is counted by the database, never timed: a past month costs the read
 *   nothing but the rows it looks at once, and the save asks who is signed in once a statement, not once a row.
 * - With 1,100 people: the bank file, the run page and the summaries hold everybody, to the kobo, and a file that
 *   is short is still refused. A carried deduction is found for everybody after 6 months.
 * - 500 warnings marked at once, every one of them on the activity log.
 * - A run whose earlier run is reversed notices; one waiting for approval when this went live is told to
 *   recalculate, and can.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addDays } from "@/lib/dates";
import { encryptPiiForDb } from "@/server/crypto/pii";
import { runMutation } from "@/server/identity/mutate";
import { loadPayoutPlan, makeBankFileSpec, previewMakeBankFile } from "@/server/payroll/payouts";
import { loadPayoutDetail } from "@/server/payroll/payouts-data";
import { reverseRunSpec } from "@/server/payroll/reversal";
import { calculateRun } from "@/server/payroll/run";
import { loadRunDetail } from "@/server/payroll/run-data";
import {
  acknowledgeSpec,
  approveRunSpec,
  createRunSpec,
  INPUTS_CHANGED_MESSAGE,
  previewApprove,
  previewSubmit,
  recalculateRunSpec,
  returnRunSpec,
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
} from "./helpers/supabase";

let admin: Client;
let db: pg.Client;

interface Company {
  owner: TenantUser;
  hr: TestUser;
  fin: TestUser;
  fin2: TestUser;
  org: string;
  people: string[];
}
const month = (date: string, n: number) => {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1 + n, d)).toISOString().slice(0, 10);
};
const end = (start: string) => addDays(month(start, 1), -1);
/** The cycle that ended last: the runs here are for it. */
let now: string;
const ctx = (c: Company, user: TestUser, role: "hr" | "finance" | "owner") => ({
  supabase: user.client,
  userId: user.id,
  organisationId: c.org,
  role,
});

async function raw(work: () => Promise<unknown>) {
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
async function asBefore(work: () => Promise<unknown>) {
  await raw(async () => {
    const { rows } = await db.query<{ t: string; name: string; on: string }>(
      `select tgrelid::regclass::text as t, quote_ident(tgname) as name, tgenabled::text as on from pg_trigger
       where not tgisinternal and tgrelid in ('public.payroll_runs'::regclass, 'public.payslips'::regclass,
         'public.payslip_lines'::regclass, 'public.payslip_sources'::regclass)`,
    );
    for (const x of rows) await db.query(`alter table ${x.t} disable trigger ${x.name}`);
    await work();
    for (const x of rows) {
      await db.query(`alter table ${x.t} enable ${x.on === "A" ? "always" : ""} trigger ${x.name}`);
    }
  });
}

/** `n` monthly-paid people with bank details and a shift every day but Sunday, approved, for `months` cycles. */
async function company(tag: string, n: number, months: number): Promise<Company> {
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
type Balance = Record<number, { carried?: number; taken?: number }>;

async function posted(c: Company, months: number, balance: Balance = {}) {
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

async function prepare(c: Company, start = now) {
  const made = await runMutation(ctx(c, c.hr, "hr"), createRunSpec, { periodStart: start });
  // Not worked out: working it out again says why.
  if (!made.calculated) {
    await runMutation(ctx(c, c.hr, "hr"), recalculateRunSpec, { runId: made.runId });
  }
  return made.runId;
}

async function warnings(runId: string) {
  const { rows } = await db.query<{ id: string }>(
    "select id::text from public.payroll_anomalies where run_id = $1 and acknowledged_at is null order by id",
    [runId],
  );
  return rows.map((r) => r.id);
}
async function submit(c: Company, runId: string) {
  const anomalyIds = await warnings(runId);
  if (anomalyIds.length > 0) {
    await runMutation(ctx(c, c.hr, "hr"), acknowledgeSpec, { runId, anomalyIds });
  }
  await runMutation(ctx(c, c.hr, "hr"), submitRunSpec, { runId });
}
const approve = (c: Company, runId: string) =>
  runMutation(ctx(c, c.fin, "finance"), approveRunSpec, { runId });

beforeAll(async () => {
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
});
afterAll(async () => {
  await db?.end();
});

/** What a statement made the database do: calls of each private function, and rows read from each table. */
async function work(sql: string, params: unknown[]) {
  const count = async () => {
    const { rows } = await db.query<{ k: string; n: string }>(
      `select funcname as k, sum(calls) as n from pg_stat_xact_user_functions where schemaname = 'private' group by 1
       union all
       select 'rows ' || relname, coalesce(seq_tup_read, 0) + coalesce(idx_tup_fetch, 0) from pg_stat_xact_all_tables
       where schemaname = 'public'`,
    );
    return new Map(rows.map((r) => [r.k, Number(r.n)]));
  };
  await db.query("set local track_functions = 'all'");
  const before = await count();
  const { rows } = await db.query<{ out: unknown }>(sql, params);
  const after = await count();
  return {
    out: rows[0]!.out,
    did: (name: string) => (after.get(name) ?? 0) - (before.get(name) ?? 0),
  };
}

describe("the work a run takes, counted", () => {
  it("a past month adds no calls to the read, and nothing to its answer", async () => {
    const people = 12;
    const read = async (months: number) => {
      const c = await company(`read-${months}`, people, months + 1);
      await posted(c, months);
      await db.query("begin");
      try {
        await db.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
        return await work("select private.payroll_run_inputs($1, $2, null, null) as out", [
          c.org,
          now,
        ]);
      } finally {
        await db.query("rollback");
      }
    };
    const [short, long] = [await read(2), await read(11)];
    for (const name of [
      "on_office_day",
      "on_usual_office_day",
      "on_rota_day",
      "payroll_source_paid",
      "pay_day_left_out",
      "timesheet_period_start",
      "timesheet_period_end",
      "leave_no_shift_json",
    ]) {
      expect(long.did(name), name).toBe(short.did(name));
    }
    // A day is looked up once a cycle, for everybody: 400 whatever the history.
    expect(long.did("timesheet_period_posted")).toBeLessThanOrEqual(400);
    // Rows: a past day of somebody is read a few times at most, never once for each other day.
    const days = people * 27;
    expect(long.did("rows timesheet_lines") - short.did("rows timesheet_lines")).toBeLessThan(
      9 * days * 5,
    );
    expect(long.did("rows payslip_sources") - short.did("rows payslip_sources")).toBeLessThan(
      9 * days,
    );

    type Answer = { workers: { arrears: unknown[]; arrears_shifts: unknown[] }[] };
    for (const r of [short, long]) {
      const workers = (r.out as Answer).workers;
      expect(workers).toHaveLength(people);
      expect(workers.flatMap((w) => [...w.arrears, ...w.arrears_shifts])).toEqual([]);
    }
  }, 60_000);

  it("the save works in sets: its calls don't follow the number of people", async () => {
    const saved = async (people: number) => {
      const c = await company(`save-${people}`, people, 1);
      const runId = await prepare(c);
      const { payload, inputsSha256 } = await calculateRun(c.hr.client, c.org, {
        runId,
        periodStart: now,
        payDate: (await admin.from("payroll_runs").select("pay_date").eq("id", runId).single())
          .data!.pay_date,
        ruleSetId: (await admin.from("payroll_runs").select("rule_set_id").eq("id", runId).single())
          .data!.rule_set_id,
      });
      await db.query("begin");
      try {
        await db.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
        return await work("select private.save_payroll_results($1, $2, $3, $4, $5) as out", [
          c.org,
          runId,
          c.hr.id,
          JSON.stringify(payload),
          inputsSha256,
        ]);
      } finally {
        await db.query("rollback");
      }
    };
    const [few, many] = [await saved(3), await saved(30)];
    for (const name of [
      "area_write_guard",
      "payroll_result_sources",
      "session_trusted",
      "payroll_lock_run",
    ]) {
      expect(many.did(name), name).toBe(few.did(name));
    }
    expect(many.did("session_trusted")).toBeLessThan(5);
    expect((many.out as { payslips: number }).payslips).toBe(30);
  }, 60_000);

  it("taking a payslip away finds what is left on it by the payslip, whatever the statistics say", async () => {
    const { rows } = await db.query<{ child: string; columns: string }>(
      `select c.conrelid::regclass::text as child, (
         select string_agg(a.attname, ',' order by k.n) from unnest(c.conkey) with ordinality k(att, n)
         join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.att) as columns
       from pg_constraint c
       where c.contype = 'f' and c.confdeltype = 'c' and c.confrelid = 'public.payslips'::regclass
         and not exists (
           select 1 from pg_index i where i.indrelid = c.conrelid and i.indpred is null
             and (i.indkey::int2[])[0:cardinality(c.conkey) - 1] = c.conkey)`,
    );
    expect(rows).toEqual([]);
  });

  it("one payslip that can't be saved saves none of them, and the run stays as it was", async () => {
    const c = await company("nothing", 3, 1);
    const runId = await prepare(c);
    const run = (
      await admin.from("payroll_runs").select("pay_date, rule_set_id").eq("id", runId).single()
    ).data!;
    const { payload, inputsSha256 } = await calculateRun(c.hr.client, c.org, {
      runId,
      periodStart: now,
      payDate: run.pay_date,
      ruleSetId: run.rule_set_id,
    });
    const state = async () =>
      (
        await db.query(
          `select r.updated_at, r.net_kobo, (select array_agg(p.id order by p.id) from public.payslips p where p.run_id = r.id) as slips,
             (select count(*) from public.payslip_lines l where l.run_id = r.id) as lines,
             (select count(*) from public.payslip_sources s where s.run_id = r.id) as sources,
             (select count(*) from public.audit_log a where a.entity_id = r.id) as log
           from public.payroll_runs r where r.id = $1`,
          [runId],
        )
      ).rows[0];
    const before = await state();
    const broken = JSON.parse(JSON.stringify(payload)) as { payslips: { net_kobo: string }[] };
    broken.payslips.at(-1)!.net_kobo = String(BigInt(broken.payslips.at(-1)!.net_kobo) + 1n);
    const refused = await admin.rpc("save_payroll_results", {
      p_organisation_id: c.org,
      p_run_id: runId,
      p_actor: c.hr.id,
      p_results: broken as never,
      p_inputs_sha256: inputsSha256,
    });
    expect(refused.error).not.toBeNull();
    expect(await state()).toEqual(before);
  }, 60_000);
});

describe("more than 1,000 people", () => {
  let c: Company;
  let runId: string;
  const N = 1_100;

  beforeAll(async () => {
    c = await company("many", N, 1);
    runId = await prepare(c);
  }, 120_000);

  it("the run page and the summary before submitting hold everybody", async () => {
    const d = (await loadRunDetail(c.hr.client, c.org, runId))!;
    expect(d.run.totals.workerCount).toBe(N);
    expect(d.payslips).toHaveLength(N);
    expect(new Set(d.payslips.map((p) => p.workerId)).size).toBe(N);
    expect(d.payslips.reduce((n, p) => n + p.netKobo, 0n)).toBe(d.run.totals.netKobo);
    const all = await warnings(runId);
    expect(all.length).toBeGreaterThan(N);
    expect(d.anomalies).toHaveLength(all.length);
    const before = await previewSubmit(ctx(c, c.hr, "hr"), { runId });
    expect(before.summary).toContain(`0 of ${all.length} things checked`);
  }, 60_000);

  it("marks every warning in the app's own calls, each on the activity log", async () => {
    const ids = await warnings(runId);
    expect(await runMutation(ctx(c, c.hr, "hr"), acknowledgeSpec, { runId, anomalyIds: ids })).toBe(
      ids.length,
    );
    const { data: log } = await admin
      .from("audit_log")
      .select("actor_id, after")
      .eq("entity_id", runId)
      .eq("action", "payroll.anomalies_acknowledged");
    const rows = log! as {
      actor_id: string;
      after: { anomaly_ids: string[]; part?: number; parts?: number };
    }[];
    expect(rows.every((r) => r.actor_id === c.hr.id)).toBe(true);
    expect(rows.flatMap((r) => r.after.anomaly_ids).sort()).toEqual(ids);
    expect(rows.some((r) => r.after.parts === 2)).toBe(true);
    // Each row counts its own, so what Change history shows adds up to the warnings marked.
    for (const r of rows)
      expect((r.after as unknown as { count: number }).count).toBe(r.after.anomaly_ids.length);
    for (const r of rows) expect(JSON.stringify(r.after).length).toBeLessThan(16_384);
  }, 60_000);

  it("the bank file pays everybody, to the kobo, and a short one is refused", async () => {
    await runMutation(ctx(c, c.hr, "hr"), submitRunSpec, { runId });
    const summary = await previewApprove(ctx(c, c.fin, "finance"), { runId });
    const { rows: acked } = await db.query<{ n: string }>(
      "select count(*) as n from public.payroll_anomalies where run_id = $1 and acknowledged_at is not null",
      [runId],
    );
    expect(summary.summary).toContain(`HR marked ${acked[0]!.n} things as checked`);
    await approve(c, runId);
    const run = (await admin.from("payroll_runs").select("net_kobo::text").eq("id", runId).single())
      .data as unknown as {
      net_kobo: string;
    };
    const plan = await loadPayoutPlan(c.fin2.client, c.org, runId);
    expect(new Set(plan.rows.map((r) => r.workerId)).size).toBe(N);
    expect(plan.rows.reduce((n, r) => n + r.netKobo, 0n)).toBe(BigInt(run.net_kobo));

    // Somebody missing from the file: refused, and nothing is recorded.
    const items = plan.rows.slice(1).map((r, i) => ({
      payslip_id: r.payslipId,
      position: i + 1,
      status: "pending",
      left_out_reason: null,
      bank_name: r.bankName,
      bank_code: r.bankCode,
      account_name: r.accountName,
      bank_account_last4: r.bankAccountLast4,
      bank_detail_change_id: r.bankDetailChangeId,
      amount_kobo: String(r.netKobo),
    }));
    const batch = randomUUID();
    const bytes = Buffer.from("short");
    const stored = await admin.storage
      .from("payroll-files")
      .upload(`${c.org}/${runId}/${batch}.csv`, bytes, { contentType: "text/csv" });
    expect(stored.error).toBeNull();
    const short = await c.fin2.client.rpc("make_payout_batch", {
      p_organisation_id: c.org,
      p_run_id: runId,
      p_batch_id: batch,
      p_bank_format: "generic-csv",
      p_file_sha256: "b".repeat(64),
      p_file_bytes: bytes.byteLength,
      p_items: items,
    });
    expect(short.error?.code).toBe("MLBF4");

    const form = { runId, format: "generic-csv" };
    await previewMakeBankFile(ctx(c, c.fin2, "finance"), makeBankFileSpec.schema.parse(form));
    const made = await runMutation(ctx(c, c.fin2, "finance"), makeBankFileSpec, form);
    expect(made).toMatchObject({ itemCount: N, leftOutCount: 0, totalKobo: run.net_kobo });
    const file = await admin.storage
      .from("payroll-files")
      .download(`${c.org}/${runId}/${made.batchId}.csv`);
    const lines = (await file.data!.text()).trim().split("\n");
    expect(lines).toHaveLength(N + 1);
    const detail = await loadPayoutDetail(c.fin2.client, c.org, runId, new Map());
    expect(detail.items).toHaveLength(N);
    expect(detail.items.map((x) => x.position)).toEqual(detail.items.map((_, x) => x + 1));
  }, 120_000);
});

describe("what came before", () => {
  it("finds everybody's carried deduction after 6 months: 210 people are more rows than one page", async () => {
    const c = await company("carried", 210, 7);
    await posted(c, 6, { 1: { carried: 123_456 } });
    const runId = await prepare(c);
    const { data } = await admin
      .from("payslip_lines")
      .select("id, amount_kobo::text")
      .eq("run_id", runId)
      .eq("code", "carried_deduction");
    expect(data).toHaveLength(210);
    expect(
      new Set(data!.map((l) => (l as unknown as { amount_kobo: string }).amount_kobo)),
    ).toEqual(new Set(["123456"]));

    // The owner's check (docs/OPERATIONS.md): nothing to look at, then a balance taken twice and one left behind.
    const check = /<!-- carried-check -->\s*```sql\n([\s\S]*?)```/.exec(
      readFileSync(join(process.cwd(), "docs/OPERATIONS.md"), "utf8"),
    )![1]!;
    const found = async () =>
      (await db.query<{ staff_id: string; finding: string }>(check)).rows.filter((r) =>
        ["SP-1", "SP-2"].includes(r.staff_id),
      );
    const last =
      "(select id from public.payroll_runs where organisation_id = $1 and period_start = $2)";
    await asBefore(() =>
      db.query(
        `update public.payroll_runs set status = 'approved', submitted_at = now(), submitted_by = $2, approved_at = now(),
           approved_by = $3 where id = $1`,
        [runId, c.hr.id, c.fin.id],
      ),
    );
    expect(await found()).toEqual([]);
    await asBefore(async () => {
      for (const [n, kobo] of [
        [0, 0],
        [1, 500_000],
      ] as const) {
        await db.query(
          `update public.payslips set carried_forward_kobo = $3 where run_id = ${last} and worker_id = $4`,
          [c.org, month(now, -1), kobo, c.people[n]],
        );
      }
    });
    expect((await found()).map((r) => [r.staff_id, r.finding]).sort()).toEqual([
      ["SP-1", "took more than was owed"],
      ["SP-2", "part of what was owed is missing"],
    ]);
  }, 120_000);

  it("never takes again what month 6 settled: a balance carried in month 5 is not in month 7", async () => {
    const c = await company("settled", 210, 7);
    await posted(c, 6, { 2: { carried: 123_456 }, 1: { taken: 123_456 } });
    const runId = await prepare(c);
    const { data, error } = await admin
      .from("payslip_lines")
      .select("id")
      .eq("run_id", runId)
      .eq("code", "carried_deduction");
    expect(error).toBeNull();
    expect(data).toEqual([]);
    const { rows } = await db.query<{ n: string; carried: string }>(
      "select count(*) as n, sum(carried_forward_kobo) as carried from public.payslips where run_id = $1",
      [runId],
    );
    expect(rows[0]).toEqual({ n: "210", carried: "0" });
  }, 120_000);

  /** How many salaries of the run stand as paid: what makes its days covered. */
  async function salariesStanding(runId: string) {
    const { rows } = await db.query<{ n: string }>(
      "select count(*) as n from public.payslip_sources where run_id = $1 and source_kind = 'pay_rate' and stands",
      [runId],
    );
    return Number(rows[0]!.n);
  }
  const askToReverse = (c: Company, runId: string) =>
    runMutation(ctx(c, c.fin2, "finance"), reverseRunSpec, {
      runId,
      reason: "Wrong month",
    } as never);
  async function reverse(c: Company, runId: string) {
    await askToReverse(c, runId);
    const { rows } = await db.query<{ id: string }>(
      "select id::text from public.payroll_runs where reverses_run_id = $1",
      [runId],
    );
    const done = await c.fin.client.rpc("approve_payroll_reversal", {
      p_organisation_id: c.org,
      p_run_id: rows[0]!.id,
    });
    expect(done.error).toBeNull();
  }
  const owedDays = async (c: Company) => {
    const { rows } = await db.query<{ out: { workers: { arrears: unknown[] }[] } }>(
      "select private.payroll_run_inputs($1, $2, null, null) as out",
      [c.org, now],
    );
    return rows[0]!.out.workers.reduce((n, w) => n + w.arrears.length, 0);
  };
  const owed = async (c: Company) => {
    await db.query("begin");
    try {
      await db.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
      return await owedDays(c);
    } finally {
      await db.query("rollback");
    }
  };

  it("a day is left out only while a salary for it stands", async () => {
    const c = await company("standing", 2, 2);
    const a = await prepare(c, month(now, -1));
    await submit(c, a);
    await approve(c, a);
    expect(await salariesStanding(a)).toBe(2);
    expect(await owed(c)).toBe(0);
    // One person's salary no longer stands, as when a run is reversed and its cycle paid again without them.
    await asBefore(() =>
      db.query(
        `update public.payslip_sources set stands = false
         where run_id = $1 and worker_id = $2 and source_kind = 'pay_rate'`,
        [a, c.people[0]],
      ),
    );
    const { rows } = await db.query<{ n: string }>(
      `select count(*) as n from public.timesheet_lines l
       where l.worker_id = $1 and l.work_date < $2 and not exists (
         select 1 from public.payslip_sources s where s.source_id = l.id and s.stands)`,
      [c.people[0], now],
    );
    expect(Number(rows[0]!.n)).toBeGreaterThan(15);
    expect(await owed(c)).toBe(Number(rows[0]!.n));
  }, 120_000);

  it("a draft made before the last run was returned or reversed can't be approved as it was", async () => {
    for (const how of ["returned", "reversed"] as const) {
      const c = await company(how, 2, 2);
      const a = await prepare(c, month(now, -1));
      await submit(c, a);
      if (how === "reversed") await approve(c, a);
      const b = await prepare(c);
      if (how === "reversed") await reverse(c, a);
      else {
        await runMutation(ctx(c, c.fin, "finance"), returnRunSpec, {
          runId: a,
          reason: "Check",
        } as never);
      }
      expect(await salariesStanding(a)).toBe(how === "returned" ? 2 : 0);

      if (how === "reversed") {
        // Drafted while the earlier run stood: it may be submitted, but approving works it out again and refuses.
        await submit(c, b);
        await expect(approve(c, b)).rejects.toMatchObject({ message: INPUTS_CHANGED_MESSAGE });
        await runMutation(ctx(c, c.fin, "finance"), returnRunSpec, {
          runId: b,
          reason: "Again",
        } as never);
        await runMutation(ctx(c, c.hr, "hr"), recalculateRunSpec, { runId: b });
      }
      const { data } = await admin
        .from("payroll_anomalies")
        .select("code")
        .eq("run_id", b)
        .eq("severity", "blocking");
      expect(data!.map((x) => x.code)).toContain("previous_not_posted");
    }
  }, 120_000);

  it("a run can't be reversed under a later one that is submitted; once that is returned it can", async () => {
    const c = await company("reversed-review", 2, 2);
    const a = await prepare(c, month(now, -1));
    await submit(c, a);
    await approve(c, a);
    const b = await prepare(c);
    await submit(c, b);
    await expect(askToReverse(c, a)).rejects.toMatchObject({
      message: expect.stringContaining("Reverse the later run first"),
    });
    expect(await salariesStanding(a)).toBe(2);
    await runMutation(ctx(c, c.fin, "finance"), returnRunSpec, {
      runId: b,
      reason: "Again",
    } as never);
    await reverse(c, a);
    expect(await salariesStanding(a)).toBe(0);
  }, 120_000);

  it("a run waiting when this went live is told to recalculate, and then goes through", async () => {
    const c = await company("waiting", 2, 1);
    const runId = await prepare(c);
    await submit(c, runId);
    // Worked out from the read as it was: another fingerprint of the same facts.
    await asBefore(() =>
      db.query("update public.payroll_runs set inputs_sha256 = repeat('c', 64) where id = $1", [
        runId,
      ]),
    );
    await expect(approve(c, runId)).rejects.toMatchObject({ message: INPUTS_CHANGED_MESSAGE });
    await runMutation(ctx(c, c.fin, "finance"), returnRunSpec, {
      runId,
      reason: "Recalculate",
    } as never);
    await runMutation(ctx(c, c.hr, "hr"), recalculateRunSpec, { runId });
    await submit(c, runId);
    await approve(c, runId);
    const { data } = await admin.from("payroll_runs").select("status").eq("id", runId).single();
    expect(data!.status).toBe("approved");
  }, 60_000);
});
