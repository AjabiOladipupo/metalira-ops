/**
 * Slice 12.6 reviews L1, L2 and L4: the team on Lira's two timesheet cards. The API answers at
 * most 1,000 rows and says nothing about the rest, so a big team is read page by page; the card
 * says when departments under the one named are included; and a path names a department too.
 */
import { describe, expect, it } from "vitest";

import { fillPreviewOf, resolveTeam, type FillPlan } from "@/server/workforce/timesheet-fill";
import { strictPreviewOf, type StrictPlan } from "@/server/workforce/timesheet-strict";

const ORG = "00000000-0000-4000-8000-0000000000aa";
const OPS = "00000000-0000-4000-8000-0000000000d1";
const WAREHOUSE = "00000000-0000-4000-8000-0000000000d2";
const DISPATCH = "00000000-0000-4000-8000-0000000000d3";
const API_CAP = 1000;

const departments = [
  { id: OPS, name: "Operations", parent_id: null },
  { id: WAREHOUSE, name: "Warehouse", parent_id: OPS },
  { id: DISPATCH, name: "Dispatch", parent_id: WAREHOUSE },
].map((d) => ({ ...d, head_worker_id: null, updated_at: "2026-12-22T08:00:00+00:00" }));

/** A database whose API caps every answer at 1,000 rows, as the real one does. */
function fakeDb(workers: { id: string; department_id: string }[]) {
  let workerReads = 0;
  const from = (table: string) => {
    let ids: string[] | null = null;
    let after = "";
    let sorted = false;
    let cap = API_CAP;
    let start = 0;
    const answer = () => {
      if (table === "departments") {
        return { data: departments.slice(start, start + cap), error: null };
      }
      workerReads += 1;
      const rows = workers.filter((w) => (ids ?? []).includes(w.department_id) && w.id > after);
      if (sorted) rows.sort((a, b) => (a.id < b.id ? -1 : 1));
      return { data: rows.slice(0, cap).map(({ id }) => ({ id })), error: null };
    };
    const q = {
      select: () => q,
      eq: () => q,
      in: (_c: string, values: string[]) => ((ids = values), q),
      gt: (_c: string, value: string) => ((after = value), q),
      order: () => ((sorted = true), q),
      limit: (n: number) => ((cap = Math.min(n, API_CAP)), q),
      range: (a: number, b: number) => ((start = a), (cap = Math.min(b - a + 1, API_CAP)), q),
      then: (done: (value: ReturnType<typeof answer>) => unknown) =>
        Promise.resolve(answer()).then(done),
    };
    return q;
  };
  const under: Record<string, string[]> = {
    [OPS]: [OPS, WAREHOUSE, DISPATCH],
    [WAREHOUSE]: [WAREHOUSE, DISPATCH],
    [DISPATCH]: [DISPATCH],
  };
  const rpc = async (_name: string, args: { p_department_id: string }) => ({
    data: under[args.p_department_id],
    error: null,
  });
  const supabase = { from, rpc } as unknown as Parameters<typeof resolveTeam>[0]["supabase"];
  return { ctx: { supabase, organisationId: ORG }, reads: () => workerReads };
}

describe("resolveTeam", () => {
  it("reads every person of a team bigger than one answer of the API", async () => {
    const workers = Array.from({ length: 2345 }, (_, i) => ({
      id: `w${String((i * 7919) % 2345).padStart(5, "0")}`,
      department_id: [OPS, WAREHOUSE, DISPATCH][i % 3]!,
    }));
    const db = fakeDb(workers);
    const team = await resolveTeam(db.ctx, "Operations");
    expect(team.workerIds).toEqual(new Set(workers.map((w) => w.id)));
    expect(db.reads()).toBeGreaterThan(2);
  });

  it("takes a path as the People cards do, and says what is included", async () => {
    const { ctx } = fakeDb([]);
    expect((await resolveTeam(ctx, "operations")).label).toBe(
      "Operations and 2 departments under it",
    );
    expect((await resolveTeam(ctx, "Operations > Warehouse")).label).toBe(
      "Warehouse and 1 department under it",
    );
    expect((await resolveTeam(ctx, "Dispatch")).label).toBe("Dispatch");
    await expect(resolveTeam(ctx, "Dispatch > Warehouse")).rejects.toThrow(
      'No team (department) is called "Dispatch > Warehouse".',
    );
  });
});

describe("the Team row on both cards", () => {
  const range = { from: "2026-12-01", to: "2026-12-02" };
  const scope = { site: null, client: null, team: "Operations and 2 departments under it" };
  const team = (p: { changes: { label: string; after: string }[] }) =>
    p.changes.find((c) => c.label === "Team")?.after;

  it("shows the departments under the team", () => {
    const totals = { days: 1, minutes: 720 };
    const fill = {
      range,
      scope,
      reason: "",
      selection: {
        fills: [],
        cleans: [],
        billing: [],
        officeFilled: 0,
        filled: { days: 0, addedMinutes: 0, afterMinutes: 0 },
        approved: totals,
        left: {},
        leftTotal: 0,
      },
    } as unknown as FillPlan;
    const strict = {
      range,
      scope,
      inReview: 0,
      selection: {
        cleans: [],
        bySite: [],
        workUnits: { billable: 0, withContract: 0, office: 0 },
        approved: totals,
        left: {},
        leftTotal: 0,
      },
    } as unknown as StrictPlan;
    expect(team(fillPreviewOf(fill))).toBe(scope.team);
    expect(team(strictPreviewOf(strict))).toBe(scope.team);
  });
});
