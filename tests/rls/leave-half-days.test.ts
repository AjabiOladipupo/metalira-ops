/**
 * Slice 3.3: half days and leave that builds up (docs/PHASE_12_WAVE_3.md "What 3.3 built").
 * - With the switches off nothing changes: no half days, the whole year's grant, and payroll inputs
 *   with no new keys.
 * - A half day moves the balance by half, keeps the rota shift, and takes half a day's pay.
 * - Monthly leave leaves existing balances alone, builds up to the same total, and lends only up to
 *   the company's cap; leave taken early is shown at final pay.
 *
 * Month-by-month cases run inside a rolled-back transaction with the company's today fixed in
 * March 2027, so they test the same thing on every day of the year.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { sumKobo } from "@/lib/money";
import { computeEarnings, POLICY_DEFAULTS } from "@/lib/payroll/earnings";
import { parsePayrollInputs } from "@/lib/payroll/inputs";

import {
  adminClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  liveClaims,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let hr: TestUser;
let ops: TestUser;
let annual: string;
let maternity: string;
let unpaid: string;

const MARCH = "2027-03-15";

async function raw(sql: string, params: unknown[]) {
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    const out = await db.query(sql, params);
    await db.query("commit");
    return out;
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

async function worker(start = "2025-01-06") {
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: owner.orgId,
      staff_id: `HD-${randomUUID().slice(0, 8)}`,
      first_name: "Musa",
      last_name: "Ibrahim",
      employment_type: "permanent",
      start_date: start,
      tax_state: "Lagos",
    })
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  const rate = await admin.from("pay_rates").insert({
    organisation_id: owner.orgId,
    worker_id: data.id,
    pay_type: "monthly",
    basic_kobo: 10_000_000,
    housing_kobo: 6_000_000,
    transport_kobo: 4_000_000,
    other_allowances_kobo: 0,
    effective_from: start,
  });
  expect(rate.error).toBeNull();
  return data.id;
}

/** Approved leave as the database would hold it, for a pay cycle of 2026. */
async function approved(workerId: string, type: string, date: string, half: string | null) {
  const id = randomUUID();
  await raw(
    `insert into public.leave_requests (id, organisation_id, worker_id, leave_type_id, leave_year,
       start_date, end_date, days, half, status, decided_at)
     values ($1, $2, $3, $4, extract(year from $5::date), $5::date, $5::date, $6, $7, 'approved',
       '2026-08-01')`,
    [id, owner.orgId, workerId, type, date, half ? 0.5 : 1, half],
  );
  await raw(
    `insert into public.leave_request_pay (request_id, organisation_id, pay_percent,
       pay_below_service) values ($1, $2, 0, false)`,
    [id, owner.orgId],
  );
  return id;
}

/** Runs `work` as `user` with the company's today fixed, then rolls everything back. */
async function onDay<T>(
  today: string,
  work: (as: (user: TestUser | null) => Promise<void>) => Promise<T>,
): Promise<T> {
  await db.query("begin");
  try {
    await db.query(
      `create or replace function private.org_today(org uuid) returns date
         language sql stable set search_path = '' as $$ select date '${today}' $$`,
    );
    return await work(async (user) => {
      await db.query("reset role");
      if (!user) return;
      const claims = await liveClaims(db, {
        sub: user.id,
        role: "authenticated",
        amr: [{ method: "password", timestamp: Math.floor(Date.now() / 1000) }],
      });
      await db.query("select set_config('request.jwt.claims', $1, true)", [claims]);
      await db.query("set local role authenticated");
    });
  } finally {
    await db.query("rollback");
  }
}

interface Balance {
  granted: string;
  balance: string;
  available: string;
  to_come: string;
}

async function balanceOf(workerId: string, year = 2027): Promise<Balance> {
  const { rows } = await db.query<Balance>(
    `select granted, balance, available, to_come from public.leave_balances($1, $2, array[$3::uuid])
      where leave_type_id = $4`,
    [owner.orgId, year, workerId, annual],
  );
  return rows[0]!;
}

/** The code the database refuses `sql` with, keeping the transaction usable. */
async function refused(sql: string, params: unknown[]): Promise<string | undefined> {
  await db.query("savepoint s");
  try {
    await db.query(sql, params);
    await db.query("release savepoint s");
    return undefined;
  } catch (error) {
    await db.query("rollback to savepoint s");
    return (error as { code?: string }).code;
  }
}

const rules = (half: boolean, accrual: string, borrow: number | null = null) =>
  db.query("select public.set_leave_rules($1, $2, $3, $4)", [owner.orgId, half, accrual, borrow]);

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("hd-owner", "Half Day Org");
  hr = await createTestUser("hd-hr");
  ops = await createTestUser("hd-ops");
  for (const [user, role] of [
    [hr, "hr"],
    [ops, "ops_manager"],
  ] as const) {
    const { error } = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: user.id,
      role,
    });
    expect(error).toBeNull();
  }
  const preset = await owner.client.rpc("apply_leave_preset", {
    p_organisation_id: owner.orgId,
    p_preset: "B",
  });
  expect(preset.error).toBeNull();
  const types = await admin
    .from("leave_types")
    .select("id, code, counting")
    .eq("organisation_id", owner.orgId);
  annual = types.data!.find((t) => t.code === "annual")!.id;
  maternity = types.data!.find((t) => t.counting === "calendar_days")!.id;
  unpaid = randomUUID();
  await raw(
    `insert into public.leave_types (id, organisation_id, code, name, counting, paid)
     values ($1, $2, 'custom_unpaid', 'Unpaid', 'working_days', false)`,
    [unpaid, owner.orgId],
  );
});

afterAll(async () => {
  await db?.end();
});

describe("the leave rules", () => {
  it("are changed by the owner, an admin or HR only, and are off to begin with", async () => {
    const row = await admin
      .from("organisations")
      .select("leave_half_days, leave_accrual, leave_borrow_days")
      .eq("id", owner.orgId)
      .single();
    expect(row.data).toEqual({
      leave_half_days: false,
      leave_accrual: "yearly",
      leave_borrow_days: null,
    });
    const no = await ops.client.rpc("set_leave_rules", {
      p_organisation_id: owner.orgId,
      p_half_days: true,
      p_accrual: "monthly",
    });
    expect(no.error?.code).toBe("42501");
    const direct = await owner.client
      .from("organisations")
      .update({ leave_accrual: "monthly" })
      .eq("id", owner.orgId);
    expect(direct.error?.code).toBe("42501");
  });
});

describe("the leave rules through Lira or from another company", () => {
  it("are refused", async () => {
    const other = await createTenantUser("hd-other", "Another Half Day Org");
    const theirs = await other.client.rpc("set_leave_rules", {
      p_organisation_id: owner.orgId,
      p_half_days: true,
      p_accrual: "monthly",
    });
    expect(theirs.error?.code).toBe("42501");
    await onDay(MARCH, async (as) => {
      await as(owner);
      await db.query("select set_config('metalira.audit_channel', 'lira', true)");
      expect(
        await refused("select public.set_leave_rules($1, true, 'monthly', null)", [owner.orgId]),
      ).toBe("MLHF0");
    });
  });
});

describe("a timesheet day with half-day leave", () => {
  it("is never filled or adjusted by Lira's cards", async () => {
    const id = await worker();
    await approved(id, annual, "2026-10-06", "morning");
    const line = randomUUID();
    await raw(
      `insert into public.timesheet_lines (id, organisation_id, worker_id, work_date, status)
       values ($1, $2, $3, '2026-10-06', 'pending')`,
      [line, owner.orgId, id],
    );
    const pinned = {
      status: "pending",
      scheduled_minutes: 0,
      worked_minutes: 0,
      ot_minutes: 0,
      needs_review: false,
      exceptions: [],
      in_punch_id: null,
      out_punch_id: null,
      shift_assignment_id: null,
      post_id: null,
    };
    for (const kind of ["fill", "adjust", "adjust_approve"]) {
      const out = await owner.client.rpc("lira_fill_approve_day", {
        p_organisation_id: owner.orgId,
        p_line_id: line,
        p_kind: kind,
        p_minutes: 480,
        p_pinned: pinned,
        p_reason: "Filled",
        p_approve_reason: "Approved",
      });
      expect(out.error?.message).toContain("Half-day leave");
    }
    const seen = await ops.client.rpc("half_leave_days", {
      p_organisation_id: owner.orgId,
      p_from: "2026-10-01",
      p_to: "2026-10-31",
    });
    expect(seen.data).toContainEqual({ worker_id: id, leave_date: "2026-10-06" });
  });
});

describe("half days", () => {
  it("are refused while off, and need one date of a working-day type", async () => {
    await onDay(MARCH, async (as) => {
      const id = await workerLogin();
      const ask = (type: string, from: string, to: string) =>
        refused("select public.request_leave($1, $2, $3, $4, null, 'morning')", [
          owner.orgId,
          type,
          from,
          to,
        ]);
      await as(id.user);
      expect(await ask(annual, "2027-04-05", "2027-04-05")).toBe("MLHF1");
      await as(hr);
      await rules(true, "yearly");
      await as(id.user);
      expect(await ask(annual, "2027-04-05", "2027-04-06")).toBe("MLHF2");
      expect(await ask(maternity, "2027-04-05", "2027-04-05")).toBe("MLHF3");
      expect(await ask(annual, "2027-04-05", "2027-04-05")).toBeUndefined();
    });
  });

  it("move the balance by half, keep the shift and give the half back on cancel", async () => {
    await onDay(MARCH, async (as) => {
      const me = await workerLogin();
      await as(hr);
      await rules(true, "yearly");
      const before = await balanceOf(me.workerId);

      await as(me.user);
      const asked = await db.query<{ r: { id: string; days: number } }>(
        "select public.request_leave($1, $2, '2027-04-05', '2027-04-05', null, 'afternoon') as r",
        [owner.orgId, annual],
      );
      expect(asked.rows[0]!.r.days).toBe(0.5);
      const request = asked.rows[0]!.r.id;

      await as(owner);
      expect(Number((await balanceOf(me.workerId)).available)).toBe(Number(before.balance) - 0.5);
      await db.query("select public.decide_leave_line_manager($1, $2, 'approved')", [
        owner.orgId,
        request,
      ]);
      await db.query("select public.decide_leave_hr($1, $2, 'approved')", [owner.orgId, request]);
      expect(Number((await balanceOf(me.workerId)).balance)).toBe(Number(before.balance) - 0.5);
      const leave = await db.query(
        "select half from public.roster_leave($1, '2027-04-01', '2027-04-30') where worker_id = $2",
        [owner.orgId, me.workerId],
      );
      expect(leave.rows).toEqual([{ half: "afternoon" }]);

      await db.query("select public.cancel_leave_request($1, $2, 'Plans changed')", [
        owner.orgId,
        request,
      ]);
      expect(Number((await balanceOf(me.workerId)).balance)).toBe(Number(before.balance));
    });
  });

  it("take half a day's pay, and add nothing to payroll inputs for whole days", async () => {
    const whole = await worker();
    const half = await worker();
    await approved(whole, unpaid, "2026-10-06", null);
    await approved(half, unpaid, "2026-10-06", "morning");
    const { data, error } = await hr.client.rpc("payroll_inputs", {
      p_organisation_id: owner.orgId,
      p_period_start: "2026-09-20",
      p_worker_ids: [whole, half],
    });
    expect(error).toBeNull();
    const rows = (data as { workers: { worker_id: string; leave: object[] }[] }).workers;
    expect(Object.keys(rows.find((w) => w.worker_id === whole)!.leave[0]!)).not.toContain("half");
    expect(rows.find((w) => w.worker_id === half)!.leave[0]).toMatchObject({ half: true });
    const source = await db.query<{ ok: boolean }>(
      `select bool_and(prosrc not like '%half is not null%') as ok from pg_proc
        where proname in ('payroll_leave_corrections', 'leave_arrears_extras')`,
    );
    expect(source.rows[0]!.ok).toBe(true);

    const inputs = parsePayrollInputs(data);
    const pay = (id: string) => {
      const r = computeEarnings(
        {
          period: inputs.period,
          holidays: inputs.holidays,
          defaultWorkDays: inputs.organisation.defaultWorkDays,
          worker: inputs.workers.find((w) => w.workerId === id)!,
        },
        {
          standardShiftMinutes: inputs.organisation.standardShiftMinutes,
          hourlyRateDivisorDays: inputs.organisation.hourlyRateDivisorDays,
          workDaysPerWeek: inputs.organisation.workDaysPerWeek,
          ...POLICY_DEFAULTS,
        },
      );
      return { gross: sumKobo(r.lines.map((l) => l.amountKobo)), days: r.days };
    };
    const rostered = BigInt(pay(whole).days.rostered);
    expect(pay(whole).days.leaveDeducted).toBe(1);
    expect(pay(half).days.leaveDeducted).toBe(0.5);
    // ₦200,000 a month: a day and half a day over the cycle's rostered days, each rounded once.
    const month = 20_000_000n;
    expect(pay(whole).gross).toBe(month - (2n * month + rostered) / (2n * rostered));
    expect(pay(half).gross).toBe(month - (month + rostered) / (2n * rostered));
  });
});

describe("leave that builds up", () => {
  it("adds up month by month to exactly the year's figure", async () => {
    const { rows } = await db.query<{ bad: string }>(
      `with cases as (
         select total, start::date as start
         from generate_series(0, 60) total,
           unnest(array['2025-06-01','2027-01-01','2027-03-31','2027-07-15','2027-12-31']) start
       )
       select count(*) as bad from cases c where
         private.leave_earned_by(c.total, c.start, 2027, '2027-12-31') <> c.total
         or exists (
           select 1 from generate_series(1, 11) m
           where private.leave_earned_by(c.total, c.start, 2027, make_date(2027, m + 1, 1))
             < private.leave_earned_by(c.total, c.start, 2027, make_date(2027, m, 28))
         )`,
    );
    expect(rows[0]!.bad).toBe("0");
  });

  it("leaves existing balances alone and starts with new joiners", async () => {
    const before = await worker();
    await onDay(MARCH, async (as) => {
      await as(hr);
      // Never read yet: switching grants this year the old way first.
      await rules(false, "monthly");
      const old = await balanceOf(before);
      const year = Number(old.granted);
      expect(year).toBeGreaterThan(0);
      expect(Number(old.to_come)).toBe(0);
      await as(null);
      const joiner = await db.query<{ id: string }>(
        `insert into public.workers (organisation_id, staff_id, first_name, last_name,
           employment_type, start_date)
         values ($1, 'HD-JOIN', 'Ada', 'Obi', 'permanent', '2027-01-01') returning id`,
        [owner.orgId],
      );
      await as(hr);
      const mine = await balanceOf(joiner.rows[0]!.id);
      expect(Number(mine.granted)).toBe(Math.floor((year * 3) / 12));
      expect(Number(mine.granted) + Number(mine.to_come)).toBe(year);
      // Switching back changes nothing for a year already started.
      await rules(false, "yearly");
      expect(await balanceOf(joiner.rows[0]!.id)).toEqual(mine);
    });
  });

  it("books up to what will be earned, plus the company's cap, and shows what was taken early", async () => {
    await onDay(MARCH, async (as) => {
      await as(hr);
      await rules(false, "monthly");
      const me = await workerLogin("2027-01-04");
      await as(me.user);
      const year = await (async () => {
        await as(hr);
        const b = await balanceOf(me.workerId);
        return Number(b.granted) + Number(b.to_come);
      })();
      const byApril = Math.floor((year * 4) / 12);
      // Working days from Monday 5 April 2027: one more than will be earned by then.
      const last = async (days: number) => {
        await as(null);
        const { rows } = await db.query<{ d: string }>(
          `select d::date::text as d from generate_series('2027-04-05'::date, '2027-06-30', '1 day') d
            where extract(isodow from d) < 6 order by d offset $1 limit 1`,
          [days - 1],
        );
        await as(me.user);
        return rows[0]!.d;
      };
      const ask = async (days: number) =>
        refused("select public.request_leave($1, $2, '2027-04-05', $3)", [
          owner.orgId,
          annual,
          await last(days),
        ]);
      expect(await ask(byApril + 1)).toBe("MLLQ2");
      await as(hr);
      await rules(false, "monthly", 3);
      await as(me.user);
      expect(await ask(byApril + 4)).toBe("MLLQ2");
      expect(await ask(byApril + 3)).toBeUndefined();

      // Approve it, then look at leaving on 30 April: days taken early are shown to HR.
      const request = await db.query<{ id: string }>(
        "select id from public.leave_requests where worker_id = $1",
        [me.workerId],
      );
      await as(owner);
      await db.query("select public.decide_leave_line_manager($1, $2, 'approved')", [
        owner.orgId,
        request.rows[0]!.id,
      ]);
      await db.query("select public.decide_leave_hr($1, $2, 'approved')", [
        owner.orgId,
        request.rows[0]!.id,
      ]);
      await as(null);
      const lieu = await db.query<{ r: { days: number; borrowed_days?: number } }>(
        "select private.payroll_leave_in_lieu($1, $2, '2027-01-04', '2027-04-30', null) as r",
        [owner.orgId, me.workerId],
      );
      expect(lieu.rows[0]!.r.borrowed_days).toBe(3);
      expect(lieu.rows[0]!.r.days).toBe(0);
      // A last day inside the leave counts only the days up to it.
      const early = await db.query<{ r: { borrowed_days?: number } }>(
        "select private.payroll_leave_in_lieu($1, $2, '2027-01-04', '2027-04-07', null) as r",
        [owner.orgId, me.workerId],
      );
      expect(early.rows[0]!.r.borrowed_days ?? 0).toBeLessThan(3);
    });
  });
});

/** A worker with a login of their own, made inside the open transaction. */
async function workerLogin(start = "2025-01-06") {
  await db.query("reset role");
  const user = await createTestUser("hd-worker");
  const { rows } = await db.query<{ id: string }>(
    `insert into public.workers (organisation_id, staff_id, first_name, last_name,
       employment_type, start_date)
     values ($1, $2, 'Musa', 'Ibrahim', 'permanent', $3) returning id`,
    [owner.orgId, `HD-${randomUUID().slice(0, 8)}`, start],
  );
  const workerId = rows[0]!.id;
  await db.query(
    `insert into public.memberships (organisation_id, user_id, role, worker_id)
     values ($1, $2, 'worker', $3)`,
    [owner.orgId, user.id, workerId],
  );
  return { user: { ...user }, workerId };
}
