/**
 * Slice 12.7: every example in docs/examples/rota-pay-examples.md through the database. Each person
 * is seeded with the case's shifts, days worked and leave; the payroll read answers for them as a pay
 * run would, before and after their place follows the rota; and the engine must pay what the document
 * says. So the examples' own helper (tests/unit/payroll/rota-pay-cases.ts) can't drift from what
 * the database really sends.
 */
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { formatNaira, sumKobo } from "@/lib/money";
import { computeEarnings, type EarningsResult } from "@/lib/payroll/earnings";
import { parsePayrollInputs } from "@/lib/payroll/inputs";
import { runMutation } from "@/server/identity/mutate";
import { leaveDaysSchema, leaveDaysSpec, previewLeaveDays } from "@/server/payroll/leave-days";

import {
  BEFORE,
  CASES,
  CYCLE,
  dates as datesIn,
  HOLIDAY,
  onLeave,
  pay,
  planned,
  POLICY,
  rate,
  type Case,
} from "../unit/payroll/rota-pay-cases";
import { giveBankDetails } from "./helpers/payout";
import {
  admin,
  based,
  closeRotaPay,
  company,
  create,
  ctxOf,
  db,
  gross as runGross,
  office,
  openRotaPay,
  raw,
  withoutShift,
  work,
  type Co,
} from "./helpers/rota-pay";

const cases = Object.entries(CASES) as [string, Case][];
const kind = (c: Case) => (c.holidays ? "holiday" : c.before ? "early" : "plain");

const people = new Map<string, { co: Co; workerId: string }>();
const paid = new Map<string, { usual: EarningsResult; rota: EarningsResult }>();

async function shiftsOnly(co: Co, workerId: string, days: readonly string[], leave: Case) {
  await raw(async () => {
    for (const d of days) {
      await db.query(
        `insert into public.shifts (organisation_id, post_id, contract_id, site_id, shift_date,
           starts_at, ends_at, required_count)
         values ($1, $2, null, $3, $4, $4::date + time '08:00', $4::date + time '16:00', 40)
         on conflict (post_id, shift_date) do nothing`,
        [co.owner.orgId, co.post, co.shop, d],
      );
      const off = onLeave(leave, d);
      await db.query(
        `insert into public.shift_assignments (organisation_id, shift_id, site_id, shift_date,
           worker_id, starts_at, ends_at, status, removed_at, removed_reason)
         select $1, s.id, $3, $4, $5, s.starts_at, s.ends_at, $6,
           case when $6 = 'removed' then now() end, case when $6 = 'removed' then 'on_leave' end
         from public.shifts s where s.post_id = $2 and s.shift_date = $4`,
        [co.owner.orgId, co.post, co.shop, d, workerId, off ? "removed" : "assigned"],
      );
    }
  });
}

async function seed(co: Co, yaba: string, name: string, c: Case): Promise<string> {
  const worker = await admin
    .from("workers")
    .insert({
      organisation_id: co.owner.orgId,
      staff_id: `EX-${randomUUID().slice(0, 8)}`,
      first_name: name,
      last_name: "Example",
      employment_type: "permanent",
      start_date: c.startDate ?? "2025-01-06",
      end_date: c.endDate ?? null,
      tax_state: "Lagos",
    })
    .select("id")
    .single();
  if (worker.error) throw new Error(worker.error.message);
  const workerId = worker.data.id;
  const r = c.payRate ?? rate("monthly", 200_000);
  const made = await admin.from("pay_rates").insert({
    organisation_id: co.owner.orgId,
    worker_id: workerId,
    pay_type: r.payType,
    ...(r.payType === "monthly"
      ? {
          basic_kobo: Number(r.basic),
          housing_kobo: Number(r.housing),
          transport_kobo: Number(r.transport),
          other_allowances_kobo: 0,
        }
      : r.payType === "daily"
        ? { daily_rate_kobo: Number(r.dailyRate) }
        : { hourly_rate_kobo: Number(r.hourlyRate) }),
    effective_from: c.startDate ?? "2025-01-06",
  });
  if (made.error) throw new Error(made.error.message);
  await giveBankDetails(admin, co.owner.orgId, workerId);
  if (c.based) await based(co, workerId, yaba);
  await based(co, workerId, co.shop, c.based?.from ?? "2025-01-06");
  const rota = planned(c);
  await work(co, workerId, c.worked);
  await withoutShift(
    co,
    workerId,
    c.worked.filter((d) => !rota.includes(d)),
  );
  await shiftsOnly(
    co,
    workerId,
    [...(c.before ?? []), ...rota.filter((d) => !c.worked.includes(d)), ...(c.next ?? [])],
    c,
  );
  await raw(async () => {
    if (c.overtimeMinutes) {
      await db.query(
        `update public.timesheet_lines set ot_minutes = $3
         where organisation_id = $1 and worker_id = $2 and work_date = $4`,
        [co.owner.orgId, workerId, c.overtimeMinutes, c.worked[0]],
      );
    }
    if (c.leave) {
      const { rows } = await db.query<{ id: string }>(
        `insert into public.leave_requests (organisation_id, worker_id, leave_type_id, leave_year,
           start_date, end_date, days, status, decided_at)
         select $1, $2, t.id, 2026, $3, $4, 1, 'approved', now()
         from public.leave_types t where t.organisation_id = $1 and t.code = 'time_off'
         returning id`,
        [co.owner.orgId, workerId, c.leave.from, c.leave.to],
      );
      await db.query(
        `insert into public.leave_request_pay (request_id, organisation_id, pay_percent, pay_below_service)
         values ($1, $2, $3, false)`,
        [rows[0]!.id, co.owner.orgId, c.leave.payPercent],
      );
      if (c.answered) {
        await db.query(
          `insert into public.leave_day_answers (organisation_id, worker_id, leave_request_id,
             version, days, working, reason, created_by)
           values ($1, $2, $3, 1, $4, $5, 'Yusuf was due in', $6)`,
          [co.owner.orgId, workerId, rows[0]!.id, c.answered.days, c.answered.working, co.hr.id],
        );
      }
    }
  });
  return workerId;
}

async function payAll(co: Co): Promise<Map<string, EarningsResult>> {
  const { data, error } = await co.hr.client.rpc("payroll_inputs", {
    p_organisation_id: co.owner.orgId,
    p_period_start: CYCLE.start,
  });
  expect(error).toBeNull();
  const inputs = parsePayrollInputs(data);
  return new Map(
    inputs.workers.map((worker) => [
      worker.workerId,
      computeEarnings(
        {
          period: CYCLE,
          holidays: inputs.holidays,
          defaultWorkDays: inputs.organisation.defaultWorkDays,
          worker,
        },
        POLICY,
      ),
    ]),
  );
}

const gross = (r: EarningsResult) =>
  formatNaira(
    sumKobo(r.lines.map((l) => l.amountKobo)) -
      sumKobo((r.deductions ?? []).map((l) => l.amountKobo)),
  );

beforeAll(async () => {
  await openRotaPay();
  for (const group of ["plain", "early", "holiday"] as const) {
    const co = await company(`ex-${group}`);
    const yaba = await office(co.owner.orgId, "Yaba office");
    const mine = cases.filter(([, c]) => kind(c) === group);
    const type = await admin
      .from("leave_types")
      .insert({ organisation_id: co.owner.orgId, code: "time_off", name: "Time off" });
    if (type.error) throw new Error(type.error.message);
    if (group === "holiday") {
      await raw(async () => {
        await db.query(
          `insert into public.public_holidays (organisation_id, holiday_date, name)
           values ($1, $2, 'Independence Day')`,
          [co.owner.orgId, HOLIDAY],
        );
      });
    }
    for (const [name, c] of mine) people.set(name, { co, workerId: await seed(co, yaba, name, c) });
    const usual = await payAll(co);
    await raw(async () => {
      await db.query(
        `insert into public.office_pay_rules (id, organisation_id, site_id, version, follows,
           effective_from, created_by)
         values ($1, $2, $3, 1, 'rota', $4, $5)`,
        [
          randomUUID(),
          co.owner.orgId,
          co.shop,
          group === "early" ? BEFORE.start : CYCLE.start,
          co.owner.id,
        ],
      );
    });
    const rota = await payAll(co);
    for (const [name] of mine) {
      const id = people.get(name)!.workerId;
      paid.set(name, { usual: usual.get(id)!, rota: rota.get(id)! });
    }
  }
}, 600_000);

afterAll(closeRotaPay);

describe("the examples the owner checks, from the database's own read", () => {
  it.each(cases)("%s", (name, c) => {
    const real = paid.get(name)!;
    const usual = pay(c, "usual");
    const rota = pay(c, "rota");
    expect([gross(real.usual), gross(real.rota)]).toEqual([
      formatNaira(usual.gross),
      formatNaira(rota.gross),
    ]);
    // The same warnings. A missed shift is flagged from the timesheet, which isn't seeded here.
    const flags = (r: EarningsResult) => r.flags.filter((f) => f !== "no_show_days");
    expect(flags(real.rota)).toEqual(flags(rota));
    expect(real.rota.days.rostered).toBe(rota.days.rostered);
  });
});

/** Order matters: each test changes the seeded person after the examples above were read. */
describe("leave days with no shift where the rota decides (slice 12.10's rule)", () => {
  const one = async (name: string) => {
    const { co, workerId } = people.get(name)!;
    return (await payAll(co)).get(workerId)!;
  };

  it("a leave balance counts the days pay does", async () => {
    const { co, workerId } = people.get("unpaidFirst")!;
    // Friday and Saturday: on the usual days it would be the Friday alone.
    const { rows } = await db.query<{ days: number }>(
      "select days from private.leave_count_days($1, $2, 'working_days', '2026-10-09', '2026-10-10')",
      [co.owner.orgId, workerId],
    );
    expect(rows[0]!.days).toBe(2);
  });

  it("the cost preview counts them too, before the place follows the rota", async () => {
    const { co, workerId } = people.get("unpaidFirst")!;
    const { data, error } = await co.hr.client.rpc("office_rota_what_if", {
      p_organisation_id: co.owner.orgId,
      p_site_id: co.shop,
      p_period_start: CYCLE.start,
    });
    expect(error).toBeNull();
    const mine = (data as Record<string, { leave_no_shift: unknown[] }>)[workerId]!;
    expect(mine.leave_no_shift).toEqual([
      { date: "2026-10-09", how: "weekly", working: true, applies: true },
      { date: "2026-10-10", how: "weekly", working: true, applies: true },
    ]);
  });

  it("HR answers a changing week on the run", async () => {
    const { co, workerId } = people.get("fourUnclear")!;
    const { rows } = await db.query<{ id: string }>(
      "select id from public.leave_requests where worker_id = $1",
      [workerId],
    );
    const answer = await co.hr.client.rpc("answer_leave_days", {
      p_organisation_id: co.owner.orgId,
      p_request_id: rows[0]!.id,
      p_days: CASES.fourAnswered.answered.days,
      p_working: CASES.fourAnswered.answered.working,
      p_reason: "Due in on 6 to 9 October",
    });
    expect(answer.error).toBeNull();
    expect(gross(await one("fourUnclear"))).toBe("₦150,000.00");
  });

  it("a recorded rotation decides without asking", async () => {
    const { co, workerId } = people.get("fourPlanned")!;
    await raw(async () => {
      const pattern = randomUUID();
      await db.query(
        `insert into public.rotation_patterns (id, organisation_id, name, cycle)
         values ($1, $2, '4 on, 4 off', 'DDDDOOOO')`,
        [pattern, co.owner.orgId],
      );
      await db.query(
        `insert into public.worker_rotations (organisation_id, worker_id, pattern_id, post_id,
           anchor_date, effective_from) values ($1, $2, $3, $4, '2026-09-20', '2026-09-20')`,
        [co.owner.orgId, workerId, pattern, co.post],
      );
    });
    const now = await one("fourPlanned");
    expect(now.flags.filter((f) => f !== "no_show_days")).toEqual([]);
    expect(gross(now)).toBe("₦150,000.00");
  });

  it("someone on their usual days for the cycle isn't asked about them", async () => {
    const { co, workerId } = people.get("unpaidFirst")!;
    await raw(async () => {
      await db.query(
        `insert into public.rota_pay_exceptions (organisation_id, worker_id, period_start, version,
           usual_days, reason, created_by) values ($1, $2, $3, 1, true, 'Never planned', $4)`,
        [co.owner.orgId, workerId, CYCLE.start, co.hr.id],
      );
    });
    const now = await one("unpaidFirst");
    expect(now.days.leaveNoShiftDecided).toBeUndefined();
    expect(gross(now)).toBe(formatNaira(pay(CASES.unpaidFirst, "usual").gross));
  });

  it("a client's site is read as before: the two ways of asking agree where no rota decides pay", async () => {
    const { co, workerId } = people.get("holidayOff")!;
    await raw(async () => {
      await db.query("delete from public.worker_assignments where worker_id = $1", [workerId]);
    });
    const ask = async (where: string) => {
      const { rows } = await db.query<{ d: unknown }>(
        "select private.leave_no_shift_data($1, $2, $3, $4, $5) as d",
        [co.owner.orgId, workerId, CYCLE.start, CYCLE.end, where],
      );
      return rows[0]!.d as { shifts: string[] };
    };
    const now = await ask("own_premises");
    expect(now.shifts.length).toBeGreaterThan(0);
    expect(now).toEqual(await ask("client_sites"));
  });

  it("shows the pay an answer really gives, the rota deciding once it is given", async () => {
    // Out from the day they joined to the end of the cycle: with no answer nothing is planned for them
    // and the usual days count; the answer is what puts them on the rota.
    const { co } = people.get("fourPlanned")!;
    const allOut: Case = {
      rota: CASES.fourUnclear.rota.filter((d) => d >= "2026-10-01"),
      worked: [],
      startDate: "2026-10-01",
      leave: { from: "2026-10-01", to: CYCLE.end, payPercent: 100 },
      leaveFirst: true,
      next: CASES.fourUnclear.next,
    };
    const workerId = await seed(co, "", "allOut", allOut);
    const { rows } = await db.query<{ id: string }>(
      "select id from public.leave_requests where worker_id = $1",
      [workerId],
    );
    const runId = await create(co, CYCLE.start);
    const ctx = ctxOf(co.hr, "hr", co.owner.orgId);
    const allDays = datesIn([1, 2, 3, 4, 5, 6, 7], "2026-10-01", CYCLE.end);
    const form = (takeBack: boolean) => ({
      runId,
      requestId: rows[0]!.id,
      days: allDays.join(","),
      working: takeBack ? "" : allOut.rota.join(","),
      takeBack: String(takeBack),
      reason: "By the shift pattern of their team",
    });
    const shown = async (takeBack: boolean) =>
      (await previewLeaveDays(ctx, leaveDaysSchema.parse(form(takeBack)))).changes!.find(
        (c) => c.label === "Pay before deductions",
      )!;
    const before = formatNaira(await runGross(runId, workerId));
    const first = await shown(false);
    expect(first.before).toBe(before);
    expect(first.after).not.toBe(before);
    await runMutation(ctx, leaveDaysSpec, form(false));
    expect(formatNaira(await runGross(runId, workerId))).toBe(first.after);
    expect(await shown(true)).toMatchObject({ before: first.after, after: before });
  });
});
