/**
 * Slice PE.1, money re-review M1 and M2 (4 Dec 2026): the SQL half of the worker's pay estimate
 * (`public.my_pay_estimate_inputs`) against the real database, each in its own company.
 *
 * "Today" is fixed per call: inside one rolled-back transaction `private.org_today` returns the
 * date the case needs, then the read runs as the authenticated role with the worker's claims.
 * Pay calendar: the 20th to the 19th, paid on the 25th (the defaults), so on 5 Nov 2026 the cycle
 * is 20 Oct to 19 Nov and the one before (20 Sep to 19 Oct) was paid on 25 Oct.
 *
 * - M1: a saved draft regular run of the cycle (an arrears day from a posted cycle and paid leave)
 *   is passed to the run's reads, so the estimate is the payslip the run saved.
 * - The carried deduction: the posted regular run just before, with and without the worker's
 *   payslip (then their own latest posted final-pay payslip); a run in review is not a source.
 * - Approved payslips not yet released: one total, and only those after the opening balance.
 * - A draft final-pay run of the cycle holding the worker: "being prepared".
 * - Money review L5: the cycle before stays on the card until its pay day.
 * - Earlier cycles' days still waiting, in a posted and an unposted cycle, are counted.
 * - Money re-review M3: `carry_slips` (the carried overpayment parts for the 3-month window) is
 *   exactly what the run's loadCarryLotSlips reads for the worker, and empty with nothing carried.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { estimatePay } from "@/lib/payroll/pay-estimate";
import { runMutation } from "@/server/identity/mutate";
import { loadCarryLotSlips } from "@/server/payroll/overpayment-carry";
import { approveRunSpec, createRunSpec } from "@/server/payroll/runs";
import type { Database } from "@/types/db";

import { addPayrollWorker, giveRuleSetV1 } from "./helpers/payroll";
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
  liveClaims,
} from "./helpers/supabase";

type Role = Database["public"]["Enums"]["membership_role"];

let admin: Client;
let db: pg.Client;

const SEP = { start: "2026-08-20", end: "2026-09-19", pay: "2026-09-25" };
const OCT = { start: "2026-09-20", end: "2026-10-19", pay: "2026-10-25" };
const NOV = { start: "2026-10-20", end: "2026-11-19", pay: "2026-11-25" };

interface Company {
  owner: TenantUser;
  ruleSetId: string;
  worker: string;
  user: TestUser;
}

/**
 * Writes rows as the database owner with the tables' own guards off (the runs and payslips here
 * stand in for ones the real functions made; only what the read takes from them matters).
 */
const GUARDED = [
  "public.payroll_runs",
  "public.payslips",
  "public.payroll_run_workers",
  "public.payroll_opening_balances",
  "public.payslip_lines",
  "public.payslip_sources",
  "public.payroll_adjustments",
];

const ENABLE: Record<string, string> = {
  A: "enable always",
  O: "enable",
  R: "enable replica",
  D: "disable",
};

async function sql(text: string, params: unknown[] = []) {
  const triggers = `select tgrelid::regclass::text as t, tgname, tgenabled
    from pg_trigger where not tgisinternal and tgrelid = any($1::regclass[])
    order by 1, 2`;
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    const before = (
      await db.query<{ t: string; tgname: string; tgenabled: string }>(triggers, [GUARDED])
    ).rows;
    for (const t of GUARDED) await db.query(`alter table ${t} disable trigger user`);
    const out = await db.query(text, params);
    // Each trigger back exactly as it was (an always trigger stays always), in this transaction.
    for (const r of before) {
      await db.query(`alter table ${r.t} ${ENABLE[r.tgenabled]} trigger "${r.tgname}"`);
    }
    const after = (await db.query(triggers, [GUARDED])).rows;
    expect(after).toEqual(before);
    await db.query("commit");
    return out;
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

async function company(name: string): Promise<Company> {
  const owner = await createTenantUser(`pes-${name}`, `Pay Estimate ${name}`);
  await giveRuleSetV1(admin, owner.orgId);
  const { data: sets } = await admin
    .from("tax_rule_sets")
    .select("id")
    .eq("organisation_id", owner.orgId)
    .limit(1);
  const { workerId } = await addPayrollWorker(admin, owner.orgId);
  const user = await createTestUser(`pes-${name}-w`);
  const { error } = await insertMembership(admin, {
    organisation_id: owner.orgId,
    user_id: user.id,
    role: "worker",
    worker_id: workerId,
  });
  expect(error).toBeNull();
  return { owner, ruleSetId: sets![0]!.id, worker: workerId, user };
}

async function run(
  c: Company,
  o: {
    kind?: string;
    status: string;
    period: { start: string; end: string; pay: string };
    reason?: string;
    payDate?: string;
  },
): Promise<string> {
  const id = randomUUID();
  await sql(
    `insert into public.payroll_runs (id, organisation_id, kind, status, period_start, period_end,
       pay_date, rule_set_id, prepared_by, off_cycle_reason, off_cycle_note, submitted_at,
       submitted_by, approved_at, approved_by, released_at, released_by)
     values ($1, $2, $3, $4::text, $5, $6, $7, $8, $9::uuid, $10::text,
       case when $10::text is not null then 'Test' end,
       case when $4::text <> 'draft' then now() end,
       case when $4::text <> 'draft' then $9::uuid end,
       case when $4::text in ('approved', 'released', 'reversed') then now() end,
       case when $4::text in ('approved', 'released', 'reversed') then $11::uuid end,
       case when $4::text = 'released' then now() end,
       case when $4::text = 'released' then $11::uuid end)`,
    [
      id,
      c.owner.orgId,
      o.kind ?? "regular",
      o.status,
      o.period.start,
      o.period.end,
      o.payDate ?? o.period.pay,
      c.ruleSetId,
      c.owner.id,
      o.reason ?? null,
      // Another person approves and releases (the two-person checks).
      c.user.id,
    ],
  );
  return id;
}

async function slip(
  c: Company,
  runId: string,
  o: { gross?: number; paye?: number; carried?: number; trace?: unknown } = {},
): Promise<string> {
  const gross = o.gross ?? 0;
  const paye = o.paye ?? 0;
  const id = randomUUID();
  await sql(
    `insert into public.payslips (id, organisation_id, run_id, worker_id, gross_kobo, paye_kobo,
       pension_employee_kobo, pension_employer_kobo, nhf_kobo, other_deductions_kobo, net_kobo,
       carried_forward_kobo, nsitf_kobo, itf_kobo, employer_cost_kobo, rule_set_id,
       employment_type, cycle_days, rostered_days, employed_rostered_days, leave_deducted_days,
       trace, trace_version)
     values ($8, $1, $2, $3, $4::bigint, $5::bigint, 0, 0, 0, 0, $4::bigint - $5::bigint, $6,
       0, 0, $4::bigint, $7, 'permanent', 30, 21, 21, 0, $9::jsonb, 1)`,
    [
      c.owner.orgId,
      runId,
      c.worker,
      gross,
      paye,
      o.carried ?? 0,
      c.ruleSetId,
      id,
      JSON.stringify(o.trace ?? { trace_version: 1, steps: [] }),
    ],
  );
  return id;
}

/** The worker's own read, as if today were `today` in the company. */
async function estimateAt(c: Company, today: string): Promise<Record<string, unknown>> {
  await db.query("begin");
  try {
    await db.query(`
      create or replace function private.org_today(org uuid) returns date
      language sql stable security definer set search_path = '' as $f$
        select date '${today}'
      $f$`);
    await db.query("select set_config('request.jwt.claims', $1, true)", [
      await liveClaims(db, {
        sub: c.user.id,
        role: "authenticated",
        app_metadata: { login: "worker" },
      }),
    ]);
    await db.query("set local role authenticated");
    const { rows } = await db.query<{ r: Record<string, unknown> }>(
      "select public.my_pay_estimate_inputs($1) as r",
      [c.owner.orgId],
    );
    return rows[0]!.r;
  } finally {
    await db.query("rollback");
  }
}

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  admin = adminClient();
  db = await pgClient();
});

afterAll(async () => {
  await db?.end();
});

describe("the carried deduction (money re-review M2)", () => {
  it("comes from the worker's payslip on the posted regular run just before", async () => {
    const c = await company("carry-a");
    await slip(c, await run(c, { status: "approved", period: OCT }), { carried: 500_000 });
    expect((await estimateAt(c, "2026-11-05")).carried_kobo).toBe("500000");
  });

  it("falls back to their own latest posted final-pay payslip when that run doesn't hold them", async () => {
    const c = await company("carry-b");
    await run(c, { status: "released", period: OCT });
    const finalPay = await run(c, {
      kind: "off_cycle",
      status: "approved",
      period: OCT,
      reason: "final_pay",
      payDate: "2026-10-10",
    });
    await slip(c, finalPay, { carried: 300_000 });
    expect((await estimateAt(c, "2026-11-05")).carried_kobo).toBe("300000");
  });

  it("never takes a run in review", async () => {
    const c = await company("carry-c");
    await slip(c, await run(c, { status: "review", period: OCT }), { carried: 700_000 });
    expect((await estimateAt(c, "2026-11-05")).carried_kobo).toBe("0");
  });
});

describe("approved payslips not yet released (money re-review M2)", () => {
  it("count inside one total, and only after the opening balance once there is one", async () => {
    const c = await company("ytd");
    await slip(
      c,
      await run(c, {
        kind: "off_cycle",
        status: "approved",
        period: { start: "2026-02-20", end: "2026-03-19", pay: "2026-03-25" },
        reason: "one_off",
      }),
      { gross: 1_000_000, paye: 50_000 },
    );
    await slip(c, await run(c, { status: "approved", period: SEP }), {
      gross: 2_000_000,
      paye: 100_000,
    });
    const before = (await estimateAt(c, "2026-11-05")).unreleased_ytd as Record<string, unknown>;
    expect(before).toMatchObject({ count: 2, gross_kobo: "3000000", paye_kobo: "150000" });

    // An opening balance to the end of April: only September's approved payslip counts after it.
    await sql(
      `insert into public.payroll_opening_balances (organisation_id, worker_id, tax_year,
         as_of_month, ytd_gross_kobo, ytd_chargeable_kobo, ytd_paye_kobo, ytd_pension_kobo,
         reason, created_by)
       values ($1, $2, 2026, '2026-04-01', 4000000, 3000000, 200000, 0, 'Earlier payroll', $3)`,
      [c.owner.orgId, c.worker, c.owner.id],
    );
    const after = (await estimateAt(c, "2026-11-05")).unreleased_ytd as Record<string, unknown>;
    expect(after).toMatchObject({ count: 1, gross_kobo: "2000000", paye_kobo: "100000" });
    expect(after.latest_pay_date).toBe(SEP.pay);
  });
});

describe("the card's state and cycle (money re-review M2)", () => {
  it("shows 'being prepared' for a draft final-pay run of the cycle holding the worker", async () => {
    const c = await company("prep");
    const finalPay = await run(c, {
      kind: "off_cycle",
      status: "draft",
      period: NOV,
      reason: "final_pay",
      payDate: "2026-11-10",
    });
    await sql(
      `insert into public.payroll_run_workers (organisation_id, run_id, worker_id, created_by)
       values ($1, $2, $3, $4)`,
      [c.owner.orgId, finalPay, c.worker, c.owner.id],
    );
    const raw = await estimateAt(c, "2026-11-05");
    expect(raw.state).toBe("preparing");
    expect(estimatePay(raw).kind).toBe("preparing");
  });

  it("keeps the cycle before until its pay day (money review L5)", async () => {
    const c = await company("l5");
    const period = async (today: string) =>
      ((await estimateAt(c, today)).period as { start: string }).start;
    // 22 Oct: the new cycle has started, but October's pay day (25 Oct) hasn't come.
    expect(await period("2026-10-22")).toBe(OCT.start);
    expect(await period("2026-10-26")).toBe(NOV.start);
    // Released before the pay day: the new cycle at once.
    await slip(c, await run(c, { status: "released", period: OCT }));
    expect(await period("2026-10-22")).toBe(NOV.start);
  });

  it("counts earlier days still waiting in a posted and in an unposted cycle", async () => {
    const c = await company("waiting");
    await run(c, { status: "approved", period: OCT });
    for (const p of [SEP, OCT, NOV]) {
      await sql(
        `insert into public.timesheets (organisation_id, worker_id, period_start, period_end)
         values ($1, $2, $3::date, $4::date)`,
        [c.owner.orgId, c.worker, p.start, p.end],
      );
    }
    for (const day of ["2026-09-01", "2026-10-01", "2026-10-02", "2026-10-27"]) {
      await sql(
        `insert into public.timesheet_lines (organisation_id, timesheet_id, worker_id, work_date,
           no_shift_punch_id, scheduled_minutes, worked_minutes, ot_minutes, status, exceptions)
         select $1, t.id, $2, $3::date, gen_random_uuid(), 0, 480, 0, 'pending', '{}'
         from public.timesheets t
         where t.organisation_id = $1 and t.worker_id = $2
           and $3::date between t.period_start and t.period_end`,
        [c.owner.orgId, c.worker, day],
      );
    }
    const raw = await estimateAt(c, "2026-11-05");
    // 1 Sep (no run: unposted) and 1 and 2 Oct (posted) are earlier; 27 Oct is this cycle's.
    expect(raw.pending_arrears_days).toBe(3);
    expect((raw.pending as unknown[]).length).toBe(1);
  });
});

describe("the cycle's own saved run (money re-review M1)", () => {
  let c: Company;
  let hr: TestUser;
  let finance: TestUser;
  const ctxOf = (user: TestUser, role: Role) => ({
    supabase: user.client,
    userId: user.id,
    organisationId: c.owner.orgId,
    role,
  });

  beforeAll(async () => {
    c = await company("own-run");
    hr = await createTestUser("pes-own-hr");
    finance = await createTestUser("pes-own-fin");
    for (const [u, role] of [
      [hr, "hr"],
      [finance, "finance"],
    ] as const) {
      const { error } = await insertMembership(admin, {
        organisation_id: c.owner.orgId,
        user_id: u.id,
        role,
      });
      expect(error).toBeNull();
    }
  });

  it("gives the payslip a saved draft run holds, arrears day and paid leave included", async () => {
    // A Saturday in October, waiting when October is posted.
    await sql(
      `insert into public.timesheets (organisation_id, worker_id, period_start, period_end)
       values ($1, $2, $3::date, $4::date)`,
      [c.owner.orgId, c.worker, OCT.start, OCT.end],
    );
    const saturday = randomUUID();
    await sql(
      `insert into public.timesheet_lines (id, organisation_id, timesheet_id, worker_id, work_date,
         no_shift_punch_id, scheduled_minutes, worked_minutes, ot_minutes, status, exceptions)
       select $1, $2, t.id, $3, '2026-10-10', gen_random_uuid(), 0, 480, 0, 'pending', '{}'
       from public.timesheets t where t.organisation_id = $2 and t.worker_id = $3`,
      [saturday, c.owner.orgId, c.worker],
    );
    const oct = await runMutation(ctxOf(hr, "hr"), createRunSpec, { periodStart: OCT.start });
    const { data: anomalies } = await admin
      .from("payroll_anomalies")
      .select("id, severity")
      .eq("run_id", oct.runId);
    expect(anomalies!.filter((a) => a.severity === "blocking")).toEqual([]);
    if (anomalies!.length > 0) {
      const ack = await hr.client.rpc("acknowledge_payroll_anomalies", {
        p_organisation_id: c.owner.orgId,
        p_run_id: oct.runId,
        p_anomaly_ids: anomalies!.map((a) => a.id),
      });
      expect(ack.error).toBeNull();
    }
    const sub = await hr.client.rpc("submit_payroll_run", {
      p_organisation_id: c.owner.orgId,
      p_run_id: oct.runId,
    });
    expect(sub.error).toBeNull();
    await runMutation(ctxOf(finance, "finance"), approveRunSpec, { runId: oct.runId });

    // After posting: the Saturday is approved (paid as arrears in November).
    await sql(
      `insert into public.timesheet_decisions (organisation_id, line_id, worker_id, decision,
         actor_id, scheduled_minutes, worked_minutes, late_minutes, early_minutes, ot_minutes,
         exceptions, needs_review)
       select organisation_id, id, worker_id, 'approved', $2, scheduled_minutes, worked_minutes,
              late_minutes, early_minutes, ot_minutes, exceptions, needs_review
       from public.timesheet_lines where id = $1`,
      [saturday, c.owner.id],
    );
    await sql(
      "update public.timesheet_lines set status = 'approved', decided_at = now() where id = $1",
      [saturday],
    );
    // Paid leave in November, approved.
    const typeId = randomUUID();
    await sql(
      `insert into public.leave_types (id, organisation_id, code, name, counting, paid)
       values ($1, $2, 'annual_pe', 'Annual', 'working_days', true)`,
      [typeId, c.owner.orgId],
    );
    const leaveId = randomUUID();
    await sql(
      `insert into public.leave_requests (id, organisation_id, worker_id, leave_type_id, leave_year,
         start_date, end_date, days, status, decided_at)
       values ($1, $2, $3, $4, 2026, '2026-11-02', '2026-11-03', 2, 'approved', now())`,
      [leaveId, c.owner.orgId, c.worker, typeId],
    );
    await sql(
      `insert into public.leave_request_pay (request_id, organisation_id, pay_percent, pay_below_service)
       values ($1, $2, 100, false)`,
      [leaveId, c.owner.orgId],
    );

    // November's regular run, saved as a draft.
    const nov = await runMutation(ctxOf(hr, "hr"), createRunSpec, { periodStart: NOV.start });
    expect(nov.calculated).toBe(true);
    const { data: saved } = await admin
      .from("payslips")
      .select("id, gross_kobo::text, paye_kobo::text, net_kobo::text")
      .eq("run_id", nov.runId)
      .eq("worker_id", c.worker)
      .single();
    const { data: savedLines } = await admin
      .from("payslip_lines")
      .select("code, amount_kobo::text")
      .eq("payslip_id", saved!.id)
      .order("position");
    expect(savedLines!.map((l) => l.code)).toContain("arrears");

    const e = estimatePay(await estimateAt(c, "2026-11-05"));
    expect(e.kind).toBe("estimate");
    if (e.kind !== "estimate") return;
    expect({
      gross: e.payslip.grossKobo.toString(),
      paye: e.payslip.payeKobo.toString(),
      net: e.payslip.netKobo.toString(),
    }).toEqual({ gross: saved!.gross_kobo, paye: saved!.paye_kobo, net: saved!.net_kobo });
    expect(e.payslip.lines.map((l) => ({ code: l.code, amount: l.amountKobo.toString() }))).toEqual(
      savedLines!.map((l) => ({ code: l.code, amount: l.amount_kobo })),
    );
  });
});

describe("the carried overpayment parts (money re-review M3)", () => {
  it("are exactly what the run's loadCarryLotSlips reads, and nothing with nothing carried", async () => {
    const c = await company("lots");
    const JUN = { start: "2026-05-20", end: "2026-06-19", pay: "2026-06-25" };
    // June overpaid the worker.
    const june = await run(c, { status: "released", period: JUN });
    const juneSlip = await slip(c, june);
    // No carry yet: nothing is sent.
    expect((await estimateAt(c, "2026-11-05")).carry_slips).toEqual([]);

    // September deducted ₦3,000 of a ₦6,000 correction of June (line 2), settled ₦200 of an
    // earlier balance (line 1), wrote ₦500 off as outside the window, and carried ₦3,000.
    const sept = await run(c, { status: "released", period: SEP });
    const septSlip = await slip(c, sept, {
      carried: 300_000,
      trace: {
        trace_version: 1,
        steps: [
          { step: "carry_window_passed", value_kobo: "50000" },
          { step: "carry_window_passed", value_kobo: "not a number" },
        ],
      },
    });
    const adjustment = randomUUID();
    await sql(
      `insert into public.payroll_adjustments (id, organisation_id, run_id, worker_id, kind,
         label, amount_kobo, series_id, reason, created_by, corrects_payslip_id, taxable)
       values ($1, $2, $3, $4, 'deduction', 'Overpayment in June', 600000, gen_random_uuid(),
         'Test', $5, $6, false)`,
      [adjustment, c.owner.orgId, sept, c.worker, c.owner.id, juneSlip],
    );
    await sql(
      `insert into public.payslip_lines (organisation_id, payslip_id, run_id, position, code, kind,
         label, amount_kobo, pensionable, taxable)
       values ($1, $2, $3, 1, 'carried_deduction', 'deduction', 'Outstanding', 20000, false, false),
              ($1, $2, $3, 2, 'deduction', 'deduction', 'Overpayment in June', 300000, false, false)`,
      [c.owner.orgId, septSlip, sept],
    );
    await sql(
      `insert into public.payslip_sources (organisation_id, payslip_id, run_id, worker_id,
         source_kind, source_id, from_date, to_date, line_positions)
       values ($1, $2, $3, $4, 'adjustment', $5, '2026-08-20', '2026-09-19', '{2}')`,
      [c.owner.orgId, septSlip, sept, c.worker, adjustment],
    );
    // Not sources: a one-off run and a run in review.
    await slip(
      c,
      await run(c, {
        kind: "off_cycle",
        status: "released",
        period: SEP,
        reason: "one_off",
        payDate: "2026-09-30",
      }),
      { carried: 999_900 },
    );
    await slip(c, await run(c, { status: "review", period: OCT }), { carried: 777_700 });

    const raw = await estimateAt(c, "2026-11-05");
    expect(raw.carried_kobo).toBe("300000");
    expect(raw.carry_slips).toEqual([
      { settled_kobo: "0", written_off_kobo: "0", carried_forward_kobo: "0", corrections: [] },
      {
        settled_kobo: "20000",
        written_off_kobo: "50000",
        carried_forward_kobo: "300000",
        corrections: [{ overpaid_on: "2026-06-25", kobo: "300000" }],
      },
    ]);

    // The run's own loader, as the owner, for the same worker and cycle.
    const lots = await loadCarryLotSlips(
      c.owner.client,
      c.owner.orgId,
      [c.worker],
      NOV.start,
      null,
    );
    const fromRun = (lots.get(c.worker) ?? []).map((l) => ({
      settled_kobo: l.settledKobo.toString(),
      written_off_kobo: l.writtenOffKobo.toString(),
      carried_forward_kobo: l.carriedForwardKobo.toString(),
      corrections: l.corrections.map((x) => ({
        overpaid_on: x.overpaidOn,
        kobo: x.kobo.toString(),
      })),
    }));
    expect(raw.carry_slips).toEqual(fromRun);
    // And the bundle parses.
    expect(estimatePay(raw).kind).toBeDefined();
  });
});
