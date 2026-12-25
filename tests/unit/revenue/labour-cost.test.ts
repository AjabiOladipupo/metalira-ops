/**
 * Slice 7.0 review fixes: the server read (src/server/revenue/labour-cost.ts) with a fake client.
 * - H1: more than 1,000 rows are read page by page (keyset on line_key), none lost.
 * - The engine's cost for an open period is shared across its buckets; months outside the range
 *   are dropped.
 * - L3: a blocking anomaly or a refused worker is `unpriced`, never a ₦0 estimate.
 * - L2: a period that doesn't match today's pay cycle is `unpriced` (cycle_changed).
 * - L5: at most 12 whole months.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const calculateRun = vi.fn();
const loadPayPeriod = vi.fn();
vi.mock("@/server/payroll/run", () => ({ calculateRun: (...a: unknown[]) => calculateRun(...a) }));
vi.mock("@/server/payroll/inputs", () => ({
  loadPayPeriod: (...a: unknown[]) => loadPayPeriod(...a),
}));

import { labourCostInput, loadLabourCost } from "@/server/revenue/labour-cost";

const ORG = "00000000-0000-4000-8000-000000000001";
const SITE_A = "a0000000-0000-4000-8000-00000000000a";
const SITE_B = "a0000000-0000-4000-8000-00000000000b";
const RUN = "d0000000-0000-4000-8000-000000000001";
const worker = (n: number) => `b0000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

interface Row {
  line_key: string;
  worker_id: string;
  month: string;
  bucket: string;
  site_id: string | null;
  contract_id: string | null;
  period_start: string;
  period_end: string;
  approved_minutes: number;
  cost_kobo: number | string | null;
  basis: string;
  run_id: string | null;
  currency: string;
}

function row(over: Partial<Row>): Row {
  const r: Row = {
    line_key: "",
    worker_id: worker(1),
    month: "2026-10-01",
    bucket: "site",
    site_id: SITE_A,
    contract_id: null,
    period_start: "2026-09-20",
    period_end: "2026-10-19",
    approved_minutes: 60,
    cost_kobo: 100,
    basis: "actual",
    run_id: RUN,
    currency: "NGN",
    ...over,
  };
  r.line_key ||= `${r.basis}|${r.period_start}|${r.worker_id}|${r.run_id ?? ""}|${r.month}|${r.bucket}|${r.site_id ?? ""}`;
  return r;
}

/** A client whose rpc pages `rows` as the database does (keyset on line_key, at most 1,000). */
function fakeClient(rows: Row[]) {
  const sorted = [...rows].sort((a, b) => (a.line_key < b.line_key ? -1 : 1));
  const calls: { p_after?: string; p_limit?: number }[] = [];
  const rpc = (_name: string, args: { p_after?: string; p_limit?: number }) => {
    // Slice 3.11: nobody's cost is split.
    if (_name === "worker_cost_split_view") return Promise.resolve({ data: [], error: null });
    calls.push(args);
    const after = sorted.filter((r) => args.p_after === undefined || r.line_key > args.p_after);
    const page = after.slice(0, Math.min(args.p_limit ?? 1000, 1000));
    return Promise.resolve({ data: page, error: null });
  };
  return { client: { rpc } as never, calls };
}

const input = (from: string, to: string) => labourCostInput.parse({ from, to });

beforeEach(() => {
  calculateRun.mockReset();
  loadPayPeriod.mockReset();
  loadPayPeriod.mockImplementation((_s: unknown, _o: unknown, date: string) =>
    Promise.resolve(
      date === "2026-10-20"
        ? { start: "2026-10-20", end: "2026-11-19", payDate: "2026-11-25" }
        : { start: "2026-09-20", end: "2026-10-19", payDate: "2026-10-25" },
    ),
  );
});

describe("loadLabourCost", () => {
  it("reads every row past the 1,000-row cap (H1)", async () => {
    const rows = Array.from({ length: 2_501 }, (_, i) =>
      row({ worker_id: worker(i + 1), cost_kobo: 1000 + i }),
    );
    const { client, calls } = fakeClient(rows);
    const result = await loadLabourCost(client, ORG, input("2026-10-01", "2026-10-31"));
    expect(result.lines).toHaveLength(2_501);
    expect(new Set(result.lines.map((l) => l.workerId)).size).toBe(2_501);
    const total = result.lines.reduce((s, l) => s + l.costKobo, 0n);
    expect(total).toBe(BigInt(rows.reduce((s, r) => s + Number(r.cost_kobo), 0)));
    expect(calls.length).toBeGreaterThanOrEqual(3);
    expect(calls[1]?.p_after).toBeDefined();
    expect(calculateRun).not.toHaveBeenCalled();
  });

  it("shares the engine's cost for an open period and drops months outside the range", async () => {
    const open = {
      basis: "estimate",
      run_id: null,
      cost_kobo: null,
      period_start: "2026-10-20",
      period_end: "2026-11-19",
    };
    const { client } = fakeClient([
      row({ ...open, month: "2026-10-01", site_id: SITE_A, approved_minutes: 600 }),
      row({ ...open, month: "2026-11-01", site_id: SITE_B, approved_minutes: 400 }),
    ]);
    calculateRun.mockResolvedValue({
      workers: [{ workerId: worker(1), payslip: { employerCostKobo: 1001n } }],
      failed: [],
      anomalies: [],
    });
    const result = await loadLabourCost(client, ORG, input("2026-10-01", "2026-10-31"));
    expect(calculateRun).toHaveBeenCalledWith(
      client,
      ORG,
      { runId: null, periodStart: "2026-10-20", payDate: "2026-11-25", ruleSetId: null },
      { workerIds: [worker(1)] },
    );
    // 1001 × 600/1000 = 600.6 and 400.4: the October share takes the extra kobo.
    expect(result.lines).toEqual([
      expect.objectContaining({
        month: "2026-10-01",
        siteId: SITE_A,
        costKobo: 601n,
        basis: "estimate",
        approvedMinutes: 600,
      }),
    ]);
    expect(result.unpriced).toEqual([]);
  });

  it("lists a blocked or refused worker as unpriced, never ₦0 (L3)", async () => {
    const open = {
      basis: "estimate",
      run_id: null,
      cost_kobo: null,
      period_start: "2026-10-20",
      period_end: "2026-11-19",
    };
    const { client } = fakeClient([
      row({ ...open, worker_id: worker(1) }),
      row({ ...open, worker_id: worker(2) }),
      row({ ...open, worker_id: worker(3) }),
    ]);
    calculateRun.mockResolvedValue({
      workers: [
        { workerId: worker(1), payslip: { employerCostKobo: 0n } },
        { workerId: worker(3), payslip: { employerCostKobo: 500n } },
      ],
      failed: [worker(2)],
      anomalies: [
        { workerId: worker(1), code: "no_pay_rate", severity: "blocking", detail: {} },
        { workerId: null, code: "previous_not_posted", severity: "blocking", detail: {} },
      ],
    });
    const result = await loadLabourCost(client, ORG, input("2026-10-01", "2026-10-31"));
    expect(result.unpriced).toEqual([
      {
        workerId: worker(1),
        periodStart: "2026-10-20",
        months: ["2026-10-01"],
        reason: "engine",
      },
      {
        workerId: worker(2),
        periodStart: "2026-10-20",
        months: ["2026-10-01"],
        reason: "engine",
      },
    ]);
    expect(result.lines.map((l) => [l.workerId, l.costKobo])).toEqual([[worker(3), 500n]]);
  });

  it("doesn't price a period the pay cycle no longer has (L2)", async () => {
    const { client } = fakeClient([
      row({
        basis: "estimate",
        run_id: null,
        cost_kobo: null,
        period_start: "2026-10-15",
        period_end: "2026-11-14",
      }),
    ]);
    loadPayPeriod.mockResolvedValue({
      start: "2026-09-20",
      end: "2026-10-19",
      payDate: "2026-10-25",
    });
    const result = await loadLabourCost(client, ORG, input("2026-10-01", "2026-10-31"));
    expect(result.unpriced).toEqual([
      {
        workerId: worker(1),
        periodStart: "2026-10-15",
        months: ["2026-10-01"],
        reason: "cycle_changed",
      },
    ]);
    expect(result.lines).toEqual([]);
    expect(calculateRun).not.toHaveBeenCalled();
  });
});

describe("labourCostInput (L5)", () => {
  it("takes at most 12 whole months", () => {
    expect(labourCostInput.safeParse({ from: "2026-01-15", to: "2026-12-31" }).success).toBe(true);
    expect(labourCostInput.safeParse({ from: "2026-01-31", to: "2027-01-01" }).success).toBe(false);
    expect(labourCostInput.safeParse({ from: "2026-10-02", to: "2026-10-01" }).success).toBe(false);
    expect(labourCostInput.safeParse({ from: "2026-02-30", to: "2026-03-01" }).success).toBe(false);
  });
});
