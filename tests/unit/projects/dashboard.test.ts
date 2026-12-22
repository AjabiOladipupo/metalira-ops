import { describe, expect, it } from "vitest";

import {
  budgetBars,
  budgetUsed,
  costBars,
  matchesFilter,
  offTrackReasons,
  projectDashboard,
  spendOf,
  statusFilterOf,
  type CompanyProjectTotals,
  type DashboardProject,
  type ProjectMoney,
  type ProjectTotals,
  type ProjectWork,
} from "@/lib/project-dashboard";
import type { ProjectStatus } from "@/lib/projects";
import { toProjectTotals, toProjectWork } from "@/server/projects/totals";

const TODAY = "2026-12-22";
const ALL = { costs: true, materials: true, labour: true };

const project = (
  id: string,
  status: ProjectStatus = "active",
  more: Partial<DashboardProject> = {},
): DashboardProject => ({
  id,
  name: `Project ${id}`,
  projectType: "client",
  status,
  targetDate: null,
  clientId: "client-1",
  managerMembershipId: "manager-1",
  ...more,
});

/** A project's money and its tasks, which the page reads apart. */
type Both = ProjectTotals & ProjectWork;
const totals = (more: Partial<Both> = {}): Both => ({
  budgetKobo: 0n,
  budgetLines: 0,
  budgetWaiting: 0,
  costsKobo: 0n,
  materialsKobo: 0n,
  labourKobo: 0n,
  labourMinutesWaiting: 0,
  targetsOffTrack: 0,
  tasks: { todo: 0, in_progress: 0, blocked: 0, done: 0, overdue: 0, nextDue: null, mine: false },
  ...more,
});

type Company = CompanyProjectTotals & { projects: ReadonlyMap<string, Both> };
const company = (entries: Record<string, Both>, seen = ALL): Company => ({
  seen,
  projects: new Map(Object.entries(entries)),
});

const run = (
  projects: DashboardProject[],
  t: Company,
  options: Partial<Parameters<typeof projectDashboard>[3]> = {},
) =>
  projectDashboard(projects, t, t.projects, {
    status: "all",
    tools: "advanced",
    today: TODAY,
    ...options,
  });

describe("filters", () => {
  it("reads the status, keeps the list's old Active link, and ignores anything else", () => {
    expect(statusFilterOf("done", undefined)).toBe("done");
    expect(statusFilterOf("open", undefined)).toBe("open");
    expect(statusFilterOf(undefined, "active")).toBe("open");
    expect(statusFilterOf("planning", "active")).toBe("planning");
    expect(statusFilterOf("nonsense", "mine")).toBe("all");
  });

  it("narrows by status, manager and client, with Internal and No manager", () => {
    const f = { status: "all" as const, manager: null, client: null };
    const internal = project("i", "on_hold", {
      projectType: "internal",
      clientId: null,
      managerMembershipId: null,
    });
    expect(matchesFilter(internal, { ...f, status: "open" })).toBe(true);
    expect(matchesFilter(project("d", "done"), { ...f, status: "open" })).toBe(false);
    expect(matchesFilter(internal, { ...f, client: "internal" })).toBe(true);
    expect(matchesFilter(project("c"), { ...f, client: "internal" })).toBe(false);
    expect(matchesFilter(project("c"), { ...f, client: "client-1" })).toBe(true);
    expect(matchesFilter(internal, { ...f, manager: "none" })).toBe(true);
    expect(matchesFilter(project("c"), { ...f, manager: "none" })).toBe(false);
  });
});

describe("off track", () => {
  const red = totals({ targetsOffTrack: 1 });
  it("is past the end date, or a red target with Advanced tools only", () => {
    const late = project("a", "active", { targetDate: "2026-12-21" });
    const due = project("b", "active", { targetDate: TODAY });
    expect(offTrackReasons(late, undefined, "simple", TODAY)).toEqual({
      pastEnd: true,
      target: false,
    });
    expect(offTrackReasons(due, red, "simple", TODAY)).toEqual({ pastEnd: false, target: false });
    expect(offTrackReasons(due, red, "advanced", TODAY)).toEqual({ pastEnd: false, target: true });
  });

  it("never counts a done or cancelled project", () => {
    for (const status of ["done", "cancelled"] as const) {
      expect(
        offTrackReasons(project("a", status, { targetDate: "2020-01-01" }), red, "advanced", TODAY),
      ).toEqual({ pastEnd: false, target: false });
    }
  });

  it("counts a project once when both are true", () => {
    const d = run([project("a", "active", { targetDate: "2026-01-01" })], company({ a: red }));
    expect(d).toMatchObject({ offTrack: 1, pastEnd: 1, work: { targetsOff: 1 } });
  });
});

describe("cards", () => {
  const tasks = { ...totals().tasks, todo: 3, overdue: 2 };
  const t = company({
    a: totals({ tasks, budgetLines: 1, budgetKobo: 1000n, costsKobo: 400n }),
    b: totals({ tasks, budgetLines: 1, budgetKobo: 1000n, labourKobo: 1500n }),
    c: totals({ tasks, budgetLines: 1, budgetKobo: 9000n, costsKobo: 9001n }),
  });
  const projects = [project("a"), project("b", "on_hold"), project("c", "done")];

  it("count open projects only, and so does the money", () => {
    const d = run(projects, t);
    expect(d.active).toBe(2);
    expect(d.byStatus).toEqual([
      { status: "active", count: 1 },
      { status: "on_hold", count: 1 },
    ]);
    expect(d.work).toMatchObject({ overdueTasks: 4, projectsWithOverdue: 2 });
    expect(d.covers).toBe("open");
    expect(d.work!.tasks.todo).toBe(6);
    expect(d.money!.budgetUsed).toMatchObject({ budget: 2000n, spend: 1900n, percent: "95%" });
  });

  it("say how many projects are over budget when the others' savings hide it", () => {
    const { budgetUsed: b } = run(projects, t).money!;
    expect(b.over).toBe(0n);
    expect(b.projectsOver).toBe(1);
  });

  it("cover done projects, whole, when the status asks for them", () => {
    const d = run([projects[2]!], t, { status: "done" });
    expect(d).toMatchObject({ covers: "done", active: 0, work: { overdueTasks: 0 }, covered: 1 });
    // Over by one kobo: never just "100%".
    expect(d.money!.budgetUsed).toMatchObject({
      budget: 9000n,
      spend: 9001n,
      percent: "Over 100%",
      over: 1n,
    });
  });
});

describe("budget used", () => {
  const money = (more: Partial<ProjectMoney>): ProjectMoney => ({
    id: "x",
    name: "X",
    budget: 100n,
    spend: 0n,
    costs: 0n,
    materials: 0n,
    labour: 0n,
    over: 0n,
    ...more,
  });

  it("leaves projects with no budget out of both sides, and says what they spent", () => {
    expect(budgetUsed([money({ spend: 25n }), money({ budget: null, spend: 700n, over: null })]))
      // 25%, not 725%.
      .toMatchObject({ projects: 1, percent: "25%", without: 1, withoutSpend: 700n });
  });

  it("is not shown, never ₦0, when a part of spend is hidden", () => {
    const hidden = totals({ budgetLines: 1, budgetKobo: 500n, costsKobo: 300n, labourKobo: null });
    expect(spendOf(hidden)).toBeNull();
    const d = run([project("a")], company({ a: hidden }, { ...ALL, labour: false }));
    expect(d.money!.budgetUsed).toMatchObject({
      budget: 500n,
      spend: null,
      percent: null,
      over: null,
      projectsOver: null,
    });
    expect(d.money!.projects[0]).toMatchObject({
      costs: 300n,
      labour: null,
      spend: null,
      over: null,
    });
    expect(d.money!.cost).toEqual({ total: 300n, hidden: ["labour"] });
  });

  it("has no percent with no budget, and rounds half up", () => {
    expect(budgetUsed([]).percent).toBeNull();
    expect(budgetUsed([money({ budget: 200n, spend: 1n })]).percent).toBe("1%");
    expect(budgetUsed([money({ budget: 201n, spend: 1n })]).percent).toBe("0%");
    expect(budgetUsed([money({ spend: -40n })]).percent).toBe("-40%");
  });

  it("says 100% only when the budget is exactly spent", () => {
    const used = (spend: bigint) => budgetUsed([money({ budget: 1000n, spend })]).percent;
    expect([994n, 995n, 999n].map(used)).toEqual(["99%", "99%", "99%"]);
    expect(used(1000n)).toBe("100%");
    expect([1001n, 1004n].map(used)).toEqual(["Over 100%", "Over 100%"]);
    expect(used(1005n)).toBe("101%");
  });

  it("puts the projects most over budget first in the chart, so space never hides one", () => {
    const rows = [
      ...Array.from({ length: 9 }, (_, i) =>
        money({ id: `big${i}`, name: `Big ${i}`, budget: 900n }),
      ),
      money({ id: "over", name: "Small", budget: 10n, spend: 60n, over: 50n }),
      money({ id: "none", name: "None", budget: null, over: null }),
    ];
    const { bars, left, rows: every } = budgetBars(rows);
    expect(bars[0]!.id).toBe("over");
    expect(bars).toHaveLength(8);
    expect(left).toBe(2);
    expect(every).toHaveLength(10);
  });
});

describe("cost so far (Simple tools)", () => {
  it("charts what the reader sees and leaves out projects with none", () => {
    const d = run(
      [project("a"), project("b")],
      company({ a: totals({ costsKobo: 5n, materialsKobo: 7n }), b: totals() }),
      { tools: "simple" },
    );
    expect(costBars(d.money!.projects).rows).toEqual([{ key: "a", label: "Project a", kobo: 12n }]);
    expect(d.money!.cost).toEqual({ total: 12n, hidden: [] });
  });

  it("is nothing at all when every part is hidden", () => {
    const none = totals({ costsKobo: null, materialsKobo: null, labourKobo: null });
    const seen = { costs: false, materials: false, labour: false };
    expect(run([project("a")], company({ a: none }, seen)).money!.cost).toBeNull();
  });
});

describe("toProjectTotals", () => {
  it("keeps kobo exact and a hidden part null", () => {
    const parsed = toProjectTotals({
      seen: { costs: true, materials: false, labour: true },
      projects: [
        {
          project_id: "p",
          budget_kobo: "9007199254740993",
          budget_lines: 2,
          costs_kobo: "0",
          materials_kobo: null,
          labour_kobo: "12",
        },
      ],
    });
    expect(parsed.projects.get("p")).toMatchObject({
      budgetKobo: 9007199254740993n,
      costsKobo: 0n,
      materialsKobo: null,
      labourKobo: 12n,
    });
    const work = toProjectWork({
      projects: [
        {
          project_id: "p",
          targets_off_track: 2,
          tasks: { todo: 1, next_due: "2026-12-30", mine: true },
        },
      ],
    });
    expect(work.get("p")).toMatchObject({
      targetsOffTrack: 2,
      tasks: { todo: 1, done: 0, nextDue: "2026-12-30", mine: true },
    });
    expect(toProjectWork(null).size).toBe(0);
    expect(toProjectTotals(null).projects.size).toBe(0);
  });
});
