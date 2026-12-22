// Slice 13.1 review M2 and M3: the next pay day is the coming run's own, and company holidays count.
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import { loadHolidaysBefore, loadNextPayPeriod } from "@/server/payroll/next-pay-day";
import type { Database } from "@/types/db";

function fake(rows: unknown[], error: { code: string } | null = null) {
  const ops: [string, unknown[]][] = [];
  const builder: Record<string, unknown> = {};
  for (const op of ["from", "select", "eq", "neq", "is", "in"]) {
    builder[op] = (...args: unknown[]) => {
      ops.push([op, args]);
      return builder;
    };
  }
  builder.then = (resolve: (v: unknown) => void) => resolve({ data: error ? null : rows, error });
  return { client: builder as unknown as SupabaseClient<Database>, ops };
}

const next = (client: SupabaseClient<Database>) =>
  loadNextPayPeriod(client, "org", "2026-12-21", 20, 25);
const run = (status: string) => ({
  period_start: "2026-11-20",
  pay_date: "2026-12-23",
  status,
});

describe("loadNextPayPeriod", () => {
  it("asks only for regular runs that stand", async () => {
    const f = fake([run("review")]);
    expect((await next(f.client)).payDate).toBe("2026-12-23");
    expect(f.ops).toContainEqual(["eq", ["organisation_id", "org"]]);
    expect(f.ops).toContainEqual(["eq", ["kind", "regular"]]);
    expect(f.ops).toContainEqual(["neq", ["status", "reversed"]]);
    expect(f.ops).toContainEqual(["is", ["discarded_at", null]]);
  });

  it("keeps a period whose run is late, not next month's (re-review L2)", async () => {
    const late = { ...run("approved"), pay_date: "2026-12-18" };
    expect(await next(fake([late]).client)).toMatchObject({
      start: "2026-11-20",
      payDate: "2026-12-18",
    });
  });

  it("moves to the next period once the run is released", async () => {
    expect((await next(fake([run("released")]).client)).payDate).toBe("2027-01-25");
  });

  it("keeps the company's default when no run can be read", async () => {
    expect((await next(fake([]).client)).payDate).toBe("2026-12-25");
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect((await next(fake([], { code: "XX" }).client)).payDate).toBe("2026-12-25");
    log.mockRestore();
  });
});

describe("loadHolidaysBefore", () => {
  it("reads the company's live holidays up to the pay day", async () => {
    const f = fake([{ holiday_date: "2026-12-25" }]);
    expect(await loadHolidaysBefore(f.client, "org", "2026-12-25")).toEqual(["2026-12-25"]);
    expect(f.ops).toContainEqual(["is", ["removed_at", null]]);
    const days = f.ops.find(([op]) => op === "in")![1][1] as string[];
    expect(days[0]).toBe("2026-12-25");
    expect(days.every((d) => d <= "2026-12-25")).toBe(true);
  });
});
