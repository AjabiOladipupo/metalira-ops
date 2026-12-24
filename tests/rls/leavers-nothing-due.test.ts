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
    // 5 with nothing due and an item added; 6 a month earlier.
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
    });
    const said = await previewCreateRun(ctx(c, c.hr, "hr"), { periodStart: now } as never);
    expect(said.summary).toContain("Left, nothing due: 3 people, not on this run.");

    const runId = await prepare(c);
    const d = (await loadRunDetail(c.hr.client, c.org, runId))!;
    const gone = [c.people[1]!, c.people[5]!, c.people[6]!].sort();
    expect([...d.run.nothingDue].sort()).toEqual(gone);
    expect(d.nothingDue.map((p) => p.name)).toEqual([
      "Musa Worker2",
      "Musa Worker6",
      "Musa Worker7",
    ]);
    expect(d.nothingDue[0]!.endDate).toBe(before);
    expect(d.payslips.map((p) => p.workerId).sort()).toEqual(
      c.people.filter((id) => !gone.includes(id)).sort(),
    );
    expect(d.run.totals.workerCount).toBe(5);
    expect(d.anomalies.filter((a) => gone.includes(a.workerId ?? ""))).toEqual([]);
    // Everybody with something due is still there, and it is what is due.
    expect(BigInt((await slip(runId, c.people[4]!))!.gross)).toBeGreaterThan(0n);
    const { data: sum } = await admin
      .from("payslips")
      .select("carried_forward_kobo")
      .eq("run_id", runId)
      .eq("worker_id", c.people[3]!);
    expect(sum).toEqual([{ carried_forward_kobo: 500_000 }]);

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
    expect(now2.run.nothingDue).toHaveLength(2);
    const submitting = await previewSubmit(ctx(c, c.hr, "hr"), { runId });
    expect(submitting.summary).toContain("Left, nothing due: 2 people, not on this run.");
    expect(submitting.changes).toContainEqual({
      label: "Left, nothing due: 2 people",
      after: expect.stringContaining("Musa Worker2 (SP-2, last day"),
    });

    // Once it is submitted the list is what the approver saw.
    await submit(c, runId);
    await expect(
      db.query("update public.payroll_runs set nothing_due = '{}' where id = $1", [runId]),
    ).rejects.toThrow("Only a draft run is recalculated.");
  }, 120_000);

  it("whoever recorded a leaver's tax records can approve once the run doesn't pay them", async () => {
    const c = await company("toucher", 3, 3);
    await posted(c, 2);
    await left(c, 1, addDays(now, -1));
    const record = (n: number) =>
      asBefore(() =>
        db.query(
          `insert into public.payroll_opening_balances (organisation_id, worker_id, tax_year, as_of_month, ytd_gross_kobo,
             ytd_chargeable_kobo, ytd_paye_kobo, ytd_pension_kobo, reason, created_by)
           select $1, $2, extract(year from pay_date), date_trunc('year', pay_date), 0, 0, 0, 0, 'Started here', $3
           from public.payroll_runs where id = $4`,
          [c.org, c.people[n], c.fin.id, runId],
        ),
      );
    const runId = await prepare(c);
    const touchers = async () =>
      (
        await db.query<{ t: string[] }>(
          "select private.payroll_run_touchers($1, $2)::text[] as t",
          [c.org, runId],
        )
      ).rows[0]!.t;
    await record(1);
    expect(await touchers()).not.toContain(c.fin.id);
    await record(0);
    expect(await touchers()).toContain(c.fin.id);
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
