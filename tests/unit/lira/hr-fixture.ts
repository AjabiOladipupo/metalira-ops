/**
 * Sample rows for the role-parity HR cards (docs/LIRA.md "What role parity HR built"): one
 * timesheet day, one leave request, one change request, as the loaders in
 * src/server/capabilities/hr-card-data.ts and src/server/people/leave-data.ts give them. Shared by
 * tests/unit/lira/cards.test.ts and tests/unit/lira/hr-cards.test.ts. The people match the L2.5
 * sample directory (Bisi Ade CS-0001, Tunde Bakare CS-0002, Kola Adebayo CS-0003).
 */
import type { ChangeRequestRow, WorkerBasics } from "@/server/capabilities/hr-card-data";
import type { HrDecisionResult, LeaveRequestRow } from "@/server/people/leave-data";
import type { ReviewDay } from "@/server/workforce/timesheet-review-data";

export const HR_IDS = {
  bisi: "00000000-0000-4000-8000-0000000000b1",
  tunde: "00000000-0000-4000-8000-0000000000b2",
  kola: "00000000-0000-4000-8000-0000000000b3",
  line: "00000000-0000-4000-8000-0000000000e7",
  request: "00000000-0000-4000-8000-0000000000e8",
  change: "00000000-0000-4000-8000-0000000000e9",
  department: "00000000-0000-4000-8000-0000000000d1",
  annual: "00000000-0000-4000-8000-0000000000da",
} as const;

export function hrDay(over: Partial<ReviewDay> = {}): ReviewDay {
  return {
    id: HR_IDS.line,
    workerId: HR_IDS.bisi,
    workerName: "Bisi Ade",
    staffId: "CS-0001",
    workDate: "2026-11-20",
    status: "pending",
    hasShift: true,
    office: false,
    siteId: null,
    siteName: "Apapa Warehouse 3",
    postName: "Gate A · Day",
    postUnit: "shift",
    contractType: "manned_post",
    billable: true,
    startsAt: "2026-11-20T06:00:00Z",
    endsAt: "2026-11-20T18:00:00Z",
    scheduledMinutes: 720,
    workedMinutes: 695,
    lateMinutes: 25,
    earlyMinutes: 0,
    otMinutes: 0,
    exceptions: ["late"],
    needsReview: false,
    clean: false,
    running: false,
    canDecide: true,
    canReopen: false,
    workUnitId: null,
    inPunch: null,
    outPunch: null,
    lastDecision: null,
    lastDecisionReason: null,
    lastDecisionAt: null,
    lastCorrectionReason: null,
    corrections: 0,
    ...over,
  } as ReviewDay;
}

export function hrLeave(over: Partial<LeaveRequestRow> = {}): LeaveRequestRow {
  return {
    id: HR_IDS.request,
    workerId: HR_IDS.tunde,
    workerName: "Tunde Bakare",
    staffId: "CS-0002",
    departmentName: null,
    leaveTypeId: HR_IDS.annual,
    leaveTypeName: "Annual leave",
    counting: "working_days",
    needsCertificate: false,
    startDate: "2026-12-14",
    endDate: "2026-12-18",
    leaveYear: 2026,
    half: null,
    days: 5,
    reason: null,
    status: "pending_hr",
    certificateSeen: false,
    payPercent: 100,
    payBelowService: false,
    createdAt: "2026-12-01T09:00:00Z",
    decidedAt: null,
    cancelledAt: null,
    cancelReason: null,
    lineManagerName: "Kola Adebayo",
    hasLineManager: true,
    lineManagerStep: null,
    hrStep: null,
    canDecideStep1: false,
    canDecideStep2: true,
    canCancel: true,
    ...over,
  };
}

export function hrDryRun(over: Partial<HrDecisionResult> = {}): HrDecisionResult {
  return {
    id: HR_IDS.request,
    status: "approved",
    days: 5,
    workerId: HR_IDS.tunde,
    dryRun: true,
    balanceBefore: 15,
    balanceAfter: 10,
    shifts: 0,
    sites: [],
    payBelowService: false,
    openShifts: [],
    ...over,
  };
}

export function hrChange(over: Partial<ChangeRequestRow> = {}): ChangeRequestRow {
  return {
    id: HR_IDS.change,
    workerId: HR_IDS.bisi,
    workerName: "Bisi Ade",
    staffId: "CS-0001",
    topic: "name",
    details: "My surname is Adeyemi since my wedding",
    status: "open",
    createdAt: "2026-12-02T10:00:00Z",
    ...over,
  };
}

export function hrWorker(over: Partial<WorkerBasics> = {}): WorkerBasics {
  return {
    id: HR_IDS.bisi,
    staffId: "CS-0001",
    firstName: "Bisi",
    lastName: "Ade",
    jobTitle: "Guard",
    employmentType: "permanent",
    startDate: "2026-01-05",
    status: "active",
    ...over,
  };
}
