import { z } from "zod";

import { canSeeArea, hasAnyPack, type Access } from "@/lib/access";
import { MANAGER_ROLES, type ManagerRole } from "@/lib/roles";

/**
 * Joiner and leaver checklists (slice 2.3): names, limits and the shapes the database answers in.
 * Isomorphic. Who sees which task, whether it is done and whose it is now are the database's decision
 * (private.checklist_view, migration 20270112170000); the lists here only choose which buttons show.
 */

/** Start, stop, tick and skip any task, and write the lists. */
export const CHECKLIST_KEEPERS = [
  "owner",
  "super_admin",
  "hr",
  "admin",
] as const satisfies readonly ManagerRole[];

/** Everybody else sees their team's lists, or the tasks given to them. */
export const CHECKLIST_READERS: readonly ManagerRole[] = MANAGER_ROLES;

export const MAX_CHECKLIST_TASKS = 30;
export const MAX_CHECKLISTS = 10;
export const MAX_CHECKLIST_NOTE = 300;
export const MAX_CHECKLIST_DAYS = 60;
export const CHECKLISTS_PAGE_SIZE = 50;

export const CHECKLIST_KINDS = ["joiner", "leaver"] as const;
export type ChecklistKind = (typeof CHECKLIST_KINDS)[number];
export const CHECKLIST_KIND_LABELS: Record<ChecklistKind, string> = {
  joiner: "Joining",
  leaver: "Leaving",
};

export const CHECKLIST_CHECKS = [
  "contract",
  "document",
  "bank",
  "pay_rate",
  "worker_app",
  "first_clock_in",
  "equipment",
  "final_pay",
] as const;
export type ChecklistCheck = (typeof CHECKLIST_CHECKS)[number];

/** What each check is, for whoever writes the list. `kind`: the lists it can be on. */
export const CHECKS: Record<
  ChecklistCheck,
  { label: string; hint: string; kinds: readonly ChecklistKind[] }
> = {
  contract: {
    label: "Contract signed",
    hint: "Done when their employment contract is signed in Letters, in the app or on paper. Only the owner, super admins and HR see it.",
    kinds: ["joiner"],
  },
  document: {
    label: "A document on file",
    hint: "Done while a paper of this type is on their file and in date.",
    kinds: ["joiner", "leaver"],
  },
  bank: {
    label: "Bank details approved",
    hint: "Done when a second person has approved them.",
    kinds: ["joiner"],
  },
  pay_rate: {
    label: "Pay rate set",
    hint: "Done while a rate is in force. No amount shows here.",
    kinds: ["joiner"],
  },
  worker_app: {
    label: "Joined the worker app",
    hint: "Done when they have signed in with their own PIN.",
    kinds: ["joiner"],
  },
  first_clock_in: {
    label: "First clock-in",
    hint: "Left out for people who don't clock in.",
    kinds: ["joiner"],
  },
  equipment: {
    label: "Equipment returned",
    hint: "Done while nothing in Equipment is with them. Somebody who never had anything has nothing to return.",
    kinds: ["leaver"],
  },
  final_pay: {
    label: "Final pay released",
    hint: "Due on their last day. Only those who can open Payroll see it.",
    kinds: ["leaver"],
  },
};

export const CHECKLIST_WHO = ["hr", "line_manager", "manager", "person"] as const;
export type ChecklistWho = (typeof CHECKLIST_WHO)[number];
export const CHECKLIST_WHO_LABELS: Record<ChecklistWho, string> = {
  hr: "HR",
  line_manager: "Their line manager",
  manager: "A manager I choose",
  person: "The new person",
};

/** Whom a list's form may give a check to: the database refuses the rest (MLJL3). */
export function whoFor(
  kind: ChecklistKind,
  check: ChecklistCheck | null,
  type?: { restricted: boolean; managerReads: boolean; hrOnly: boolean },
): ChecklistWho[] {
  const lineManager =
    check === null ||
    ["worker_app", "first_clock_in", "equipment"].includes(check) ||
    (check === "document" && type?.restricted === false && type.managerReads);
  const person =
    kind === "joiner" &&
    (check === null ||
      ["contract", "bank", "worker_app"].includes(check) ||
      (check === "document" && type?.hrOnly === false));
  return CHECKLIST_WHO.filter(
    (w) => w === "hr" || w === "manager" || (w === "line_manager" ? lineManager : person),
  );
}

/** "3 days before the start date", "on the last day". */
export function dayWords(kind: ChecklistKind, days: number): string {
  const from = kind === "joiner" ? "the start date" : "the last day";
  if (days === 0) return kind === "joiner" ? "On the start date" : "On the last day";
  const n = Math.abs(days);
  return `${n} ${n === 1 ? "day" : "days"} ${days < 0 ? "before" : "after"} ${from}`;
}

export const CHECKLIST_LISTS = ["late", "mine", "open", "done", "ended"] as const;
export type ChecklistListId = (typeof CHECKLIST_LISTS)[number];
/** `done` for somebody who doesn't see every task: `nothingLeft`. */
export const CHECKLIST_LIST_LABELS: Record<ChecklistListId, string> = {
  late: "Late",
  mine: "Mine to do",
  open: "Something left",
  done: "Nothing left",
  ended: "Closed",
};

/** A line manager reads their own team's, also when their role hides Attendance. */
const OTHERS_CLOCK_INS = "first clock-ins outside your own team";

/** What somebody with these packs never sees on a list, as private.checklist_knows leaves it out. */
function hiddenChecks(access: Access): string[] {
  if (hasAnyPack(access, ["owner", "hr"])) {
    return [
      ...(canSeeArea(access, "payroll") ? [] : ["final pay"]),
      ...(canSeeArea(access, "attendance") ? [] : [OTHERS_CLOCK_INS]),
    ];
  }
  const office = hasAnyPack(access, ["admin", "ops_manager"]);
  const finance = hasAnyPack(access, ["finance"]);
  return [
    "contracts",
    ...(finance && canSeeArea(access, "payroll") ? [] : ["final pay"]),
    ...(office || finance ? [] : ["bank details", "pay rates"]),
    ...(office ? [] : ["papers you can't open"]),
    ...(finance && !office
      ? ["first clock-ins"]
      : office && !canSeeArea(access, "attendance")
        ? [OTHERS_CLOCK_INS]
        : []),
  ];
}

/**
 * The sentence under every list for somebody who doesn't see everything, by their role alone and never by
 * what is on a list, so it can't say that a task is hidden on this one. Null for those who see it all.
 */
export function neverShown(access: Access): string | null {
  const hidden = hiddenChecks(access);
  if (hidden.length === 0) return null;
  const last = hidden.at(-1)!;
  const what = hidden.length === 1 ? last : `${hidden.slice(0, -1).join(", ")} and ${last}`;
  const areas = [
    ...(canSeeArea(access, "payroll") ? [] : ["Payroll"]),
    ...(canSeeArea(access, "attendance") ? [] : ["Attendance"]),
  ].join(" and ");
  return hasAnyPack(access, ["owner", "hr"])
    ? `Your role hides ${areas}, so lists never show you ${what}, done or not.`
    : `HR follows ${what} apart, so lists never show them to you, done or not.`;
}

export const endedWords: Record<"time" | "left" | "stayed" | "hand", string> = {
  time: "Closed by itself after 60 days",
  left: "Closed: they left",
  stayed: "Stopped: they are still here",
  hand: "Stopped",
};

export const TASK_STATES = ["open", "done", "skipped", "none", "off", "past"] as const;
export type TaskState = (typeof TASK_STATES)[number];

/** Never "all done" for somebody who may not see all of it. */
export const nothingLeft = (access: Access): string =>
  neverShown(access) === null ? "Nothing left" : "Nothing left that you can see";

const count = z.number().int().nonnegative();

export const checklistTaskSchema = z.object({
  task_id: z.uuid(),
  title: z.string(),
  check_kind: z.enum(CHECKLIST_CHECKS).nullable(),
  document_type_id: z.uuid().nullable(),
  due_on: z.string(),
  state: z.enum(TASK_STATES),
  late: z.boolean(),
  /** Equipment: something of theirs is lost or written off, so not everything came back. */
  gone: z.boolean(),
  marked_by: z.string().nullable(),
  marked_by_person: z.boolean().nullable(),
  marked_at: z.string().nullable(),
  note: z.string().nullable(),
  who: z.enum(["person", "manager", "line_manager", "hr", "owner", "nobody"]),
  who_name: z.string().nullable(),
  was_name: z.string().nullable(),
  mine: z.boolean(),
  can_tick: z.boolean(),
  can_skip: z.boolean(),
});
export type ChecklistTask = z.output<typeof checklistTaskSchema>;

export const personChecklistsSchema = z.object({
  own: z.boolean(),
  can_start: z.array(z.object({ id: z.uuid(), name: z.string() })),
  lists: z.array(
    z.object({
      id: z.uuid(),
      kind: z.enum(CHECKLIST_KINDS),
      name: z.string(),
      status: z.enum(["open", "closed", "cancelled"]),
      ended_why: z.enum(["time", "left", "stayed", "hand"]).nullable(),
      ended_at: z.string().nullable(),
      ended_by: z.string().nullable(),
      reason: z.string().nullable(),
      counts_from: z.string(),
      closes_on: z.string(),
      can_stop: z.boolean(),
      tasks: z.array(checklistTaskSchema),
    }),
  ),
});
export type PersonChecklists = z.output<typeof personChecklistsSchema>;
export type PersonChecklist = PersonChecklists["lists"][number];

export const checklistsPageSchema = z.object({
  counts: z.object({ late: count, mine: count, open: count, done: count }),
  total: count,
  rows: z.array(
    z.object({
      id: z.uuid(),
      worker_id: z.uuid(),
      person: z.string(),
      staff_id: z.string(),
      kind: z.enum(CHECKLIST_KINDS),
      name: z.string(),
      status: z.enum(["open", "closed", "cancelled"]),
      ended_why: z.enum(["time", "left", "stayed", "hand"]).nullable(),
      ended_at: z.string().nullable(),
      counts_from: z.string(),
      tasks: count,
      left: count,
      late: count,
      mine: count,
      next_due: z.string().nullable(),
      next: z.string().nullable(),
    }),
  ),
});
export type ChecklistsPage = z.output<typeof checklistsPageSchema>;
export type ChecklistRow = ChecklistsPage["rows"][number];

export const checklistSettingsSchema = z.object({
  templates: z.array(
    z.object({
      id: z.uuid(),
      kind: z.enum(CHECKLIST_KINDS),
      name: z.string(),
      applies_to: z.enum(["everyone", "departments", "categories"]),
      department_ids: z.array(z.uuid()),
      categories: z.array(z.string()),
      version: z.number().int(),
      status: z.enum(["active", "archived"]),
      open: count,
      tasks: z.array(
        z.object({
          title: z.string().nullable(),
          check: z.enum(CHECKLIST_CHECKS).nullable(),
          document_type_id: z.uuid().nullable(),
          document_type: z.string().nullable(),
          document_type_archived: z.boolean().nullable(),
          who: z.enum(CHECKLIST_WHO),
          manager_user_id: z.uuid().nullable(),
          manager: z.string().nullable(),
          manager_gone: z.boolean(),
          days: z.number().int(),
        }),
      ),
    }),
  ),
  managers: z.array(
    z.object({ user_id: z.uuid(), name: z.string(), checks: z.array(z.enum(CHECKLIST_CHECKS)) }),
  ),
});
export type ChecklistSettings = z.output<typeof checklistSettingsSchema>;
export type ChecklistTemplate = ChecklistSettings["templates"][number];

export const myChecklistSchema = z.array(
  z.object({
    id: z.uuid(),
    title: z.string(),
    check: z.enum(CHECKLIST_CHECKS).nullable(),
    document_type_id: z.uuid().nullable(),
    due_on: z.string(),
    /** sent: they did their part, and somebody else is checking it. */
    state: z.enum(["open", "sent", "done"]),
    letter_id: z.uuid().nullable(),
    by_me: z.boolean(),
    by: z.string().nullable(),
  }),
);
export type MyChecklistTask = z.output<typeof myChecklistSchema>[number];

/** What a checked task asks of the person themselves, and the button that does it. */
export function myTaskWords(
  task: Pick<MyChecklistTask, "title" | "check" | "state" | "letter_id">,
): { title: string; waiting: string | null; action: { label: string; href: string } | null } {
  const type = task.title.replace(/ on file$/, "");
  switch (task.check) {
    case "contract":
      return {
        title: "Sign your contract",
        waiting: task.letter_id ? null : "HR hasn't sent it yet.",
        action: task.letter_id
          ? { label: "Read and sign", href: `/m/letters/${task.letter_id}` }
          : null,
      };
    case "document":
      return {
        title: `Send your ${type}`,
        waiting: null,
        action: { label: "Send it", href: "/m/me/documents" },
      };
    case "bank":
      return {
        title: "Enter your bank details",
        waiting: null,
        action: { label: "Enter them", href: "/m/me/change" },
      };
    case "worker_app":
      return { title: "Join the app", waiting: null, action: null };
    default:
      return { title: task.title, waiting: null, action: null };
  }
}

/** "2 things to do", for the worker app's Home; null with nothing left. */
export function myTasksLeft(tasks: readonly MyChecklistTask[]): number {
  return tasks.filter((t) => t.state === "open").length;
}

const PART_OF: Partial<Record<ChecklistCheck, string>> = {
  contract: "Letters",
  document: "Documents",
  equipment: "Equipment",
};

/** Where a task stands, and the tone it shows in. `day`: how a date reads. */
export function taskStatus(
  t: Pick<
    ChecklistTask,
    | "state"
    | "late"
    | "due_on"
    | "check_kind"
    | "marked_by"
    | "marked_at"
    | "gone"
    | "marked_by_person"
  >,
  day: (iso: string) => string,
): { tone: "done" | "pending" | "partial" | "action"; text: string } {
  const by = t.marked_by
    ? ` by ${t.marked_by}${t.marked_by_person ? ", in the app" : ""}${t.marked_at ? `, ${day(t.marked_at)}` : ""}`
    : "";
  switch (t.state) {
    case "done":
      if (t.check_kind === "equipment")
        return {
          tone: "done",
          text: `Nothing is with them now${t.gone ? ". Lost or written off: see Equipment" : ""}`,
        };
      return { tone: "done", text: t.check_kind ? "Done, from the record" : `Done${by}` };
    case "skipped":
      return { tone: "partial", text: `Doesn't apply, said${by}` };
    case "off":
      return {
        tone: "partial",
        text: `Can't be checked while ${PART_OF[t.check_kind ?? "contract"] ?? "its part"} is off`,
      };
    case "none":
      return { tone: "partial", text: "Nothing to return: they never had anything" };
    case "past":
      return { tone: "partial", text: "Not followed any more" };
    case "open":
      return t.late
        ? { tone: "action", text: `Late, was due ${day(t.due_on)}` }
        : { tone: "pending", text: `Due ${day(t.due_on)}` };
  }
}

/** Whose task it is, and whose it was when somebody else had it. */
export function whoseTask(t: Pick<ChecklistTask, "who" | "who_name" | "was_name">): string {
  const who = {
    person: "The person",
    manager: t.who_name ?? "A manager",
    line_manager: `${t.who_name ?? "Their manager"}, line manager`,
    hr: "HR",
    owner: "An owner",
    nobody: "Nobody can do this one yet",
  }[t.who];
  if (!t.was_name) return who;
  return t.was_name === "the line manager"
    ? `${who}: no line manager can do it now`
    : `${who}: was ${t.was_name}'s, who can't do it now`;
}
