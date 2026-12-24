/**
 * Slice PS.2 (docs/PHASE_5.md "Leavers with nothing due (PS.2)"): somebody who left and is owed nothing isn't on the
 * pay run any more, is named on it, and doesn't count on Metalira's subscription; anybody with anything due stays.
 */
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addDays } from "@/lib/dates";
import { runMutation } from "@/server/identity/mutate";
import { calculateRun } from "@/server/payroll/run";
import { loadRunDetail } from "@/server/payroll/run-data";
import {
  addAdjustmentSpec,
  createOffCycleRunSpec,
  discardRegularRunSpec,
  previewCreateRun,
  previewSubmit,
  recalculateRunSpec,
} from "@/server/payroll/runs";

import {
  admin,
  approve,
  asBefore,
  company,
  ctx,
  db,
  end,
  endPay,
  month,
  now,
  posted,
  prepare,
  startPay,
  submit,
  type Company,
} from "./helpers/pay-company";

beforeAll(startPay);
afterAll(endPay);

/** Their last day, and nothing worked after it. */
async function left(c: Company, n: number, last: string) {
  await asBefore(async () => {
    await db.query("update public.workers set end_date = $2, status = 'ended' where id = $1", [
      c.people[n],
      last,
    ]);
    await db.query("delete from public.timesheet_lines where worker_id = $1 and work_date > $2", [
      c.people[n],
      last,
    ]);
    await db.query(
      "delete from public.shift_assignments where worker_id = $1 and shift_date > $2",
      [c.people[n], last],
    );
  });
}

async function slip(runId: string, workerId: string) {
  const { rows } = await db.query<{ gross: string; paye: string; net: string }>(
    `select gross_kobo::text as gross, paye_kobo::text as paye, net_kobo::text as net from public.payslips
     where run_id = $1 and worker_id = $2`,
    [runId, workerId],
  );
  return rows[0] ?? null;
}

describe("a monthly run", () => {
  it("leaves out only those who left before it with nothing due, by name", async () => {
    const c = await company("leavers", 8, 3);
    await posted(c, 2);
    const before = addDays(now, -1);
    // 1 left with the last cycle; 2 left in this one; 3 before it with a balance; 4 with an unpaid day of overtime;
    // 5 with nothing due and an item added; 6 a month earlier, but paid for the last cycle too.
    await left(c, 1, before);
    await left(c, 2, addDays(now, 10));
    for (const n of [3, 4, 5]) await left(c, n, before);
    await left(c, 6, end(month(now, -2)));
    await asBefore(async () => {
      await db.query(
        `update public.payslips set carried_forward_kobo = 500000 where worker_id = $1 and run_id = (
           select id from public.payroll_runs where organisation_id = $2 and period_start = $3)`,
        [c.people[3], c.org, month(now, -1)],
      );
      await db.query(
        `update public.timesheet_lines set ot_minutes = 60 where id = (
           select l.id from public.timesheet_lines l where l.worker_id = $1 and l.work_date >= $2
             and extract(isodow from l.work_date) = 3 order by l.work_date limit 1)`,
        [c.people[4], month(now, -1)],
      );
      // Not looked at by the run, and said so: a day still waiting for the first, a loan running for the sixth.
      await db.query(
        `update public.timesheet_lines set status = 'pending' where id = (
           select l.id from public.timesheet_lines l where l.worker_id = $1 and l.work_date >= $2
             and extract(isodow from l.work_date) = 3 order by l.work_date limit 1)`,
        [c.people[1], month(now, -2)],
      );
      await db.query(
        `insert into public.payroll_adjustments (organisation_id, run_id, worker_id, kind, label, amount_kobo, pensionable,
           taxable, series_id, instalment_number, instalment_count, reason, created_by)
         select $1, id, $2, 'deduction', 'Loan', 100000, false, false, gen_random_uuid(), 1, 3, 'Loan', $3
         from public.payroll_runs where organisation_id = $1 and period_start = $4`,
        [c.org, c.people[5], c.hr.id, month(now, -2)],
      );
    });
    const said = await previewCreateRun(ctx(c, c.hr, "hr"), { periodStart: now } as never);
    expect(said.summary).toContain("Left, nothing due: 2 people, not on this run.");

    const runId = await prepare(c);
    const d = (await loadRunDetail(c.hr.client, c.org, runId))!;
    const gone = [c.people[1]!, c.people[5]!].sort();
    expect([...d.run.nothingDue].sort()).toEqual(gone);
    expect(d.nothingDue).toMatchObject([
      { name: "Musa Worker2", waitingDays: 1, runningItem: false },
      { name: "Musa Worker6", waitingDays: 0, runningItem: true },
    ]);
    expect(d.nothingDue[0]!.endDate).toBe(before);
    expect(d.payslips.map((p) => p.workerId).sort()).toEqual(
      c.people.filter((id) => !gone.includes(id)).sort(),
    );
    expect(d.run.totals.workerCount).toBe(6);
    // Paid after they left: on the run, with what a person has to look at.
    expect(d.anomalies.filter((a) => a.code === "paid_after_leaving")).toMatchObject([
      {
        workerId: c.people[6],
        severity: "warning",
        detail: { paid_to: before, last_day: end(month(now, -2)) },
      },
    ]);
    expect(d.anomalies.filter((a) => gone.includes(a.workerId ?? ""))).toEqual([]);
    // Everybody with something due is still there, and it is what is due.
    expect(BigInt((await slip(runId, c.people[4]!))!.gross)).toBeGreaterThan(0n);
    const { data: sum } = await admin
      .from("payslips")
      .select("carried_forward_kobo")
      .eq("run_id", runId)
      .eq("worker_id", c.people[3]!);
    expect(sum).toEqual([{ carried_forward_kobo: 500_000 }]);

    // A loan a final pay has set off isn't running any more.
    const running = async () =>
      (
        await db.query<{ p: { running_item: boolean }[] }>(
          "select private.payroll_nothing_due_people($1, $2::uuid[]) as p",
          [c.org, [c.people[5]]],
        )
      ).rows[0]!.p[0]!.running_item;
    await db.query("begin");
    await db.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
    expect(await running()).toBe(true);
    await db.query("set local session_replication_role = replica");
    await db.query("alter table public.payroll_adjustments disable trigger user");
    await db.query(
      `insert into public.payroll_adjustments (organisation_id, run_id, worker_id, kind, label, amount_kobo, pensionable, taxable,
         series_id, instalment_number, instalment_count, reason, created_by, set_off_series_id, set_off_instalments,
         set_off_agreement_id)
       select organisation_id, run_id, worker_id, kind, 'Loan set off', 200000, false, false, gen_random_uuid(), 1, 1, 'Left',
         created_by, series_id, 2, gen_random_uuid()
       from public.payroll_adjustments where worker_id = $1`,
      [c.people[5]],
    );
    expect(await running()).toBe(false);
    await db.query("rollback");

    // An item puts somebody back on it. (The app adds one only for people employed in the cycle; a run may hold others.)
    await asBefore(() =>
      db.query(
        `insert into public.payroll_adjustments (organisation_id, run_id, worker_id, kind, label, amount_kobo, pensionable,
           taxable, series_id, instalment_number, instalment_count, reason, created_by)
         values ($1, $2, $3, 'earning', 'Kit returned', 500000, false, true, gen_random_uuid(), 1, 1, 'Deposit', $4)`,
        [c.org, runId, c.people[5], c.hr.id],
      ),
    );
    await runMutation(ctx(c, c.hr, "hr"), recalculateRunSpec, { runId });
    expect((await slip(runId, c.people[5]!))!.net).toBe("500000");
    const now2 = (await loadRunDetail(c.hr.client, c.org, runId))!;
    expect(now2.run.nothingDue).toEqual([c.people[1]]);
    const submitting = await previewSubmit(ctx(c, c.hr, "hr"), { runId });
    expect(submitting.summary).toContain("Left, nothing due: 1 person, not on this run.");
    expect(submitting.changes).toContainEqual({
      label: "Left, nothing due: 1 person",
      after: expect.stringContaining("Musa Worker2 (SP-2, last day"),
    });

    // Once it is submitted the list is what the approver saw.
    await submit(c, runId);
    await expect(
      db.query("update public.payroll_runs set nothing_due = '{}' where id = $1", [runId]),
    ).rejects.toThrow("Only a draft run is recalculated.");
  }, 120_000);

  it("somebody paid past their last day stays until it is handled, and comes back if the facts change", async () => {
    const c = await company("paid-past", 2, 3);
    await posted(c, 2);
    const id = c.people[1]!;
    await left(c, 1, addDays(now, -15));
    const said = async (runId: string) =>
      (
        await db.query<{ detail: unknown }>(
          "select detail from public.payroll_anomalies where run_id = $1 and code = 'paid_after_leaving'",
          [runId],
        )
      ).rows.map((r) => r.detail);
    const first = await prepare(c);
    expect(await said(first)).toEqual([{ paid_to: addDays(now, -1), last_day: addDays(now, -15) }]);
    expect((await slip(first, id))!.net).toBe("0");
    // It can't be submitted before a person marks it; marked and approved, it is handled.
    await submit(c, first);
    await approve(c, first);
    const next = await prepare(c, month(now, 1));
    expect(await said(next)).toEqual([]);
    expect(await slip(next, id)).toBeNull();
    // Another last day is another question.
    await left(c, 1, addDays(now, -20));
    await runMutation(ctx(c, c.hr, "hr"), recalculateRunSpec, { runId: next });
    expect(await said(next)).toEqual([{ paid_to: addDays(now, -1), last_day: addDays(now, -20) }]);
    // A correction of that payslip may be for something else: it is said, and ends nothing.
    await asBefore(() =>
      db.query(
        `insert into public.payroll_adjustments (organisation_id, run_id, worker_id, kind, label, amount_kobo, pensionable,
           taxable, series_id, instalment_number, instalment_count, reason, created_by, corrects_payslip_id)
         select $1, $2, $3, 'deduction', 'Uniform', 100000, false, false, gen_random_uuid(), 1, 1, 'Other', $4, p.id
         from public.payslips p join public.payroll_runs r on r.id = p.run_id
         where p.worker_id = $3 and r.period_start = $5`,
        [c.org, first, id, c.hr.id, month(now, -1)],
      ),
    );
    await runMutation(ctx(c, c.hr, "hr"), recalculateRunSpec, { runId: next });
    expect(await said(next)).toEqual([
      { paid_to: addDays(now, -1), last_day: addDays(now, -20), naira: "1,000", kobo: 0 },
    ]);
    // Nothing of theirs left for a run to read: the warning alone, with no payslip.
    await asBefore(() => db.query("delete from public.timesheet_lines where worker_id = $1", [id]));
    await runMutation(ctx(c, c.hr, "hr"), recalculateRunSpec, { runId: next });
    expect(await said(next)).toHaveLength(1);
    expect(await slip(next, id)).toBeNull();
  }, 120_000);

  it("those left off count as changed by whoever recorded their tax records, and a late day stops the approval", async () => {
    const c = await company("toucher", 3, 3);
    await posted(c, 2);
    await left(c, 1, addDays(now, -1));
    const runId = await prepare(c);
    const touchers = async () =>
      (
        await db.query<{ t: string[] }>(
          "select private.payroll_run_touchers($1, $2)::text[] as t",
          [c.org, runId],
        )
      ).rows[0]!.t;
    expect(await touchers()).not.toContain(c.fin2.id);
    await asBefore(() =>
      db.query(
        `insert into public.payroll_opening_balances (organisation_id, worker_id, tax_year, as_of_month, ytd_gross_kobo,
           ytd_chargeable_kobo, ytd_paye_kobo, ytd_pension_kobo, reason, created_by)
         select $1, $2, extract(year from pay_date), date_trunc('year', pay_date), 0, 0, 0, 0, 'Started here', $3
         from public.payroll_runs where id = $4`,
        [c.org, c.people[1], c.fin2.id, runId],
      ),
    );
    expect(await touchers()).toContain(c.fin2.id);
    await asBefore(() =>
      db.query("delete from public.payroll_opening_balances where organisation_id = $1", [c.org]),
    );

    // Checked by the approver, then a day of the leaver's is approved, then the run.
    await submit(c, runId);
    const { data: run } = await admin
      .from("payroll_runs")
      .select("inputs_sha256, nothing_due")
      .eq("id", runId)
      .single();
    expect(run!.nothing_due).toEqual([c.people[1]]);
    const check = await admin.rpc("record_payroll_approval_check", {
      p_organisation_id: c.org,
      p_run_id: runId,
      p_actor: c.fin.id,
      p_inputs_sha256: run!.inputs_sha256!,
      p_read_started_at: (await admin.rpc("payroll_clock")).data!,
    });
    expect(check.error).toBeNull();
    const approveNow = () =>
      c.fin.client.rpc("approve_payroll_run", { p_organisation_id: c.org, p_run_id: runId });
    await asBefore(() =>
      db.query(
        `insert into public.timesheet_decisions (organisation_id, line_id, worker_id, decision, actor_id, created_at,
           scheduled_minutes, worked_minutes, late_minutes, early_minutes, ot_minutes)
         select organisation_id, id, worker_id, 'approved', $2, now() + interval '1 second', 480, 480, 0, 0, 0
         from public.timesheet_lines where worker_id = $1 order by work_date desc limit 1`,
        [c.people[1], c.hr.id],
      ),
    );
    expect((await approveNow()).error?.code).toBe("MLPRF");
    // That day was the only reason.
    await asBefore(() =>
      db.query("delete from public.timesheet_decisions where organisation_id = $1", [c.org]),
    );
    expect((await approveNow()).error).toBeNull();
  }, 90_000);

  it("a draft with nobody due anything says to discard it", async () => {
    const c = await company("nobody", 2, 3);
    await posted(c, 2);
    for (const n of [0, 1]) await left(c, n, addDays(now, -1));
    const runId = await prepare(c);
    await expect(submit(c, runId)).rejects.toMatchObject({
      message: expect.stringContaining("Nobody is due anything. Discard this draft."),
    });
  }, 60_000);

  it("the database refuses a list with anybody on it who may be owed something", async () => {
    const c = await company("refused", 4, 3);
    await posted(c, 2);
    await left(c, 1, addDays(now, -1));
    await left(c, 2, addDays(now, 5));
    await left(c, 3, addDays(now, -1));
    const runId = await prepare(c);
    const { data: run } = await admin.from("payroll_runs").select("*").eq("id", runId).single();
    const { payload, inputsSha256 } = await calculateRun(c.hr.client, c.org, {
      runId,
      periodStart: now,
      payDate: run!.pay_date,
      ruleSetId: run!.rule_set_id,
    });
    expect(payload.nothing_due).toEqual([c.people[1]!, c.people[3]!].sort());
    const save = async (nothing_due: unknown, without?: string) =>
      (
        await admin.rpc("save_payroll_results", {
          p_organisation_id: c.org,
          p_run_id: runId,
          p_actor: c.hr.id,
          p_results: {
            ...payload,
            nothing_due,
            payslips: payload.payslips.filter((p) => p.worker_id !== without),
          } as never,
          p_inputs_sha256: inputsSha256,
        })
      ).error?.code ?? "saved";
    expect(await save(payload.nothing_due)).toBe("saved");
    // On the run as well; still employed in it; nobody's; not a list.
    for (const list of [[c.people[0]], [c.people[2]], [randomUUID()], ["nobody"], "all"]) {
      expect(await save(list, c.people[2])).toBe("MLPR6");
    }
    await asBefore(() =>
      db.query(
        "update public.payslips set carried_forward_kobo = 100 where worker_id = $1 and run_id <> $2",
        [c.people[3], runId],
      ),
    );
    expect(await save(payload.nothing_due)).toBe("MLPR6");
    // Nor somebody paid past their last day, until that is handled.
    expect(await save([c.people[1]])).toBe("saved");
    await left(c, 1, addDays(now, -9));
    expect(await save([c.people[1]])).toBe("MLPR6");
  }, 60_000);
});

describe("PAYE over the year", () => {
  it("is the same to the kobo whether a leaver's last item is paid before or after the next monthly run", async () => {
    const paid: Record<string, unknown> = {};
    for (const order of ["item first", "monthly run first"] as const) {
      const c = await company(`paye-${order === "item first" ? "a" : "b"}`, 3, 3);
      await posted(c, 2);
      await left(c, 1, addDays(now, -1));
      const item = async () => {
        const { runId } = await runMutation(ctx(c, c.hr, "hr"), createOffCycleRunSpec, {
          periodStart: month(now, -1),
          payDate: addDays(end(now), 3),
          reason: "one_off",
          note: "Bonus agreed when they left",
          workerIds: [c.people[1]!],
        } as never);
        await runMutation(ctx(c, c.hr, "hr"), addAdjustmentSpec, {
          runId,
          workerId: c.people[1]!,
          kind: "earning",
          label: "Bonus",
          amount: "900000",
          reason: "Agreed",
        } as never);
        await submit(c, runId);
        await approve(c, runId);
        return slip(runId, c.people[1]!);
      };
      const monthly = async () => {
        const runId = await prepare(c);
        expect(await slip(runId, c.people[1]!)).toBeNull();
        await submit(c, runId);
        await approve(c, runId);
      };
      if (order === "item first") {
        paid[order] = await item();
        await monthly();
      } else {
        await monthly();
        paid[order] = await item();
      }
    }
    expect((paid["item first"] as { gross: string }).gross).toBe("90000000");
    expect(BigInt((paid["item first"] as { paye: string }).paye)).toBeGreaterThan(0n);
    expect(paid["monthly run first"]).toEqual(paid["item first"]);
  }, 180_000);
});

describe("Metalira's subscription", () => {
  it("never counts a payslip of 0 of somebody not employed in the month", async () => {
    const c = await company("billed", 4, 3);
    await posted(c, 2);
    const cycle = month(now, -1);
    const [from, to] = [`${cycle.slice(0, 7)}-01`, month(`${cycle.slice(0, 7)}-01`, 1)];
    const counted = async () => {
      const { rows } = await db.query<{ ids: string[] }>(
        "select private.subscription_active_worker_ids($1, $2, $3)::text[] as ids",
        [c.org, from, to],
      );
      return c.people.map((id) => rows[0]!.ids.includes(id));
    };
    expect(await counted()).toEqual([true, true, true, true]);
    // Three people left two months before, with nothing worked since; their payslips of this cycle become 0, but one's.
    for (const n of [1, 2, 3]) await left(c, n, addDays(from, -40));
    await asBefore(() =>
      db.query(
        `update public.payslips set gross_kobo = 0, net_kobo = 0, employer_cost_kobo = 0
         where worker_id = any ($1::uuid[])`,
        [[c.people[0], c.people[1], c.people[2]]],
      ),
    );
    // Employed with a payslip of 0 counts; left with one of 0 doesn't; left and paid does.
    expect(await counted()).toEqual([true, false, false, true]);
    // Back in the month: counted again.
    await asBefore(() =>
      db.query(
        "update public.workers set start_date = $2, end_date = null, status = 'active' where id = $1",
        [c.people[2], addDays(from, 3)],
      ),
    );
    expect(await counted()).toEqual([true, false, true, true]);
  }, 60_000);
});

describe("the activity log", () => {
  it("a draft with 150 items can be discarded, each item on the log once", async () => {
    const c = await company("discard", 3, 1);
    const runId = await prepare(c);
    await asBefore(() =>
      db.query(
        `insert into public.payroll_adjustments (organisation_id, run_id, worker_id, kind, label, amount_kobo, pensionable,
           taxable, series_id, instalment_number, instalment_count, reason, created_by)
         select $1, $2, $3, 'earning', 'Item ' || n, 100000, false, true, gen_random_uuid(), 1, 1, 'Long list', $4
         from generate_series(1, 150) n`,
        [c.org, runId, c.people[0], c.hr.id],
      ),
    );
    await runMutation(ctx(c, c.hr, "hr"), discardRegularRunSpec, {
      runId,
      reason: "Wrong list",
    } as never);
    const { data } = await admin
      .from("audit_log")
      .select("actor_id, before, after, reason")
      .eq("entity_id", runId)
      .eq("action", "payroll.run_discarded");
    const rows = data as unknown as {
      actor_id: string;
      reason: string;
      before: { deleted_adjustments: { id: string }[]; adjustments?: number; part: number };
    }[];
    expect(rows.length).toBeGreaterThan(1);
    expect(rows.every((r) => r.actor_id === c.hr.id && r.reason === "Wrong list")).toBe(true);
    const ids = rows.flatMap((r) => r.before.deleted_adjustments.map((a) => a.id));
    expect(new Set(ids).size).toBe(150);
    expect(ids).toHaveLength(150);
    // How many there were is said once.
    expect(
      rows.flatMap((r) => (r.before.adjustments === undefined ? [] : [r.before.adjustments])),
    ).toEqual([150]);
  }, 60_000);
});
