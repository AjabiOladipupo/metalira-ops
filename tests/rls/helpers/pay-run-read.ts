/**
 * Slice PS.1 (docs/PHASE_5.md "Pay run speed (PS.1)"): what a pay run reads, worked out for everyone at once
 * instead of day by day. Against the previous read, kept word for word as an oracle
 * (payroll-run-inputs-before.sql), over random companies with 1 to 13 posted months
 * (pay-histories.sql):
 *
 * - Nothing differs but past days a salary already paid, which are left out, and the old shifts of cycles
 *   no remaining day is from. Everybody who was in the run still is.
 * - The engine, run on both, gives everyone the same payslip: net, gross, PAYE, pension, employer cost, every
 *   line with its sources, every flag and day count. The only thing allowed to differ is the payslip's list of
 *   pay-rate versions, which can only get shorter.
 *
 * And the work it takes, counted by the database itself, never timed: it doesn't grow with the months.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parsePayrollInputs, parseRotationDays } from "@/lib/payroll/inputs";
import { NTA_2025_V2 } from "@/lib/payroll/rule-set";
import {
  finalPayslipFor,
  runContext,
  workerCalculation,
  workerEarnings,
  workerTax,
} from "@/lib/payroll/worker-calculation";

import { pgClient } from "./supabase";

const helper = (name: string) => readFileSync(path.join(import.meta.dirname, name), "utf8");
const CYCLE = "2026-11-20";

type Raw = Record<string, unknown> & {
  workers: (Record<string, unknown> & {
    worker_id: string;
    arrears: { id: string; work_date: string }[];
    arrears_shifts: { date: string }[];
  })[];
};
interface Case {
  org: string;
  start: string;
  kind: "regular" | "final_pay" | "missed_worker" | "correction";
  before: Raw;
  after: Raw;
  rotation: unknown;
}

let db: pg.Client;

/** One read: a company's cycle, for everybody or some, for a run or none. */
type Read = Pick<Case, "org" | "start" | "kind"> & { ids: string[] | null; run: string | null };

/** Every read of these companies: each cycle, the draft, no run, part of the people, each off-cycle run. */
async function reads(): Promise<Read[]> {
  const { rows } = await db.query<Read>(
    `select q.org::text, q.start::text, q.kind, q.ids::text[] as ids, q.run::text
     from (
       select g.o as org, date '${CYCLE}' as start, 'regular' as kind, null::uuid[] as ids, null::uuid as run
       from gen_orgs g
       union all
       select g.o, '${CYCLE}', 'regular',
         (select array_agg(w.id) from (select id from public.workers where organisation_id = g.o order by id limit 2) w), null
       from gen_orgs g
       union all
       select r.organisation_id, r.period_start, coalesce(r.off_cycle_reason, 'regular'),
         case when r.kind = 'off_cycle' then (
           select array_agg(w.id) from (select id from public.workers where organisation_id = r.organisation_id order by id desc limit 3) w
         ) end, r.id
       from public.payroll_runs r
       -- Only these companies: another test's may have a thousand people.
       where r.organisation_id in (select o from gen_orgs)
     ) q
     order by q.org, q.start, q.kind, q.run`,
  );
  return rows;
}

/** What the previous read and this one answer. */
async function answers(q: Read): Promise<Case> {
  const { rows } = await db.query<Pick<Case, "before" | "after" | "rotation">>(
    `select private.payroll_run_inputs_old($1, $2, $3, $4) as before,
       private.payroll_run_inputs($1, $2, $3, $4) as after,
       private.payroll_rotation_days($1, $2, $3, $4) as rotation`,
    [q.org, q.start, q.ids, q.run],
  );
  return { ...q, ...rows[0]! };
}

const plain = (value: unknown) =>
  JSON.parse(
    JSON.stringify(value, (_k, v: unknown) => (typeof v === "bigint" ? `${v}n` : v)),
  ) as unknown;

/** Everyone's payslip on these inputs, as a run works it out, or why it can't be. */
function payslips(raw: Raw, rotation: unknown, kind: Case["kind"]) {
  const inputs = parsePayrollInputs(raw);
  const days = parseRotationDays(rotation);
  const version = { id: "v2", effectiveFrom: "2020-01-01", effectiveTo: null, set: NTA_2025_V2 };
  const ctx = runContext({
    kind,
    inputs,
    payDate: inputs.period.payDate,
    versions: [version],
    holidayRates: [],
    runVersion: version,
    tax: { headcount: 20, itfTurnoverOver50m: false, goLiveMonth: null, workers: new Map() },
    arrearsPayYears: new Map(),
  });
  return new Map(
    inputs.workers.map((w) => {
      const { payRateIds, ...earnings } = workerEarnings(ctx, w, {
        rotation: days.get(w.workerId),
      });
      let slip: unknown;
      try {
        slip = workerCalculation(ctx, {
          worker: w,
          earnings: { ...earnings, payRateIds },
          adjustments: [],
          carriedKobo: 0n,
          carryWindow: null,
          finalPayslip: finalPayslipFor(ctx, w),
          tax: workerTax(ctx, w, []),
          itfApplies: true,
        });
      } catch (error) {
        slip = (error as Error).message;
      }
      return [w.workerId, { payRateIds, result: plain({ earnings, slip }) }];
    }),
  );
}

const without = (raw: Raw) => ({
  ...raw,
  workers: raw.workers.map((w) => ({ ...w, arrears: null, arrears_shifts: null })),
});

const COMPANIES = 14;
const PARTS = 12;

/** The proof for one seed: the companies are made once, and their reads dealt out over the tests. */
export function payRunReadProof(seed: number) {
  describe(`what a run reads (seed ${seed})`, () => {
    let all: Read[] = [];
    const checked = new Set<string>();
    const seen = { reads: 0, days: 0, left: 0, people: 0, paid: 0 };

    beforeAll(async () => {
      db = await pgClient();
      await db.query("begin");
      await db.query(
        "select set_config('request.jwt.claims', '{\"role\":\"service_role\"}', true)",
      );
      await db.query(helper("payroll-run-inputs-before.sql"));
      await db.query(helper("pay-histories.sql"));
      await db.query("select pg_temp.gen($1, $2)", [COMPANIES, seed]);
      all = await reads();
    }, 60_000);
    afterAll(async () => {
      await db?.query("rollback");
      await db?.end();
    });

    it.each(Array.from({ length: PARTS }, (_, n) => n + 1))(
      "pays everyone the same as the previous read (part %s of 12)",
      async (part) => {
        for (const q of all.filter((_, n) => n % PARTS === part - 1)) {
          const c = await answers(q);
          checked.add(c.org);
          seen.reads += 1;
          expect(without(c.after)).toEqual(without(c.before));
          const was = payslips(c.before, c.rotation, c.kind);
          const now = payslips(c.after, c.rotation, c.kind);
          for (const [i, w] of c.before.workers.entries()) {
            const kept = c.after.workers[i]!;
            // What stays is what was there, word for word and in the same order.
            const ids = new Set(kept.arrears.map((a) => a.id));
            expect(kept.arrears).toEqual(w.arrears.filter((a) => ids.has(a.id)));
            const dates = new Set(kept.arrears_shifts.map((s) => s.date));
            expect(kept.arrears_shifts).toEqual(w.arrears_shifts.filter((s) => dates.has(s.date)));
            if (c.kind === "correction") expect(kept.arrears).toEqual(w.arrears);

            const [a, b] = [was.get(w.worker_id)!, now.get(w.worker_id)!];
            expect(b.result, `${c.org} ${c.start} ${c.kind} ${w.worker_id}`).toEqual(a.result);
            expect(a.payRateIds).toEqual(expect.arrayContaining(b.payRateIds));
            seen.people += 1;
            seen.days += w.arrears.length;
            seen.left += w.arrears.length - kept.arrears.length;
            if (JSON.stringify(a.result).includes('"code":"arrears"')) seen.paid += 1;
          }
        }
      },
      120_000,
    );

    it("isn't an empty proof: days were left out, others stayed, and arrears were paid", () => {
      expect(checked.size).toBe(COMPANIES);
      expect(seen.reads).toBe(all.length);
      expect(seen.people).toBeGreaterThan(300);
      expect(seen.left).toBeGreaterThan(200);
      expect(seen.days - seen.left).toBeGreaterThan(200);
      expect(seen.paid).toBeGreaterThan(50);
    });
  });
}
