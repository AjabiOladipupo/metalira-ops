/**
 * Slice L2.19: "Apply rotations" (src/server/workforce/rotation-apply.ts) and Lira's card over it
 * (src/server/lira/rotation-card.ts): the list made as the person, the pins rechecked at Confirm,
 * only ticked rows assigned, each through roster.assign, refusals reported per row, and only
 * counts sent to the model.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { MutationError, type MutationContext } from "@/server/identity/mutate";

import { lagosTomorrow, planContextJson, ROT } from "./rotation-fixture";

// The shift cap, lowered by one test to show Confirm checks it again on the ticked plans.
const cap = vi.hoisted(() => ({ value: null as number | null }));
vi.mock("@/lib/roster/rotation", async (original) => {
  const real = await original<typeof import("@/lib/roster/rotation")>();
  return {
    ...real,
    get ROTATION_MAX_ASSIGNMENTS() {
      return cap.value ?? real.ROTATION_MAX_ASSIGNMENTS;
    },
  };
});

vi.mock("@/server/people/certificates-data", async (original) => ({
  ...(await original<typeof import("@/server/people/certificates-data")>()),
  loadRosterCertificateNotes: vi.fn(async () => ({})),
}));
vi.mock("@/server/workforce/roster-data", async (original) => ({
  ...(await original<typeof import("@/server/workforce/roster-data")>()),
  loadRosterSites: vi.fn(async () => [
    {
      id: ROT.site,
      name: "Apapa Warehouse 1",
      clientName: "Greenfield Foods",
      archived: false,
      kind: "client",
      scope: "all",
    },
  ]),
}));

const {
  applyRotationsPreviewOf,
  applyRotationsSpec,
  loadPlanContext,
  prepareRotationPlan,
  runApplyRotations,
} = await import("@/server/workforce/rotation-apply");
const { ROTATION_CARDS, prepareApplyRotations } = await import("@/server/lira/rotation-card");

const FROM = lagosTomorrow();
let context: ReturnType<typeof planContextJson>;
let own: string[] = [];
const assigned: { p_worker_id: string; p_shift_date: string; p_post_id: string }[] = [];

function fakeSupabase() {
  return {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      if (fn === "rotation_plan_context") return { data: context, error: null };
      if (fn === "assign_worker_to_shift") {
        assigned.push(args as (typeof assigned)[number]);
        return { data: { assignment_id: "a", shift_id: "s", mapped: true }, error: null };
      }
      return { data: null, error: { code: "42883" } };
    },
    from: (table: string) => {
      const b: Record<string, unknown> = {};
      b.select = () => b;
      b.eq = () => b;
      b.in = () => b;
      // The person's own records (slice 12.8d): their login's, and any they were linked to.
      b.then = (done: (v: unknown) => unknown) =>
        done({
          data: table === "manager_clock_links" ? own.map((worker_id) => ({ worker_id })) : [],
          error: null,
        });
      b.maybeSingle = async () => ({ data: { timezone: "Africa/Lagos" }, error: null });
      return b;
    },
  };
}

function ctx(): MutationContext {
  return {
    supabase: fakeSupabase(),
    organisationId: ROT.org,
    userId: "00000000-0000-4000-8000-0000000000e1",
    role: "ops_manager",
  } as unknown as MutationContext;
}

beforeEach(() => {
  context = planContextJson({ from: FROM, days: 14 });
  assigned.length = 0;
  own = [];
  cap.value = null;
});

async function prepared(weeks = 2) {
  const out = await prepareRotationPlan(ctx(), weeks, null);
  if (!out.ok) throw new Error(out.reason);
  return out;
}

describe("the list", () => {
  it("has one row a person, in name order, from tomorrow", async () => {
    const out = await prepared();
    expect(out.input.from).toBe(FROM);
    expect(out.input.rows.map((r) => [r.key, r.workerId])).toEqual([
      ["r1", ROT.bisi],
      ["r2", ROT.musa],
    ]);
    expect(out.plans.map((p) => p.shifts.length)).toEqual([10, 10]);
  });

  it("previews counts in the sentence and names only on the rows", async () => {
    const out = await prepared();
    const preview = await applyRotationsPreviewOf(ctx(), out.input, out.context);
    expect(preview.summary).toContain("Assigns 20 shifts for 2 people");
    expect(preview.summary).toContain("Nothing is published.");
    expect(preview.summary).not.toMatch(/Bisi|Musa/);
    expect(preview.pick!.rows.map((r) => r.label)).toEqual([
      "Bisi Ade (EMP-7)",
      "Musa Bello (EMP-1)",
    ]);
    expect(preview.changes.find((c) => c.label === "Site")!.after).toBe(
      "Every client site whose rota you plan",
    );
  });

  it("shows skipped days with the reason", async () => {
    context = planContextJson({
      from: FROM,
      days: 14,
      bisiLeave: { start: FROM, end: FROM },
    });
    const out = await prepared();
    const preview = await applyRotationsPreviewOf(ctx(), out.input, out.context);
    expect(preview.pick!.rows[0]!.note).toContain("on approved leave");
  });

  it("leaves one's own shifts out with the reason, and does the rest (slice 12.8d)", async () => {
    own = [ROT.bisi];
    const out = await prepared();
    expect(out.plans.map((p) => p.shifts.length)).toEqual([0, 10]);
    const preview = await applyRotationsPreviewOf(ctx(), out.input, out.context);
    expect(preview.pick!.rows[0]).toMatchObject({ after: "No shifts to add" });
    expect(preview.pick!.rows[0]!.note).toContain("your own shifts, so someone else adds them");
    const result = await runApplyRotations({
      ...ctx(),
      data: { ...out.input, selected: ["r1", "r2"] },
    });
    expect(result.assigned).toBe(10);
    expect(new Set(assigned.map((a) => a.p_worker_id))).toEqual(new Set([ROT.musa]));
  });

  it("refuses a window over 6 weeks", async () => {
    await expect(prepareRotationPlan(ctx(), 7, null)).resolves.toMatchObject({ ok: false });
  });
});

describe("Confirm", () => {
  it("assigns only the ticked rows, each shift through roster.assign", async () => {
    const out = await prepared();
    const result = await runApplyRotations({ ...ctx(), data: { ...out.input, selected: ["r1"] } });
    expect(result).toMatchObject({ assigned: 10, unticked: 1 });
    expect(result.rows).toEqual([
      { key: "r1", person: "Bisi Ade (EMP-7)", outcome: "assigned", assigned: 10, planned: 10 },
    ]);
    expect(assigned).toHaveLength(10);
    expect(new Set(assigned.map((a) => a.p_worker_id))).toEqual(new Set([ROT.bisi]));
  });

  it("assigns nothing for a row whose rotation or roster changed", async () => {
    const out = await prepared();
    context = planContextJson({ from: FROM, days: 14, bisiLeave: { start: FROM, end: FROM } });
    const result = await runApplyRotations({
      ...ctx(),
      data: { ...out.input, selected: ["r1", "r2"] },
    });
    expect(result.rows[0]).toMatchObject({ outcome: "changed", assigned: 0 });
    expect(result.rows[1]).toMatchObject({ outcome: "assigned", assigned: 10 });
    expect(assigned.every((a) => a.p_worker_id === ROT.musa)).toBe(true);
  });

  it("reports a refused shift on its row and carries on", async () => {
    const out = await prepared();
    let n = 0;
    const result = await runApplyRotations(
      { ...ctx(), data: { ...out.input, selected: ["r1"] } },
      loadPlanContext,
      async () => {
        n += 1;
        if (n === 2) throw new MutationError("invalid", "This person is on another shift");
      },
    );
    expect(result.rows[0]).toMatchObject({ outcome: "partly", assigned: 9, planned: 10 });
    expect(result.rows[0]!.reason).toContain("This person is on another shift");
  });

  it("checks the shift cap again on the ticked plans (security S1)", async () => {
    const out = await prepared();
    cap.value = 15;
    await expect(
      runApplyRotations({ ...ctx(), data: { ...out.input, selected: ["r1", "r2"] } }),
    ).rejects.toMatchObject({ code: "invalid", message: expect.stringContaining("more than 15") });
    expect(assigned).toEqual([]);
    // One person's 10 shifts fit.
    const one = await runApplyRotations({ ...ctx(), data: { ...out.input, selected: ["r2"] } });
    expect(one).toMatchObject({ assigned: 10 });
  });

  it("refuses without the ticked list, and a key that isn't on it", async () => {
    const out = await prepared();
    await expect(runApplyRotations({ ...ctx(), data: out.input })).rejects.toMatchObject({
      code: "forbidden",
    });
    await expect(
      runApplyRotations({
        ...ctx(),
        data: { ...out.input, rows: out.input.rows.slice(0, 1), selected: ["r2"] },
      }),
    ).rejects.toMatchObject({ code: "invalid" });
    expect(assigned).toEqual([]);
  });

  it("is the roster editors' only, with Shifts on and the Roster shown", () => {
    expect(applyRotationsSpec).toMatchObject({ area: "roster", module: "shifts" });
    expect([...applyRotationsSpec.roles].sort()).toEqual(
      ["admin", "ops_manager", "owner", "super_admin"].sort(),
    );
  });
});

describe("Lira's card", () => {
  const card = ROTATION_CARDS["roster.apply_rotations"]!;
  const lira = () =>
    ({ ...ctx(), role: "ops_manager" }) as unknown as Parameters<typeof prepareApplyRotations>[0];

  it("takes weeks and a site by name only, never ids or rows", () => {
    expect(Object.keys(card.fields).sort()).toEqual(["client", "site", "weeks"]);
    expect(Object.keys(card.refuse ?? {}).sort()).toEqual(["from", "rows", "selected", "siteId"]);
    expect(card.pick).toBeDefined();
  });

  it("defaults to 6 weeks and refuses more", async () => {
    context = planContextJson({ from: FROM, days: 42 });
    const out = (await prepareApplyRotations(lira(), {})) as { weeks: number; rows: unknown[] };
    expect(out.weeks).toBe(6);
    expect(out.rows).toHaveLength(2);
    expect(await prepareApplyRotations(lira(), { weeks: 7 })).toBe("Say 1 to 6 weeks.");
    expect(await prepareApplyRotations(lira(), { client: "Greenfield Foods" })).toMatch(
      /Name the site too/,
    );
  });

  it("sends the model the sentence, never a name", async () => {
    const out = await prepared();
    const preview = await applyRotationsPreviewOf(ctx(), out.input, out.context);
    const sent = card.forModel!(out.input, preview, { role: "ops_manager" });
    expect(sent).toContain(preview.summary);
    expect(sent).not.toMatch(/Bisi|Musa|EMP-/);
  });

  it("says what happened to each ticked row when done", () => {
    const done = card.done(
      {
        from: FROM,
        weeks: 2,
        assigned: 9,
        unticked: 1,
        rows: [
          {
            key: "r1",
            person: "Bisi Ade",
            outcome: "partly",
            assigned: 9,
            planned: 10,
            reason: "x",
          },
        ],
      },
      {},
    );
    expect(done.message).toBe(
      "9 shifts assigned. 1 person not fully assigned: see why below. 1 unticked person left as they were. Nothing is published yet.",
    );
    expect(done.rows).toEqual([{ label: "Bisi Ade", after: "9 of 10 assigned. x" }]);
  });
});
