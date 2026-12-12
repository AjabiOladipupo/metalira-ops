/**
 * Slice 8.6: Lira's project assistant (docs/PHASE_8.md "What 8.6 built"). The reads say "Not
 * shown" for a budget part the role can't see (never ₦0); the plan card finds the project by name
 * as the person, refuses amounts, people and approvals, pins every row, and Confirm creates
 * exactly the ticked rows through the Projects pages' own specs.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { ALL_MODULES_ON } from "@/lib/modules";
import type { ManagerRole } from "@/lib/roles";
import { findCapability } from "@/server/capabilities/registry";
import { capabilityPacks, type ReadContext } from "@/server/capabilities/types";
import { MutationError, type MutationContext } from "@/server/identity/mutate";
import { LIRA_READ_AREAS } from "@/server/lira/areas";
import { LIRA_CARDS, LIRA_MONEY_CARDS } from "@/server/lira/cards";
import { cleanResult } from "@/server/lira/clean";
import { LIRA_LINKS } from "@/server/lira/links";
import { liraInstructions, supervisorInstructions } from "@/server/lira/prompt";
import {
  projectsBudgetRead,
  projectsKpisOffTrackRead,
  projectsOverdueTasksRead,
  projectsStatusRead,
} from "@/server/lira/reads/projects";
import { runLiraRead } from "@/server/lira/tools";
import {
  NO_AMOUNTS,
  PLAN_CHANGED,
  planRowPin,
  prepareProjectPlan,
  projectPlanEvent,
  projectPlanPreviewOf,
  projectPlanSchema,
  runProjectPlan,
  type PlanWriters,
  type ProjectPlanInput,
} from "@/server/projects/lira-plan";

import { prepareScopeChange, scopeChangePreviewOf } from "@/server/projects/lira-scope-change";
import { raiseScopeChangeSchema } from "@/server/projects/scope";

import {
  IKOYI,
  LEKKI,
  PLAN_DEPS,
  planBasis,
  projectDeps,
  SCOPE_DEPS,
  TODAY,
} from "./projects-fixture";

const supabase = { marker: "the user's own client" } as unknown as MutationContext["supabase"];
const USER = "00000000-0000-4000-8000-000000000001";
const ORG = "00000000-0000-4000-8000-0000000000aa";
const json = (x: unknown) => JSON.parse(JSON.stringify(x)) as unknown;

function readCtx(role: ManagerRole): ReadContext {
  return {
    supabase,
    organisationId: ORG,
    viewer: { userId: USER, role, modules: ALL_MODULES_ON, businessType: "workforce" },
  };
}

const prepare = (raw: Record<string, unknown>) =>
  prepareProjectPlan({ supabase, organisationId: ORG }, raw, PLAN_DEPS);

async function prepared(raw: Record<string, unknown>): Promise<ProjectPlanInput> {
  const out = await prepare(raw);
  if (typeof out === "string") throw new Error(out);
  return out;
}

const LEKKI_PLAN = {
  project: "Lekki Fit-out",
  phases: [{ name: "Handover", start: "2027-02-15", end: "2027-02-26" }],
  tasks: [
    { title: "Fit partition boards", phase: "Build", due: "2027-01-15", priority: "high" },
    { title: "Hand over keys and manuals", phase: "Handover", due: "2027-02-26" },
  ],
  kpis: [{ name: "Rooms signed off", unit: "rooms", direction: "higher", target: 6, amber: 4 }],
  metrics: [{ kpi: "Rooms signed off", value: 1 }],
  risks: [
    {
      kind: "risk",
      title: "Paint colour not agreed in time",
      likelihood: "medium",
      impact: "medium",
      mitigation: "Agree samples by 10 Dec",
    },
  ],
};

describe("the registry", () => {
  it("offers one plan card, a write for the project runners and the Projects pack", () => {
    const plan = findCapability("projects.plan")!;
    expect(plan.agent).toBe(true);
    expect(plan.kind).toBe("write");
    expect(LIRA_MONEY_CARDS.has("projects.plan")).toBe(false);
    expect(LIRA_CARDS["projects.plan"]?.pick).toBeDefined();
    expect(capabilityPacks(plan)).toEqual([
      "owner",
      "super_admin",
      "admin",
      "ops_manager",
      "projects",
    ]);
    expect(plan.input).toBe(projectPlanSchema);
  });

  it("tags each read with Projects and a screen, for the readers and the Projects pack", () => {
    for (const name of [
      "projects.status",
      "projects.overdue_tasks",
      "projects.kpis_off_track",
      "projects.budget",
    ]) {
      const c = findCapability(name)!;
      expect(c.agent, name).toBe(true);
      expect(c.kind, name).toBe("read");
      expect(LIRA_READ_AREAS[name], name).toEqual(["projects"]);
      expect(LIRA_LINKS[name]?.href, name).toBe("/app/projects");
      expect([...capabilityPacks(c)].sort(), name).toEqual(
        ["admin", "finance", "ops_manager", "owner", "projects", "super_admin"].sort(),
      );
    }
  });

  it("keeps amounts, edits and decisions on screen", () => {
    for (const name of [
      "projects.save_budget_line",
      "projects.remove_budget_line",
      "projects.decide_scope_change",
      // Slice 8.8: approving a budget line is a second person's, never Lira's.
      "projects.decide_budget_line",
      "projects.save_task",
      "projects.set_member",
      "projects.update_risk",
    ]) {
      expect(findCapability(name)?.agent, name).toBe(false);
    }
    // Slice 8.8 (owner answer 5): Lira drafts a scope change request; a person decides it.
    expect(findCapability("projects.raise_scope_change")?.agent).toBe(true);
  });

  it("refuses HR a project read before reading anything", async () => {
    const out = await runLiraRead(
      {
        supabase,
        userId: USER,
        organisationId: ORG,
        role: "hr",
        modules: ALL_MODULES_ON,
        businessType: "workforce",
      },
      findCapability("projects.overdue_tasks")!,
      {},
    );
    expect(out).toMatchObject({ ok: false, refusal: expect.stringContaining("can't see this") });
  });
});

describe("the reads", () => {
  it("lists open tasks past their deadline with who each is for, latest first", async () => {
    const out = await projectsOverdueTasksRead(readCtx("owner"), {}, projectDeps("owner"));
    if (!("overdue" in out)) throw new Error("expected the overdue list");
    expect(out.overdue).toBe(3);
    expect(out.rows.map((r) => [r.task, r.daysLate, r.for])).toEqual([
      ["Order partition boards", 6, "Ngozi Eze"],
      ["Book electrician for first fix", 3, "Musa Ibrahim"],
      ["Survey camera points", 1, null],
    ]);
  });

  it("judges KPIs on their latest reading, off track first", async () => {
    const out = await projectsKpisOffTrackRead(readCtx("owner"), {}, projectDeps("owner"));
    expect(out).toMatchObject({ offTrack: 1, atRisk: 1, onTrack: 1, noReadingYet: 1 });
  });

  it("says Not shown, never ₦0, for labour pay an admin doesn't see", async () => {
    const out = await projectsBudgetRead(
      readCtx("admin"),
      { project: "Lekki Fit-out" },
      projectDeps("admin"),
    );
    expect(out).toMatchObject({ actual: "Not shown", left: "Not shown", overBudget: "Not shown" });
    expect(JSON.stringify(out)).not.toContain("₦0.00");
    const full = await projectsBudgetRead(
      readCtx("owner"),
      { project: "Lekki Fit-out" },
      projectDeps("owner"),
    );
    expect(full).toMatchObject({ actual: "₦4,200,000.00", left: "₦5,100,000.00" });
  });

  it("says when a named project isn't found or is ambiguous", async () => {
    const out = await projectsStatusRead(
      readCtx("owner"),
      { project: "Victoria Island tower" },
      projectDeps("owner"),
    );
    expect(out).toMatchObject({ found: false });
  });

  it("leaves nothing the result cleaner would hide", async () => {
    const out = await projectsStatusRead(
      readCtx("owner"),
      { project: "Lekki Fit-out" },
      projectDeps("owner"),
    );
    expect(cleanResult(json(out))).toEqual(json(out));
  });
});

describe("the prompts", () => {
  it("tells managers about projects, and never a crew supervisor (review L1)", () => {
    const manager = liraInstructions({ role: "owner", companyName: "Coastline", today: TODAY });
    expect(manager).toContain("- Projects:");
    // Live check projects#11 (11 Dec 2026): the card is proposed in the same turn, never offered later.
    expect(manager).toContain(
      "call the project plan card's propose tool in that same turn with those items; never offer the card as a later step",
    );
    expect(LIRA_CARDS["projects.plan"]?.toolDescription).toMatch(
      /^Call this in the same turn whenever the person asks to add or record something on a project/,
    );
    const supervisor = supervisorInstructions({ companyName: "Coastline", today: TODAY });
    expect(supervisor).not.toMatch(/project/i);
  });
});

describe("recorded project replays match the code", () => {
  const recordings = JSON.parse(
    readFileSync(join(process.cwd(), "fixtures/lira/recordings/projects.json"), "utf8"),
  ) as Record<
    string,
    {
      role: ManagerRole;
      toolResults?: Record<string, unknown>;
      prepared?: Record<string, unknown>;
      previews?: Record<string, unknown>;
      steps: { toolCalls?: { tool: string; input: Record<string, unknown> }[] }[];
    }
  >;
  const READS = {
    "projects.status": projectsStatusRead,
    "projects.overdue_tasks": projectsOverdueTasksRead,
    "projects.kpis_off_track": projectsKpisOffTrackRead,
    "projects.budget": projectsBudgetRead,
  } as const;

  it("records exactly what each read gives the role", async () => {
    let checked = 0;
    for (const [id, rec] of Object.entries(recordings)) {
      for (const [name, recorded] of Object.entries(rec.toolResults ?? {})) {
        const call = rec.steps.flatMap((s) => s.toolCalls ?? []).find((c) => c.tool === name);
        expect(call, `${id}: ${name} is called`).toBeDefined();
        const read = READS[name as keyof typeof READS];
        const out = await read(readCtx(rec.role), call!.input as never, projectDeps(rec.role));
        expect(recorded, `${id}: ${name}`).toEqual(json(out));
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThanOrEqual(7);
  });

  it("records exactly what the plan card prepares and previews", async () => {
    let checked = 0;
    for (const [id, rec] of Object.entries(recordings)) {
      const recorded = rec.prepared?.["projects.plan"];
      if (recorded === undefined) continue;
      const call = rec.steps
        .flatMap((s) => s.toolCalls ?? [])
        .find((c) => c.tool === "propose__projects__plan")!;
      const out = await prepare(call.input);
      expect(json(out), id).toEqual(recorded);
      if (typeof out !== "string") {
        const preview = projectPlanPreviewOf(out, await planBasis(null, out.projectId));
        expect(json(preview), id).toEqual(rec.previews?.["projects.plan"]);
      }
      checked += 1;
    }
    expect(checked).toBeGreaterThanOrEqual(6);
  });
});

describe("recorded scope change replays match the code (slice 8.8)", () => {
  const recordings = JSON.parse(
    readFileSync(join(process.cwd(), "fixtures/lira/recordings/projects.json"), "utf8"),
  ) as Record<
    string,
    {
      prepared?: Record<string, unknown>;
      previews?: Record<string, unknown>;
      steps: { toolCalls?: { tool: string; input: Record<string, unknown> }[] }[];
    }
  >;

  it("records exactly what the scope change card prepares and previews", async () => {
    const ctx = { supabase: null as never, organisationId: ORG };
    let checked = 0;
    for (const [id, rec] of Object.entries(recordings)) {
      const recorded = rec.prepared?.["projects.raise_scope_change"];
      if (recorded === undefined) continue;
      const call = rec.steps
        .flatMap((s) => s.toolCalls ?? [])
        .find((c) => c.tool === "propose__projects__raise_scope_change")!;
      const out = await prepareScopeChange(ctx, call.input, SCOPE_DEPS);
      expect(json(out), id).toEqual(recorded);
      if (typeof out !== "string") {
        const preview = await scopeChangePreviewOf(
          ctx,
          raiseScopeChangeSchema.parse(out),
          SCOPE_DEPS,
        );
        expect(json(preview), id).toEqual(rec.previews?.["projects.raise_scope_change"]);
      }
      checked += 1;
    }
    expect(checked).toBe(3);
  });
});

describe("prepare", () => {
  it("pins every row and lists them in the order Confirm writes them", async () => {
    const out = await prepared(LEKKI_PLAN);
    expect(out.projectId).toBe(LEKKI);
    expect(out.rows.map((r) => [r.key, r.kind])).toEqual([
      ["p1", "phase"],
      ["p2", "task"],
      ["p3", "task"],
      ["p4", "kpi"],
      ["p5", "reading"],
      ["p6", "risk"],
    ]);
    expect(projectPlanSchema.safeParse(out).success).toBe(true);
    const basis = (await planBasis(null, LEKKI))!;
    for (const row of out.rows) expect(row.pin).toBe(planRowPin(row, basis));
  });

  it("refuses any amount, in a field or in the text", async () => {
    expect(
      await prepare({ project: "Lekki Fit-out", tasks: [{ title: "Pay ₦450,000 deposit" }] }),
    ).toBe(NO_AMOUNTS);
    expect(
      await prepare({ project: "Lekki Fit-out", tasks: [{ title: "Order boards", cost: "4000" }] }),
    ).toBe(NO_AMOUNTS);
    expect(
      await prepare({ project: "Lekki Fit-out", phases: [{ name: "Design 2", budget: "1m" }] }),
    ).toBe(NO_AMOUNTS);
    expect(
      await prepare({
        project: "Lekki Fit-out",
        kpis: [{ name: "Spend", unit: "naira", direction: "lower", target: 1 }],
      }),
    ).toBe(NO_AMOUNTS);
    // Review L2: a KPI in a money unit, or about money, would carry an amount in its target.
    for (const unit of [
      "N",
      "n'000",
      "N’000",
      "NGN",
      "naira",
      "kobo",
      "k",
      "M",
      "bn",
      "million",
      "thousand",
    ]) {
      expect(
        await prepare({
          project: "Lekki Fit-out",
          kpis: [{ name: "Progress to date", unit, direction: "higher", target: 2500000 }],
        }),
        unit,
      ).toBe(NO_AMOUNTS);
    }
    for (const name of [
      "Spend to date",
      "Budget used",
      "Labour cost",
      "Revenue",
      "Unit price",
      "Fees",
      "Margin",
    ]) {
      expect(
        await prepare({
          project: "Lekki Fit-out",
          kpis: [{ name, unit: "%", direction: "higher", target: 90 }],
        }),
        name,
      ).toBe(NO_AMOUNTS);
    }
    expect(
      await prepare({
        project: "Lekki Fit-out",
        kpis: [{ name: "Rooms signed off", unit: "rooms", direction: "higher", target: 6 }],
      }),
    ).not.toBe(NO_AMOUNTS);
    expect(
      await prepare({
        project: "Lekki Fit-out",
        risks: [{ kind: "issue", title: "Paid N2.5m late", severity: "high" }],
      }),
    ).toBe(NO_AMOUNTS);
  });

  it("refuses people and approvals", async () => {
    expect(
      await prepare({
        project: "Lekki Fit-out",
        tasks: [{ title: "Order boards", assignee: "Ngozi Eze" }],
      }),
    ).toMatch(/doesn't choose people/);
    expect(
      await prepare({ project: "Lekki Fit-out", phases: [{ name: "Design", approve: true }] }),
    ).toMatch(/never approves/);
  });

  it("refuses a cancelled project, an unknown one and a scope already in force", async () => {
    expect(await prepare({ project: "Ajah Guard House", phases: [{ name: "Slab" }] })).toMatch(
      /cancelled/,
    );
    expect(await prepare({ project: "Banana Island", phases: [{ name: "Slab" }] })).toMatch(
      /no project called Banana Island/,
    );
    expect(
      await prepare({ project: "Lekki Fit-out", scope: [{ part: "deliverable", text: "More" }] }),
    ).toMatch(/already has a scope statement/);
  });

  it("needs a deliverable for a first scope, known phases and KPIs, and past readings", async () => {
    expect(
      await prepare({
        project: "Ikoyi CCTV upgrade",
        scope: [{ part: "out of scope", text: "Cabling" }],
      }),
    ).toMatch(/at least one deliverable/);
    expect(
      await prepare({ project: "Lekki Fit-out", tasks: [{ title: "Paint", phase: "Painting" }] }),
    ).toMatch(/no phase called Painting/);
    expect(
      await prepare({ project: "Lekki Fit-out", metrics: [{ kpi: "Footfall", value: 3 }] }),
    ).toMatch(/no KPI called Footfall/);
    expect(
      await prepare({
        project: "Lekki Fit-out",
        metrics: [{ kpi: "Snags closed", value: 60, date: "2026-12-02" }],
      }),
    ).toMatch(/today or a day that has passed/);
    expect(await prepare({ project: "Lekki Fit-out", phases: [{ name: "build" }] })).toMatch(
      /already a phase/,
    );
    expect(
      await prepare({
        project: "Lekki Fit-out",
        tasks: Array.from({ length: 31 }, (_, i) => ({ title: `Task number ${i + 1}` })),
      }),
    ).toMatch(/more than one card holds/);
  });

  it("refuses ids and unknown keys from the model", async () => {
    expect(await prepare({ project: "Lekki Fit-out", projectId: LEKKI })).toMatch(
      /can't set "projectId"/,
    );
    expect(
      await prepare({ project: "Lekki Fit-out", phases: [{ name: "X1", colour: "red" }] }),
    ).toMatch(/can't set "colour"/);
  });

  it("refuses a card for a project whose plan changed since it was prepared", async () => {
    const input = await prepared(LEKKI_PLAN);
    const basis = (await planBasis(null, LEKKI))!;
    const moved = { ...basis, phases: [...basis.phases, { id: IKOYI, name: "Handover" }] };
    expect(projectPlanPreviewOf(input, moved)).toEqual({ summary: PLAN_CHANGED, changes: [] });
    expect(projectPlanPreviewOf(input, null)).toEqual({ summary: PLAN_CHANGED, changes: [] });
  });
});

describe("Confirm", () => {
  type Call = { kind: keyof PlanWriters; data: Record<string, unknown> };

  function writers(
    fail?: (kind: keyof PlanWriters, data: Record<string, unknown>) => Error | null,
  ) {
    const calls: Call[] = [];
    let n = 0;
    const record =
      (kind: keyof PlanWriters) =>
      async (_ctx: unknown, data: Record<string, unknown>): Promise<{ id: string }> => {
        const error = fail?.(kind, data) ?? null;
        if (error) throw error;
        calls.push({ kind, data });
        n += 1;
        return { id: `00000000-0000-4000-8000-0000000007${String(n).padStart(2, "0")}` };
      };
    const w = {
      scope: record("scope"),
      phase: record("phase"),
      task: record("task"),
      kpi: record("kpi"),
      reading: record("reading"),
      risk: record("risk"),
    } as unknown as PlanWriters;
    return { w, calls };
  }

  const ctx = (data: ProjectPlanInput) => ({
    supabase,
    userId: USER,
    organisationId: ORG,
    role: "ops_manager" as const,
    data,
  });

  it("creates exactly the ticked rows, never an amount or a person", async () => {
    const input = await prepared(LEKKI_PLAN);
    const { w, calls } = writers();
    const result = await runProjectPlan(
      ctx({ ...input, selected: ["p1", "p3", "p4", "p6"] }),
      planBasis,
      w,
    );
    expect(calls.map((c) => c.kind)).toEqual(["phase", "task", "kpi", "risk"]);
    expect(calls[1]!.data).toMatchObject({
      title: "Hand over keys and manuals",
      // The new Handover phase, made first in the same Confirm.
      phaseId: "00000000-0000-4000-8000-000000000701",
      assignee: null,
      status: "todo",
    });
    expect(calls[0]!.data).toMatchObject({ projectId: LEKKI, name: "Handover" });
    for (const c of calls) {
      const keys = Object.keys(c.data);
      expect(
        keys.filter((k) => /amount|budget|cost|kobo|price/i.test(k)),
        c.kind,
      ).toEqual([]);
      expect(c.data.ownerMembershipId ?? null).toBeNull();
    }
    expect(result.added).toBe(4);
    expect(result.unticked).toBe(2);
    expect(result.rows.map((r) => [r.key, r.outcome])).toEqual([
      ["p1", "added"],
      ["p3", "added"],
      ["p4", "added"],
      ["p6", "added"],
    ]);
    expect(projectPlanEvent(result)).toEqual({
      action: "projects.lira_plan_run",
      entity: "projects",
      entityId: LEKKI,
      after: { ticked: 4, added: 4, unticked: 2, changed: 0, refused: 0, not_tried: 0 },
    });
  });

  it("adds a task without its new phase when that phase was unticked, and never a reading without its KPI", async () => {
    const input = await prepared(LEKKI_PLAN);
    const { w, calls } = writers();
    const result = await runProjectPlan(ctx({ ...input, selected: ["p3", "p5"] }), planBasis, w);
    expect(calls.map((c) => c.kind)).toEqual(["task"]);
    expect(calls[0]!.data.phaseId).toBeNull();
    expect(result.rows).toEqual([
      expect.objectContaining({
        key: "p3",
        outcome: "added",
        reason: "Added without a phase: Handover wasn't added.",
      }),
      expect.objectContaining({ key: "p5", outcome: "refused" }),
    ]);
  });

  it("writes nothing for a row whose pin moved", async () => {
    const input = await prepared(LEKKI_PLAN);
    const { w, calls } = writers();
    const moved = async (c: unknown, id: string) => {
      const b = (await planBasis(c, id))!;
      return { ...b, kpis: b.kpis.map((k) => ({ ...k, updatedAt: "2026-12-01T10:00:00Z" })) };
    };
    // Every KPI's version moved: the KPI row (names unchanged) still holds, the others too.
    const kept = await runProjectPlan(ctx({ ...input, selected: ["p4"] }), moved, w);
    expect(kept.rows[0]!.outcome).toBe("added");
    const renamed = async (c: unknown, id: string) => {
      const b = (await planBasis(c, id))!;
      return { ...b, phases: [...b.phases, { id: IKOYI, name: "Snagging" }] };
    };
    const result = await runProjectPlan(ctx({ ...input, selected: ["p1", "p2"] }), renamed, w);
    expect(result.rows.map((r) => r.outcome)).toEqual(["changed", "added"]);
    expect(calls.map((c) => c.kind)).toEqual(["kpi", "task"]);
  });

  it("reports a refusal and tries the next row; stops on an unexpected failure", async () => {
    const input = await prepared(LEKKI_PLAN);
    const refused = writers((kind) =>
      kind === "phase" ? new MutationError("invalid", "A project has at most 30 phases.") : null,
    );
    const a = await runProjectPlan(
      ctx({ ...input, selected: ["p1", "p2", "p6"] }),
      planBasis,
      refused.w,
    );
    expect(a.rows.map((r) => [r.outcome, r.reason ?? ""])).toEqual([
      ["refused", "A project has at most 30 phases."],
      ["added", ""],
      ["added", ""],
    ]);
    const broken = writers((kind) => (kind === "kpi" ? new Error("network") : null));
    const b = await runProjectPlan(
      ctx({ ...input, selected: ["p1", "p4", "p5", "p6"] }),
      planBasis,
      broken.w,
    );
    expect(b.rows.map((r) => r.outcome)).toEqual(["added", "not_tried", "not_tried", "not_tried"]);
    expect(broken.calls.map((c) => c.kind)).toEqual(["phase"]);
    const first = writers(() => new Error("network"));
    await expect(
      runProjectPlan(ctx({ ...input, selected: ["p1"] }), planBasis, first.w),
    ).rejects.toThrow("network");
  });

  it("makes one first scope statement from the ticked scope lines", async () => {
    const input = await prepared({
      project: "Ikoyi CCTV upgrade",
      scope: [
        { part: "deliverable", text: "Twelve cameras installed and recording" },
        { part: "deliverable", text: "Control room screen wall" },
        { part: "out of scope", text: "Cabling inside the tenant offices" },
      ],
    });
    const { w, calls } = writers();
    await runProjectPlan(ctx({ ...input, selected: ["p1", "p3"] }), planBasis, w);
    expect(calls).toEqual([
      {
        kind: "scope",
        data: {
          projectId: IKOYI,
          deliverables: "Twelve cameras installed and recording",
          inScope: null,
          outOfScope: "Cabling inside the tenant offices",
          acceptanceCriteria: null,
        },
      },
    ]);
    const none = writers();
    const r = await runProjectPlan(ctx({ ...input, selected: ["p3"] }), planBasis, none.w);
    expect(none.calls).toEqual([]);
    expect(r.rows[0]).toMatchObject({
      outcome: "refused",
      reason: expect.stringContaining("deliverable"),
    });
  });

  it("refuses without the card's ticked keys", async () => {
    const input = await prepared(LEKKI_PLAN);
    const { w } = writers();
    await expect(runProjectPlan(ctx(input), planBasis, w)).rejects.toThrow(/on its card/);
    await expect(runProjectPlan(ctx({ ...input, selected: ["p9"] }), planBasis, w)).rejects.toThrow(
      /can't be confirmed/,
    );
  });

  it("keeps the reading's date as prepared", async () => {
    const input = await prepared({
      project: "Lekki Fit-out",
      metrics: [{ kpi: "Snags closed", value: 55 }],
    });
    const { w, calls } = writers();
    await runProjectPlan(ctx({ ...input, selected: ["p1"] }), planBasis, w);
    expect(calls[0]!.data).toMatchObject({ measuredOn: TODAY, value: "55", note: null });
  });
});
