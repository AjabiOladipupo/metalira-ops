/**
 * Slice PJ.S, simple projects (docs/PHASE_8.md "What PJ.S built"): the mode resolution, the task
 * list's filters, groups and order, the projects list's quick filters and progress, the stage
 * state, the contract a new project picks, the cost so far line and the plain words.
 */
import { describe, expect, it } from "vitest";

import {
  PROJECT_TOOLS_LABELS,
  PROJECT_WORDS,
  STAGE_STATE_LABELS,
  costSoFar,
  filterTasks,
  inferContractId,
  initialsOf,
  isProjectTools,
  nextDueTask,
  projectFilterOf,
  projectMatches,
  projectToolsOf,
  sortTasksForList,
  stageStateOf,
  taskFilterOf,
  taskGroupOf,
  taskProgress,
} from "@/lib/projects";

const today = "2026-12-17";
const task = (
  status: string,
  dueDate: string | null,
  assigneeMembershipId: string | null = null,
  createdAt = "2026-12-01T00:00:00Z",
) => ({ status, dueDate, assigneeMembershipId, createdAt });

describe("mode resolution", () => {
  it("reads only 'advanced' as Advanced; anything else is Simple", () => {
    expect(projectToolsOf("advanced")).toBe("advanced");
    expect(projectToolsOf("simple")).toBe("simple");
    expect(projectToolsOf(null)).toBe("simple");
    expect(projectToolsOf(undefined)).toBe("simple");
    expect(projectToolsOf("ADVANCED")).toBe("simple");
    expect(isProjectTools("simple")).toBe(true);
    expect(isProjectTools("basic")).toBe(false);
    expect(PROJECT_TOOLS_LABELS).toEqual({ simple: "Simple", advanced: "Advanced" });
  });
});

describe("plain words", () => {
  it("uses the PJ.S words for 8.x's terms", () => {
    expect(PROJECT_WORDS.phase).toBe("Stage");
    expect(PROJECT_WORDS.milestone).toBe("Stage amount");
    expect(PROJECT_WORDS.phaseReview).toBe("Stage check");
    expect(PROJECT_WORDS.scopeChange).toBe("Change to the work");
    expect(PROJECT_WORDS.kpi).toBe("Target");
    expect(STAGE_STATE_LABELS).toEqual({
      open: "Not done",
      waiting: "Check waiting",
      done: "Done",
    });
  });

  it("never shows a code or an internal name", () => {
    for (const word of [...Object.values(PROJECT_WORDS), ...Object.values(STAGE_STATE_LABELS)]) {
      expect(word).not.toMatch(/[A-Z]{2,}|_|ML[A-Z]{2}/);
    }
  });
});

describe("task filters", () => {
  const tasks = [
    task("todo", "2026-12-10", "me"),
    task("done", "2026-12-10", "me"),
    task("in_progress", "2026-12-20", "other"),
    task("blocked", "2026-12-16", null),
    task("cancelled", "2026-12-01", null),
  ];

  it("defaults to All for anything unknown", () => {
    expect(taskFilterOf("mine")).toBe("mine");
    expect(taskFilterOf("overdue")).toBe("overdue");
    expect(taskFilterOf("x")).toBe("all");
    expect(taskFilterOf(undefined)).toBe("all");
  });

  it("All shows every task, Mine the reader's own, Overdue the open ones past their date", () => {
    const me = { membershipId: "me", today };
    expect(filterTasks(tasks, "all", me)).toHaveLength(5);
    expect(filterTasks(tasks, "mine", me)).toHaveLength(2);
    expect(filterTasks(tasks, "mine", { membershipId: null, today })).toHaveLength(0);
    expect(filterTasks(tasks, "overdue", me).map((t) => t.status)).toEqual(["todo", "blocked"]);
  });

  it("groups statuses into To do, In progress and Done", () => {
    expect(taskGroupOf("todo")).toBe("todo");
    expect(taskGroupOf("in_progress")).toBe("in_progress");
    expect(taskGroupOf("blocked")).toBe("in_progress");
    expect(taskGroupOf("done")).toBe("done");
    expect(taskGroupOf("cancelled")).toBe("done");
  });

  it("orders open tasks first, by due date, undated last", () => {
    const sorted = sortTasksForList([
      task("done", "2026-12-01"),
      task("todo", null),
      task("todo", "2026-12-20"),
      task("todo", "2026-12-05"),
    ]);
    expect(sorted.map((t) => `${t.status}:${t.dueDate}`)).toEqual([
      "todo:2026-12-05",
      "todo:2026-12-20",
      "todo:null",
      "done:2026-12-01",
    ]);
  });

  it("finds the open task due next", () => {
    expect(nextDueTask(tasks)?.dueDate).toBe("2026-12-10");
    expect(nextDueTask([task("done", "2026-12-01")])).toBeNull();
  });
});

describe("projects list", () => {
  it("counts progress without cancelled tasks", () => {
    expect(taskProgress([task("done", null), task("todo", null), task("cancelled", null)])).toEqual(
      { done: 1, total: 2, percent: 50, label: "1 of 2 done" },
    );
    expect(taskProgress([]).label).toBe("No tasks");
  });

  it("quick filters: Active, Mine, Overdue", () => {
    const project = {
      id: "p1",
      status: "active" as const,
      targetDate: null,
      managerMembershipId: "boss",
    };
    const me = { membershipId: "me", memberOf: new Set<string>(), today };
    expect(projectFilterOf("active")).toBe("active");
    expect(projectFilterOf("nope")).toBe("all");
    const none = { overdue: 0, mine: false };
    expect(projectMatches("active", project, none, me)).toBe(true);
    expect(projectMatches("active", { ...project, status: "done" }, none, me)).toBe(false);
    expect(projectMatches("mine", project, none, me)).toBe(false);
    expect(projectMatches("mine", project, { ...none, mine: true }, me)).toBe(true);
    expect(projectMatches("mine", project, none, { ...me, memberOf: new Set(["p1"]) })).toBe(true);
    expect(projectMatches("mine", project, none, { ...me, membershipId: "boss" })).toBe(true);
    expect(projectMatches("overdue", project, { ...none, overdue: 1 }, me)).toBe(true);
    expect(projectMatches("overdue", project, none, me)).toBe(false);
    expect(projectMatches("overdue", project, null, me)).toBe(false);
    expect(
      projectMatches("overdue", { ...project, status: "done" }, { ...none, overdue: 1 }, me),
    ).toBe(false);
    expect(projectMatches("overdue", { ...project, targetDate: "2026-12-01" }, none, me)).toBe(
      true,
    );
  });

  it("initials for a manager with no avatar", () => {
    expect(initialsOf("Ada Okafor")).toBe("AO");
    expect(initialsOf("Bisi")).toBe("B");
    expect(initialsOf("  ")).toBe("?");
  });
});

describe("stages", () => {
  it("is done once a check is approved, waiting while one is undecided", () => {
    expect(stageStateOf([])).toBe("open");
    expect(stageStateOf([{ decision: "returned" }])).toBe("open");
    expect(stageStateOf([{ decision: null }])).toBe("waiting");
    expect(stageStateOf([{ decision: "returned" }, { decision: "approved" }])).toBe("done");
  });

  it("picks the client's only live contract, else none", () => {
    const contracts = [
      { id: "c1", clientId: "a", live: true },
      { id: "c2", clientId: "a", live: false },
      { id: "c3", clientId: "b", live: true },
      { id: "c4", clientId: "b", live: true },
    ];
    expect(inferContractId(contracts, "a")).toBe("c1");
    expect(inferContractId(contracts, "b")).toBeNull();
    expect(inferContractId(contracts, "c")).toBeNull();
    expect(inferContractId(contracts, null)).toBeNull();
  });
});

describe("cost so far", () => {
  it("adds the parts the reader sees and names the hidden ones", () => {
    expect(
      costSoFar({ actual: { costsKobo: 100n, materialsKobo: 50n, labourKobo: null } }),
    ).toEqual({ totalKobo: 150n, hidden: ["labour"] });
    expect(
      costSoFar({ actual: { costsKobo: null, materialsKobo: null, labourKobo: null } }),
    ).toBeNull();
    expect(costSoFar(null)).toBeNull();
  });
});
