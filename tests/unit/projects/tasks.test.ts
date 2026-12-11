/**
 * Slice 8.1, phases and tasks (docs/PHASE_8.md "What 8.1 built"): the pure rules the pages, the
 * server and the daily job share with the database (migration 20261211110000_project_tasks.sql):
 * loops in "waits for", overdue and the reminder cadence, the board and the timeline, the sector
 * templates (each one passes the database's own limits and text rules), the input schemas and the
 * reminder notices.
 */
import { describe, expect, it } from "vitest";

import { isWorkerAppPath, inboxMessageSchema } from "@/lib/inbox";
import { hasPersonalNumber, normaliseDigits } from "@/lib/personal-number";
import {
  ASSIGNEE_TASK_STATUSES,
  BOARD_COLUMNS,
  MAX_CHECKLIST_ITEMS,
  WORKER_TASK_STATUSES,
  boardColumns,
  buildTimeline,
  isTaskOverdue,
  reminderDue,
  shiftDate,
  taskCounts,
  wouldCreateCycle,
  type DependencyEdge,
  type TaskStatus,
} from "@/lib/project-tasks";
import { PROJECT_TEMPLATES, findTemplate, planFromTemplate } from "@/lib/project-templates";
import {
  parseAssignee,
  saveChecklistItemSchema,
  savePhaseSchema,
  saveTaskSchema,
} from "@/server/projects/tasks";
import {
  TASK_REMINDER_BATCH,
  TASK_REMINDER_BUDGET_MS,
  groupReminders,
  runWithinBudget,
  workerTasksNotice,
  type TaskReminderRow,
} from "@/server/projects/task-reminders";

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const P = "00000000-0000-4000-8000-0000000000aa";

describe("waits for: no loops (MLPT4's twin)", () => {
  const edges: DependencyEdge[] = [
    { taskId: "b", dependsOnId: "a" },
    { taskId: "c", dependsOnId: "b" },
    { taskId: "d", dependsOnId: "c" },
  ];

  it("refuses a task waiting for itself", () => {
    expect(wouldCreateCycle([], "a", "a")).toBe(true);
  });

  it("refuses closing a loop, direct or through a chain", () => {
    expect(wouldCreateCycle(edges, "a", "b")).toBe(true);
    expect(wouldCreateCycle(edges, "a", "d")).toBe(true);
    expect(wouldCreateCycle(edges, "b", "d")).toBe(true);
  });

  it("allows a new branch or a shortcut that makes no loop", () => {
    expect(wouldCreateCycle(edges, "d", "a")).toBe(false);
    expect(wouldCreateCycle(edges, "e", "d")).toBe(false);
    expect(wouldCreateCycle(edges, "c", "a")).toBe(false);
  });

  it("terminates on a graph that already has a loop elsewhere", () => {
    const looped = [...edges, { taskId: "x", dependsOnId: "y" }, { taskId: "y", dependsOnId: "x" }];
    expect(wouldCreateCycle(looped, "a", "x")).toBe(false);
  });
});

describe("overdue and the reminder cadence", () => {
  const today = "2026-12-11";

  it("is overdue only past the deadline and while open", () => {
    expect(isTaskOverdue({ dueDate: "2026-12-10", status: "todo" }, today)).toBe(true);
    expect(isTaskOverdue({ dueDate: "2026-12-10", status: "blocked" }, today)).toBe(true);
    expect(isTaskOverdue({ dueDate: "2026-12-11", status: "todo" }, today)).toBe(false);
    expect(isTaskOverdue({ dueDate: null, status: "todo" }, today)).toBe(false);
    for (const status of ["done", "cancelled"] as TaskStatus[]) {
      expect(isTaskOverdue({ dueDate: "2026-12-01", status }, today)).toBe(false);
    }
  });

  it("reminds the day after the deadline, then every 7 days, never twice a day", () => {
    const task = { dueDate: "2026-12-10", status: "in_progress" as const };
    expect(reminderDue(task, "2026-12-10", null)).toBe(false);
    expect(reminderDue(task, "2026-12-11", null)).toBe(true);
    expect(reminderDue(task, "2026-12-11", "2026-12-11")).toBe(false);
    expect(reminderDue(task, "2026-12-17", "2026-12-11")).toBe(false);
    expect(reminderDue(task, "2026-12-18", "2026-12-11")).toBe(true);
    expect(reminderDue({ ...task, status: "done" }, "2026-12-18", null)).toBe(false);
  });

  it("counts open, overdue and done, leaving cancelled out", () => {
    expect(
      taskCounts(
        [
          { dueDate: "2026-12-01", status: "todo" },
          { dueDate: null, status: "in_progress" },
          { dueDate: "2026-12-01", status: "done" },
          { dueDate: "2026-12-01", status: "cancelled" },
        ],
        today,
      ),
    ).toEqual({ open: 2, overdue: 1, done: 1, total: 3 });
  });

  it("lets a worker mark done or not done only, a manager assignee never cancel", () => {
    expect(WORKER_TASK_STATUSES).toEqual(["todo", "done"]);
    expect(ASSIGNEE_TASK_STATUSES).not.toContain("cancelled");
  });
});

describe("board and timeline", () => {
  it("puts tasks in their status column and leaves cancelled ones off", () => {
    const columns = boardColumns([
      { id: "1", status: "todo" as TaskStatus },
      { id: "2", status: "done" as TaskStatus },
      { id: "3", status: "cancelled" as TaskStatus },
      { id: "4", status: "todo" as TaskStatus },
    ]);
    expect(columns.map((c) => c.status)).toEqual([...BOARD_COLUMNS]);
    expect(columns[0]!.tasks.map((t) => t.id)).toEqual(["1", "4"]);
    expect(columns.flatMap((c) => c.tasks).map((t) => t.id)).not.toContain("3");
  });

  it("spans the earliest to the latest date, with a bar per dated item", () => {
    const timeline = buildTimeline(
      [
        { id: "a", startDate: "2026-12-01", endDate: "2026-12-10" },
        { id: "b", startDate: null, endDate: "2026-12-05" },
        { id: "c", startDate: null, endDate: null },
      ],
      "2026-12-06",
    );
    expect(timeline).not.toBeNull();
    expect(timeline!.from).toBe("2026-12-01");
    expect(timeline!.to).toBe("2026-12-10");
    expect(timeline!.days).toBe(10);
    expect(timeline!.bars.get("a")).toEqual({ id: "a", left: 0, width: 100 });
    expect(timeline!.bars.get("b")!.left).toBeCloseTo(40);
    expect(timeline!.bars.get("b")!.width).toBeCloseTo(10);
    expect(timeline!.bars.has("c")).toBe(false);
    expect(timeline!.todayAt).toBeCloseTo(55);
  });

  it("has no timeline when nothing is dated, and no today line outside the range", () => {
    expect(buildTimeline([{ id: "a", startDate: null, endDate: null }], "2026-12-01")).toBeNull();
    expect(
      buildTimeline([{ id: "a", startDate: "2026-12-01", endDate: "2026-12-02" }], "2027-01-01")!
        .todayAt,
    ).toBeNull();
  });

  it("keeps every bar inside the track", () => {
    const timeline = buildTimeline(
      Array.from({ length: 50 }, (_, i) => ({
        id: String(i),
        startDate: shiftDate("2026-01-01", i * 3),
        endDate: shiftDate("2026-01-01", i * 3 + (i % 5)),
      })),
      "2026-03-01",
    )!;
    for (const bar of timeline.bars.values()) {
      expect(bar.left).toBeGreaterThanOrEqual(0);
      expect(bar.width).toBeGreaterThan(0);
      expect(bar.left + bar.width).toBeLessThanOrEqual(100 + 1e-9);
    }
  });
});

describe("sector templates", () => {
  const PLAIN = /^[^\p{Cc}<>]*$/u;

  it("offers the four presets the plan names", () => {
    expect(PROJECT_TEMPLATES.map((t) => t.key)).toEqual([
      "cleaning_mobilisation",
      "security_site_setup",
      "office_move",
      "digital_delivery",
    ]);
    expect(findTemplate("office_move")?.label).toBe("Office move");
    expect(findTemplate("nope")).toBeUndefined();
  });

  for (const template of PROJECT_TEMPLATES) {
    it(`${template.label} fits apply_project_template's limits and text rules`, () => {
      expect(template.phases.length).toBeGreaterThanOrEqual(1);
      expect(template.phases.length).toBeLessThanOrEqual(12);
      const tasks = template.phases.flatMap((p) => p.tasks);
      expect(tasks.length).toBeLessThanOrEqual(60);
      for (const phase of template.phases) {
        expect(phase.name.length).toBeGreaterThanOrEqual(2);
        expect(phase.name.length).toBeLessThanOrEqual(120);
        expect(phase.name).toMatch(PLAIN);
      }
      for (const task of tasks) {
        expect(task.title.length).toBeGreaterThanOrEqual(2);
        expect(task.title.length).toBeLessThanOrEqual(160);
        expect(task.title).toMatch(PLAIN);
        expect(task.title).not.toMatch(/(:\/\/|www\.)/i);
        expect(hasPersonalNumber(task.title)).toBe(false);
        if (task.days) expect(task.days[1]).toBeGreaterThanOrEqual(task.days[0]);
        expect((task.checklist ?? []).length).toBeLessThanOrEqual(MAX_CHECKLIST_ITEMS);
        for (const item of task.checklist ?? []) {
          expect(item.length).toBeGreaterThanOrEqual(1);
          expect(item.length).toBeLessThanOrEqual(160);
          expect(item).toMatch(PLAIN);
        }
      }
    });
  }

  it("dates the tasks from the project's start date, or leaves them undated", () => {
    const template = findTemplate("security_site_setup")!;
    const dated = planFromTemplate(template, "2027-01-04");
    expect(dated[0]!.tasks[0]).toEqual({
      title: "Security survey of the site",
      priority: "high",
      start_date: "2027-01-04",
      due_date: "2027-01-07",
      checklist: ["Entry and exit points", "Lighting", "Blind spots", "Emergency contacts"],
    });
    const undated = planFromTemplate(template, null);
    expect(
      undated.flatMap((p) => p.tasks).every((t) => t.start_date === null && t.due_date === null),
    ).toBe(true);
    expect(undated.map((p) => p.name)).toEqual(template.phases.map((p) => p.name));
  });
});

describe("input schemas", () => {
  it("reads the assignee picker's value", () => {
    expect(parseAssignee(null)).toEqual({ membershipId: null, workerId: null });
    expect(parseAssignee(`m:${A}`)).toEqual({ membershipId: A, workerId: null });
    expect(parseAssignee(`w:${B}`)).toEqual({ membershipId: null, workerId: B });
  });

  it("takes a task with defaults the database accepts", () => {
    const parsed = saveTaskSchema.parse({ projectId: P, title: "Walk the site", assignee: "" });
    expect(parsed).toMatchObject({
      taskId: null,
      phaseId: null,
      assignee: null,
      priority: "normal",
      status: "todo",
      notes: null,
      startDate: null,
      dueDate: null,
    });
  });

  it("refuses a deadline before the start, a bad assignee and personal numbers", () => {
    const late = saveTaskSchema.safeParse({
      projectId: P,
      title: "Walk the site",
      startDate: "2026-12-10",
      dueDate: "2026-12-09",
    });
    expect(late.success).toBe(false);
    expect(saveTaskSchema.safeParse({ projectId: P, title: "Walk", assignee: "x:1" }).success).toBe(
      false,
    );
    expect(
      saveTaskSchema.safeParse({ projectId: P, title: "Call 08031234567 about keys" }).success,
    ).toBe(false);
  });

  it("checks phases and checklist items", () => {
    expect(
      savePhaseSchema.safeParse({
        projectId: P,
        name: "Survey",
        startDate: "2026-12-10",
        endDate: "2026-12-01",
      }).success,
    ).toBe(false);
    expect(savePhaseSchema.parse({ projectId: P, name: "Survey" }).status).toBeNull();
    expect(saveChecklistItemSchema.safeParse({ taskId: P, remove: "yes" }).success).toBe(false);
    expect(saveChecklistItemSchema.safeParse({ taskId: P, label: "" }).success).toBe(false);
    expect(saveChecklistItemSchema.parse({ taskId: P, label: "Keys" }).remove).toBe(false);
  });
});

describe("overdue reminders", () => {
  const row = (over: Partial<TaskReminderRow>): TaskReminderRow => ({
    reminder_id: A,
    organisation_id: P,
    task_id: B,
    title: "Walk the site",
    project_name: "Lekki mobilisation",
    due_date: "2026-12-04",
    assignee_membership_id: null,
    assignee_user_id: null,
    assignee_worker_id: null,
    ...over,
  });

  it("groups one notice per assignee per company", () => {
    const groups = groupReminders([
      row({ assignee_worker_id: "w1" }),
      row({ assignee_worker_id: "w1", title: "Second" }),
      row({ assignee_membership_id: "m1", assignee_user_id: "u1" }),
      row({ assignee_worker_id: "w1", organisation_id: "other" }),
    ]);
    expect(groups.map((g) => [g.organisationId, g.key, g.rows.length])).toEqual([
      [P, "w:w1", 2],
      [P, "m:m1", 1],
      ["other", "w:w1", 1],
    ]);
  });

  it("writes an inbox item the inbox accepts, linking to the worker's tasks", () => {
    const notice = workerTasksNotice(
      Array.from({ length: 12 }, (_, i) =>
        row({ title: `Task number ${i + 1}`, due_date: "2026-12-04" }),
      ),
    );
    expect(inboxMessageSchema.safeParse(notice).success).toBe(true);
    expect(isWorkerAppPath(notice.link)).toBe(true);
    expect(notice.title).toBe("12 tasks are past their deadline");
    expect(notice.body).toContain("and 2 more");
    expect(workerTasksNotice([row({})]).title).toBe("A task is past its deadline");
  });
});

describe("reminders within the time budget (review L4)", () => {
  function fakeRun(batches: number[][], stepMs: number, deadline: number) {
    let clock = 0;
    const claimed: number[][] = [];
    const sent: number[] = [];
    const queue = [...batches];
    return {
      claimed,
      sent,
      run: {
        now: () => clock,
        deadline,
        batch: 3,
        claim: async () => {
          const next = queue.shift() ?? [];
          claimed.push(next);
          return next;
        },
        send: async (item: number) => {
          clock += stepMs;
          sent.push(item);
        },
      },
    };
  }

  it("sends every claimed item and stops when a batch comes back short", async () => {
    const f = fakeRun([[1, 2, 3], [4, 5, 6], [7]], 10, 10_000);
    expect(await runWithinBudget(f.run)).toEqual({ batches: 3, outOfTime: false });
    expect(f.sent).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it("claims nothing more after the deadline, but finishes the batch it holds", async () => {
    const f = fakeRun(
      [
        [1, 2, 3],
        [4, 5, 6],
        [7, 8, 9],
      ],
      1_000,
      2_500,
    );
    expect(await runWithinBudget(f.run)).toEqual({ batches: 1, outOfTime: true });
    expect(f.claimed).toEqual([[1, 2, 3]]);
    expect(f.sent).toEqual([1, 2, 3]);
  });

  it("stops at once when nothing is due", async () => {
    const f = fakeRun([], 10, 10_000);
    expect(await runWithinBudget(f.run)).toEqual({ batches: 0, outOfTime: false });
    expect(f.claimed).toEqual([[]]);
  });

  it("leaves well over half the route's 60 seconds for the last batch", () => {
    expect(TASK_REMINDER_BUDGET_MS).toBeLessThanOrEqual(35_000);
    expect(TASK_REMINDER_BATCH).toBeLessThanOrEqual(100);
  });
});

describe("personal numbers in other digit forms (review L5)", () => {
  it("counts full-width, mathematical and Arabic-Indic digits", () => {
    expect(normaliseDigits("\uff10\uff11\uff12")).toBe("012");
    expect(
      hasPersonalNumber("Call \uff10\uff18\uff10\uff13\uff11\uff12\uff13\uff14\uff15\uff16\uff17"),
    ).toBe(true);
    expect(
      hasPersonalNumber(
        "\u{1d7ce}\u{1d7cf}\u{1d7d0}\u{1d7d1}\u{1d7d2}\u{1d7d3}\u{1d7d4}\u{1d7d5}\u{1d7d6}\u{1d7d7}",
      ),
    ).toBe(true);
    expect(hasPersonalNumber("\u0660\u0668\u0660\u0663\u0661\u0662\u0663\u0664\u0665\u0666")).toBe(
      true,
    );
    expect(hasPersonalNumber("\u06f0\u06f8\u06f0\u06f3\u06f1\u06f2\u06f3\u06f4\u06f5\u06f6")).toBe(
      true,
    );
    expect(
      hasPersonalNumber(
        "PEN\uff11\uff12\uff13\uff14\uff15\uff16\uff17\uff18\uff19\uff10\uff11\uff12",
      ),
    ).toBe(true);
    expect(hasPersonalNumber("Room \uff11\uff12, floor \uff13")).toBe(false);
    // Email addresses are left as they are (Claude default under the owner's delegation).
    expect(hasPersonalNumber("ops@example.test")).toBe(false);
  });

  it("refuses them in a task title", () => {
    expect(
      saveTaskSchema.safeParse({
        projectId: P,
        title: "Call \uff10\uff18\uff10\uff13\uff11\uff12\uff13\uff14\uff15\uff16\uff17",
      }).success,
    ).toBe(false);
  });
});

describe("editing a task pins its version (review L6b)", () => {
  it("needs the version the form showed on an edit, not on a new task", () => {
    expect(
      saveTaskSchema.safeParse({ projectId: P, taskId: A, title: "Walk the site" }).success,
    ).toBe(false);
    expect(
      saveTaskSchema.parse({
        projectId: P,
        taskId: A,
        title: "Walk the site",
        expectedUpdatedAt: "2026-12-11T10:00:00.123456+00:00",
      }).expectedUpdatedAt,
    ).toBe("2026-12-11T10:00:00.123456+00:00");
    expect(
      saveTaskSchema.parse({ projectId: P, title: "Walk the site" }).expectedUpdatedAt,
    ).toBeNull();
  });
});
