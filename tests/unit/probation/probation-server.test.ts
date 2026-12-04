/**
 * Slice L2.18 security review fixes (src/server/people/probation.ts):
 * - L1: undecided probations are filtered and counted in the database (open_probations,
 *   open_probation_counts), and ids go to `.in()` in chunks of 200.
 * - L2: ending employment during probation writes the same people.employment_ended event as the
 *   employee page; the reason stays in probation_decisions, never in the audit log (FU.1).
 * - L3: the decisions' note column is never selected; notes come only through
 *   probation_decision_notes, and only when asked for (owner and HR).
 * - L4: Lira's probation.due is for owner and HR (super admins hold the hr pack) only.
 */
import { describe, expect, it } from "vitest";

import { findCapability } from "@/server/capabilities/registry";
import {
  ID_CHUNK,
  PROBATION_DECIDERS,
  PROBATION_NOTE_READERS,
  chunks,
  endProbationSpec,
  loadOpenProbations,
  loadProbationDue,
  loadWorkerProbation,
} from "@/server/people/probation";

type Row = Record<string, unknown>;

interface Call {
  table?: string;
  rpc?: string;
  select?: string;
  in?: unknown[];
  args?: unknown;
}

/** A Supabase stand-in that records every query; `.in()` filters by the listed ids. */
function fake(tables: Record<string, Row[]>, rpcs: Record<string, Row[]>) {
  const calls: Call[] = [];
  return {
    calls,
    client: {
      rpc: async (fn: string, args: unknown) => {
        calls.push({ rpc: fn, args });
        return { data: rpcs[fn] ?? [], error: null };
      },
      from(table: string) {
        const call: Call = { table };
        calls.push(call);
        let rows = tables[table] ?? [];
        const b: Record<string, unknown> = {};
        for (const m of ["order", "limit", "eq"]) b[m] = () => b;
        b.select = (cols: string) => {
          call.select = cols;
          return b;
        };
        b.in = (col: string, ids: unknown[]) => {
          call.in = ids;
          rows = rows.filter((r) => ids.includes(r[col]));
          return b;
        };
        b.maybeSingle = async () => ({ data: rows[0] ?? null, error: null });
        b.then = (resolve: (v: unknown) => unknown) =>
          Promise.resolve({ data: rows, error: null }).then(resolve);
        return b;
      },
    },
  };
}

const ORG = "00000000-0000-4000-8000-0000000000aa";

describe("L1: reads that scale", () => {
  it("splits ids into chunks of 200", () => {
    const ids = Array.from({ length: 450 }, (_, i) => `id-${i}`);
    const parts = chunks(ids);
    expect(ID_CHUNK).toBe(200);
    expect(parts.map((p) => p.length)).toEqual([200, 200, 50]);
    expect(parts.flat()).toEqual(ids);
  });

  it("takes the open list and its counts from the database, never filtering a capped read", async () => {
    const { client, calls } = fake(
      {},
      {
        open_probations: [
          {
            id: "p1",
            worker_id: "w1",
            starts_on: "2026-09-01",
            ends_on: "2026-11-30",
            months: 3,
            first_name: "Musa",
            last_name: "Bello",
            staff_id: "EMP-1",
            job_title: "Guard",
          },
        ],
        open_probation_counts: [{ overdue: 1, in_window: 740, before_window: 0, later: 3000 }],
      },
    );
    const out = await loadOpenProbations(client as never, ORG, "2026-12-04", "2026-12-18");
    expect(calls.map((c) => c.rpc ?? c.table)).toEqual([
      "open_probations",
      "open_probation_counts",
    ]);
    expect(out.counts).toEqual({ overdue: 1, inWindow: 740, beforeWindow: 0, later: 3000 });
    expect(out.due).toHaveLength(1);
    expect(out.due[0]).toMatchObject({ name: "Musa Bello", state: "overdue", decision: null });
  });

  it("gives Lira the database's totals, not the length of a capped list", async () => {
    const { client } = fake(
      { probation_policies: [] },
      {
        organisation_today: [],
        open_probations: [],
        open_probation_counts: [{ overdue: 2, in_window: 900, before_window: 4, later: 10 }],
      },
    );
    const out = await loadProbationDue(client as never, ORG, { days: 31 });
    expect(out).toMatchObject({ overdue: 2, dueInWindow: 900, more: 902, otherUndecided: 14 });
  });
});

describe("L3: notes only for owner and HR", () => {
  const tables = {
    worker_probations: [
      { id: "p1", worker_id: "w1", starts_on: "2026-09-01", ends_on: "2026-11-30", months: 3 },
    ],
    workers: [
      {
        id: "w1",
        first_name: "Musa",
        last_name: "Bello",
        staff_id: "EMP-1",
        job_title: "Guard",
        status: "active",
      },
    ],
    probation_decisions: [
      {
        id: "d1",
        probation_id: "p1",
        decision: "confirmed",
        decided_on: "2026-12-01",
        created_at: "2026-12-01T09:00:00Z",
      },
    ],
  };

  it("never selects the note column, and asks for notes only when told to", async () => {
    const without = fake(tables, {});
    const view = await loadWorkerProbation(without.client as never, ORG, "w1", "2026-12-04");
    expect(view?.decisions).toEqual([
      { decision: "confirmed", note: null, decidedOn: "2026-12-01" },
    ]);
    expect(without.calls.some((c) => c.rpc === "probation_decision_notes")).toBe(false);
    for (const c of without.calls.filter((c) => c.table === "probation_decisions")) {
      expect(c.select).not.toMatch(/note/);
    }

    const withNotes = fake(tables, {
      probation_decision_notes: [{ id: "d1", probation_id: "p1", note: "Settled in well" }],
    });
    const full = await loadWorkerProbation(
      withNotes.client as never,
      ORG,
      "w1",
      "2026-12-04",
      true,
    );
    expect(full?.decisions[0]?.note).toBe("Settled in well");
  });

  it("names owner and HR as the note readers (super admins hold the hr pack)", () => {
    expect([...PROBATION_NOTE_READERS]).toEqual(["owner", "super_admin", "hr"]);
  });
});

describe("L2: ending employment writes the employee page's event", () => {
  it("records people.employment_ended with the end date, never the reason (owner, 4 Dec 2026)", () => {
    const event = endProbationSpec.event?.({
      data: { workerId: "w1", endDate: "2026-12-31", reason: "Not a fit for nights" },
      result: { id: "d1", workerId: "w1" },
    } as never);
    expect(event).toEqual({
      action: "people.employment_ended",
      entity: "workers",
      entityId: "w1",
      after: { end_date: "2026-12-31", probation_decision_id: "d1", reason_hidden: true },
    });
    expect(JSON.stringify(event)).not.toContain("Not a fit for nights");
  });
});

describe("L4: probation.due is for the deciders", () => {
  it("is offered to owner, super admin and HR only", () => {
    expect([...findCapability("probation.due")!.roles]).toEqual([...PROBATION_DECIDERS]);
    expect(findCapability("probation.due")!.roles).not.toContain("admin");
  });
});
