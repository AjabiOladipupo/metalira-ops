/**
 * Slice 13.13 (money review L5): project_totals against project_budget on made-up companies, project
 * by project and to the kobo. The two repeat the same sums, so a change to one alone fails here.
 *
 * Each company comes from a fixed seed: monthly, daily and hourly workers, eight pay cycles up to
 * next month's, and days on any project, on none, too short or not approved. A day may be named by
 * its own cycle's payslip, by a later one, or by none yet. Runs are released, only approved, or
 * reversed and run again; final pay, missed workers, corrections and one-offs run beside them.
 * Budgets and costs are made up too; stock is compared in project-budget.test.ts.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { loadProjectTotals } from "@/server/projects/totals";

import { giveRuleSetV1 } from "./helpers/payroll";
import { expectTotalsMatchBudgets } from "./helpers/project-totals";
import {
  adminClient,
  createTenantUser,
  loadLocalEnv,
  pgClient,
  useAdvancedProjectTools,
} from "./helpers/supabase";

const PROJECTS = 8;
const WORKERS = 9;
/** Cycles from the 20th, `ago` months back; the last starts after this month ends. */
const CYCLES = [6, 5, 4, 3, 2, 1, 0, -1];

let db: pg.Client;

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  db = await pgClient();
}, 60_000);

afterAll(async () => {
  await db?.end();
});

/** mulberry32: the same company every time for a seed. */
function dice(seed: number) {
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  const upTo = (n: number) => Math.floor(next() * n);
  return {
    upTo,
    chance: (p: number) => next() < p,
    one: <T>(from: readonly T[]): T => from[upTo(from.length)]!,
  };
}

/** Rows into a table, typed by the table itself; columns left out keep their defaults. */
async function insert(table: string, rows: readonly Record<string, unknown>[]) {
  if (rows.length === 0) return;
  const columns = Object.keys(rows[0]!).join(", ");
  await db.query(
    `insert into public.${table} (${columns})
     select ${columns} from jsonb_populate_recordset(null::public.${table}, $1::jsonb)`,
    [JSON.stringify(rows)],
  );
}

const plusDays = (date: string, days: number) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

type PayType = "monthly" | "daily" | "hourly";
interface Day {
  id: string;
  worker: string;
  date: string;
  cycle: number;
  approved: boolean;
  type: PayType;
  /** A standing source already names it. */
  named: boolean;
}

interface Run {
  id: string;
  reason: string | null;
  s: string;
  e: string;
}
interface Source {
  run: string;
  slip: string;
  worker: string;
  kind: string;
  id: string;
  d: string;
  stands: boolean;
}

/** Everything below is written straight to the tables; only checks on the rows apply. */
async function makeCompany(org: string, claims: string, seed: number) {
  const { upTo, chance, one } = dice(seed);
  const { rows: starts } = await db.query<{ s: string; e: string }>(
    `select (m + interval '19 days')::date::text as s, (m + interval '1 month 18 days')::date::text as e
     from unnest($2::int[]) with ordinality a(ago, n),
       lateral (select date_trunc('month', private.org_today($1)) - make_interval(months => a.ago) as m) x
     order by a.n`,
    [org, CYCLES],
  );
  const base = { organisation_id: org };
  const projects = Array.from({ length: PROJECTS }, () => randomUUID());
  const workers = Array.from({ length: WORKERS }, () => randomUUID());
  const typeOf = (w: number): PayType => (w < 5 ? "monthly" : w < 7 ? "daily" : "hourly");

  await insert(
    "projects",
    projects.map((id, n) => ({
      ...base,
      id,
      name: `Made-up job ${n}`,
      project_type: "internal",
      kind: "physical",
      status: one(["active", "planning", "on_hold", "done", "cancelled"]),
    })),
  );
  await insert(
    "workers",
    workers.map((id, n) => ({
      ...base,
      id,
      staff_id: `MU-${n}`,
      first_name: "Made",
      last_name: "Up",
      employment_type: "permanent",
      start_date: "2025-01-06",
    })),
  );
  await insert(
    "pay_rates",
    workers.map((worker_id, n) => {
      const type = typeOf(n);
      const monthly = type === "monthly" ? 0 : null;
      return {
        ...base,
        id: randomUUID(),
        worker_id,
        pay_type: type,
        currency: "NGN",
        effective_from: "2025-01-06",
        basic_kobo: type === "monthly" ? 6_000_000 : null,
        housing_kobo: monthly,
        transport_kobo: monthly,
        other_allowances_kobo: monthly,
        daily_rate_kobo: type === "daily" ? 500_000 : null,
        hourly_rate_kobo: type === "hourly" ? 80_000 : null,
        created_at: "2026-01-01",
        updated_at: "2026-01-01",
      };
    }),
  );

  // The days, before any run exists: a posted period takes no new day.
  const days: Day[] = [];
  const sheets: Record<string, unknown>[] = [];
  const lines: Record<string, unknown>[] = [];
  const units: Record<string, unknown>[] = [];
  for (const [w, worker] of workers.entries()) {
    for (const [cycle, { s, e }] of starts.entries()) {
      const timesheet = randomUUID();
      sheets.push({ ...base, id: timesheet, worker_id: worker, period_start: s, period_end: e });
      // 28 days: every cycle has them, so a seed makes the same company in any month.
      for (let d = 0; d < 28; d++) {
        // Some workers do nothing in a whole cycle, so a payslip has no day of its own.
        if ((w + cycle) % 7 === 0 || !chance(0.4)) continue;
        const date = plusDays(s, d);
        const id = randomUUID();
        const approved = chance(0.88);
        days.push({ id, worker, date, cycle, approved, type: typeOf(w), named: false });
        const minutes = chance(0.06) ? 0 : 1 + upTo(720);
        const ot = chance(0.2) ? 1 + upTo(180) : 0;
        lines.push({
          id,
          timesheet_id: timesheet,
          worker_id: worker,
          work_date: date,
          worked_minutes: minutes,
          ot_minutes: ot,
          approved,
        });
        if (!approved) continue;
        const unit = (cancelled: boolean) => ({
          ...base,
          id: randomUUID(),
          contract_id: randomUUID(),
          site_id: randomUUID(),
          post_id: randomUUID(),
          shift_id: randomUUID(),
          timesheet_line_id: id,
          worker_id: worker,
          project_id: chance(0.7) ? one(projects) : null,
          kind: "shift_post",
          work_date: date,
          unit: "shift",
          quantity_minutes: minutes,
          ot_minutes: ot,
          contract_type: "manned_post",
          billable: true,
          approved_decision_id: randomUUID(),
          status: cancelled ? "cancelled" : "approved",
          cancelled_by_decision_id: cancelled ? randomUUID() : null,
          cancelled_at: cancelled ? "2026-01-01" : null,
        });
        // Approved, reopened and approved again: the first Work Unit no longer counts.
        if (chance(0.1)) units.push(unit(true));
        if (chance(0.95)) units.push(unit(false));
      }
    }
  }
  await insert("timesheets", sheets);
  await db.query(
    `insert into public.timesheet_lines (id, organisation_id, timesheet_id, worker_id, work_date,
       no_shift_punch_id, worked_minutes, ot_minutes, status)
     select x.id, $1, x.timesheet_id, x.worker_id, x.work_date, gen_random_uuid(), x.worked_minutes,
       x.ot_minutes, 'pending'
     from jsonb_to_recordset($2::jsonb) x(id uuid, timesheet_id uuid, worker_id uuid, work_date date,
       worked_minutes int, ot_minutes int)`,
    [org, JSON.stringify(lines)],
  );
  await db.query(
    "update public.timesheet_lines set status = 'approved' where id = any($1::uuid[])",
    [days.filter((d) => d.approved).map((d) => d.id)],
  );
  await insert("work_units", units);

  // The runs, all drafts until their payslips and sources are in.
  const released: string[] = [];
  const approvedOnly: string[] = [];
  const reversed: string[] = [];
  const runs: Run[] = [];
  const runWorkers: { run: string; worker: string }[] = [];
  const slips: { id: string; run: string; worker: string; cost: number }[] = [];
  const sources: Source[] = [];
  const addRun = (cycle: number, reason: string | null, into: string[]) => {
    const id = randomUUID();
    into.push(id);
    runs.push({ id, reason, s: starts[cycle]!.s, e: starts[cycle]!.e });
    return id;
  };
  const addSlip = (run: string, reason: string | null, worker: string) => {
    const id = randomUUID();
    if (reason) runWorkers.push({ run, worker });
    // Zero, a few kobo to share over many projects, and ordinary pay.
    const cost = chance(0.05) ? 0 : chance(0.15) ? 1 + upTo(20) : 1 + upTo(30_000_000);
    slips.push({ id, run, worker, cost });
    return id;
  };
  const name = (run: string, slip: string, d: Day, stands: boolean) => {
    if (stands) d.named = true;
    sources.push({
      run,
      slip,
      worker: d.worker,
      kind: "timesheet_line",
      id: d.id,
      d: d.date,
      stands,
    });
  };
  const paySlips = (cycle: number, run: string, who: readonly string[], stands: boolean) => {
    for (const worker of who) {
      const slip = addSlip(run, null, worker);
      for (const d of days) {
        if (d.worker !== worker || !d.approved || d.named || d.cycle > cycle) continue;
        const own = d.cycle === cycle;
        // The engine names a daily or hourly day it pays, and only some of a monthly worker's.
        const p = d.type === "monthly" ? (own ? 0.15 : 0.05) : own ? 0.8 : 0.5;
        if (chance(p)) name(run, slip, d, stands);
      }
    }
  };
  for (const cycle of starts.keys()) {
    const inRun = workers.filter(() => chance(0.88));
    const fate =
      cycle === 2
        ? "reversed"
        : cycle === 4
          ? "approved"
          : one(["released", "released", "released", "reversed", "approved"]);
    if (fate === "reversed") paySlips(cycle, addRun(cycle, null, reversed), inRun, false);
    paySlips(
      cycle,
      addRun(cycle, null, fate === "approved" ? approvedOnly : released),
      inRun,
      true,
    );
    const missed = workers.filter((w) => !inRun.includes(w));
    for (const [reason, who] of [
      ["missed_worker", missed.filter(() => chance(0.7))],
      ["final_pay", workers.filter(() => chance(0.2))],
      ["correction", workers.filter(() => chance(0.25))],
      ["one_off", workers.filter(() => chance(0.25))],
    ] as const) {
      if (who.length === 0) continue;
      const run = addRun(cycle, reason, chance(0.85) ? released : approvedOnly);
      for (const worker of who) {
        const slip = addSlip(run, reason, worker);
        if (reason === "one_off" || chance(0.5)) {
          sources.push({
            run,
            slip,
            worker,
            kind: "adjustment",
            id: randomUUID(),
            d: starts[cycle]!.s,
            stands: true,
          });
          continue;
        }
        const late = days.filter(
          (d) => d.worker === worker && d.approved && !d.named && d.cycle <= cycle,
        );
        for (const d of late) if (chance(0.3)) name(run, slip, d, true);
      }
    }
  }
  // A reversed run first: the period's next regular run can't stand beside it until it is.
  const of = <T extends { run: string }>(rows: readonly T[], ids: readonly string[]) =>
    rows.filter((r) => ids.includes(r.run));
  const standing = [...released, ...approvedOnly];
  for (const ids of [reversed, standing]) {
    await writeRuns(org, claims, {
      runs: runs.filter((r) => ids.includes(r.id)),
      workers: of(runWorkers, ids),
      slips: of(slips, ids),
      sources: of(sources, ids),
      status: (id) =>
        reversed.includes(id) ? "reversed" : released.includes(id) ? "released" : "approved",
    });
  }

  // Budgets: up to three versions a line, approved, rejected or waiting, some taken out.
  const author = randomUUID();
  const budget: Record<string, unknown>[] = [];
  const decisions: Record<string, unknown>[] = [];
  for (let n = 0; n < 20; n++) {
    const line = randomUUID();
    const project = one(projects);
    const versions = 1 + upTo(3);
    for (let version = 1; version <= versions; version++) {
      const id = version === 1 ? line : randomUUID();
      budget.push({
        ...base,
        id,
        project_id: project,
        line_id: line,
        version,
        category: "labour",
        description: "Made up",
        amount_kobo: 1 + upTo(50_000_000),
        currency: "NGN",
        removed: version === 3 && chance(0.5),
        reason: version > 1 ? "Changed" : null,
        created_by: author,
        created_at: "2026-01-01",
      });
      if (chance(0.75)) {
        const decision = chance(0.75) ? "approved" : "rejected";
        decisions.push({
          project,
          id,
          decision,
          reason: decision === "rejected" ? "Not now" : null,
        });
      }
    }
  }
  const category = randomUUID();
  await insert("cost_categories", [
    {
      ...base,
      id: category,
      name: "Made up",
      kind: "direct",
      status: "active",
      created_at: "2026-01-01",
      updated_at: "2026-01-01",
    },
  ]);
  const costs = Array.from({ length: 40 }, () => {
    const schedule = one(["one_off", "recurring_monthly", "spread"]);
    const month = `${one(starts).s.slice(0, 7)}-01`;
    return {
      ...base,
      id: randomUUID(),
      category_id: category,
      amount_kobo: 1 + upTo(20_000_000),
      currency: "NGN",
      entry_date: month,
      schedule,
      start_month: month,
      end_month: null,
      spread_months: schedule === "spread" ? 1 + upTo(12) : null,
      tag_kind: "overhead",
      rebillable: false,
      description: "Made up",
      created_by: author,
      created_at: "2026-01-01",
      project_id: chance(0.85) ? one(projects) : null,
    };
  });
  await insert("cost_entries", costs);
  return { budget, decisions };
}

interface RunRows {
  runs: readonly Run[];
  workers: readonly { run: string; worker: string }[];
  slips: readonly { id: string; run: string; worker: string; cost: number }[];
  sources: readonly Source[];
  status: (id: string) => "reversed" | "approved" | "released";
}

/** Runs as drafts, what hangs on them, then where each run got to. */
async function writeRuns(org: string, claims: string, rows: RunRows) {
  const [prepared, approved] = [randomUUID(), randomUUID()];
  await db.query(
    `insert into public.payroll_runs (id, organisation_id, kind, status, period_start, period_end,
       pay_date, rule_set_id, prepared_by, off_cycle_reason, off_cycle_note)
     select x.id, $1, case when x.reason is null then 'regular' else 'off_cycle' end, 'draft', x.s,
       x.e, x.e, (select t.id from public.tax_rule_sets t where t.organisation_id = $1), $3,
       x.reason, case when x.reason is not null then 'Made up' end
     from jsonb_to_recordset($2::jsonb) x(id uuid, reason text, s date, e date)`,
    [org, JSON.stringify(rows.runs), prepared],
  );
  await db.query(
    `insert into public.payroll_run_workers (organisation_id, run_id, worker_id, created_by)
     select $1, x.run, x.worker, $3 from jsonb_to_recordset($2::jsonb) x(run uuid, worker uuid)`,
    [org, JSON.stringify(rows.workers), prepared],
  );
  await db.query(
    `insert into public.payslips (id, organisation_id, run_id, worker_id, gross_kobo, paye_kobo,
       pension_employee_kobo, pension_employer_kobo, nhf_kobo, other_deductions_kobo, net_kobo,
       carried_forward_kobo, nsitf_kobo, itf_kobo, employer_cost_kobo, rule_set_id, employment_type,
       cycle_days, rostered_days, employed_rostered_days, leave_deducted_days, trace, trace_version)
     select x.id, $1, x.run, x.worker, x.cost, 0, 0, 0, 0, 0, x.cost, 0, 0, 0, x.cost,
       r.rule_set_id, 'permanent', 30, 22, 22, 0, '{"trace_version":1,"steps":[]}', 1
     from jsonb_to_recordset($2::jsonb) x(id uuid, run uuid, worker uuid, cost bigint)
     join public.payroll_runs r on r.id = x.run`,
    [org, JSON.stringify(rows.slips)],
  );
  await db.query(
    `insert into public.payslip_sources (organisation_id, run_id, payslip_id, worker_id, source_kind,
       source_id, from_date, to_date, line_positions, stands)
     select $1, x.run, x.slip, x.worker, x.kind, x.id, x.d, x.d, array[1], x.stands
     from jsonb_to_recordset($2::jsonb)
       x(run uuid, slip uuid, worker uuid, kind text, id uuid, d date, stands boolean)`,
    [org, JSON.stringify(rows.sources)],
  );
  // The database walks a run from draft to review to approved, then released or reversed.
  const ids = (status: string) =>
    rows.runs.filter((r) => rows.status(r.id) === status).map((r) => r.id);
  const all = rows.runs.map((r) => r.id);
  await db.query(
    `update public.payroll_runs set status = 'review', submitted_at = now(), submitted_by = $2
     where id = any($1)`,
    [all, prepared],
  );
  await db.query(
    `update public.payroll_runs set status = 'approved', approved_at = now(), approved_by = $2
     where id = any($1)`,
    [all, approved],
  );
  const reversals = await db.query<{ id: string }>(
    `insert into public.payroll_runs (organisation_id, kind, status, period_start, period_end,
       pay_date, rule_set_id, prepared_by, reverses_run_id)
     select organisation_id, 'reversal', 'draft', period_start, period_end, pay_date, rule_set_id,
       $2, id
     from public.payroll_runs where id = any($1) returning id`,
    [ids("reversed"), prepared],
  );
  await db.query(
    `update public.payroll_runs set status = 'review', submitted_at = now(), submitted_by = $2
     where id = any($1)`,
    [reversals.rows.map((r) => r.id), prepared],
  );
  await db.query("update public.payroll_runs set status = 'reversed' where id = any($1)", [
    ids("reversed"),
  ]);
  // The database stamps who released from the signed-in session, so the owner's is lent to it.
  await db.query("select set_config('request.jwt.claims', $1, true)", [claims]);
  await db.query(
    `update public.payroll_runs set status = 'released', released_at = now(), released_by = auth.uid()
     where id = any($1)`,
    [ids("released")],
  );
  await db.query("select set_config('request.jwt.claims', '', true)");
}

describe("project_totals on made-up companies", () => {
  it("never joins row by row, so a company the database has no statistics for is quick too", async () => {
    // 20270110143000: 6 to 24 seconds became 0.3. A later migration that writes one of these again
    // must keep the setting.
    const { rows } = await db.query<{ fn: string; kept: boolean }>(
      `select proname as fn, coalesce('enable_nestloop=off' = any (proconfig), false) as kept
       from pg_proc where pronamespace = 'private'::regnamespace
         and proname in ('payslip_paid_days', 'project_budget', 'project_totals') order by 1`,
    );
    expect(rows).toEqual([
      { fn: "payslip_paid_days", kept: true },
      { fn: "project_budget", kept: true },
      { fn: "project_totals", kept: true },
    ]);
  });

  it.each([13, 1313, 20261222])(
    "answers every project as project_budget does (seed %i)",
    async (seed) => {
      const owner = await createTenantUser("totals-random", `Made Up ${seed}`);
      await useAdvancedProjectTools(owner.orgId);
      await giveRuleSetV1(adminClient(), owner.orgId);
      const { data } = await owner.client.auth.getClaims();
      const claims = JSON.stringify(data!.claims);
      await db.query("begin");
      try {
        await db.query("set local session_replication_role = replica");
        const { budget, decisions } = await makeCompany(owner.orgId, claims, seed);
        await insert("project_budget_lines", budget);
        await db.query(
          `insert into public.project_budget_line_decisions (organisation_id, project_id,
             budget_line_id, decision, reason, decided_by)
           select $1, x.project, x.id, x.decision, x.reason, $3
           from jsonb_to_recordset($2::jsonb) x(project uuid, id uuid, decision text, reason text)`,
          [owner.orgId, JSON.stringify(decisions), owner.id],
        );
        await db.query("commit");
      } catch (error) {
        await db.query("rollback");
        throw error;
      }

      // The company holds each case worth comparing, or agreeing would prove little.
      const { rows } = await db.query<Record<string, number>>(
        `with pd as materialized (
           select * from private.payslip_paid_days($1,
             (date_trunc('month', private.org_today($1)) + interval '1 month - 1 day')::date)
         ),
         slips as (
           select payslip_id, basis, count(distinct project_id) as projects from pd group by 1, 2
         )
         select
           (select count(*) from slips where projects >= 4)::int as "over many projects",
           (select count(*) from slips where basis = 'period')::int as "with no day of its own",
           (select count(*) from slips where basis = 'none')::int as "with no day at all",
           (select count(*) from public.payslip_sources s join public.payroll_runs r on r.id = s.run_id
             where s.organisation_id = $1 and r.status = 'released' and s.from_date < r.period_start
             )::int as "late days paid later",
           (select count(distinct r.off_cycle_reason) from public.payroll_runs r
             where r.organisation_id = $1 and r.status = 'released')::int as "off-cycle kinds",
           (select count(*) from public.payroll_runs r
             where r.organisation_id = $1 and r.status = 'reversed')::int as "reversed runs"`,
        [owner.orgId],
      );
      for (const [what, n] of Object.entries(rows[0]!)) {
        expect(n, `payslips or runs: ${what}`).toBeGreaterThan(what === "off-cycle kinds" ? 3 : 0);
      }

      expect(await expectTotalsMatchBudgets(owner.client, db, owner.orgId)).toBe(PROJECTS);
      const totals = await loadProjectTotals(owner.client, owner.orgId);
      const every = [...totals.projects.values()];
      expect(every.some((t) => t.labourKobo! > 0n && t.labourMinutesWaiting > 0)).toBe(true);
      expect(every.some((t) => t.budgetKobo > 0n && t.budgetWaiting > 0)).toBe(true);
    },
    60_000,
  );
});
