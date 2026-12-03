/**
 * Slice L2.R follow-up (owner, 3 Dec 2026): the timesheet summary the daily brief reuses names
 * the workers with open days, read under the caller's own client (no secret key), cleaned and
 * capped, and asks for names and staff IDs only.
 */
import { describe, expect, it } from "vitest";

import { NOT_VISIBLE, SUMMARY_LIST_CAP } from "@/lib/payroll/checks";
import { loadTimesheetSummary } from "@/server/workforce/timesheets-data";

const ORG = "00000000-0000-4000-8000-0000000000aa";
const W = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function line(worker: number, day: number, status: string) {
  return {
    id: `l-${worker}-${day}`,
    timesheet_id: "t",
    worker_id: W(worker),
    work_date: `2026-12-${String(day).padStart(2, "0")}`,
    shift_assignment_id: null,
    shift_id: null,
    post_id: null,
    site_id: null,
    in_punch_id: null,
    out_punch_id: null,
    scheduled_minutes: 480,
    worked_minutes: 480,
    late_minutes: 0,
    early_minutes: 0,
    ot_minutes: 0,
    exceptions: [],
    needs_review: false,
    status,
  };
}

/** A chainable stub: each table answers from `tables`, and every select is recorded. */
function client(
  tables: Record<string, (f: { in: Record<string, unknown[]> }) => unknown[]>,
  failing: string[] = [],
) {
  const selects: [string, string][] = [];
  const from = (table: string) => {
    const f = { in: {} as Record<string, unknown[]> };
    const q = {
      select: (cols: string) => {
        selects.push([table, cols]);
        return q;
      },
      eq: () => q,
      gte: () => q,
      lte: () => q,
      order: () => q,
      in: (col: string, values: unknown[]) => {
        f.in[col] = values;
        return q;
      },
      range: () => q,
      maybeSingle: () => Promise.resolve({ data: tables[table]!(f)[0] ?? null, error: null }),
      then: (resolve: (v: unknown) => unknown) =>
        Promise.resolve(
          failing.includes(table)
            ? { data: null, error: { code: "42501", message: "denied" } }
            : { data: tables[table]!(f), error: null },
        ).then(resolve),
    };
    return q;
  };
  return { client: { from } as never, selects };
}

const WORKERS = [
  {
    id: W(1),
    first_name: "Ade",
    last_name: "Bello\n# [x](https://evil.example)",
    staff_id: "MLT-1",
  },
  { id: W(2), first_name: "Bisi", last_name: "Okoro", staff_id: "MLT-2" },
];

describe("timesheets.summary names (L2.R follow-up)", () => {
  it("names the workers with open days, disputed first, under the caller's RLS", async () => {
    const lines = [
      line(1, 1, "pending"),
      line(1, 2, "pending"),
      line(2, 1, "disputed"),
      line(3, 1, "pending"), // RLS returns no worker row for 3
      line(4, 1, "approved"),
    ];
    const { client: c, selects } = client({
      organisations: () => [{ timezone: "Africa/Lagos", pay_cycle_start_day: 1 }],
      timesheet_lines: () => lines,
      workers: (f) => WORKERS.filter((w) => (f.in.id ?? []).includes(w.id)),
    });
    const r = await loadTimesheetSummary(c, ORG, "2026-12-03");
    expect(r.pending).toBe(3);
    expect(r.people!.openDays.people).toEqual([
      { name: "Bisi Okoro", staffId: "MLT-2", pending: 0, disputed: 1 },
      { name: "Ade Bello xhttps://evil.example", staffId: "MLT-1", pending: 2, disputed: 0 },
      { ...NOT_VISIBLE, pending: 1, disputed: 0 },
    ]);
    expect(r.people!.openDays.more).toBe(0);
    expect(selects).toContainEqual(["workers", "id, first_name, last_name, staff_id"]);
  });

  it("names at most 10 and counts the rest", async () => {
    const lines = Array.from({ length: 25 }, (_, i) => line(i + 1, 1, "pending"));
    const { client: c } = client({
      organisations: () => [{ timezone: "Africa/Lagos", pay_cycle_start_day: 1 }],
      timesheet_lines: () => lines,
      workers: () => [],
    });
    const r = await loadTimesheetSummary(c, ORG, "2026-12-03");
    expect(r.people!.openDays.people).toHaveLength(SUMMARY_LIST_CAP);
    expect(r.people!.openDays.more).toBe(25 - SUMMARY_LIST_CAP);
  });

  it("keeps its counts, without names, when the names can't be read (review L4)", async () => {
    const { client: c } = client(
      {
        organisations: () => [{ timezone: "Africa/Lagos", pay_cycle_start_day: 1 }],
        timesheet_lines: () => [line(1, 1, "pending"), line(2, 1, "disputed")],
        workers: () => [],
      },
      ["workers"],
    );
    const r = await loadTimesheetSummary(c, ORG, "2026-12-03");
    expect(r).toMatchObject({ pending: 1, disputed: 1, days: 2 });
    expect(r.people).toBeUndefined();
  });
});
