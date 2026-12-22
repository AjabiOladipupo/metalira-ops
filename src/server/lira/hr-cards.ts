import "server-only";

import { createHash } from "node:crypto";

import { z } from "zod";

import { formatDate } from "@/lib/dates";
import { decodeLineManager } from "@/lib/people";
import { CHANGE_TOPIC_LABELS } from "@/lib/people";
import { organisationToday } from "@/server/business/contracts-data";
import {
  loadChangeRequest,
  loadDecisionDay,
  loadDepartment,
  loadLeaveBalance,
  loadLeaveTypes,
  loadOpenChangeRequests,
  loadOwnWorkerIds,
  loadPostedDays,
  loadWorkerBasics,
  loadWorkerDays,
  loadWorkerInRunUnderReview,
} from "@/server/capabilities/hr-card-data";
import {
  changeRequestProblem,
  decisionDayProblem,
  leavePayRows,
  leaveRequestRows,
  loadLeavePay,
  touchesPay,
} from "@/server/capabilities/hr-card-previews";
import { MutationError, type MutationContext } from "@/server/identity/mutate";
import { resolveChangeRequestSpec } from "@/server/people/change-requests";
import { createDepartmentSpec, updateDepartmentSpec } from "@/server/people/departments";
import {
  loadLeaveRequests,
  previewHrDecision,
  type HrDecisionResult,
  type LeaveRequestRow,
} from "@/server/people/leave-data";
import { notifyOpsOfOpenedShifts } from "@/server/people/leave-cover-notice";
import { notifyLeaveDeciders, notifyWorkerOfLeave } from "@/server/people/leave-notices";
import {
  adjustLeaveSpec,
  cancelLeaveSpec,
  decideHrSpec,
  decideLineManagerSpec,
  type CancelResult,
  type StepResult,
} from "@/server/people/leave-requests";
import { liraAddWorkerSpec } from "@/server/people/lira-add-worker";
import { updateWorkerSpec, type CreatedWorker } from "@/server/people/workers";
import { approveLineSpec, rejectLineSpec } from "@/server/workforce/timesheet-approval";
import type { LeaveStatus } from "@/lib/leave/requests";

import type { CardConfig, CardContext } from "./cards";
import {
  findDepartment,
  findLineManager,
  findWorker,
  isNone,
  key,
  loadIndex,
  text,
} from "./onboarding-cards";

/**
 * Role parity for HR (owner's role-parity decisions, 3 Dec 2026; docs/LIRA.md "What role parity
 * HR built"): what HR does on screen, as cards the person confirms. Each runs the screen's own
 * `mutate()` spec as the person (cards.ts), so roles, areas, Zod, the database's own checks and
 * the `lira` audit channel all apply.
 *
 * - **Decision cards** (`LIRA_MANAGER_DECISION_CARDS`): one timesheet day approved or rejected,
 *   one leave request decided at step 1 or step 2, one change request resolved. The person who
 *   presses Confirm decides, as on the screen. A leave certificate is never marked seen.
 * - **Employees**: ordinary fields only (name, job title, employment type, start date, department,
 *   line manager). Phone, email, bank, NIN, tax, pension and pay are typed on the screen only.
 * - **Leave**: cancel a request, adjust a balance. **Departments**: add, rename, set the head.
 *
 * The model names people, days and requests as the person did; the card's prepare step finds the
 * rows as the person and refuses a name that fits nobody or more than one. Ids never come from
 * the model. Each card that changes an existing row pins it, and Confirm refuses if it moved.
 */

type Raw = Record<string, unknown>;
type Ctx = Parameters<NonNullable<CardConfig["prepare"]>>[0];
type ReadCtx = Pick<MutationContext, "supabase" | "organisationId">;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const sha = (value: unknown) =>
  createHash("sha256")
    .update(JSON.stringify(value ?? null), "utf8")
    .digest("hex");

const TIMESHEET_PAGES = [{ path: "/app/timesheets" }, { path: "/app/unbilled" }] as const;
const TIMESHEET_LINK = { href: "/app/timesheets", label: "Open timesheets" };
const LEAVE_PAGES = [
  { path: "/app/leave", type: "layout" },
  { path: "/app/team" },
  { path: "/m/team" },
] as const;
const LEAVE_LINK = { href: "/app/leave", label: "Open leave" };
const PEOPLE_PAGES = [{ path: "/app/people", type: "layout" }] as const;
const PEOPLE_LINK = { href: "/app/people", label: "Open People" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function idOf(result: unknown, field = "id"): string | null {
  const v = typeof result === "object" && result !== null ? (result as Raw)[field] : undefined;
  return typeof v === "string" && UUID.test(v) ? v : null;
}

// ---------------------------------------------------------------------------------------------
// Timesheet days: approve or reject one
// ---------------------------------------------------------------------------------------------

const DAY_INPUT = {
  worker: z.string().describe("The employee, by full name or staff ID."),
  date: z.string().describe("The day, as YYYY-MM-DD."),
};

async function prepareDay(ctx: Ctx, raw: Raw, needsReason: boolean): Promise<Raw | string> {
  const who = text(raw, "worker");
  const date = text(raw, "date");
  const reason = text(raw, "reason", 500);
  if (!who) return "Say whose day it is.";
  if (!ISO_DATE.test(date)) return "Say which day, as a date.";
  if (needsReason && !reason) return "Say why, so the worker knows.";
  const index = await loadIndex(ctx);
  const worker = findWorker(index, who);
  if (typeof worker === "string") return worker;
  const days = await loadWorkerDays(ctx, worker.id, date, { refresh: true });
  if (days.length === 0) return `${worker.name} has no timesheet day on ${formatDate(date)}.`;
  if (days.length > 1) {
    return `${worker.name} has more than one day on ${formatDate(date)}. Decide it on the Timesheets screen.`;
  }
  const problem = decisionDayProblem(days[0]!, await loadOwnWorkerIds(ctx));
  if (problem) return problem;
  // Money review M1 (PR #147), as the L2.7 and supervisor cards: never a day in a paid period.
  const posted = await loadPostedDays(ctx, date, date);
  if (posted === null) {
    return "Lira couldn't check whether that day is in a paid pay period. Decide it on the Timesheets screen.";
  }
  if (posted.has(date)) return PAID_PERIOD;
  return { lineId: days[0]!.id, ...(reason ? { reason } : {}) };
}

export const PAID_PERIOD = "That day is in a paid pay period. Decide it on the Timesheets screen.";

/** The day as the card showed it: Confirm refuses if a punch, flag, status or minute moved. */
export async function dayPin(ctx: ReadCtx, data: { lineId: string }): Promise<string> {
  const day = await loadDecisionDay(ctx, data.lineId);
  // A run approved between the card and Confirm puts the day in a paid period: the pin moves.
  const posted = day ? await loadPostedDays(ctx, day.workDate, day.workDate) : null;
  return sha(
    day && {
      id: day.id,
      status: day.status,
      worked: day.workedMinutes,
      ot: day.otMinutes,
      scheduled: day.scheduledMinutes,
      exceptions: [...day.exceptions].sort(),
      needsReview: day.needsReview,
      running: day.running,
      canDecide: day.canDecide,
      inPunch: day.inPunch?.id ?? null,
      outPunch: day.outPunch?.id ?? null,
      site: day.siteName,
      office: day.office,
      contractType: day.contractType,
      billable: day.billable,
      corrections: day.corrections,
      posted: posted === null ? "unknown" : posted.has(day.workDate),
    },
  );
}

const DAY_CHANGED = "That timesheet day changed since the card was made. Ask Lira again.";
const LINE_ID = "Name the employee and the day; Lira finds it.";

// ---------------------------------------------------------------------------------------------
// Leave requests: one each
// ---------------------------------------------------------------------------------------------

const LEAVE_INPUT = {
  worker: z.string().describe("The employee, by full name or staff ID."),
  from: z
    .string()
    .optional()
    .describe("The leave's first day (YYYY-MM-DD), when they have more than one request."),
};

const DECISION = z
  .enum(["approved", "declined"])
  .describe("approved or declined, as the person said.");

/** Which requests a card may take, by what the person may do with them. */
type LeaveUse = "step1" | "step2" | "cancel";

const LEAVE_STATUSES: Record<LeaveUse, LeaveStatus[] | null> = {
  step1: ["pending_line_manager"],
  step2: ["pending_hr"],
  cancel: null,
};

const allowed = (use: LeaveUse, r: LeaveRequestRow) =>
  use === "step1" ? r.canDecideStep1 : use === "step2" ? r.canDecideStep2 : r.canCancel;

/** One request, found by the employee's name or staff ID and, when needed, its first day. */
async function findLeaveRequest(
  ctx: Ctx,
  raw: Raw,
  use: LeaveUse,
): Promise<LeaveRequestRow | string> {
  const who = text(raw, "worker");
  const from = text(raw, "from");
  if (!who) return "Say whose leave it is.";
  if (from && !ISO_DATE.test(from)) return "Give the leave's first day as a date.";
  // Security review L2 (PR #147): the employee first, by staff ID or full name, among everyone
  // the person can see; a name two people share is refused before any request is looked at.
  const worker = findWorker(await loadIndex(ctx), who);
  if (typeof worker === "string") return worker;
  const statuses = LEAVE_STATUSES[use];
  const found = (await loadLeaveRequests(ctx.supabase, ctx.organisationId, { statuses })).filter(
    (r) => r.workerId === worker.id && allowed(use, r),
  );
  const what =
    use === "step1"
      ? "waiting for you at step 1"
      : use === "step2"
        ? "waiting for HR"
        : "you can cancel";
  if (found.length === 0) return `No leave request ${what} is from ${worker.name}.`;
  const matches = from ? found.filter((r) => r.startDate === from) : found;
  if (matches.length === 0)
    return `${found[0]!.workerName} has no leave ${what} starting ${formatDate(from)}.`;
  if (matches.length > 1) {
    return `${found[0]!.workerName} has ${matches.length} requests ${what}. Say the first day of the one you mean.`;
  }
  return matches[0]!;
}

/** The request as the card showed it. */
function requestPinOf(r: LeaveRequestRow | null) {
  return (
    r && {
      id: r.id,
      status: r.status,
      type: r.leaveTypeId,
      start: r.startDate,
      end: r.endDate,
      days: r.days,
      certificateSeen: r.certificateSeen,
      lm: r.lineManagerStep?.decision ?? null,
      hr: r.hrStep?.decision ?? null,
      cancelled: r.cancelledAt,
    }
  );
}

async function loadRequest(ctx: ReadCtx, requestId: string): Promise<LeaveRequestRow | null> {
  const rows = await loadLeaveRequests(ctx.supabase, ctx.organisationId, { requestId });
  return rows[0] ?? null;
}

async function requestPin(ctx: ReadCtx, data: { requestId: string }): Promise<string> {
  return sha(requestPinOf(await loadRequest(ctx, data.requestId)));
}

const REQUEST_CHANGED = "That leave request changed since the card was made. Ask Lira again.";
const REQUEST_ID = "Name the employee (and the first day if needed); Lira finds the request.";
const CERTIFICATE = "A certificate is checked by a person on the Leave screen, never through Lira.";

async function prepareDecision(ctx: Ctx, raw: Raw, use: "step1" | "step2"): Promise<Raw | string> {
  const decision = raw.decision === "approved" || raw.decision === "declined" ? raw.decision : null;
  const note = text(raw, "note", 500);
  if (!decision) return "Say whether to approve or decline.";
  if (decision === "declined" && !note) return "Say why, so the worker knows.";
  const request = await findLeaveRequest(ctx, raw, use);
  if (typeof request === "string") return request;
  // Owner's delegation, 3 Dec 2026: a sick-leave certificate is never marked seen through Lira.
  if (
    use === "step2" &&
    decision === "approved" &&
    request.needsCertificate &&
    !request.certificateSeen
  ) {
    return `${request.leaveTypeName} needs its certificate checked first. Tick Certificate seen and decide it on the Leave screen.`;
  }
  return { requestId: request.id, decision, ...(note ? { note } : {}), certificateSeen: "" };
}

/** HR's step 2: the request and its dry run, as the card showed them. */
async function hrDecisionPin(
  ctx: ReadCtx,
  data: { requestId: string; decision: "approved" | "declined"; note: string | null },
): Promise<string> {
  const request = await loadRequest(ctx, data.requestId);
  let dry: HrDecisionResult | null = null;
  if (request) {
    dry = await previewHrDecision(ctx.supabase, ctx.organisationId, {
      requestId: data.requestId,
      decision: data.decision,
      note: data.note,
      certificateSeen: false,
    });
  }
  return sha({
    request: requestPinOf(request),
    dry: dry && {
      status: dry.status,
      days: dry.days,
      before: dry.balanceBefore,
      after: dry.balanceAfter,
      below: dry.payBelowService,
      shifts: dry.openShifts,
    },
  });
}

/** Who and what, for step 2's dry-run preview (which names neither), and how it is paid. */
async function hrDecisionContext(
  ctx: ReadCtx,
  data: { requestId: string; decision?: "approved" | "declined" },
): Promise<CardContext> {
  const request = await loadRequest(ctx, data.requestId);
  if (!request) throw new MutationError("invalid", "That leave request wasn't found.");
  const pay = await loadLeavePay(ctx, request);
  return {
    rows: [
      ...leaveRequestRows(request),
      // Money review L1: approving takes the days; the next run deducts them if already paid.
      ...leavePayRows(request, pay, data.decision === "approved" ? "deduct" : null),
      ...(request.needsCertificate
        ? [{ label: "Certificate", after: request.certificateSeen ? "Seen" : "Not seen" }]
        : []),
    ],
    note: `${request.workerName}'s ${request.leaveTypeName.toLowerCase()}.`,
  };
}

// ---------------------------------------------------------------------------------------------
// Change requests
// ---------------------------------------------------------------------------------------------

function topicOf(value: string): string | null {
  const k = key(value);
  if (!k) return null;
  for (const [topic, label] of Object.entries(CHANGE_TOPIC_LABELS)) {
    if (key(topic.replace(/_/g, " ")) === k || key(label) === k) return topic;
  }
  return "unknown";
}

async function prepareChangeRequest(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const who = text(raw, "worker");
  const decision = raw.decision === "done" || raw.decision === "declined" ? raw.decision : null;
  const note = text(raw, "note", 500);
  if (!who) return "Say whose request it is.";
  if (!decision) return "Say whether it is done or declined.";
  if (decision === "declined" && !note) return "Say why, so the worker knows.";
  const topic = topicOf(text(raw, "topic"));
  if (topic === "unknown")
    return "Say what the request is about: name, work details or something else.";
  // Security review L2 (PR #147): the employee first; a shared name is refused.
  const worker = findWorker(await loadIndex(ctx), who);
  if (typeof worker === "string") return worker;
  const found = (await loadOpenChangeRequests(ctx)).filter((r) => r.workerId === worker.id);
  const matches = topic ? found.filter((r) => r.topic === topic) : found;
  if (matches.length === 0)
    return `No open change request from ${worker.name}${topic ? " about that" : ""}.`;
  if (matches.length > 1) {
    return `${matches[0]!.workerName} has ${matches.length} open requests${topic ? " about that" : ""}. Deal with them on their People page.`;
  }
  const problem = changeRequestProblem(matches[0]!);
  if (problem) return problem;
  return { requestId: matches[0]!.id, decision, ...(note ? { note } : {}) };
}

async function changeRequestPin(ctx: ReadCtx, data: { requestId: string }): Promise<string> {
  const r = await loadChangeRequest(ctx, data.requestId);
  return sha(r && { id: r.id, status: r.status, topic: r.topic, details: r.details });
}

// ---------------------------------------------------------------------------------------------
// Employees: ordinary fields only
// ---------------------------------------------------------------------------------------------

const EMPLOYMENT = z
  .enum(["permanent", "contract", "casual", "daily"])
  .describe("permanent, contract, casual or daily.");

async function prepareUpdateWorker(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const index = await loadIndex(ctx);
  const person = findWorker(index, text(raw, "person"));
  if (typeof person === "string") return person;
  const out: Raw = { workerId: person.id };
  for (const field of ["firstName", "lastName", "employmentType", "startDate"] as const) {
    const value = text(raw, field);
    if (value) out[field] = value;
  }
  const job = text(raw, "jobTitle");
  if (job) out.jobTitle = isNone(job) ? "" : job;
  if (Object.keys(out).length === 1)
    return "Say what to change: name, job title, employment type or start date.";
  return out;
}

async function workerPin(
  ctx: ReadCtx,
  data: { workerId: string; employmentType?: unknown; startDate?: unknown },
): Promise<string> {
  // Money review L2: a run submitted between the card and Confirm refuses a pay-field change.
  const inRun = touchesPay(data) ? await loadWorkerInRunUnderReview(ctx, data.workerId) : false;
  return sha({ worker: await loadWorkerBasics(ctx, data.workerId), inRun });
}

async function prepareAddWorker(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const firstName = text(raw, "firstName");
  const lastName = text(raw, "lastName");
  if (!firstName || !lastName) return "Say the new employee's first and last name.";
  const index = await loadIndex(ctx);
  const same = index.people.find((p) => key(p.name) === key(`${firstName} ${lastName}`));
  // Claude default under the owner's delegation: never a second record for a name already on
  // the list; a different person with the same name is added on the People screen.
  if (same) {
    return `An active employee is already called ${same.name} (${same.staffId}). If this is someone else, add them on the People screen.`;
  }
  const out: Raw = {
    firstName,
    lastName,
    employmentType: text(raw, "employmentType"),
    startDate: text(raw, "startDate"),
  };
  const job = text(raw, "jobTitle");
  if (job && !isNone(job)) out.jobTitle = job;
  const department = text(raw, "department");
  if (department && !isNone(department)) {
    const found = findDepartment(index, department);
    if (typeof found === "string") return found;
    out.departmentId = found.id;
  }
  const manager = text(raw, "lineManager");
  if (manager && !isNone(manager)) {
    const lm = decodeLineManager(findLineManager(index, manager));
    if (lm.lineManagerWorkerId) out.lineManagerWorkerId = lm.lineManagerWorkerId;
    if (lm.lineManagerMembershipId) out.lineManagerMembershipId = lm.lineManagerMembershipId;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Departments
// ---------------------------------------------------------------------------------------------

async function prepareCreateDepartment(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const name = text(raw, "name");
  if (!name) return "Say the department's name.";
  const index = await loadIndex(ctx);
  if (index.departments.some((d) => key(d.name) === key(name))) {
    return `There is already a department called ${name}.`;
  }
  const head = text(raw, "head");
  if (!head || isNone(head)) return { name };
  const worker = findWorker(index, head);
  if (typeof worker === "string") return worker;
  return { name, headWorkerId: worker.id };
}

async function prepareUpdateDepartment(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const index = await loadIndex(ctx);
  const department = findDepartment(index, text(raw, "department"));
  if (typeof department === "string") return department;
  const current = await loadDepartment(ctx, department.id);
  if (!current) return "That department wasn't found.";
  const name = text(raw, "name") || current.name;
  if (index.departments.some((d) => d.id !== current.id && key(d.name) === key(name))) {
    return `There is already a department called ${name}.`;
  }
  const head = text(raw, "head");
  let headWorkerId = current.headWorkerId ?? "";
  if (head) {
    if (isNone(head)) headWorkerId = "";
    else {
      const worker = findWorker(index, head);
      if (typeof worker === "string") return worker;
      headWorkerId = worker.id;
    }
  }
  return { departmentId: current.id, name, headWorkerId };
}

async function departmentPin(ctx: ReadCtx, data: { departmentId: string }): Promise<string> {
  return sha(await loadDepartment(ctx, data.departmentId));
}

/** Slice 12.6: Lira's cards leave a department where it sits (Claude default). */
const LEVELS_ON_SCREEN =
  "Which department it sits under is set in Settings > Departments. This card leaves it where it is.";

const DEPARTMENT_PAGES = [
  { path: "/app/settings/departments" },
  { path: "/app/people", type: "layout" },
] as const;

// ---------------------------------------------------------------------------------------------
// Leave balance
// ---------------------------------------------------------------------------------------------

async function prepareAdjustBalance(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const index = await loadIndex(ctx);
  const worker = findWorker(index, text(raw, "worker"));
  if (typeof worker === "string") return worker;
  const typeName = text(raw, "leaveType");
  if (!typeName) return "Say which leave type.";
  const types = (await loadLeaveTypes(ctx)).filter(
    (t) => t.active && key(t.name) === key(typeName),
  );
  if (types.length !== 1) return `No leave type called ${typeName} was found.`;
  const reason = text(raw, "reason", 500);
  if (!reason) return "Give a reason; it is kept in the ledger.";
  const year =
    text(raw, "year") || (await organisationToday(ctx.supabase, ctx.organisationId)).slice(0, 4);
  return { workerId: worker.id, leaveTypeId: types[0]!.id, year, days: text(raw, "days"), reason };
}

async function balancePin(
  ctx: ReadCtx,
  data: { workerId: string; leaveTypeId: string; year: number },
): Promise<string> {
  return sha(await loadLeaveBalance(ctx, data.workerId, data.leaveTypeId, data.year));
}

// ---------------------------------------------------------------------------------------------
// The cards
// ---------------------------------------------------------------------------------------------

export const HR_CARDS: Readonly<Record<string, CardConfig>> = {
  // Decision cards (owner's role-parity decision 2): the person who confirms decides the day.
  "timesheets.approve": {
    spec: approveLineSpec,
    title: "Approve a timesheet day",
    toolInput: z.object({
      ...DAY_INPUT,
      reason: z.string().optional().describe("A reason, only if the person gave one."),
    }),
    fields: { worker: null, date: null, reason: null },
    refuse: { lineId: LINE_ID },
    prepare: (ctx, raw) => prepareDay(ctx, raw, false),
    pin: dayPin,
    pinMessage: DAY_CHANGED,
    done: () => ({
      message: "Approved. The day counts for pay and billing.",
      link: TIMESHEET_LINK,
    }),
    revalidate: TIMESHEET_PAGES,
  },
  "timesheets.reject": {
    spec: rejectLineSpec,
    title: "Reject a timesheet day",
    toolInput: z.object({
      ...DAY_INPUT,
      reason: z.string().describe("Why, in the person's own words; the worker sees it."),
    }),
    fields: { worker: null, date: null, reason: null },
    refuse: { lineId: LINE_ID },
    prepare: (ctx, raw) => prepareDay(ctx, raw, true),
    pin: dayPin,
    pinMessage: DAY_CHANGED,
    done: () => ({
      message: "Rejected. The worker is told, with your reason.",
      link: TIMESHEET_LINK,
    }),
    revalidate: TIMESHEET_PAGES,
  },
  "leave.decide_line_manager": {
    spec: decideLineManagerSpec,
    title: "Decide leave, step 1",
    toolInput: z.object({
      ...LEAVE_INPUT,
      decision: DECISION,
      note: z.string().optional().describe("A note for the worker; needed to decline."),
    }),
    fields: { worker: null, from: null, decision: null, note: "Note to the worker" },
    refuse: { requestId: REQUEST_ID, certificateSeen: CERTIFICATE },
    prepare: (ctx, raw) => prepareDecision(ctx, raw, "step1"),
    pin: requestPin,
    pinMessage: REQUEST_CHANGED,
    // As decideLeaveLineManagerAction: only after the decision is saved.
    follow: async (result, session) => {
      const r = result as StepResult;
      if (r.status === "pending_hr") {
        await notifyWorkerOfLeave(session.organisationId, r.id, "line_manager_approved");
        await notifyLeaveDeciders(session.organisationId, r.id, "hr");
      } else {
        await notifyWorkerOfLeave(session.organisationId, r.id, "line_manager_declined");
      }
      return null;
    },
    done: (result) => {
      const r = result as Partial<StepResult> | null;
      return {
        message:
          r?.status === "pending_hr" ? "Approved. Sent to HR." : "Declined. The worker is told.",
        link: LEAVE_LINK,
      };
    },
    revalidate: LEAVE_PAGES,
  },
  // Owner's delegation (3 Dec 2026): one request a card; the certificate never through Lira.
  "leave.decide_hr": {
    spec: decideHrSpec,
    title: "Decide leave, step 2",
    // Slice L2.20b: one request a card, said where the model reads it.
    toolDescription:
      "Step 2: HR approves leave (days off the balance, the worker's shifts in the range opened) or declines it with a note. One request a card: never several or all at once (bulk approval stays on the Leave screen).",
    toolInput: z.object({
      ...LEAVE_INPUT,
      decision: DECISION,
      note: z.string().optional().describe("A note for the worker; needed to decline."),
    }),
    fields: { worker: null, from: null, decision: null, note: "Note to the worker" },
    refuse: { requestId: REQUEST_ID, certificateSeen: CERTIFICATE },
    prepare: (ctx, raw) => prepareDecision(ctx, raw, "step2"),
    context: hrDecisionContext,
    pin: hrDecisionPin,
    pinMessage: REQUEST_CHANGED,
    // As decideLeaveHrAction: the worker is told, and ops about the shifts it opened.
    follow: async (result, session) => {
      const r = result as HrDecisionResult;
      const approved = r.status === "approved";
      await notifyWorkerOfLeave(
        session.organisationId,
        r.id,
        approved ? "hr_approved" : "hr_declined",
        {
          balanceAfter: r.balanceAfter,
        },
      );
      if (approved && r.openShifts.length > 0)
        await notifyOpsOfOpenedShifts(session.organisationId, r.id);
      return null;
    },
    done: (result) => {
      const r = result as Partial<HrDecisionResult> | null;
      return {
        message:
          r?.status === "approved"
            ? `Approved. ${r.days ?? 0} ${r.days === 1 ? "day" : "days"} off the balance, ${r.balanceAfter ?? 0} left.`
            : "Declined. The worker is told.",
        link: LEAVE_LINK,
      };
    },
    revalidate: [...LEAVE_PAGES, { path: "/app/roster" }],
  },
  "people.resolve_change_request": {
    spec: resolveChangeRequestSpec,
    title: "Close a change request",
    toolInput: z.object({
      worker: z.string().describe("The employee who asked, by full name or staff ID."),
      topic: z
        .string()
        .optional()
        .describe("What the request is about: name, work details or something else."),
      decision: z
        .enum(["done", "declined"])
        .describe("done (after changing the record) or declined."),
      note: z.string().optional().describe("A note for the worker; needed to decline."),
    }),
    fields: { worker: null, topic: null, decision: null, note: null },
    refuse: { requestId: "Name the employee; Lira finds the request." },
    prepare: prepareChangeRequest,
    pin: changeRequestPin,
    pinMessage: "That request changed since the card was made. Ask Lira again.",
    // The worker's own words are on the card for the person, never in the model's sentence.
    forModel: (data: { decision: string }) =>
      `A card to mark the request ${data.decision === "done" ? "done" : "declined"} is ready to check.`,
    done: (result) => {
      const workerId = idOf(result, "workerId");
      return {
        message: "Saved. The worker sees it in the app.",
        link: workerId
          ? { href: `/app/people/${workerId}`, label: "Open their page" }
          : PEOPLE_LINK,
      };
    },
    revalidate: PEOPLE_PAGES,
  },

  // Employees, with ordinary fields only (owner's role-parity decision 4).
  "people.update_worker": {
    spec: updateWorkerSpec,
    title: "Change an employee's details",
    toolInput: z.object({
      person: z.string().describe("The employee, by full name or staff ID."),
      firstName: z.string().optional(),
      lastName: z.string().optional(),
      jobTitle: z.string().optional().describe('New job title, or "none".'),
      employmentType: EMPLOYMENT.optional(),
      startDate: z.string().optional().describe("YYYY-MM-DD."),
    }),
    fields: {
      person: null,
      firstName: null,
      lastName: null,
      jobTitle: null,
      employmentType: null,
      startDate: null,
    },
    refuse: {
      workerId: "Name the employee; Lira finds them.",
      phone: "Contact details are typed on the People screen.",
      email: "Contact details are typed on the People screen.",
      nin: "Personal numbers are typed on the People screen.",
      rsaPin: "Personal numbers are typed on the People screen.",
      tin: "Tax details are typed on the People screen.",
      bankAccountNumber: "Bank details change on the People screen, with a second approver.",
    },
    prepare: prepareUpdateWorker,
    pin: workerPin,
    pinMessage: "This employee's details changed since the card was made. Ask Lira again.",
    done: (result) => {
      const id = idOf(result);
      return {
        message: "Saved.",
        link: id ? { href: `/app/people/${id}`, label: "Open their page" } : PEOPLE_LINK,
      };
    },
    revalidate: PEOPLE_PAGES,
  },
  "people.lira_add_worker": {
    spec: liraAddWorkerSpec,
    title: "Add an employee",
    toolInput: z.object({
      firstName: z.string(),
      lastName: z.string(),
      jobTitle: z.string().optional(),
      employmentType: EMPLOYMENT,
      startDate: z.string().describe("YYYY-MM-DD."),
      department: z.string().optional().describe("The department, by name."),
      lineManager: z
        .string()
        .optional()
        .describe("An employee's name or staff ID, or a manager's name."),
    }),
    fields: {
      firstName: null,
      lastName: null,
      jobTitle: null,
      employmentType: null,
      startDate: null,
      department: null,
      lineManager: null,
    },
    refuse: {
      phone: "Contact details are typed on the People screen.",
      email: "Contact details are typed on the People screen.",
      nin: "Personal numbers are typed on the People screen.",
      payType: "Pay is set on the People screen.",
    },
    prepare: prepareAddWorker,
    done: (result) => {
      const r = result as Partial<CreatedWorker> | null;
      const id = idOf(result);
      return {
        message: `Added${r?.staffId ? ` with staff ID ${r.staffId}` : ""}. Add their phone, bank details and pay on People.`,
        link: id ? { href: `/app/people/${id}`, label: "Open their page" } : PEOPLE_LINK,
      };
    },
    revalidate: PEOPLE_PAGES,
  },

  "departments.create": {
    spec: createDepartmentSpec,
    title: "Add a department",
    toolInput: z.object({
      name: z.string().describe("The department's name."),
      head: z.string().optional().describe("Its head: an employee's full name or staff ID."),
    }),
    fields: { name: null, head: null },
    refuse: { headWorkerId: "Name the head; Lira finds them.", parentId: LEVELS_ON_SCREEN },
    prepare: prepareCreateDepartment,
    done: () => ({
      message: "Department added.",
      link: { href: "/app/settings/departments", label: "Open departments" },
    }),
    revalidate: DEPARTMENT_PAGES,
  },
  "departments.update": {
    spec: updateDepartmentSpec,
    title: "Change a department",
    toolInput: z.object({
      department: z.string().describe("The department, by its name now."),
      name: z.string().optional().describe("Its new name."),
      head: z.string().optional().describe('Its new head (full name or staff ID), or "none".'),
    }),
    fields: { department: null, name: null, head: null },
    refuse: {
      departmentId: "Name the department; Lira finds it.",
      headWorkerId: "Name the head; Lira finds them.",
      parentId: LEVELS_ON_SCREEN,
    },
    prepare: prepareUpdateDepartment,
    pin: departmentPin,
    pinMessage: "That department changed since the card was made. Ask Lira again.",
    done: () => ({
      message: "Department saved.",
      link: { href: "/app/settings/departments", label: "Open departments" },
    }),
    revalidate: DEPARTMENT_PAGES,
  },

  "leave.cancel": {
    spec: cancelLeaveSpec,
    title: "Cancel leave",
    toolInput: z.object({
      ...LEAVE_INPUT,
      reason: z.string().describe("Why, in the person's own words; the worker sees it."),
    }),
    fields: { worker: null, from: null, reason: null },
    refuse: { requestId: REQUEST_ID },
    prepare: async (ctx, raw) => {
      const reason = text(raw, "reason", 500);
      if (!reason) return "Say why it is cancelled, so the worker knows.";
      const request = await findLeaveRequest(ctx, raw, "cancel");
      if (typeof request === "string") return request;
      return { requestId: request.id, reason };
    },
    pin: requestPin,
    pinMessage: REQUEST_CHANGED,
    // As cancelLeaveAction: the worker is told after the cancellation is saved.
    follow: async (result, session) => {
      const r = result as CancelResult;
      await notifyWorkerOfLeave(session.organisationId, r.id, "cancelled_by_hr", {
        returned: r.returned,
      });
      return null;
    },
    done: (result) => {
      const r = result as Partial<CancelResult> | null;
      const back = r?.returned ?? 0;
      return {
        message:
          back > 0
            ? `Cancelled. ${back} ${back === 1 ? "day" : "days"} back in the balance.`
            : "Cancelled.",
        link: LEAVE_LINK,
      };
    },
    revalidate: LEAVE_PAGES,
  },
  "leave.adjust_balance": {
    spec: adjustLeaveSpec,
    title: "Adjust a leave balance",
    toolInput: z.object({
      worker: z.string().describe("The employee, by full name or staff ID."),
      leaveType: z.string().describe("The leave type, by name."),
      year: z.string().optional().describe("The leave year; this year when not said."),
      days: z.string().describe("Whole days to add (such as 2) or take away (such as -1)."),
      reason: z.string().describe("Why, in the person's own words; kept in the ledger."),
    }),
    fields: { worker: null, leaveType: null, year: null, days: null, reason: null },
    refuse: {
      workerId: "Name the employee; Lira finds them.",
      leaveTypeId: "Name the leave type; Lira finds it.",
    },
    prepare: prepareAdjustBalance,
    pin: balancePin,
    pinMessage: "That balance changed since the card was made. Ask Lira again.",
    done: (result) => {
      const balance = (result as { balance?: number } | null)?.balance;
      return {
        message: typeof balance === "number" ? `Saved. The balance is now ${balance}.` : "Saved.",
        link: { href: "/app/leave/balances", label: "Open balances" },
      };
    },
    revalidate: [{ path: "/app/leave/balances" }],
  },
};
