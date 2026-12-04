import "server-only";

import type { z } from "zod";

import { formatDate } from "@/lib/dates";
import { STATUS_LABELS } from "@/lib/leave/requests";
import { CHANGE_TOPIC_LABELS, EMPLOYMENT_TYPE_LABELS, type EmploymentType } from "@/lib/people";
import { exceptionLabels } from "@/lib/timesheets/approval";
import { formatMinutes } from "@/lib/timesheets/minutes";
import { MutationError } from "@/server/identity/mutate";
import { loadManagerUsers } from "@/server/people/people-data";
import { loadLeaveRequest, type LeaveRequestRow } from "@/server/people/leave-data";
import type {
  adjustLeaveSchema,
  cancelLeaveSchema,
  decideLeaveSchema,
} from "@/server/people/leave-request-schemas";
import type { resolveChangeRequestSchema } from "@/server/people/change-requests";
import type { liraAddWorkerSchema } from "@/server/people/lira-add-worker";
import type {
  createDepartmentSchema,
  updateDepartmentSchema,
  updateWorkerSchema,
} from "@/server/people/schemas";
import type { approveLineSchema, rejectLineSchema } from "@/server/workforce/timesheet-approval";
import type { ReviewDay } from "@/server/workforce/timesheet-review-data";

import {
  loadChangeRequest,
  loadDecisionDay,
  loadDepartment,
  loadLeaveBalance,
  loadLeaveTypes,
  loadWorkerBasics,
  hasLongNumber,
  LIRA_CHANGE_TOPICS,
  type ChangeRequestRow,
  type WorkerBasics,
} from "./hr-card-data";
import type { CapabilityPreview, PreviewFn } from "./types";

/**
 * Previews for the role-parity HR cards (docs/LIRA.md "What role parity HR built"). Each reads as
 * the person (./hr-card-data.ts) and says what one change does, naming the employee, never their
 * contact details or personal numbers. The `describe…` functions are pure, for the unit tests.
 */

type Row = CapabilityPreview["changes"][number];

const dayWord = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;

function refuse(message: string): never {
  throw new MutationError("invalid", message);
}

// ---------------------------------------------------------------------------------------------
// Timesheet decisions: one day each
// ---------------------------------------------------------------------------------------------

/**
 * Why Lira can't decide this day, or null. The screen shows what a card can't: a disputed day's
 * worker note, a phone-time warning, a running shift. A person decides those on Timesheets.
 */
export function decisionDayProblem(
  day: ReviewDay,
  ownWorkerIds?: ReadonlySet<string>,
): string | null {
  if (ownWorkerIds?.has(day.workerId)) {
    return "You can't decide your own timesheet day. Your line manager does.";
  }
  if (!day.canDecide) return "You can decide only the days of people who report to you.";
  if (day.status === "disputed") {
    return "The worker disputes that day. Decide it on the Timesheets screen, where their note is.";
  }
  if (day.status !== "pending") {
    return "That day is already decided. Reopen it on the Timesheets screen to change it.";
  }
  if (day.running) return "That shift hasn't finished yet.";
  if (day.needsReview) {
    return "That day needs a look first (the phone's time). Open it on the Timesheets screen.";
  }
  return null;
}

function dayLabel(day: ReviewDay): string {
  const who = day.staffId ? `${day.workerName} (${day.staffId})` : day.workerName;
  return [who, formatDate(day.workDate), day.siteName].filter(Boolean).join(", ");
}

function dayBefore(day: ReviewDay): string {
  const flags = exceptionLabels(day.exceptions);
  const ot = day.otMinutes > 0 ? `, ${formatMinutes(day.otMinutes)} overtime` : "";
  return `${formatMinutes(day.workedMinutes)} worked${ot}, ${flags.length > 0 ? flags.join(", ").toLowerCase() : "no flags"}, pending`;
}

export function describeDayDecision(
  day: ReviewDay,
  decision: "approve" | "reject",
  reason: string | null,
): CapabilityPreview {
  const problem = decisionDayProblem(day);
  if (problem) refuse(problem);
  const worked = formatMinutes(day.workedMinutes);
  const changes: Row[] = [];
  if (decision === "approve") {
    changes.push({ label: dayLabel(day), before: dayBefore(day), after: "Approved" });
    if (day.otMinutes > 0) {
      changes.push({ label: "Overtime approved", after: formatMinutes(day.otMinutes) });
    }
    changes.push({
      label: "Paid and billed",
      after: day.office
        ? "Paid; an office day is never billed"
        : "Counts for pay, and for the client's invoice where the contract bills by the day",
    });
    if (reason) changes.push({ label: "Reason", after: reason });
    return {
      summary: `Approves ${day.workerName}'s day on ${formatDate(day.workDate)}: ${worked} worked${day.otMinutes > 0 ? ` and ${formatMinutes(day.otMinutes)} overtime` : ""}. You approve it by confirming.`,
      changes,
    };
  }
  changes.push({
    label: dayLabel(day),
    before: dayBefore(day),
    after: "Rejected: not paid or billed",
  });
  changes.push({ label: "Reason the worker sees", after: reason ?? "" });
  changes.push({
    label: "Worker told",
    after: "In the app, with your reason; they can say it is wrong",
  });
  return {
    summary: `Rejects ${day.workerName}'s day on ${formatDate(day.workDate)} (${worked} worked). You reject it by confirming.`,
    changes,
  };
}

async function dayOrRefuse(
  ctx: Parameters<typeof loadDecisionDay>[0],
  lineId: string,
): Promise<ReviewDay> {
  const day = await loadDecisionDay(ctx, lineId);
  if (!day) refuse("That timesheet day wasn't found.");
  return day;
}

export const previewApproveLine: PreviewFn<typeof approveLineSchema> = async (ctx) =>
  describeDayDecision(await dayOrRefuse(ctx, ctx.data.lineId), "approve", ctx.data.reason || null);

export const previewRejectLine: PreviewFn<typeof rejectLineSchema> = async (ctx) =>
  describeDayDecision(await dayOrRefuse(ctx, ctx.data.lineId), "reject", ctx.data.reason);

// ---------------------------------------------------------------------------------------------
// Leave: step 1, cancel, balance
// ---------------------------------------------------------------------------------------------

/** Who and what a leave request is: the rows every leave card starts with. */
export function leaveRequestRows(request: LeaveRequestRow): Row[] {
  return [
    { label: "Employee", after: `${request.workerName} (${request.staffId})` },
    {
      label: "Leave",
      after: `${request.leaveTypeName}, ${formatDate(request.startDate)} to ${formatDate(request.endDate)}, ${dayWord(request.days)}`,
    },
  ];
}

async function requestOrRefuse(
  ctx: { supabase: Parameters<typeof loadLeaveRequest>[0]; organisationId: string },
  requestId: string,
): Promise<LeaveRequestRow> {
  const request = await loadLeaveRequest(ctx.supabase, ctx.organisationId, requestId);
  if (!request) refuse("That leave request wasn't found.");
  return request;
}

export function describeLineManagerDecision(
  request: LeaveRequestRow,
  data: { decision: "approved" | "declined"; note: string | null },
): CapabilityPreview {
  if (request.status !== "pending_line_manager") {
    refuse("That request isn't waiting at step 1. Open it on the Leave screen.");
  }
  if (!request.canDecideStep1) refuse("You don't decide step 1 of that request.");
  const approve = data.decision === "approved";
  const changes: Row[] = [
    ...leaveRequestRows(request),
    {
      label: "Request",
      before: "With the line manager",
      after: approve ? "With HR for step 2" : "Declined",
    },
  ];
  if (request.needsCertificate) {
    changes.push({ label: "Certificate", after: "Not marked seen: HR checks it at step 2" });
  }
  changes.push({
    label: "Told",
    after: approve ? "The worker, and HR by email and in the inbox" : "The worker, with your note",
  });
  return {
    summary: approve
      ? `Approves step 1 of ${request.workerName}'s ${request.leaveTypeName.toLowerCase()} (${dayWord(request.days)}); it goes on to HR.`
      : `Declines ${request.workerName}'s ${request.leaveTypeName.toLowerCase()} (${dayWord(request.days)}). The worker sees your note.`,
    changes,
  };
}

export const previewLineManagerLeaveDecision: PreviewFn<typeof decideLeaveSchema> = async (ctx) =>
  describeLineManagerDecision(await requestOrRefuse(ctx, ctx.data.requestId), ctx.data);

export function describeCancelLeave(
  request: LeaveRequestRow,
  data: { reason: string },
): CapabilityPreview {
  if (!request.canCancel) refuse("That request can't be cancelled. Open it on the Leave screen.");
  const back = request.status === "approved" ? request.days : 0;
  return {
    summary: `Cancels ${request.workerName}'s ${request.leaveTypeName.toLowerCase()} (${dayWord(request.days)})${back > 0 ? `; ${dayWord(back)} go back in the balance` : ""}.`,
    changes: [
      ...leaveRequestRows(request),
      { label: "Request", before: STATUS_LABELS[request.status], after: "Cancelled" },
      { label: "Back in the balance", after: dayWord(back) },
      { label: "Reason the worker sees", after: data.reason },
    ],
  };
}

export const previewCancelLeave: PreviewFn<typeof cancelLeaveSchema> = async (ctx) =>
  describeCancelLeave(await requestOrRefuse(ctx, ctx.data.requestId), ctx.data);

export function describeBalanceAdjust(
  worker: WorkerBasics,
  typeName: string,
  balanceBefore: number,
  data: { year: number; days: number; reason: string },
): CapabilityPreview {
  const after = balanceBefore + data.days;
  if (after < 0) {
    refuse(`That would take ${worker.firstName}'s balance below 0 (${balanceBefore} left).`);
  }
  const verb =
    data.days > 0 ? `Adds ${dayWord(data.days)} to` : `Takes ${dayWord(-data.days)} from`;
  return {
    summary: `${verb} ${worker.firstName} ${worker.lastName}'s ${typeName.toLowerCase()} for ${data.year}: ${balanceBefore} to ${after}.`,
    changes: [
      { label: "Employee", after: `${worker.firstName} ${worker.lastName} (${worker.staffId})` },
      { label: "Leave type and year", after: `${typeName}, ${data.year}` },
      { label: "Balance", before: dayWord(balanceBefore), after: dayWord(after) },
      { label: "Reason kept in the ledger", after: data.reason },
    ],
  };
}

export const previewAdjustBalance: PreviewFn<typeof adjustLeaveSchema> = async (ctx) => {
  const [worker, types] = await Promise.all([
    loadWorkerBasics(ctx, ctx.data.workerId),
    loadLeaveTypes(ctx),
  ]);
  if (!worker) refuse("That employee wasn't found.");
  const type = types.find((t) => t.id === ctx.data.leaveTypeId);
  if (!type) refuse("That leave type wasn't found.");
  const balance = await loadLeaveBalance(ctx, worker.id, type.id, ctx.data.year);
  return describeBalanceAdjust(worker, type.name, balance?.balance ?? 0, ctx.data);
};

// ---------------------------------------------------------------------------------------------
// Change requests
// ---------------------------------------------------------------------------------------------

export function changeRequestProblem(request: ChangeRequestRow): string | null {
  if (request.status !== "open") return "That request is already dealt with.";
  if (!LIRA_CHANGE_TOPICS.has(request.topic) || hasLongNumber(request.details)) {
    return "That request touches contact details or personal numbers. Deal with it on the employee's page.";
  }
  return null;
}

export function describeResolveChange(
  request: ChangeRequestRow,
  data: { decision: "done" | "declined"; note?: string | null },
): CapabilityPreview {
  const problem = changeRequestProblem(request);
  if (problem) refuse(problem);
  const topic = CHANGE_TOPIC_LABELS[request.topic];
  const done = data.decision === "done";
  return {
    summary: done
      ? `Marks ${request.workerName}'s request (${topic.toLowerCase()}) done. Their record isn't changed by this: change it first.`
      : `Declines ${request.workerName}'s request (${topic.toLowerCase()}). They see your note.`,
    changes: [
      { label: "Employee", after: `${request.workerName} (${request.staffId})` },
      {
        label: `Request sent ${formatDate(request.createdAt.slice(0, 10))}`,
        after: `${topic}: ${request.details}`,
      },
      { label: "Request", before: "Open", after: done ? "Done" : "Declined" },
      { label: "Record", after: "Not changed by this card" },
      ...(data.note ? [{ label: "Note the worker sees", after: data.note }] : []),
    ],
  };
}

export const previewResolveChangeRequest: PreviewFn<typeof resolveChangeRequestSchema> = async (
  ctx,
) => {
  const request = await loadChangeRequest(ctx, ctx.data.requestId);
  if (!request) refuse("That change request wasn't found.");
  return describeResolveChange(request, ctx.data);
};

// ---------------------------------------------------------------------------------------------
// Employees: ordinary fields only
// ---------------------------------------------------------------------------------------------

/** The fields Lira may change on an employee (owner decision 4, 3 Dec 2026). */
export const ORDINARY_WORKER_FIELDS = [
  "firstName",
  "lastName",
  "jobTitle",
  "employmentType",
  "startDate",
] as const;

const FIELD_LABELS: Record<(typeof ORDINARY_WORKER_FIELDS)[number], string> = {
  firstName: "First name",
  lastName: "Last name",
  jobTitle: "Job title",
  employmentType: "Employment type",
  startDate: "Start date",
};

const employmentText = (v: string | null | undefined) =>
  v ? (EMPLOYMENT_TYPE_LABELS[v as EmploymentType] ?? v) : "Not set";

function fieldText(field: (typeof ORDINARY_WORKER_FIELDS)[number], value: unknown): string {
  if (value === null || value === undefined || value === "") return "Not set";
  if (field === "employmentType") return employmentText(String(value));
  if (field === "startDate") return formatDate(String(value));
  return String(value);
}

type UpdateData = z.output<typeof updateWorkerSchema>;

export function describeWorkerUpdate(worker: WorkerBasics, data: UpdateData): CapabilityPreview {
  // Anything other than the ordinary fields is typed on the screen only (owner decision 4).
  const other = Object.entries(data).filter(
    ([key, value]) =>
      key !== "workerId" &&
      value !== undefined &&
      !(ORDINARY_WORKER_FIELDS as readonly string[]).includes(key),
  );
  if (other.length > 0)
    refuse("Lira changes ordinary details only. Make that change on the People screen.");
  const current: Record<(typeof ORDINARY_WORKER_FIELDS)[number], unknown> = {
    firstName: worker.firstName,
    lastName: worker.lastName,
    jobTitle: worker.jobTitle,
    employmentType: worker.employmentType,
    startDate: worker.startDate,
  };
  const changes: Row[] = [];
  for (const field of ORDINARY_WORKER_FIELDS) {
    const next = data[field];
    if (next === undefined) continue;
    const before = fieldText(field, current[field]);
    const after = fieldText(field, next);
    if (before !== after) changes.push({ label: FIELD_LABELS[field], before, after });
  }
  const name = `${worker.firstName} ${worker.lastName}`;
  if (changes.length === 0)
    return { summary: `${name}'s details already read like that.`, changes };
  return {
    summary: `Changes ${changes.length === 1 ? "1 detail" : `${changes.length} details`} of ${name} (${worker.staffId}).`,
    changes: [{ label: "Employee", after: `${name} (${worker.staffId})` }, ...changes],
  };
}

export const previewUpdateWorker: PreviewFn<typeof updateWorkerSchema> = async (ctx) => {
  const worker = await loadWorkerBasics(ctx, ctx.data.workerId);
  if (!worker) refuse("That employee wasn't found.");
  return describeWorkerUpdate(worker, ctx.data);
};

/** What the added employee won't have yet: typed on the People screen (owner decision 4). */
export const NOT_FROM_LIRA = "Phone, email, bank, NIN, tax, pension and pay: add them on People";

export function describeAddWorker(
  data: z.output<typeof liraAddWorkerSchema>,
  names: { department: string | null; lineManager: string | null },
): CapabilityPreview {
  const name = `${data.firstName} ${data.lastName}`;
  return {
    summary: `Adds ${name} as a ${employmentText(data.employmentType).toLowerCase()} employee from ${formatDate(data.startDate)}, with the next free staff ID and no pay yet.`,
    changes: [
      { label: "Name", after: name },
      { label: "Job title", after: data.jobTitle ?? "Not set" },
      { label: "Employment type", after: employmentText(data.employmentType) },
      { label: "Start date", after: formatDate(data.startDate) },
      { label: "Department", after: names.department ?? "Not set" },
      { label: "Line manager", after: names.lineManager ?? "Not set" },
      { label: "Staff ID", after: "The next free one, given when saved" },
      { label: "Not added by Lira", after: NOT_FROM_LIRA },
    ],
  };
}

async function lineManagerName(
  ctx: Parameters<typeof loadWorkerBasics>[0],
  workerId: string | null,
  membershipId: string | null,
): Promise<string | null> {
  if (workerId) {
    const w = await loadWorkerBasics(ctx, workerId);
    if (!w) refuse("That line manager wasn't found.");
    return `${w.firstName} ${w.lastName} (${w.staffId})`;
  }
  if (membershipId) {
    const m = (await loadManagerUsers(ctx.supabase, ctx.organisationId)).find(
      (u) => u.membershipId === membershipId,
    );
    if (!m) refuse("That line manager wasn't found.");
    return m.name;
  }
  return null;
}

async function departmentName(
  ctx: Parameters<typeof loadDepartment>[0],
  id: string | null,
): Promise<string | null> {
  if (!id) return null;
  const d = await loadDepartment(ctx, id);
  if (!d) refuse("That department wasn't found.");
  return d.name;
}

export const previewLiraAddWorker: PreviewFn<typeof liraAddWorkerSchema> = async (ctx) =>
  describeAddWorker(ctx.data, {
    department: await departmentName(ctx, ctx.data.departmentId),
    lineManager: await lineManagerName(
      ctx,
      ctx.data.lineManagerWorkerId,
      ctx.data.lineManagerMembershipId,
    ),
  });

// ---------------------------------------------------------------------------------------------
// Departments
// ---------------------------------------------------------------------------------------------

async function headName(
  ctx: Parameters<typeof loadWorkerBasics>[0],
  workerId: string | null,
): Promise<string> {
  if (!workerId) return "No head";
  const w = await loadWorkerBasics(ctx, workerId);
  return w ? `${w.firstName} ${w.lastName} (${w.staffId})` : "An employee you can't see";
}

export function describeDepartmentCreate(name: string, head: string): CapabilityPreview {
  return {
    summary: `Adds the department ${name}${head === "No head" ? "" : `, headed by ${head}`}.`,
    changes: [
      { label: "Department", after: name },
      { label: "Head", after: head },
    ],
  };
}

export const previewCreateDepartment: PreviewFn<typeof createDepartmentSchema> = async (ctx) =>
  describeDepartmentCreate(ctx.data.name, await headName(ctx, ctx.data.headWorkerId));

export function describeDepartmentUpdate(
  before: { name: string; head: string },
  after: { name: string; head: string },
): CapabilityPreview {
  const changes: Row[] = [];
  if (before.name !== after.name) {
    changes.push({ label: "Name", before: before.name, after: after.name });
  }
  if (before.head !== after.head)
    changes.push({ label: "Head", before: before.head, after: after.head });
  if (changes.length === 0) {
    return { summary: `${before.name} already reads like that.`, changes };
  }
  return {
    summary: `Changes the department ${before.name}: ${changes.map((c) => c.label.toLowerCase()).join(" and ")}.`,
    changes,
  };
}

export const previewUpdateDepartment: PreviewFn<typeof updateDepartmentSchema> = async (ctx) => {
  const department = await loadDepartment(ctx, ctx.data.departmentId);
  if (!department) refuse("That department wasn't found.");
  return describeDepartmentUpdate(
    { name: department.name, head: await headName(ctx, department.headWorkerId) },
    { name: ctx.data.name, head: await headName(ctx, ctx.data.headWorkerId) },
  );
};
