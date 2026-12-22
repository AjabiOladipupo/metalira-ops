/**
 * Slice 12.10, leave on days with no shift planned (docs/PHASE_12.md "What 12.10 built"), in the
 * database:
 * - the rule is the same in SQL and TypeScript over generated cases;
 * - the owner's cases through the payroll read and the real engine, in kobo, under the old rule and the
 *   new, whether the leave or the shifts came first;
 * - the start date, a late-approved leave across it, balances and the worker's leave form;
 * - the recorded answer: who, which days, the run's inputs, the author never approving, taking it back;
 * - the run's warning: never blocking, and it can be acknowledged.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addDays } from "@/lib/dates";
import { leaveDaysWithoutShift, type NoShiftInput } from "@/lib/leave/no-shift";
import { sumKobo } from "@/lib/money";
import { computeEarnings, POLICY_DEFAULTS } from "@/lib/payroll/earnings";
import { parsePayrollInputs, type PayrollInputs } from "@/lib/payroll/inputs";
import { runMutation } from "@/server/identity/mutate";
import { approveRunSpec, createRunSpec, recalculateRunSpec } from "@/server/payroll/runs";
import type { Database } from "@/types/db";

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

type Role = Database["public"]["Enums"]["membership_role"];

const OCT = { start: "2026-09-20", end: "2026-10-19" };
const NOV = { start: "2026-10-20", end: "2026-11-19" };
const naira = (n: number) => BigInt(Math.round(n * 100));
const dow = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay() || 7;
const dates = (from: string, to: string) => {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
};
const tueSat = (d: string) => dow(d) >= 2 && dow(d) <= 6;
/** 4 on, 4 off: working 6 to 9 October, off 10 to 13. */
const fourFour = (d: string) => {
  const n = Math.round((Date.parse(`${d}T00:00:00Z`) - Date.parse("2026-10-06T00:00:00Z")) / 864e5);
  return ((n % 8) + 8) % 8 < 4;
};

let admin: Client;
let db: pg.Client;

interface Company {
  owner: TenantUser;
  hr: TestUser;
  finance: TestUser;
  site: string;
  types: Record<string, string>;
}
/** The rule from the first day, as a company made after the slice. */
let fresh: Company;
/** A company that was here before: the rule starts on 20 December 2026. */
let older: Company;
let adminUser: TestUser;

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

async function member(orgId: string, user: TestUser, role: Role) {
  const { error } = await insertMembership(admin, {
    organisation_id: orgId,
    user_id: user.id,
    role,
  });
  expect(error).toBeNull();
}

async function company(label: string): Promise<Company> {
  const owner = await createTenantUser(`${label}-owner`, `No Shift ${label}`);
  const hr = await createTestUser(`${label}-hr`, "Oluwaseun Adeyemi");
  const finance = await createTestUser(`${label}-finance`, "Adaeze Okafor");
  await member(owner.orgId, hr, "hr");
  await member(owner.orgId, finance, "finance");
  const client = randomUUID();
  const site = randomUUID();
  await raw(
    "insert into public.clients (id, organisation_id, name) values ($1, $2, 'Harbour Freight')",
    [client, owner.orgId],
  );
  await raw(
    `insert into public.sites (id, organisation_id, client_id, kind, name)
     values ($1, $2, $3, 'client', 'North Gate')`,
    [site, owner.orgId, client],
  );
  const types: Record<string, string> = {};
  for (const [key, paid] of [
    ["paid", true],
    ["half", true],
    ["most", true],
    ["unpaid", false],
  ] as const) {
    types[key] = randomUUID();
    await raw(
      `insert into public.leave_types (id, organisation_id, code, name, counting, paid)
       values ($1, $2, $3, $4, 'working_days', $5)`,
      [types[key], owner.orgId, `custom_${key}`, `Leave ${key}`, paid],
    );
  }
  return { owner, hr, finance, site, types };
}

async function worker(c: Company, start = "2025-01-06", end: string | null = null) {
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: c.owner.orgId,
      staff_id: `NS-${randomUUID().slice(0, 8)}`,
      first_name: "Musa",
      last_name: "Ibrahim",
      employment_type: "permanent",
      start_date: start,
      tax_state: "Lagos",
    })
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  const id = data.id;
  const rate = await admin.from("pay_rates").insert({
    organisation_id: c.owner.orgId,
    worker_id: id,
    pay_type: "monthly",
    basic_kobo: 10_000_000,
    housing_kobo: 6_000_000,
    transport_kobo: 4_000_000,
    other_allowances_kobo: 0,
    effective_from: start,
  });
  expect(rate.error).toBeNull();
  if (end)
    await raw("update public.workers set end_date = $2, status = 'ended' where id = $1", [id, end]);
  await raw(
    `insert into public.worker_assignments (organisation_id, worker_id, site_id, effective_from)
     values ($1, $2, $3, $4)`,
    [c.owner.orgId, id, c.site, start],
  );
  return id;
}

async function shifts(
  c: Company,
  workerId: string,
  days: string[],
  off: string[] = [],
  assignedAt = "2026-08-01",
) {
  await raw(
    `insert into public.shift_assignments (organisation_id, shift_id, site_id, shift_date, worker_id,
       starts_at, ends_at, status, removed_reason, removed_at, assigned_at)
     select $1, gen_random_uuid(), $2, d, $3, d + time '08:00', d + time '17:00',
       case when d = any ($5::date[]) then 'removed' else 'assigned' end,
       case when d = any ($5::date[]) then 'on_leave' end,
       case when d = any ($5::date[]) then $6::timestamptz + interval '1 hour' end, $6
     from unnest($4::date[]) d`,
    [c.owner.orgId, c.site, workerId, days, off, assignedAt],
  );
}

const PERCENT: Record<string, number> = { paid: 100, half: 50, most: 75, unpaid: 0 };

async function leave(
  c: Company,
  workerId: string,
  pay: string,
  from: string,
  to: string,
  decidedAt = "2026-08-01",
) {
  const id = randomUUID();
  await raw(
    `insert into public.leave_requests (id, organisation_id, worker_id, leave_type_id, leave_year,
       start_date, end_date, days, status, decided_at)
     values ($1, $2, $3, $4, extract(year from $5::date), $5, $6, 5, 'approved', $7)`,
    [id, c.owner.orgId, workerId, c.types[pay], from, to, decidedAt],
  );
  await raw(
    `insert into public.leave_request_pay (request_id, organisation_id, pay_percent, pay_below_service)
     values ($1, $2, $3, false)`,
    [id, c.owner.orgId, PERCENT[pay]],
  );
  return id;
}

async function read(c: Company, start: string, ids?: string[]): Promise<PayrollInputs> {
  const { data, error } = await c.hr.client.rpc("payroll_inputs", {
    p_organisation_id: c.owner.orgId,
    p_period_start: start,
    ...(ids ? { p_worker_ids: ids } : {}),
  });
  expect(error).toBeNull();
  return parsePayrollInputs(data);
}

function pay(inputs: PayrollInputs, workerId: string) {
  const w = inputs.workers.find((x) => x.workerId === workerId)!;
  const r = computeEarnings(
    {
      period: inputs.period,
      holidays: inputs.holidays,
      defaultWorkDays: inputs.organisation.defaultWorkDays,
      worker: w,
    },
    {
      standardShiftMinutes: inputs.organisation.standardShiftMinutes,
      hourlyRateDivisorDays: inputs.organisation.hourlyRateDivisorDays,
      workDaysPerWeek: inputs.organisation.workDaysPerWeek,
      ...POLICY_DEFAULTS,
    },
  );
  return { gross: sumKobo(r.lines.map((l) => l.amountKobo)), result: r, input: w };
}

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  admin = adminClient();
  db = await pgClient();
  fresh = await company("ns-new");
  older = await company("ns-old");
  adminUser = await createTestUser("ns-admin");
  await member(fresh.owner.orgId, adminUser, "admin");
  await db.query(
    "insert into private.leave_no_shift_starts (organisation_id, starts_on) values ($1, '2026-12-20')",
    [older.owner.orgId],
  );
});

afterAll(async () => {
  await db?.end();
});

// ---------------------------------------------------------------------------------------------

/** A repeatable random number, so a failure is the same case again. */
function random(seed: number) {
  let s = seed;
  return () => {
    s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
}

function generated(seed: number): NoShiftInput {
  const r = random(seed);
  const int = (lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));
  const base = "2026-09-20";
  const near = (lo: number, hi: number) => addDays(base, int(lo, hi));
  const span = (lo: number, hi: number, len: number) => {
    const from = near(lo, hi);
    return { from, to: addDays(from, int(0, len)) };
  };
  const leaves = Array.from({ length: int(1, 3) }, () => span(-30, 40, r() < 0.2 ? 45 : 9));
  const pattern = int(0, 3);
  const week = [1, 2, 3, 4, 5, 6, 7].filter(() => r() < 0.7);
  const cycle = int(2, 9);
  const worked = (d: string, i: number) =>
    pattern === 0
      ? dow(d) >= 2 && dow(d) <= 6
      : pattern === 1
        ? week.includes(dow(d))
        : pattern === 2
          ? i % (cycle * 2) < cycle
          : r() < 0.6;
  const from = near(-110, 0);
  // A third of them end their shifts near a leave, so it runs past the last one or follows it.
  const last = r() < 0.35 ? addDays(leaves[0]!.from, int(-7, 3)) : near(-10, 100);
  const keepOnLeave = r() < 0.3;
  const noise = r() < 0.3 ? 0.04 : 0;
  const on = dates(from, last).filter(
    (d, i) =>
      worked(d, i) !== r() < noise &&
      (keepOnLeave || r() < 0.03 || !leaves.some((l) => l.from <= d && d <= l.to)),
  );
  const rotation =
    r() < 0.35 ? dates(near(-20, 20), near(20, 60)).map((d, i) => [d, i % 8 < 4] as const) : [];
  const inLeave = leaves.flatMap((l) => dates(l.from, l.to));
  const answered = r() < 0.3 ? inLeave.filter(() => r() < 0.4) : [];
  const yes = answered.filter(() => r() < 0.5);
  const start = r() < 0.3 ? near(-40, 15) : "2025-01-06";
  return {
    ...(r() < 0.7 ? { from: OCT.start, to: OCT.end } : span(-10, 30, 40)),
    asked: r() < 0.6 ? leaves : [leaves[0]!],
    leave: r() < 0.85 ? leaves : leaves.slice(1),
    shifts: on,
    holidays: dates(near(-40, 0), near(1, 60)).filter(() => r() < 0.05),
    skip: r() < 0.25 ? [span(-40, 50, 20)] : [],
    rotationOn: rotation.filter(([, w]) => w).map(([d]) => d),
    rotationOff: rotation.filter(([, w]) => !w).map(([d]) => d),
    answeredOn: yes,
    answeredOff: answered.filter((d) => !yes.includes(d)),
    usual: r() < 0.7 ? [1, 2, 3, 4, 5] : [2, 3, 4, 5, 6],
    perWeek: int(4, 6),
    startDate: start,
    endDate: r() < 0.3 ? near(16, 60) : null,
  };
}

describe("the rule in SQL and TypeScript", () => {
  it("gives the same days over 1,500 generated cases, every kind among them", async () => {
    const cases = Array.from({ length: 1500 }, (_, i) => generated(i + 1));
    const { rows } = await db.query<{ i: number; days: unknown }>(
      `select c.i::integer as i, coalesce((
         select jsonb_agg(jsonb_build_object('date', d.day, 'how', d.how, 'working', d.working)
           order by d.day)
         from private.leave_no_shift_days(
           (x ->> 'from')::date, (x ->> 'to')::date,
           private.leave_spans(x -> 'asked'), private.leave_spans(x -> 'leave'),
           private.leave_dates(x -> 'shifts'), private.leave_dates(x -> 'holidays'),
           private.leave_spans(x -> 'skip'), private.leave_dates(x -> 'rotationOn'),
           private.leave_dates(x -> 'rotationOff'), private.leave_dates(x -> 'answeredOn'),
           private.leave_dates(x -> 'answeredOff'),
           array(select u::integer from jsonb_array_elements_text(x -> 'usual') u),
           (x ->> 'perWeek')::integer, (x ->> 'startDate')::date, (x ->> 'endDate')::date
         ) d
       ), '[]'::jsonb) as days
       from jsonb_array_elements($1::jsonb) with ordinality c(x, i) order by c.i`,
      [JSON.stringify(cases)],
    );
    const seen = new Set<string>();
    // Leave past the last shift: decided or asked about, for leavers and with two leaves too.
    const past = { decided: 0, asked: 0, leaver: 0, two: 0 };
    for (const row of rows) {
      const input = cases[row.i - 1]!;
      const ts = leaveDaysWithoutShift(input);
      for (const d of ts) seen.add(`${d.how}:${d.working}`);
      const end = [...input.shifts].sort().at(-1) ?? "";
      const after = ts.filter((d) => d.date > end);
      if (after.some((d) => d.how !== "unclear")) past.decided += 1;
      if (after.some((d) => d.how === "unclear")) past.asked += 1;
      if (after.length > 0 && input.endDate) past.leaver += 1;
      if (after.length > 0 && input.asked.length > 1) past.two += 1;
      expect(row.days, `case ${row.i}`).toEqual(ts);
    }
    expect([...seen].sort()).toEqual([
      "answer:false",
      "answer:true",
      "rotation:false",
      "rotation:true",
      "unclear:false",
      "usual:false",
      "usual:true",
      "weekly:false",
      "weekly:true",
    ]);
    for (const n of Object.values(past)) expect(n).toBeGreaterThan(20);
  });
});

// ---------------------------------------------------------------------------------------------

interface Case {
  name: string;
  start?: string;
  end?: string;
  from: string;
  to: string;
  before: [number, number, number];
  after: [number, number, number];
}

const CASES: Case[] = [
  {
    name: "6 to 10 October",
    from: "2026-10-06",
    to: "2026-10-10",
    before: [200_000, 200_000, 200_000],
    after: [200_000, 175_000, 150_000],
  },
  {
    name: "the whole cycle",
    from: OCT.start,
    to: OCT.end,
    before: [0, 0, 0],
    after: [200_000, 100_000, 0],
  },
  {
    name: "joined 5 October, leave 13 to 17",
    start: "2026-10-05",
    from: "2026-10-13",
    to: "2026-10-17",
    before: [66_666.67, 66_666.67, 66_666.67],
    after: [100_000, 75_000, 50_000],
  },
  {
    name: "joined 12 October, leave 13 to 17",
    start: "2026-10-12",
    from: "2026-10-13",
    to: "2026-10-17",
    before: [0, 0, 0],
    after: [50_000, 25_000, 0],
  },
  {
    name: "left 10 October, leave 29 September to 3 October",
    end: "2026-10-10",
    from: "2026-09-29",
    to: "2026-10-03",
    before: [133_333.33, 133_333.33, 133_333.33],
    after: [150_000, 125_000, 100_000],
  },
  {
    name: "left 10 October on leave from 6 October",
    end: "2026-10-10",
    from: "2026-10-06",
    to: "2026-10-10",
    before: [150_000, 130_000, 110_000],
    after: [150_000, 125_000, 100_000],
  },
];
const PAYS = ["paid", "half", "unpaid"] as const;

/** Someone with the case's leave, and shifts planned after it or before it. */
async function seedCase(c: Company, k: Case, p: string, plannedFirst: boolean) {
  const id = await worker(c, k.start, k.end);
  const planned = dates(k.start ?? "2026-08-20", k.end ?? NOV.end).filter(tueSat);
  const onLeave = planned.filter((d) => d >= k.from && d <= k.to);
  if (plannedFirst) await shifts(c, id, planned, onLeave);
  else
    await shifts(
      c,
      id,
      planned.filter((d) => !onLeave.includes(d)),
    );
  await leave(c, id, p, k.from, k.to);
  return id;
}

describe("the owner's cases through the payroll read and the engine", () => {
  it("pays ₦200,000 a month right, whichever came first, and as before under the old rule", async () => {
    const people: { k: Case; i: number; c: Company; first: boolean; id: string }[] = [];
    for (const k of CASES)
      for (const [i, p] of PAYS.entries()) {
        people.push({ k, i, c: fresh, first: false, id: await seedCase(fresh, k, p, false) });
        people.push({ k, i, c: fresh, first: true, id: await seedCase(fresh, k, p, true) });
        people.push({ k, i, c: older, first: false, id: await seedCase(older, k, p, false) });
      }
    const now = await read(fresh, OCT.start);
    const then = await read(older, OCT.start);
    for (const { k, i, c, first, id } of people) {
      const label = `${k.name}, ${PAYS[i]}, ${first ? "shifts" : "leave"} first`;
      const got = pay(c === fresh ? now : then, id);
      expect(got.gross, label).toBe(naira((c === fresh ? k.after : k.before)[i]!));
      // Planned first, only days off after the last shift are left to say.
      if (first)
        expect(
          got.input.leaveNoShift.filter((d) => d.working),
          label,
        ).toEqual([]);
    }
  }, 120_000);

  it("reads a recorded rotation, and never guesses a changing week", async () => {
    const id = await worker(fresh);
    const onLeave = (d: string) => d >= "2026-10-06" && d <= "2026-10-13";
    await shifts(
      fresh,
      id,
      dates("2026-08-20", NOV.end).filter((d) => fourFour(d) && !onLeave(d)),
    );
    await leave(fresh, id, "unpaid", "2026-10-06", "2026-10-13");
    const asked = pay(await read(fresh, OCT.start, [id]), id);
    expect(asked.gross).toBe(naira(200_000));
    expect(asked.result.days.leaveNoShift).toMatchObject({ unclear: true });

    const post = randomUUID();
    const pattern = randomUUID();
    const contract = randomUUID();
    await raw(
      `insert into public.contracts (id, organisation_id, client_id, reference, name, type,
         start_date, vat_applies, status)
       select $1, s.organisation_id, s.client_id, 'C-NS', 'Gate guards', 'fixed_monthly', '2026-01-01',
         true, 'active'
       from public.sites s where s.id = $2`,
      [contract, fresh.site],
    );
    await raw(
      `insert into public.posts (id, organisation_id, site_id, contract_id, name, role, unit, opened_on)
       values ($1, $2, $3, $4, 'Gate', 'Guard', 'shift', '2026-01-01')`,
      [post, fresh.owner.orgId, fresh.site, contract],
    );
    await raw(
      `insert into public.rotation_patterns (id, organisation_id, name, cycle, created_by)
       values ($1, $2, '4 on, 4 off', 'DDDDOOOO', $3)`,
      [pattern, fresh.owner.orgId, fresh.hr.id],
    );
    await raw(
      `insert into public.worker_rotations (organisation_id, worker_id, pattern_id, post_id,
         anchor_date, effective_from, created_by)
       values ($1, $2, $3, $4, '2026-10-06', '2026-09-01', $5)`,
      [fresh.owner.orgId, id, pattern, post, fresh.hr.id],
    );
    expect(pay(await read(fresh, OCT.start, [id]), id).gross).toBe(naira(150_000));
  });

  it("asks about a changing week past the last shift, and the answer pays the same either way", async () => {
    const from = "2026-10-06";
    const to = "2026-10-13";
    for (const first of [true, false]) {
      const id = await worker(fresh, undefined, to);
      const planned = dates("2026-08-20", to).filter(fourFour);
      const onLeave = planned.filter((d) => d >= from);
      if (first) await shifts(fresh, id, planned, onLeave);
      else
        await shifts(
          fresh,
          id,
          planned.filter((d) => d < from),
        );
      const q = await leave(fresh, id, "unpaid", from, to);
      const asked = pay(await read(fresh, OCT.start, [id]), id);
      const days = asked.input.leaveNoShift.map((d) => d.date);
      expect(days).toEqual(dates(first ? "2026-10-10" : from, to));
      expect(asked.result.days.leaveNoShift).toMatchObject({ unclear: true, dates: days });
      const said = await fresh.hr.client.rpc("answer_leave_days", {
        p_organisation_id: fresh.owner.orgId,
        p_request_id: q,
        p_days: days,
        p_working: days.filter(fourFour),
        p_reason: "On until 9 October",
      });
      expect(said.error).toBeNull();
      // 8 of 16: 12 working days to 13 October, 4 of them leave, and 4 in the rest of the cycle.
      expect(pay(await read(fresh, OCT.start, [id]), id).gross).toBe(naira(100_000));
    }
  });

  it("changes nothing in what is read about someone with no such leave", async () => {
    const id = await worker(fresh);
    await shifts(fresh, id, dates("2026-08-20", NOV.end).filter(tueSat));
    const { data } = await fresh.hr.client.rpc("payroll_inputs", {
      p_organisation_id: fresh.owner.orgId,
      p_period_start: OCT.start,
      p_worker_ids: [id],
    });
    expect(JSON.stringify(data)).not.toContain("leave_no_shift");
  });

  it("leaves office days and public holidays as they were", async () => {
    const id = await worker(fresh);
    const { data: office } = await admin
      .from("sites")
      .select("id")
      .eq("organisation_id", fresh.owner.orgId)
      .eq("kind", "office")
      .limit(1)
      .single();
    await raw(
      "update public.worker_assignments set site_id = $2 where worker_id = $1 and organisation_id = $3",
      [id, office!.id, fresh.owner.orgId],
    );
    await shifts(
      { ...fresh, site: office!.id },
      id,
      dates("2026-08-20", NOV.end).filter(
        (d) => tueSat(d) && !(d >= "2026-10-06" && d <= "2026-10-10"),
      ),
    );
    await leave(fresh, id, "unpaid", "2026-10-06", "2026-10-10");
    const got = pay(await read(fresh, OCT.start, [id]), id);
    expect(got.input.leaveNoShift).toEqual([]);
  });
});

describe("when it starts", () => {
  it("a cycle before the company's date keeps the old pay, the one from it has the new", async () => {
    const id = await worker(older);
    const off = (d: string) =>
      (d >= "2026-12-08" && d <= "2026-12-12") || (d >= "2027-01-05" && d <= "2027-01-09");
    await shifts(
      older,
      id,
      dates("2026-10-20", "2027-02-19").filter((d) => tueSat(d) && !off(d)),
    );
    await leave(older, id, "unpaid", "2026-12-08", "2026-12-12");
    await leave(older, id, "unpaid", "2027-01-05", "2027-01-09");
    const dec = pay(await read(older, "2026-11-20", [id]), id);
    expect(dec.gross).toBe(naira(200_000));
    expect(dec.result.days.leaveNoShift).toMatchObject({ unclear: false });
    const jan = pay(await read(older, "2026-12-20", [id]), id);
    expect(jan.gross).toBeLessThan(naira(200_000));
    expect(jan.result.days.leaveNoShift ?? null).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------

describe("the recorded answer and the run", () => {
  let c: Company;
  let second: TestUser;
  let id: string;
  let request: string;
  let runId: string;
  const DAYS = dates("2026-10-06", "2026-10-13");
  const ctx = (user: TestUser, role: Role) => ({
    supabase: user.client,
    userId: user.id,
    organisationId: c.owner.orgId,
    role,
  });
  const answer = (client: Client, over: Record<string, unknown> = {}) =>
    client.rpc("answer_leave_days", {
      p_organisation_id: c.owner.orgId,
      p_request_id: request,
      p_days: DAYS,
      p_working: DAYS.slice(0, 4),
      p_reason: "4 on, 4 off: on until 9 October",
      ...over,
    });
  const net = async () => {
    const { data } = await admin
      .from("payslips")
      .select("gross_kobo::text")
      .eq("run_id", runId)
      .eq("worker_id", id)
      .single();
    return BigInt(data!.gross_kobo);
  };

  beforeAll(async () => {
    c = await company("ns-answer");
    second = await createTestUser("ns-second", "Bisi Ade");
    await member(c.owner.orgId, second, "finance");
    await db.query(
      "insert into private.leave_no_shift_starts (organisation_id, starts_on) values ($1, '2026-12-20')",
      [c.owner.orgId],
    );
    id = await worker(c);
    await shifts(
      c,
      id,
      dates("2026-08-20", NOV.end).filter((d) => fourFour(d) && !DAYS.includes(d)),
    );
    request = await leave(c, id, "unpaid", DAYS[0]!, DAYS.at(-1)!);
    runId = (await runMutation(ctx(c.hr, "hr"), createRunSpec, { periodStart: OCT.start })).runId;
  });

  it("warns on the run, never blocks, and can be acknowledged as it is", async () => {
    const { data } = await admin
      .from("payroll_anomalies")
      .select("id, severity, detail")
      .eq("run_id", runId)
      .eq("code", "leave_no_shift")
      .eq("worker_id", id);
    expect(data).toHaveLength(1);
    expect(data![0]).toMatchObject({ severity: "warning", detail: { days: 8, dates: DAYS } });
    expect(await net()).toBe(naira(200_000));
    const ack = await c.hr.client.rpc("acknowledge_payroll_anomalies", {
      p_organisation_id: c.owner.orgId,
      p_run_id: runId,
      p_anomaly_ids: [data![0]!.id],
    });
    expect(ack.error).toBeNull();
  });

  it("lists the days for whoever sees payroll, and nobody else", async () => {
    const list = (client: Client) =>
      client.rpc("payroll_leave_days", { p_organisation_id: c.owner.orgId, p_run_id: runId });
    const { data, error } = await list(c.finance.client);
    expect(error).toBeNull();
    expect(data).toMatchObject([
      { worker_id: id, request_id: request, own: false, answers: [], pay_percent: 0 },
    ]);
    const days = (data as { days: { date: string; how: string; can_answer: boolean }[] }[])[0]!
      .days;
    expect(days.map((d) => d.date)).toEqual(DAYS);
    expect(days.every((d) => d.how === "unclear" && d.can_answer)).toBe(true);
    expect((await list(fresh.owner.client)).error?.code).toBe("42501");
    expect((await list(adminUser.client)).error?.code).toBe("42501");
  });

  it("refuses those who don't prepare payroll, Lira, other days and a missing reason", async () => {
    expect((await answer(c.finance.client)).error?.code).toBe("42501");
    expect((await answer(fresh.hr.client)).error?.code).toBe("42501");
    expect((await answer(admin)).error).not.toBeNull();
    expect((await answer(c.hr.client, { p_reason: "" })).error?.code).toBe("MLNP2");
    for (const day of ["2026-10-05", "2026-10-14"])
      expect(
        (await answer(c.hr.client, { p_days: [day], p_working: [day] })).error?.code,
        day,
      ).toBe("MLLN2");
    expect(
      (await answer(c.hr.client, { p_days: DAYS.slice(0, 2), p_working: DAYS })).error?.code,
    ).toBe("MLLN2");
    // Not in force, so there is nothing to take back.
    expect((await answer(c.hr.client, { p_working: null })).error?.code).toBe("MLLN2");
    await db.query(
      `insert into public.public_holidays (organisation_id, holiday_date, name)
       values ($1, '2026-10-12', 'Company day')`,
      [c.owner.orgId],
    );
    // A public holiday can be answered: it counts among the cycle's working days, never as leave.
    const holiday = await answer(c.hr.client, {
      p_days: ["2026-10-12"],
      p_working: ["2026-10-12"],
      p_dry_run: true,
    });
    expect(holiday.error).toBeNull();
    expect(holiday.data).toMatchObject({ counted_days: 0 });
    await raw(
      "delete from public.public_holidays where organisation_id = $1 and name = 'Company day'",
      [c.owner.orgId],
    );
    const direct = await c.hr.client.from("leave_day_answers").insert({
      organisation_id: c.owner.orgId,
      worker_id: id,
      leave_request_id: request,
      version: 1,
      days: DAYS,
      working: DAYS,
      reason: "Straight in",
      created_by: c.hr.id,
    });
    expect(direct.error).not.toBeNull();
    const { count } = await admin
      .from("leave_day_answers")
      .select("id", { count: "exact", head: true })
      .eq("organisation_id", c.owner.orgId);
    expect(count).toBe(0);
  });

  it("shows the effect first and saves nothing, then pays ₦150,000", async () => {
    const dry = await answer(c.hr.client, { p_dry_run: true, p_run_id: runId, p_reason: null });
    expect(dry.error).toBeNull();
    expect(dry.data).toMatchObject({
      id: null,
      no_approver: false,
      taken_days: 5,
      counted_days: 4,
    });
    const after = (dry.data as { leave_no_shift: { how: string; working: boolean }[] })
      .leave_no_shift;
    expect(after.filter((d) => d.how === "answer" && d.working)).toHaveLength(4);
    expect((await admin.from("leave_day_answers").select("id").eq("worker_id", id)).data).toEqual(
      [],
    );

    expect((await answer(c.hr.client)).error).toBeNull();
    const { data: run } = await admin
      .from("payroll_runs")
      .select("needs_recalculation")
      .eq("id", runId)
      .single();
    expect(run!.needs_recalculation).toBe(true);
    await runMutation(ctx(c.hr, "hr"), recalculateRunSpec, { runId });
    expect(await net()).toBe(naira(150_000));
    const { data: audit } = await admin
      .from("audit_log")
      .select("actor_id, reason, after")
      .eq("organisation_id", c.owner.orgId)
      .eq("action", "payroll.leave_days_answered");
    expect(audit).toMatchObject([{ actor_id: c.hr.id, after: { worker_id: id, version: 1 } }]);
  });

  it("keeps each answer as written, and the newest one wins", async () => {
    await expect(
      db.query("update public.leave_day_answers set reason = 'Other' where worker_id = $1", [id]),
    ).rejects.toMatchObject({ code: "MLLN1" });
    await expect(
      db.query("delete from public.leave_day_answers where worker_id = $1", [id]),
    ).rejects.toMatchObject({ code: "MLLN1" });
    expect(
      (await answer(c.hr.client, { p_working: null, p_reason: "Wrong person" })).error,
    ).toBeNull();
    await runMutation(ctx(c.hr, "hr"), recalculateRunSpec, { runId });
    expect(await net()).toBe(naira(200_000));
    expect((await answer(c.owner.client)).error).toBeNull();
    await runMutation(ctx(c.hr, "hr"), recalculateRunSpec, { runId });
    expect(await net()).toBe(naira(150_000));
  });

  it("the one who answered can't approve, someone else can, and then it's closed", async () => {
    const { data: anomalies } = await admin
      .from("payroll_anomalies")
      .select("id, severity, code")
      .eq("run_id", runId)
      .is("acknowledged_at", null);
    expect(anomalies!.filter((a) => a.severity === "blocking")).toEqual([]);
    expect(anomalies!.map((a) => a.code)).not.toContain("leave_no_shift");
    const org = { p_organisation_id: c.owner.orgId, p_run_id: runId };
    await c.hr.client.rpc("acknowledge_payroll_anomalies", {
      ...org,
      p_anomaly_ids: anomalies!.map((a) => a.id),
    });
    expect((await c.hr.client.rpc("submit_payroll_run", org)).error).toBeNull();
    expect((await answer(c.hr.client)).error?.code).toBe("MLLN3");
    await expect(
      runMutation(ctx(c.owner, "owner"), approveRunSpec, { runId }),
    ).rejects.toMatchObject({ message: expect.stringContaining("You prepared or changed") });
    await runMutation(ctx(c.finance, "finance"), approveRunSpec, { runId });
    expect((await answer(c.hr.client)).error?.code).toBe("MLLN3");
    expect(await net()).toBe(naira(150_000));
  });

  it("stops counting once the leave is cancelled", async () => {
    const other = await worker(c);
    await shifts(
      c,
      other,
      dates("2026-08-20", "2026-12-19").filter(
        (d) => fourFour(d) && !(d >= "2026-11-03" && d <= "2026-11-10"),
      ),
    );
    const q = await leave(c, other, "unpaid", "2026-11-03", "2026-11-10");
    const days = dates("2026-11-03", "2026-11-10");
    const said = await answer(c.hr.client, { p_request_id: q, p_days: days, p_working: days });
    expect(said.error).toBeNull();
    expect(pay(await read(c, NOV.start, [other]), other).gross).toBeLessThan(naira(200_000));
    await raw(
      "update public.leave_requests set status = 'cancelled', cancelled_at = now() where id = $1",
      [q],
    );
    expect(pay(await read(c, NOV.start, [other]), other).gross).toBe(naira(200_000));
  });

  it("asks for a tick when nobody could approve after it", async () => {
    const lone = await company("ns-lone");
    // Only the owner could approve, and they are the one who answers.
    await raw("delete from public.memberships where user_id = any ($1)", [[lone.finance.id]]);
    const who = await worker(lone);
    await shifts(
      lone,
      who,
      dates("2026-08-20", NOV.end).filter((d) => fourFour(d) && !DAYS.includes(d)),
    );
    const q = await leave(lone, who, "unpaid", DAYS[0]!, DAYS.at(-1)!);
    const call = (over: Record<string, unknown>) =>
      lone.owner.client.rpc("answer_leave_days", {
        p_organisation_id: lone.owner.orgId,
        p_request_id: q,
        p_days: DAYS,
        p_working: [],
        p_reason: "On his off days",
        ...over,
      });
    expect((await call({ p_dry_run: true })).data).toMatchObject({ no_approver: true });
    expect((await call({})).error?.code).toBe("MLLN4");
    expect((await call({ p_no_approver_known: true })).error).toBeNull();
  });

  it("never on one's own record", async () => {
    const own = await worker(c);
    await shifts(
      c,
      own,
      dates("2026-08-20", "2026-12-19").filter(
        (d) => fourFour(d) && !(d >= "2026-11-03" && d <= "2026-11-10"),
      ),
    );
    const q = await leave(c, own, "unpaid", "2026-11-03", "2026-11-10");
    await raw(
      "update public.memberships set worker_id = $1 where user_id = $2 and organisation_id = $3",
      [own, c.hr.id, c.owner.orgId],
    );
    const mine = await answer(c.hr.client, {
      p_request_id: q,
      p_days: ["2026-11-03"],
      p_working: [],
    });
    expect(mine.error?.code).toBe("MLPOW");
  });
});

describe("leave approved after its cycle was paid", () => {
  it("is taken back as the paid run's roster had it, and only from the rule's date", async () => {
    const results: bigint[] = [];
    for (const from of ["2000-01-01", "2026-10-20"]) {
      const c = await company(`ns-late-${from.slice(0, 4)}`);
      await db.query(
        "insert into private.leave_no_shift_starts (organisation_id, starts_on) values ($1, $2)",
        [c.owner.orgId, from],
      );
      const id = await worker(c);
      await shifts(
        c,
        id,
        dates("2026-08-20", "2026-12-19").filter(
          (d) => tueSat(d) && !(d >= "2026-10-06" && d <= "2026-10-10"),
        ),
      );
      const ctx = (user: TestUser, role: Role) => ({
        supabase: user.client,
        userId: user.id,
        organisationId: c.owner.orgId,
        role,
      });
      const { runId } = await runMutation(ctx(c.hr, "hr"), createRunSpec, {
        periodStart: OCT.start,
      });
      const { data: anomalies } = await admin
        .from("payroll_anomalies")
        .select("id")
        .eq("run_id", runId);
      const org = { p_organisation_id: c.owner.orgId, p_run_id: runId };
      await c.hr.client.rpc("acknowledge_payroll_anomalies", {
        ...org,
        p_anomaly_ids: anomalies!.map((a) => a.id),
      });
      expect((await c.hr.client.rpc("submit_payroll_run", org)).error).toBeNull();
      await runMutation(ctx(c.finance, "finance"), approveRunSpec, { runId });
      await leave(c, id, "unpaid", "2026-10-06", "2026-10-10", new Date().toISOString());
      const next = await runMutation(ctx(c.hr, "hr"), createRunSpec, { periodStart: NOV.start });
      const { data: slip } = await admin
        .from("payslips")
        .select("gross_kobo::text")
        .eq("run_id", next.runId)
        .eq("worker_id", id)
        .single();
      results.push(BigInt(slip!.gross_kobo));
    }
    // October had 15 rostered days; the leave's 5 make 20: 5 of 20 of ₦200,000 back.
    expect(results).toEqual([naira(150_000), naira(200_000)]);
  }, 120_000);
});

describe("several late leaves of a cycle already paid", () => {
  let c: Company;
  const DEC = { start: "2026-11-20", end: "2026-12-19" };
  const now = () => new Date().toISOString();
  const ctx = (user: TestUser, role: Role) => ({
    supabase: user.client,
    userId: user.id,
    organisationId: c.owner.orgId,
    role,
  });
  const prepare = async (start: string) =>
    (await runMutation(ctx(c.hr, "hr"), createRunSpec, { periodStart: start })).runId;
  const post = async (runId: string) => {
    const org = { p_organisation_id: c.owner.orgId, p_run_id: runId };
    const { data } = await admin.from("payroll_anomalies").select("id").eq("run_id", runId);
    await c.hr.client.rpc("acknowledge_payroll_anomalies", {
      ...org,
      p_anomaly_ids: data!.map((a) => a.id),
    });
    expect((await c.hr.client.rpc("submit_payroll_run", org)).error).toBeNull();
    await runMutation(ctx(c.finance, "finance"), approveRunSpec, { runId });
  };
  const gross = async (runId: string, id: string) => {
    const { data } = await admin
      .from("payslips")
      .select("gross_kobo::text")
      .eq("run_id", runId)
      .eq("worker_id", id)
      .single();
    return BigInt(data!.gross_kobo);
  };
  const A = ["2026-09-29", "2026-10-03"] as const;
  const B = ["2026-10-06", "2026-10-10"] as const;
  const person = async (
    start?: string,
    gaps: (readonly [string, string])[] = [A, B],
    until = DEC.end,
  ) => {
    const id = await worker(c, start);
    await shifts(
      c,
      id,
      dates(start ?? "2026-08-20", until).filter(
        (d) => tueSat(d) && !gaps.some(([from, to]) => d >= from && d <= to),
      ),
    );
    return id;
  };
  /** The days after the leave stand empty too, so payroll says they were working days. */
  const answer = async (request: string, span: readonly [string, string]) => {
    const said = await c.hr.client.rpc("answer_leave_days", {
      p_organisation_id: c.owner.orgId,
      p_request_id: request,
      p_days: dates(...span),
      p_working: dates(...span).filter(tueSat),
      p_reason: "Tuesday to Saturday, as always",
    });
    expect(said.error).toBeNull();
  };
  const recalculate = (runId: string) =>
    runMutation(ctx(c.hr, "hr"), recalculateRunSpec, { runId });
  /** What standing payslips took for a leave, what they carried to later runs included. */
  const taken = async (request: string) => {
    const { rows } = await db.query<{ kobo: string }>(
      "select private.leave_taken_kobo($1, $2, '2026-01-01', '2027-12-31', null)::text as kobo",
      [c.owner.orgId, request],
    );
    return BigInt(rows[0]!.kobo);
  };
  const carried = async (runId: string, id: string) => {
    const { data } = await admin
      .from("payslips")
      .select("carried_forward_kobo::text")
      .eq("run_id", runId)
      .eq("worker_id", id)
      .single();
    return BigInt(data!.carried_forward_kobo);
  };
  const over = async (runId: string, id: string) => {
    const { data } = await admin
      .from("payroll_anomalies")
      .select("detail, severity, acknowledged_at")
      .eq("run_id", runId)
      .eq("worker_id", id)
      .eq("code", "leave_over_taken");
    return data!;
  };

  it("takes them on one base, whichever run takes them, and says who to settle by hand", async () => {
    c = await company("ns-two-late");
    const together = await person();
    const apart = await person();
    const paidToo = await person();
    const joiner = await person("2026-09-25");
    await post(await prepare(OCT.start));
    for (const id of [together, joiner]) {
      await leave(c, id, "unpaid", ...A, now());
      await leave(c, id, "unpaid", ...B, now());
    }
    await leave(c, paidToo, "paid", ...A, now());
    await leave(c, paidToo, "unpaid", ...B, now());
    const alone = await leave(c, apart, "unpaid", ...A, now());

    const nov = await prepare(NOV.start);
    // 10 shifts and 10 days of late leave: 5 of 20 days each.
    expect(await gross(nov, together)).toBe(naira(100_000));
    expect(await gross(nov, paidToo)).toBe(naira(150_000));
    // Alone so far, with 6 to 10 October empty and nothing to say why: the run asks.
    expect(await gross(nov, apart)).toBe(naira(200_000));
    await answer(alone, A);
    await recalculate(nov);
    // 5 of 15.
    expect(await gross(nov, apart)).toBe(naira(133_333.33));

    expect(await gross(nov, joiner)).toBe(naira(200_000));
    const { data: warned } = await admin
      .from("payroll_anomalies")
      .select("detail")
      .eq("run_id", nov)
      .eq("worker_id", joiner)
      .eq("code", "leave_no_shift");
    expect(warned).toMatchObject([
      { detail: { late_part: [...dates(...A), ...dates(...B)], days: 0 } },
    ]);
    const { data: list } = await c.hr.client.rpc("payroll_leave_days", {
      p_organisation_id: c.owner.orgId,
      p_run_id: nov,
    });
    const theirs = (
      list as { worker_id: string; request_id: string; days: Record<string, unknown>[] }[]
    ).filter((p) => p.worker_id === joiner);
    expect(theirs).toHaveLength(2);
    expect(theirs.flatMap((p) => p.days).every((d) => d.part && !d.can_answer)).toBe(true);
    const refused = await c.hr.client.rpc("answer_leave_days", {
      p_organisation_id: c.owner.orgId,
      p_request_id: theirs[0]!.request_id,
      p_days: [String(theirs[0]!.days[0]!.date)],
      p_working: [],
      p_reason: "Not then",
    });
    expect(refused.error?.code).toBe("MLLN2");
    expect(refused.error?.message).toContain("Settle those days by hand");

    await post(nov);
    await leave(c, apart, "unpaid", ...B, now());
    const dec = await prepare(DEC.start);
    // The two together take ₦100,000: ₦66,666.67 in November, the rest now.
    expect(await gross(dec, apart)).toBe(naira(166_666.67));
    expect(await gross(dec, together)).toBe(naira(200_000));
    expect(await over(dec, apart)).toEqual([]);
    expect(await over(dec, together)).toEqual([]);
  }, 180_000);

  it("says once how much to add when the first took more than it should have", async () => {
    c = await company("ns-over");
    const JAN = { start: "2026-12-20", end: "2027-01-19" };
    const full = await person(undefined, [A, B], JAN.end);
    const most = await person(undefined, [A, B], JAN.end);
    // Most of November on leave that run knows, so its pay can't bear all of what is taken back.
    const LOW = ["2026-10-20", "2026-11-13"] as const;
    const low = await person(undefined, [A, B, LOW], JAN.end);
    const known = await leave(c, low, "unpaid", ...LOW);
    await post(await prepare(OCT.start));
    const first = new Map<string, string>();
    for (const id of [full, most, low]) {
      first.set(id, await leave(c, id, "unpaid", ...A, now()));
      await answer(first.get(id)!, A);
    }
    // 6 to 10 October stands empty with no leave yet, so their week looks as if it changes.
    await answer(known, LOW);
    const nov = await prepare(NOV.start);
    expect(await gross(nov, full)).toBe(naira(133_333.33));
    expect(await carried(nov, low)).toBeGreaterThan(0n);
    await post(nov);
    for (const id of [full, most, low]) expect(await taken(first.get(id)!)).toBe(naira(66_666.67));

    await leave(c, full, "paid", ...B, now());
    await leave(c, most, "most", ...B, now());
    const second = await leave(c, low, "unpaid", ...B, now());
    const dec = await prepare(DEC.start);
    // Nothing is given back by itself.
    expect(await gross(dec, full)).toBe(naira(200_000));
    expect(await gross(dec, most)).toBe(naira(200_000));
    const cycle = { period_start: OCT.start, period_end: OCT.end };
    const told = await over(dec, full);
    expect(told).toMatchObject([
      { severity: "warning", detail: { ...cycle, amount_kobo: "1666667" } },
    ]);
    expect(told[0]!.detail).not.toHaveProperty("after_tax");
    expect(await over(dec, most)).toMatchObject([{ detail: { ...cycle, amount_kobo: "416667" } }]);
    // Taken in part and the rest carried: together still ₦100,000.
    expect(await taken(second)).toBe(naira(33_333.33));
    expect(await over(dec, low)).toEqual([]);

    // Acknowledged stays acknowledged when the run is worked out again.
    const { error } = await c.hr.client.rpc("acknowledge_payroll_anomalies", {
      p_organisation_id: c.owner.orgId,
      p_run_id: dec,
      p_anomaly_ids: (
        await admin
          .from("payroll_anomalies")
          .select("id")
          .eq("run_id", dec)
          .eq("code", "leave_over_taken")
      ).data!.map((a) => a.id),
    });
    expect(error).toBeNull();
    await recalculate(dec);
    expect((await over(dec, full))[0]!.acknowledged_at).not.toBeNull();
    await post(dec);

    // The next run doesn't say it again.
    const jan = await prepare(JAN.start);
    expect(await over(jan, full)).toEqual([]);
    expect(await over(jan, most)).toEqual([]);
  }, 240_000);

  it("counts what was taken after tax, and what of it was carried", async () => {
    c = await company("ns-after-tax");
    const END = "2027-02-19";
    const X = ["2026-12-01", "2026-12-05"] as const;
    const Y = ["2026-12-08", "2026-12-12"] as const;
    // One request a leave year.
    const LOW = ["2026-12-20", "2026-12-31"] as const;
    const LOW_NEXT = ["2027-01-01", "2027-01-15"] as const;
    const paidLater = await person(undefined, [X, Y], END);
    const whole = await person(undefined, [X, Y], END);
    const low = await person(undefined, [X, Y, LOW, LOW_NEXT], END);
    const known = [
      [await leave(c, low, "unpaid", ...LOW), LOW],
      [await leave(c, low, "unpaid", ...LOW_NEXT), LOW_NEXT],
    ] as const;
    await post(await prepare(DEC.start));
    const first: string[] = [];
    for (const id of [whole, low, paidLater]) {
      const q = await leave(c, id, "unpaid", ...X, now());
      await answer(q, X);
      first.push(q);
    }
    for (const [request, span] of known) await answer(request, span);
    const jan = await prepare("2026-12-20");
    const { data: lines } = await admin
      .from("payslip_lines")
      .select("code, payslips!inner(run_id)")
      .eq("payslips.run_id", jan)
      .eq("code", "leave_arrears");
    expect(lines).toHaveLength(3);
    expect(await carried(jan, low)).toBeGreaterThan(0n);
    await post(jan);
    // 12 shifts and the 5: 5 of 17.
    for (const q of first) expect(await taken(q)).toBe(naira(58_823.53));

    const second: string[] = [];
    for (const id of [whole, low]) second.push(await leave(c, id, "unpaid", ...Y, now()));
    await leave(c, paidLater, "paid", ...Y, now());
    const feb = await prepare("2027-01-20");
    // Together 10 of 22 days.
    for (const q of second) expect(await taken(q)).toBe(naira(90_909.09) - naira(58_823.53));
    expect(await over(feb, whole)).toEqual([]);
    expect(await over(feb, low)).toEqual([]);
    // ₦58,823.53 taken after tax on 17 days; 5 of 22 is ₦45,454.55.
    expect(await over(feb, paidLater)).toMatchObject([
      { detail: { amount_kobo: "1336898", after_tax: true } },
    ]);
  }, 240_000);
});

describe("balances and the worker's form", () => {
  const count = async (c: Company, id: string, from: string, to: string) => {
    const { rows } = await db.query<{ n: number }>(
      "select days as n from private.leave_count_days($1, $2, 'working_days', $3, $4)",
      [c.owner.orgId, id, from, to],
    );
    return rows[0]!.n;
  };

  it("counts the days payroll counts, and as before under the old rule", async () => {
    for (const [c, want] of [
      [fresh, 5],
      [older, 0],
    ] as const) {
      const id = await worker(c);
      await shifts(
        c,
        id,
        dates("2026-08-20", NOV.end).filter(
          (d) => tueSat(d) && !(d >= "2026-10-06" && d <= "2026-10-10"),
        ),
      );
      expect(await count(c, id, "2026-10-06", "2026-10-10")).toBe(want);
    }
  }, 120_000);
});
