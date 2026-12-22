/**
 * Slice 12.7 (money re-review M2): someone who moves between a client's site and a place on the
 * rota. What the payroll read sends about them, the days off at the move, and an approval refused
 * when the shifts just after the cycle changed under the figures.
 */
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addDays } from "@/lib/dates";
import { parsePayrollInputs, rosteredCalendar } from "@/lib/payroll/inputs";
import { checkInputsForApproval } from "@/server/payroll/run";

import { dates, MON_FRI, TUE_SAT, WED_SUN } from "../unit/payroll/rota-pay-cases";
import {
  admin,
  approve,
  assistant,
  based,
  closeRotaPay,
  company,
  create,
  current,
  db,
  last,
  office,
  openRotaPay,
  raw,
  submit,
  type Co,
  type Cycle,
} from "./helpers/rota-pay";
import { createTestUser, insertMembership } from "./helpers/supabase";

const EARLY = "2025-06-01";
const wait = () => new Promise((r) => setTimeout(r, 10_500));

beforeAll(openRotaPay, 60_000);
afterAll(closeRotaPay);

async function clientSite(co: Co): Promise<string> {
  const client = await admin
    .from("clients")
    .insert({ organisation_id: co.owner.orgId, name: "Harbour Freight" })
    .select("id")
    .single();
  expect(client.error).toBeNull();
  const site = await admin
    .from("sites")
    .insert({ organisation_id: co.owner.orgId, client_id: client.data!.id, name: "Warehouse 1" })
    .select("id")
    .single();
  expect(site.error).toBeNull();
  return site.data!.id;
}

/** Shifts only: no clock-ins, so nothing here depends on timesheets. */
const rostered = (co: Co, workerId: string, site: string, days: readonly string[]) =>
  raw(async () => {
    for (const d of days) {
      await db.query(
        `insert into public.shift_assignments (organisation_id, shift_id, site_id, shift_date,
           worker_id, starts_at, ends_at, status, assigned_at, created_at)
         values ($1, $2, $3, $4, $5, $4::date + time '08:00', $4::date + time '16:00', 'assigned',
           clock_timestamp(), clock_timestamp())`,
        [co.owner.orgId, randomUUID(), site, d, workerId],
      );
    }
  });

/** The rule, from a date, as if it had been set yesterday. */
const onRota = (co: Co, site: string, from: string) =>
  raw(async () => {
    await db.query(
      `insert into public.office_pay_rules (organisation_id, site_id, version, follows,
         effective_from, created_by, created_at) values ($1, $2, 1, 'rota', $3, $4, now() - interval '1 day')`,
      [co.owner.orgId, site, from, co.owner.id],
    );
  });

async function readOf(co: Co, workerId: string, cycle: Cycle) {
  const { data, error } = await co.hr.client.rpc("payroll_inputs", {
    p_organisation_id: co.owner.orgId,
    p_period_start: cycle.start,
  });
  expect(error).toBeNull();
  const worker = parsePayrollInputs(data).workers.find((w) => w.workerId === workerId)!;
  const calendar = rosteredCalendar(cycle, worker, MON_FRI);
  return {
    next: worker.rosteredNext.filter((n) => n.after === cycle.end),
    has: Object.keys(
      (data as { workers: { worker_id: string }[] }).workers.find((w) => w.worker_id === workerId)!,
    ),
    working: (d: string) => calendar.find((x) => x.date === d)!.working,
  };
}

/** A Monday inside the cycle with a whole week either side of it. */
const mondayIn = (c: Cycle) => dates([1], addDays(c.start, 9), c.end)[0]!;

describe("a move inside the cycle", () => {
  it.each(["to the shop", "to the client"])("%s: the two days off stay days off", async (way) => {
    const co = await company(way === "to the shop" ? "mv-in" : "mv-out");
    const site = await clientSite(co);
    await onRota(co, co.shop, last.start);
    const [from, to] = way === "to the shop" ? [site, co.shop] : [co.shop, site];
    const w = await assistant(co, "Amina");
    const monday = mondayIn(last);
    const wednesday = addDays(monday, 2);
    await based(co, w, from, EARLY);
    await based(co, w, to, wednesday);
    await rostered(co, w, from, dates(WED_SUN, last.start, addDays(monday, -1)));
    await rostered(co, w, to, dates(TUE_SAT, wednesday, last.end));
    const r = await readOf(co, w, last);
    expect([r.working(monday), r.working(addDays(monday, 1))]).toEqual([false, false]);
    expect(r.working(wednesday)).toBe(true);
  });

  it("to a place on the usual days: nothing extra is read, and the usual days count", async () => {
    const co = await company("mv-usual");
    const site = await clientSite(co);
    const w = await assistant(co, "Bello");
    const monday = mondayIn(last);
    await based(co, w, site, EARLY);
    await based(co, w, co.shop, addDays(monday, 2));
    await rostered(co, w, site, dates(WED_SUN, last.start, addDays(monday, -1)));
    const r = await readOf(co, w, last);
    expect(r.has).not.toContain("rostered_next");
    expect(r.has).not.toContain("rota_days");
    expect([r.working(monday), r.working(addDays(monday, 1))]).toEqual([true, true]);
  });
});

describe("a move at the end of the cycle", () => {
  it("reads the first shift after it, on either side, and stops at a place on the usual days", async () => {
    const co = await company("mv-end");
    const site = await clientSite(co);
    const usual = await office(co.owner.orgId, "Yaba office");
    await onRota(co, co.shop, last.start);
    const after = addDays(last.end, 1);
    const shiftDay = addDays(last.end, 3);
    const person = async (name: string, a: string, b: string, days: readonly string[]) => {
      const w = await assistant(co, name);
      await based(co, w, a, EARLY);
      await based(co, w, b, after);
      await rostered(co, w, a, [addDays(last.end, -2)]);
      await rostered(co, w, b, days);
      return readOf(co, w, last);
    };
    const row = (date: string | null) => [{ after: last.end, date }];
    const toShop = await person("Chika", site, co.shop, [shiftDay]);
    expect(toShop.next).toEqual(row(shiftDay));
    expect([toShop.working(addDays(last.end, -1)), toShop.working(last.end)]).toEqual([
      false,
      false,
    ]);
    expect((await person("Dauda", co.shop, site, [shiftDay])).next).toEqual(row(shiftDay));
    expect((await person("Esther", site, co.shop, [])).next).toEqual(row(null));
    expect((await person("Femi", usual, co.shop, [shiftDay])).next).toEqual([]);
    expect((await person("Grace", co.shop, usual, [shiftDay])).next).toEqual([]);
    expect((await person("Hassan", site, usual, [shiftDay])).next).toEqual([]);
    // Staying at the shop needs none: its own last shift says it. The same place given again on
    // the day after reads that same shift, so the days off come out the same.
    const stays = await assistant(co, "Ify");
    await based(co, stays, co.shop, EARLY);
    await rostered(co, stays, co.shop, [addDays(last.end, -2), shiftDay]);
    const kept = await readOf(co, stays, last);
    expect(kept.next).toEqual([]);
    const again = await person("Kemi", co.shop, co.shop, [shiftDay]);
    for (const d of [addDays(last.end, -2), addDays(last.end, -1), last.end])
      expect(again.working(d), d).toBe(kept.working(d));
  }, 60_000);

  it("refuses the approval when that shift was planned after the figures", async () => {
    const co = await company("mv-stale");
    const site = await clientSite(co);
    await onRota(co, co.shop, current.start);
    const w = await assistant(co, "Jide");
    await based(co, w, site, addDays(current.end, 1));
    await rostered(co, w, co.shop, dates(TUE_SAT, current.start, addDays(current.end, -3)));
    await wait();
    const runId = await create(co, current.start);
    await submit(co, runId);
    const changes = () =>
      co.finance.client.rpc("office_rota_changes", {
        p_organisation_id: co.owner.orgId,
        p_run_id: runId,
      });
    expect((await changes()).data).toEqual([]);
    await rostered(co, w, site, [addDays(current.end, 2)]);
    await expect(approve(co, runId)).rejects.toThrow("has changed since");
    // The refusal can say who and where (security L1), to those who read payroll only.
    const { data } = await changes();
    expect(data).toHaveLength(1);
    expect(data![0]!.worker_name).toContain("Jide");
    expect(data![0]!.site_name).toBe("Warehouse 1");
    const ops = await createTestUser("orm-ops");
    await insertMembership(admin, {
      organisation_id: co.owner.orgId,
      user_id: ops.id,
      role: "ops_manager",
    });
    const refused = await ops.client.rpc("office_rota_changes", {
      p_organisation_id: co.owner.orgId,
      p_run_id: runId,
    });
    expect(refused.error?.code).toBe("42501");
  }, 60_000);

  it("refuses it when the rule changes in the week after the cycle", async () => {
    const co = await company("mv-rule");
    const site = await clientSite(co);
    const yaba = await office(co.owner.orgId, "Yaba office");
    await onRota(co, co.shop, current.start);
    const moves = await assistant(co, "Lola");
    const stays = await assistant(co, "Musa");
    await based(co, moves, site, EARLY);
    await based(co, moves, yaba, addDays(current.end, 1));
    for (const [w, place] of [
      [moves, site],
      [stays, co.shop],
    ] as const)
      await rostered(co, w, place, dates(TUE_SAT, current.start, addDays(current.end, -3)));
    await rostered(co, moves, yaba, [addDays(current.end, 3)]);
    await rostered(co, stays, co.shop, [addDays(current.end, 3)]);
    await wait();
    const runId = await create(co, current.start);
    await submit(co, runId);
    // The place they move to goes on the rota from the next cycle's first day.
    await onRota(co, yaba, addDays(current.end, 1));
    await expect(approve(co, runId)).rejects.toThrow("has changed since");
    // And one committed between the approver's own check and the approval is refused as well.
    const { data: run } = await admin.from("payroll_runs").select("*").eq("id", runId).single();
    await raw(async () => {
      await db.query("delete from public.office_pay_rules where site_id = $1", [yaba]);
    });
    await wait();
    const check = await checkInputsForApproval(
      co.finance.client,
      co.owner.orgId,
      {
        id: run!.id,
        periodStart: run!.period_start,
        payDate: run!.pay_date,
        ruleSetId: run!.rule_set_id,
      },
      co.finance.id,
    );
    expect(check.matches).toBe(true);
    await raw(async () => {
      await db.query(
        `insert into public.office_pay_rules (organisation_id, site_id, version, follows,
           effective_from, created_by, created_at) values ($1, $2, 2, 'usual', $3, $4, clock_timestamp())`,
        [co.owner.orgId, co.shop, addDays(current.end, 1), co.owner.id],
      );
    });
    const done = await co.finance.client.rpc("approve_payroll_run", {
      p_organisation_id: co.owner.orgId,
      p_run_id: runId,
    });
    expect(done.error?.code).toBe("MLPRF");
  }, 90_000);

  it("refuses it when the move itself was made after the figures", async () => {
    const co = await company("mv-stale2");
    const site = await clientSite(co);
    await onRota(co, co.shop, current.start);
    const w = await assistant(co, "Kunle");
    await rostered(co, w, co.shop, dates(TUE_SAT, current.start, addDays(current.end, -3)));
    await wait();
    const runId = await create(co, current.start);
    await submit(co, runId);
    await based(co, w, site, addDays(current.end, 1));
    await expect(approve(co, runId)).rejects.toThrow("has changed since");
  }, 60_000);
});
