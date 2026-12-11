/**
 * Slice 8.4 review L2: the database's `private.cost_entry_to_month` (migration
 * 20261211140000_project_budget.sql) gives, to the kobo, what 7.1's `costMonthAmounts` gives
 * summed from an entry's start month to the month read, over generated cases: every schedule,
 * positive and negative amounts, spreads of 1 to 60 months, open and closed monthly entries, and
 * months read before the start, inside and after the end.
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  addMonths,
  costMonthAmounts,
  type CostEntrySchedule,
  type Month,
} from "@/lib/revenue/costs";
import { sumKobo } from "@/lib/money";

import { pgClient } from "./helpers/supabase";

let db: pg.Client;

beforeAll(async () => {
  db = await pgClient();
});

afterAll(async () => {
  await db?.end();
});

/** The lib's figure: the months from the start to `asOf`, both included, summed. */
function expected(entry: CostEntrySchedule, asOf: Month): bigint {
  if (entry.startMonth > asOf) return 0n;
  return sumKobo(costMonthAmounts(entry, entry.startMonth, asOf).map((m) => m.amountKobo));
}

interface Case {
  entry: CostEntrySchedule;
  asOf: Month;
}

/** A small deterministic generator, so the cases are the same on every run. */
function rng(seed: number) {
  let x = seed >>> 0;
  return (n: number) => {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    return x % n;
  };
}

function cases(): Case[] {
  const out: Case[] = [];
  const start: Month = "2026-03-01";
  const amounts = [1n, 7n, 59n, 60n, 61n, 100001n, 15000007n, 999999999999n];
  // Months read: well before the start, the month before, the start, inside, the end, after.
  const offsets = [-13, -1, 0, 1, 2, 5, 11, 12, 13, 30, 59, 60, 61, 75];
  for (const base of amounts) {
    for (const amount of [base, -base]) {
      for (const off of offsets) {
        const asOf = addMonths(start, off);
        out.push({
          entry: {
            amountKobo: amount,
            schedule: "one_off",
            startMonth: start,
            endMonth: null,
            spreadMonths: null,
          },
          asOf,
        });
        // Monthly: open, ending at the start, and ending a few months on.
        for (const end of [null, 0, 3, 24]) {
          out.push({
            entry: {
              amountKobo: amount,
              schedule: "recurring_monthly",
              startMonth: start,
              endMonth: end === null ? null : addMonths(start, end),
              spreadMonths: null,
            },
            asOf,
          });
        }
      }
      // Spreads of every length from 1 to 60, read before, during, at the end and after.
      for (let n = 1; n <= 60; n += 1) {
        for (const off of [-1, 0, Math.floor(n / 2), n - 2, n - 1, n, n + 5]) {
          out.push({
            entry: {
              amountKobo: amount,
              schedule: "spread",
              startMonth: start,
              endMonth: null,
              spreadMonths: n,
            },
            asOf: addMonths(start, off),
          });
        }
      }
    }
  }
  // Random extras: other start months (across years), amounts and schedules.
  const r = rng(84);
  for (let i = 0; i < 500; i += 1) {
    const s = addMonths("2024-01-01", r(48));
    const amount = BigInt(r(2_000_000_000)) * (r(2) === 0 ? 1n : -1n) + (r(2) === 0 ? 1n : -1n);
    const kind = r(3);
    const asOf = addMonths(s, r(90) - 15);
    if (kind === 0) {
      out.push({
        entry: {
          amountKobo: amount,
          schedule: "one_off",
          startMonth: s,
          endMonth: null,
          spreadMonths: null,
        },
        asOf,
      });
    } else if (kind === 1) {
      const end = r(3) === 0 ? null : addMonths(s, r(40));
      out.push({
        entry: {
          amountKobo: amount,
          schedule: "recurring_monthly",
          startMonth: s,
          endMonth: end,
          spreadMonths: null,
        },
        asOf,
      });
    } else {
      out.push({
        entry: {
          amountKobo: amount,
          schedule: "spread",
          startMonth: s,
          endMonth: null,
          spreadMonths: 1 + r(60),
        },
        asOf,
      });
    }
  }
  return out;
}

describe("private.cost_entry_to_month equals costMonthAmounts to the kobo (review L2)", () => {
  it("over every schedule, sign, spread length and month read", async () => {
    const all = cases();
    expect(all.length).toBeGreaterThan(2000);
    const { rows } = await db.query<{ i: number; got: string }>(
      `select c.i, private.cost_entry_to_month(c.amount, c.schedule, c.start_month, c.end_month,
          c.spread_months, c.as_of)::text as got
       from unnest($1::int[], $2::bigint[], $3::text[], $4::date[], $5::date[], $6::int[], $7::date[])
         as c(i, amount, schedule, start_month, end_month, spread_months, as_of)
       order by c.i`,
      [
        all.map((_, i) => i),
        all.map((c) => c.entry.amountKobo.toString()),
        all.map((c) => c.entry.schedule),
        all.map((c) => c.entry.startMonth),
        all.map((c) => c.entry.endMonth),
        all.map((c) => c.entry.spreadMonths),
        all.map((c) => c.asOf),
      ],
    );
    expect(rows).toHaveLength(all.length);
    const mismatches = rows
      .map((row) => {
        const c = all[row.i]!;
        const want = expected(c.entry, c.asOf);
        return BigInt(row.got) === want
          ? null
          : {
              ...c.entry,
              amountKobo: c.entry.amountKobo.toString(),
              asOf: c.asOf,
              got: row.got,
              want: want.toString(),
            };
      })
      .filter((m) => m !== null);
    expect(mismatches).toEqual([]);
  });
});
