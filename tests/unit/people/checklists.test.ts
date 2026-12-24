/** Slice 2.3: how a task, whose it is and its day read; who a task can be given to; the person's own words. */
import { describe, expect, it, vi } from "vitest";

import { APP_AREAS, accessFromRole } from "@/lib/access";
import {
  CHECKLIST_CHECKS,
  CHECKS,
  dayWords,
  neverShown,
  nothingLeft,
  myTaskWords,
  myTasksLeft,
  taskStatus,
  whoFor,
  whoseTask,
  type ChecklistTask,
  type MyChecklistTask,
} from "@/lib/checklists";

vi.mock("server-only", () => ({}));

const task = (over: Partial<ChecklistTask> = {}): ChecklistTask => ({
  task_id: "00000000-0000-4000-8000-000000000001",
  title: "Give a uniform",
  check_kind: null,
  document_type_id: null,
  due_on: "2026-12-28",
  state: "open",
  late: false,
  gone: false,
  marked_by: null,
  marked_by_person: null,
  marked_at: null,
  note: null,
  who: "hr",
  who_name: null,
  was_name: null,
  mine: false,
  can_tick: true,
  can_skip: true,
  ...over,
});
const ROLES = [
  "owner",
  "super_admin",
  "hr",
  "admin",
  "ops_manager",
  "finance",
  "line_manager",
] as const;
const day = (s: string) => s.slice(0, 10);

describe("where a task stands", () => {
  it.each([
    [{}, "pending", "Due 2026-12-28"],
    [{ state: "done", check_kind: "equipment" }, "done", "Nothing is with them now"],
    [
      { state: "done", check_kind: "equipment", gone: true },
      "done",
      "Nothing is with them now. Lost or written off: see Equipment",
    ],
    [{ late: true }, "action", "Late, was due 2026-12-28"],
    [
      { state: "done", marked_by: "Ada Obi", marked_at: "2026-12-24T09:00:00Z" },
      "done",
      "Done by Ada Obi, 2026-12-24",
    ],
    [
      { state: "done", marked_by: "Bisi Ade", marked_by_person: true, marked_at: "2026-12-24" },
      "done",
      "Done by Bisi Ade, in the app, 2026-12-24",
    ],
    [{ state: "done", check_kind: "bank" }, "done", "Done, from the record"],
    [
      { state: "skipped", marked_by: "Ada Obi", marked_at: "2026-12-24" },
      "partial",
      "Doesn't apply, said by Ada Obi, 2026-12-24",
    ],
    [{ state: "off", check_kind: "contract" }, "partial", "Can't be checked while Letters is off"],
    [
      { state: "none", check_kind: "equipment" },
      "partial",
      "Nothing to return: they never had anything",
    ],
    [{ state: "past", check_kind: "equipment" }, "partial", "Not followed any more"],
  ] as [Partial<ChecklistTask>, string, string][])("%o", (over, tone, text) => {
    expect(taskStatus(task(over), day)).toEqual({ tone, text });
  });

  it("says whose it is, and whose it was", () => {
    expect(whoseTask(task())).toBe("HR");
    expect(whoseTask(task({ who: "line_manager", who_name: "Ada Obi" }))).toBe(
      "Ada Obi, line manager",
    );
    expect(whoseTask(task({ was_name: "Ada Obi" }))).toBe("HR: was Ada Obi's, who can't do it now");
    expect(whoseTask(task({ who: "owner", was_name: "the line manager" }))).toBe(
      "An owner: no line manager can do it now",
    );
  });

  it("reads the day from the start date or the last day", () => {
    expect(dayWords("joiner", 0)).toBe("On the start date");
    expect(dayWords("joiner", -1)).toBe("1 day before the start date");
    expect(dayWords("leaver", 7)).toBe("7 days after the last day");
  });
});

describe("who a task can go to", () => {
  it("never to somebody whose screens don't show the answer", () => {
    for (const c of CHECKLIST_CHECKS)
      for (const kind of CHECKS[c].kinds) {
        const who = whoFor(kind, c, { restricted: true, managerReads: false, hrOnly: false });
        expect(who.includes("line_manager"), `${kind} ${c}`).toBe(
          ["worker_app", "first_clock_in", "equipment"].includes(c),
        );
        // Somebody who left can't open the app.
        if (kind === "leaver") expect(who).not.toContain("person");
      }
    expect(
      whoFor("joiner", "document", { restricted: true, managerReads: false, hrOnly: true }),
    ).not.toContain("person");
    expect(
      whoFor("joiner", "document", { restricted: false, managerReads: true, hrOnly: false }),
    ).toContain("line_manager");
    expect(whoFor("joiner", "pay_rate")).toEqual(["hr", "manager"]);
  });

  it("says HR follows contracts and pay apart by role alone, never by what is on a list", () => {
    const says = (role: (typeof ROLES)[number]) => neverShown(accessFromRole(role));
    expect(says("admin")).toBe(
      "HR follows contracts and final pay apart, so lists never show them to you, done or not.",
    );
    expect(says("ops_manager")).toBe(says("admin"));
    // Finance does see final pay.
    expect(says("finance")).toBe(
      "HR follows contracts, papers you can't open and first clock-ins apart, so lists never show them to you, done or not.",
    );
    expect(says("line_manager")).toBe(
      "HR follows contracts, final pay, bank details, pay rates and papers you can't open apart, so lists never show them to you, done or not.",
    );
    // "Nothing left" is only for those who see it all.
    for (const role of ROLES)
      expect(nothingLeft(accessFromRole(role)), role).toBe(
        says(role) === null ? "Nothing left" : "Nothing left that you can see",
      );
    for (const role of ["owner", "super_admin", "hr"] as const)
      expect(neverShown(accessFromRole(role)), role).toBeNull();
    // Named by what the role hides, and "Nothing left" is never said of a clock-in they can't see.
    const hiding = (pack: string, ...hidden: string[]) =>
      accessFromRole("custom", {
        role: { id: "r", name: "People team" },
        packs: [pack],
        areas: APP_AREAS.filter((a) => !hidden.includes(a)),
      } as unknown as Parameters<typeof accessFromRole>[1]);
    for (const [hidden, words] of [
      [["payroll"], "Your role hides Payroll, so lists never show you final pay, done or not."],
      [
        ["attendance"],
        "Your role hides Attendance, so lists never show you first clock-ins outside your own team, done or not.",
      ],
      [
        ["payroll", "attendance"],
        "Your role hides Payroll and Attendance, so lists never show you final pay and first clock-ins outside your own team, done or not.",
      ],
    ] as const) {
      expect(neverShown(hiding("hr", ...hidden))).toBe(words);
      expect(nothingLeft(hiding("hr", ...hidden))).toBe("Nothing left that you can see");
    }
    expect(neverShown(hiding("ops_manager", "attendance"))).toContain("first clock-ins outside");
    for (const role of ROLES)
      expect(neverShown(accessFromRole(role)) ?? "").not.toMatch(/this list|here is/i);
  });
});

describe("the person's own tasks", () => {
  const mine = (over: Partial<MyChecklistTask>): MyChecklistTask => ({
    id: "00000000-0000-4000-8000-000000000002",
    title: "ID copy on file",
    check: "document",
    document_type_id: null,
    due_on: "2026-12-28",
    state: "open",
    letter_id: null,
    by_me: false,
    by: null,
    ...over,
  });

  it("asks for one thing, with the button that does it", () => {
    expect(myTaskWords(mine({}))).toEqual({
      title: "Send your ID copy",
      waiting: null,
      action: { label: "Send it", href: "/m/me/documents" },
    });
    expect(myTaskWords(mine({ check: "bank" })).action?.href).toBe("/m/me/change");
    expect(myTaskWords(mine({ check: "contract" }))).toMatchObject({
      action: null,
      waiting: "HR hasn't sent it yet.",
    });
    expect(
      myTaskWords(mine({ check: "contract", letter_id: "00000000-0000-4000-8000-000000000003" }))
        .action?.href,
    ).toBe("/m/letters/00000000-0000-4000-8000-000000000003");
  });

  it("says nothing that sounds like the law", () => {
    for (const check of [...CHECKLIST_CHECKS, null]) {
      const w = myTaskWords(mine({ check }));
      expect(`${w.title} ${w.waiting} ${w.action?.label}`).not.toMatch(/law|legal|must|required/i);
    }
  });

  it("counts what is left to do, not what somebody is checking", () => {
    expect(myTasksLeft([mine({}), mine({ state: "sent" }), mine({ state: "done" })])).toBe(1);
  });
});
