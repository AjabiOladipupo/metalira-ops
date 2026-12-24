/**
 * Lira's confirmation cards (slice L2.2, docs/LIRA.md "How a card works"): which capabilities
 * may be cards, the propose path (role, module, schema, preview, stored card) and the confirm
 * path (a tampered, unknown, expired or reused card is refused; the stored input runs once).
 * The database side of single use and the `lira` channel is in tests/rls/lira-cards.test.ts.
 */
import { createHash } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

// The figures a draft card pins (slice L2.2 money review): planned and re-priced by the invoice
// module's own tested functions, replaced here so the card path's checks can be tested alone.
const plans = vi.hoisted(() => ({
  planDrafts: vi.fn(),
  refreshPlan: vi.fn(),
  writeDrafts: vi.fn(),
  writeRefresh: vi.fn(),
}));
vi.mock("@/server/business/invoicing/invoices", async (original) => ({
  ...(await original<typeof import("@/server/business/invoicing/invoices")>()),
  planDrafts: plans.planDrafts,
  refreshPlan: plans.refreshPlan,
  writeDrafts: plans.writeDrafts,
  writeRefresh: plans.writeRefresh,
}));

// The timesheet fill-and-approve plan (slice L2.7) reads the database; its selection and card are
// tested in tests/unit/lira/fill-approve.test.ts. Here a fixed plan stands in.
const fill = vi.hoisted(() => ({
  planFillApprove: vi.fn(),
  planAdjustDay: vi.fn(),
  loadCardDays: vi.fn(),
  postsOf: vi.fn(async () => new Map<string, string | null>()),
  reviewRunDaysOf: vi.fn(async () => new Set<string>()),
}));
vi.mock("@/server/workforce/timesheet-fill", async (original) => ({
  ...(await original<typeof import("@/server/workforce/timesheet-fill")>()),
  planFillApprove: fill.planFillApprove,
  planAdjustDay: fill.planAdjustDay,
  loadCardDays: fill.loadCardDays,
  postsOf: fill.postsOf,
  reviewRunDaysOf: fill.reviewRunDaysOf,
}));

// Decision 28's fill-gaps card loads the day through SQL functions; a fixed day stands in here
// (tests/unit/lira/fill-gaps.test.ts tests the selection, the pins and Confirm).
const gaps = vi.hoisted(() => ({ load: vi.fn(), days: vi.fn() }));
vi.mock("@/server/workforce/roster-fill-gaps", async (original) => {
  const real = await original<typeof import("@/server/workforce/roster-fill-gaps")>();
  return {
    ...real,
    loadGapContext: gaps.load,
    fillGapsDays: gaps.days,
    previewFillGaps: async (c: { data: never }) =>
      real.fillGapsPreviewOf(c.data, await gaps.load(c, "", [])),
  };
});

// The roster cards' previews (slice L2.7, decisions 29 and 35) read shifts through loaders that
// call SQL functions; fixed rows stand in here. The previews themselves are tested in
// tests/unit/lira/roster-cards.test.ts.
const roster = vi.hoisted(() => {
  const ids = {
    post: "00000000-0000-4000-8000-0000000000a1",
    site: "00000000-0000-4000-8000-0000000000a2",
    shift: "00000000-0000-4000-8000-0000000000a3",
    assignment: "00000000-0000-4000-8000-0000000000a4",
    bisi: "00000000-0000-4000-8000-0000000000a5",
    musa: "00000000-0000-4000-8000-0000000000a6",
  };
  const shift = {
    postId: ids.post,
    postName: "Gate A · Day",
    siteId: ids.site,
    siteName: "Apapa Warehouse 3",
    shiftDate: "2026-12-04",
    startsAt: "2026-12-04T06:00:00Z",
    endsAt: "2026-12-04T18:00:00Z",
  };
  const member = (id: string, firstName: string, lastName: string, staffId: string) => ({
    id,
    firstName,
    lastName,
    staffId,
  });
  return {
    ids,
    loadRequiredShifts: vi.fn(async () => [
      {
        requirementId: ids.post,
        postId: ids.post,
        siteId: ids.site,
        contractId: ids.post,
        postName: shift.postName,
        role: "Guard",
        band: "Day",
        date: shift.shiftDate,
        startsAt: "2026-12-04T07:00",
        endsAt: "2026-12-04T19:00",
        requiredCount: 1,
      },
    ]),
    loadRosterSettings: vi.fn(async () => ({
      timeZone: "Africa/Lagos",
      weeklyStandardMinutes: 2400,
    })),
    loadOpenShifts: vi.fn(async () => [{ ...shift, required: 1, assigned: 0 }]),
    loadTeamShifts: vi.fn(async () => [
      { ...shift, assignmentId: ids.assignment, workerId: ids.musa, canRemove: true },
    ]),
    loadTeamMembers: vi.fn(async () => [
      member(ids.bisi, "Bisi", "Ade", "EMP-7"),
      member(ids.musa, "Musa", "Bello", "EMP-1"),
    ]),
  };
});
vi.mock("@/server/business/activation-data", async (original) => {
  const real = await original<typeof import("@/server/business/activation-data")>();
  // Slice L2.13: the billing fixture's draft contract (./billing-fixture.ts); the rest as before.
  const f = await import("./billing-fixture");
  return {
    ...real,
    loadRequiredShifts: roster.loadRequiredShifts,
    loadActivationPlan: async (...args: Parameters<typeof real.loadActivationPlan>) =>
      f.billingActivation(args[2], args[3]?.goLiveDate ?? null) ?? real.loadActivationPlan(...args),
  };
});
// Slice L2.13: a live contract's posts in the billing fixture, for the posts cards' previews.
vi.mock("@/server/business/live-changes-data", async (original) => {
  const real = await original<typeof import("@/server/business/live-changes-data")>();
  const f = await import("./billing-fixture");
  return {
    ...real,
    loadPostDetail: async (...args: Parameters<typeof real.loadPostDetail>) =>
      f.billingPostDetail(args[2]) ?? real.loadPostDetail(...args),
    loadAddPostContext: async (...args: Parameters<typeof real.loadAddPostContext>) =>
      f.billingAddPost(args[2]) ?? real.loadAddPostContext(...args),
  };
});
vi.mock("@/server/people/team-board", async (original) => ({
  ...(await original<typeof import("@/server/people/team-board")>()),
  loadOpenShifts: roster.loadOpenShifts,
  loadTeamShifts: roster.loadTeamShifts,
}));
vi.mock("@/server/people/team", async (original) => ({
  ...(await original<typeof import("@/server/people/team")>()),
  loadTeamMembers: roster.loadTeamMembers,
}));

import { selectFillDays } from "@/lib/timesheets/fill";
// Slice L2.6: the payroll engine's plan and the invites' dry run, replaced here as above (their
// own suites test them); tests/unit/lira/invite-payroll-cards.test.ts covers those cards.
const l26 = vi.hoisted(() => ({
  planCreateRun: vi.fn(async () => ({
    inputsSha256: "e".repeat(64),
    preview: {
      summary:
        "Prepares 20 Sep to 19 Oct 2026 for 6 workers, paid 25 Oct 2026, with NTA 2025: net pay ₦745,250, 0 anomalies (0 blocking).",
      changes: [{ label: "Net pay", after: "₦745,250" }],
    },
  })),
  previewSubmit: vi.fn(async () => ({
    summary:
      "Submits 20 Sep to 19 Oct 2026 to Finance: net pay ₦745,250 to 6 workers; 0 of 0 anomalies acknowledged.",
    changes: [{ label: "Net pay", after: "₦745,250" }],
  })),
  loadRun: vi.fn(async (_s: unknown, _o: unknown, id: string) => ({
    id,
    kind: "regular",
    status: "draft",
    inputsSha256: "f".repeat(64),
    payDate: "2026-10-25",
    needsRecalculation: false,
    calculatedAt: "2026-10-20T09:00:00Z",
  })),
  dryRun: vi.fn(async ({ data }: { data: { workerIds: string[] } }) => ({
    action: "resend",
    done: data.workerIds.map((id, i) => ({
      workerId: id,
      name: `Guard ${i + 1}`,
      staffId: `CS-00${i + 1}`,
    })),
    skipped: [],
    selection: {
      ids: data.workerIds,
      count: data.workerIds.length,
      act: data.workerIds,
      digest: `1764000000000.${"9".repeat(64)}`,
    },
    notInPreview: [],
  })),
}));
vi.mock("@/server/payroll/runs", async (original) => {
  const { formatDate } = await import("@/lib/dates");
  return {
    ...(await original<typeof import("@/server/payroll/runs")>()),
    planCreateRun: l26.planCreateRun,
    previewSubmit: l26.previewSubmit,
    // Slice L2.14: the engine's off-cycle preview is tested with the payroll module.
    previewCreateOffCycleRun: async (_ctx: unknown, d: { payDate: string }) => ({
      summary: `Prepares an off-cycle run (final pay), paid ${formatDate(d.payDate)}.`,
      changes: [{ label: "Net pay", after: "₦150,000.00" }],
    }),
  };
});
// Slice L2.14: the offboarding plan reads the database and the payroll engine; its card is tested
// in tests/unit/lira/offboarding-cards.test.ts. A fixed plan for the named people stands in.
vi.mock("@/server/people/offboarding", async (original) => ({
  ...(await original<typeof import("@/server/people/offboarding")>()),
  planOffboard: async (
    _ctx: unknown,
    data: {
      workerIds: string[];
      endDate: string;
      category: string;
      noticeDays: number | null;
      noticeOn: string | null;
    },
  ) => ({
    endDate: data.endDate,
    noticeOn: data.noticeOn ?? "2026-12-04",
    category: data.category,
    probationNoticeDays: 1,
    policyId: null,
    people: data.workerIds.map((id) => ({
      workerId: id,
      name: "Bisi Ade",
      staffId: "CS-0001",
      startDate: "2026-01-05",
      refusal: null,
      futureShifts: 2,
      leavePending: 0,
      leaveApproved: 0,
      serviceMonths: 10,
      presetDays: 5,
      noticeDays: data.noticeDays ?? 5,
      noticeLabel: "1 week",
      noticeEndsOn: "2026-12-11",
      unworkedDays: 0,
      outcome: "worked",
      probationUndecided: false,
      finalPayDueOn: data.endDate,
      pay: null,
    })),
    showPay: false,
    payUnavailable: false,
    totals: null,
    regularPayDate: null,
  }),
}));
vi.mock("@/server/payroll/run-data", async (original) => ({
  ...(await original<typeof import("@/server/payroll/run-data")>()),
  loadRun: l26.loadRun,
}));
vi.mock("@/server/identity/worker-invite-bulk", async (original) => {
  const real = await original<typeof import("@/server/identity/worker-invite-bulk")>();
  return { ...real, previewInviteBulkSpec: { ...real.previewInviteBulkSpec, run: l26.dryRun } };
});
// The L2.5 cards' reads (slice L2.5): the people, mapping, import and roster loaders the screens
// use, replaced with one small company so the card path's checks can be tested alone. Their own
// tests cover them; "the L2.5 cards" below covers the cards themselves.
const l25 = vi.hoisted(() => {
  const W1 = "00000000-0000-4000-8000-0000000000b1";
  const W2 = "00000000-0000-4000-8000-0000000000b2";
  const W3 = "00000000-0000-4000-8000-0000000000b3";
  const person = (id: string, first: string, last: string, staffId: string) => ({
    id,
    staffId,
    firstName: first,
    lastName: last,
    name: `${first} ${last}`,
    jobTitle: "Guard",
    departmentId: null,
    departmentName: null,
    departmentPath: [] as { id: string; name: string }[],
    lineManagerName: null,
    lineManager: "",
    siteIds: [] as string[],
    siteNames: [] as string[],
    projectIds: [] as string[],
    projectNames: [] as string[],
    changesFrom: null,
    mapped: false,
    status: "active",
    employmentType: "permanent",
    startDate: "2026-01-05",
    endDate: null,
    appRole: null,
    payType: null,
    invited: false,
  });
  const people = [
    person(W1, "Bisi", "Ade", "CS-0001"),
    person(W2, "Tunde", "Bakare", "CS-0002"),
    person(W3, "Kola", "Adebayo", "CS-0003"),
  ];
  const nameOf = (id: string) => people.find((p) => p.id === id);
  return {
    W1,
    W2,
    W3,
    people,
    nameOf,
    directory: vi.fn(),
    reassign: vi.fn(),
    bulkMap: vi.fn(),
    planImport: vi.fn(),
    commitRun: vi.fn(),
    followPublish: vi.fn(),
    copyWeek: vi.fn(),
    rowKeys: vi.fn(),
    publishWeek: vi.fn(),
    // Slice HO.2: the sites the person rosters (public.roster_manageable_sites).
    rosterSites: vi.fn(),
  };
});
vi.mock("@/server/people/people-data", async (original) => ({
  ...(await original<typeof import("@/server/people/people-data")>()),
  loadPeopleDirectory: l25.directory,
  loadManagerUsers: async () => [],
  loadWorkerFormOptions: async () => ({
    departments: [{ value: "00000000-0000-4000-8000-0000000000d1", label: "Security" }],
    lineManagers: [{ value: `w:${l25.W3}`, label: "Kola Adebayo · CS-0003" }],
  }),
  loadMappingTargets: async () => ({
    sites: [
      {
        value: "00000000-0000-4000-8000-0000000000f1",
        label: "Apapa Warehouse 1 · Greenfield Foods",
        office: false,
      },
    ],
    projects: [
      { value: "00000000-0000-4000-8000-0000000000f2", label: "Night patrol · Greenfield Foods" },
    ],
  }),
}));
vi.mock("@/server/people/bulk", async (original) => {
  const mod = await original<typeof import("@/server/people/bulk")>();
  return {
    ...mod,
    previewBulkReassignSpec: { ...mod.previewBulkReassignSpec, run: l25.reassign },
  };
});
vi.mock("@/server/people/bulk-mapping", async (original) => {
  const mod = await original<typeof import("@/server/people/bulk-mapping")>();
  return { ...mod, previewBulkMapSpec: { ...mod.previewBulkMapSpec, run: l25.bulkMap } };
});
vi.mock("@/server/people/imports/batches", async (original) => {
  const mod = await original<typeof import("@/server/people/imports/batches")>();
  return {
    ...mod,
    planImportCommit: l25.planImport,
    commitImportSpec: { ...mod.commitImportSpec, run: l25.commitRun },
  };
});
// The screens' own notices after a change (they send email and inbox items).
vi.mock("@/server/lira/card-follow", () => ({
  followPublish: l25.followPublish,
  followSaveMapping: async () => null,
  followBulkLineManager: async () => null,
  followBulkMap: async () => null,
}));
vi.mock("@/server/workforce/roster-data", async (original) => ({
  ...(await original<typeof import("@/server/workforce/roster-data")>()),
  previewCopyLastWeek: l25.copyWeek,
  copyWeekRowKeys: l25.rowKeys,
  loadRosterSites: l25.rosterSites,
  // Slice L2.7's roster cards.
  loadRosterSettings: roster.loadRosterSettings,
}));
vi.mock("@/server/workforce/roster-publish-data", async (original) => ({
  ...(await original<typeof import("@/server/workforce/roster-publish-data")>()),
  previewPublishRoster: l25.publishWeek,
}));

// Slice L2.8: the live board, the person's team, invoice balances and the company's day, which
// the nudge and reminder cards read (their own suites test them); tests/unit/lira/message-cards
// covers those cards.
const l28 = vi.hoisted(() => {
  // Bisi from the roster cards' team (slice L2.7), so one team mock serves both slices.
  const W = roster.ids.bisi;
  const A = "00000000-0000-4000-8000-0000000000a8";
  const boardRow = {
    assignmentId: A,
    shiftDate: "2026-12-04",
    startsAt: "2026-12-04T06:00:00.000Z",
    endsAt: "2026-12-04T18:00:00.000Z",
    siteId: "00000000-0000-4000-8000-0000000000f1",
    siteName: "Apapa Warehouse 1",
    postId: "00000000-0000-4000-8000-0000000000f3",
    postName: "Gate · Day",
    workerId: W,
    workerName: "Bisi Ade",
    staffId: "CS-0001",
    phone: null,
    phoneLast4: null,
    published: true,
    firstInAt: null,
    lastPunchKind: null,
    lastPunchAt: null,
    flags: [],
    bySupervisor: false,
    status: "no_show",
    lateMinutes: 90,
    siteLastSyncAt: null,
    siteLateSyncs: 0,
  };
  return {
    W,
    A,
    board: vi.fn(async () => ({
      at: "2026-12-04T08:30:00.000Z",
      timeZone: "Africa/Lagos",
      lateGraceMinutes: 10,
      noShowAfterMinutes: 60,
      rows: [boardRow],
    })),
    balances: vi.fn(async (_s: unknown, _o: unknown, opts: { invoiceIds?: string[] }) =>
      (opts.invoiceIds ?? []).map((invoiceId) => ({
        invoiceId,
        number: "INV-0412",
        dueDate: "2026-11-30",
        totalKobo: 64231250n,
        outstandingKobo: 64231250n,
      })),
    ),
  };
});
vi.mock("@/server/workforce/attendance-board", async (original) => ({
  ...(await original<typeof import("@/server/workforce/attendance-board")>()),
  loadAttendanceBoard: l28.board,
}));
vi.mock("@/server/business/collections/ageing-data", async (original) => ({
  ...(await original<typeof import("@/server/business/collections/ageing-data")>()),
  // No pauses (L2.8 reminder card); message-cards.test.ts tests the paused refusal.
  loadReminderPauses: async () => {
    const off = { paused: false, reason: null, since: null, actorId: null };
    return { client: () => off, invoice: () => off, readable: true };
  },
}));
vi.mock("@/server/business/collections/payments-data", async (original) => ({
  ...(await original<typeof import("@/server/business/collections/payments-data")>()),
  loadInvoiceBalances: l28.balances,
}));
vi.mock("@/server/business/contracts-data", async (original) => {
  const real = await original<typeof import("@/server/business/contracts-data")>();
  const f = await import("./billing-fixture");
  return {
    ...real,
    organisationToday: async () => "2026-12-04",
    // Slice L2.13: the database's floor for a live contract's new rates (tomorrow here), and the
    // billing fixture's rate cards for the rate change card's preview.
    rateCardFloor: async () => "2026-12-05",
    loadRateCardVersions: async (...args: Parameters<typeof real.loadRateCardVersions>) => {
      const c = f.billingContract(args[2]);
      return c
        ? {
            contract: { status: c.status, startDate: c.startDate, endDate: c.endDate },
            versions: c.versions,
          }
        : real.loadRateCardVersions(...args);
    },
  };
});

// Role parity HR: the cards' loaders read the database; fixed rows stand in here. The cards
// themselves are tested in tests/unit/lira/hr-cards.test.ts.
vi.mock("@/server/capabilities/hr-card-data", async (original) => {
  const f = await import("./hr-fixture");
  const workers: Record<string, ReturnType<typeof f.hrWorker>> = {
    [f.HR_IDS.bisi]: f.hrWorker(),
    [f.HR_IDS.tunde]: f.hrWorker({
      id: f.HR_IDS.tunde,
      firstName: "Tunde",
      lastName: "Bakare",
      staffId: "CS-0002",
    }),
    [f.HR_IDS.kola]: f.hrWorker({
      id: f.HR_IDS.kola,
      firstName: "Kola",
      lastName: "Adebayo",
      staffId: "CS-0003",
    }),
  };
  return {
    ...(await original<typeof import("@/server/capabilities/hr-card-data")>()),
    loadWorkerDays: async () => [f.hrDay()],
    loadDecisionDay: async () => f.hrDay(),
    loadOwnWorkerIds: async () => new Set<string>(),
    loadWorkerBasics: async (_c: unknown, id: string) => workers[id] ?? null,
    loadDepartment: async (_c: unknown, id: string) =>
      id === f.HR_IDS.department
        ? { id, name: "Security", headWorkerId: null, parentId: null }
        : null,
    loadOpenChangeRequests: async () => [f.hrChange()],
    loadChangeRequest: async () => f.hrChange(),
    loadLeaveTypes: async () => [
      { id: f.HR_IDS.annual, name: "Annual leave", active: true, paid: true },
    ],
    loadPostedDays: async () => new Set<string>(),
    loadCurrentPayPeriod: async () => ({ start: "2026-11-20", end: "2026-12-19" }),
    loadWorkerInRunUnderReview: async () => false,
    loadLeaveBalance: async () => ({
      workerId: f.HR_IDS.bisi,
      leaveTypeId: f.HR_IDS.annual,
      granted: 15,
      carried: 0,
      adjusted: 0,
      taken: 5,
      pending: 0,
      balance: 10,
      available: 10,
    }),
  };
});
// Role parity Finance: the cards' loaders and plans read the database; the golden rows stand in
// (tests/unit/lira/finance-fixture.ts). The cards themselves are tested in finance-cards.test.ts.
vi.mock("@/server/capabilities/finance-card-data", async (original) => {
  const f = await import("./finance-fixture");
  return {
    ...(await original<typeof import("@/server/capabilities/finance-card-data")>()),
    ...f.financeDataMock(),
  };
});
// Role parity ops manager: the cards' loaders read the database; the rows in ./ops-fixture.ts
// stand in here. The cards themselves are tested in tests/unit/lira/ops-cards.test.ts.
vi.mock("@/server/capabilities/ops-card-data", async (original) => {
  const f = await import("./ops-fixture");
  // Slice L2.13: the billing cards' clients and contracts sit beside the ops rows.
  const b = await import("./billing-fixture");
  const ops = f.opsLoaders();
  return {
    ...(await original<typeof import("@/server/capabilities/ops-card-data")>()),
    ...ops,
    loadClientRefs: async () => [...f.opsClients(), ...b.billingClients()],
    loadSiteRefs: async () => [...f.opsSites(), ...b.billingSites()],
    loadContractRefs: async () => [...f.opsContracts(), ...b.billingContracts()],
    loadContractById: async (_c: unknown, contractId: string) =>
      f.opsContract(contractId) ?? b.billingContract(contractId),
  };
});
// Slice L2.13: the billing cards' other reads (tests/unit/lira/billing-cards.test.ts tests them).
vi.mock("@/server/capabilities/billing-card-data", async (original) => {
  const f = await import("./billing-fixture");
  return {
    ...(await original<typeof import("@/server/capabilities/billing-card-data")>()),
    ...f.billingDataLoaders(),
  };
});
// Role parity owner and admin: the company settings cards read the company through these loaders;
// the rows in ./owner-fixture.ts stand in here (tests/unit/lira/owner-cards.test.ts tests the cards).
vi.mock("@/server/capabilities/owner-card-data", async (original) => {
  const f = await import("./owner-fixture");
  return {
    ...(await original<typeof import("@/server/capabilities/owner-card-data")>()),
    ...f.ownerLoaders(),
  };
});
// Role parity RP.HR-2: the calendar, leave setup and staff ID cards read through these loaders;
// the rows in ./hr2-fixture.ts stand in (tests/unit/lira/hr2-cards.test.ts tests the cards).
vi.mock("@/server/capabilities/hr2-card-data", async (original) => {
  const f = await import("./hr2-fixture");
  return {
    ...(await original<typeof import("@/server/capabilities/hr2-card-data")>()),
    ...f.hr2Loaders("00000000-0000-4000-8000-000000000001"),
  };
});
vi.mock("@/server/business/headcount-data", async (original) => {
  const f = await import("./ops-fixture");
  return {
    ...(await original<typeof import("@/server/business/headcount-data")>()),
    loadHeadcountContext: async (_s: unknown, _o: unknown, contractId: string) =>
      f.opsHeadcount(contractId),
  };
});
vi.mock("@/server/people/leave-data", async (original) => {
  const f = await import("./hr-fixture");
  const rows = [
    f.hrLeave(),
    f.hrLeave({
      id: "00000000-0000-4000-8000-0000000000e6",
      workerId: f.HR_IDS.kola,
      workerName: "Kola Adebayo",
      staffId: "CS-0003",
      status: "pending_line_manager",
      canDecideStep1: true,
      canDecideStep2: false,
    }),
  ];
  return {
    ...(await original<typeof import("@/server/people/leave-data")>()),
    loadLeaveRequests: async (
      _s: unknown,
      _o: unknown,
      filter: { statuses?: string[] | null; requestId?: string | null } = {},
    ) =>
      rows.filter(
        (r) =>
          (!filter.statuses || filter.statuses.includes(r.status)) &&
          (!filter.requestId || r.id === filter.requestId),
      ),
    loadLeaveRequest: async (_s: unknown, _o: unknown, id: string) =>
      rows.find((r) => r.id === id) ?? null,
    previewHrDecision: async () => f.hrDryRun(),
  };
});

import { LIRA_CARD_TOKEN } from "@/lib/lira";
import { ALL_MODULES_ON } from "@/lib/modules";
import type { ManagerRole } from "@/lib/roles";
import { CAPABILITIES, findCapability } from "@/server/capabilities/registry";
import { capabilityPacks, type CapabilityPreview } from "@/server/capabilities/types";
import { MutationError } from "@/server/identity/mutate";
import {
  LIRA_CARDS,
  LIRA_MONEY_CARDS,
  PIN_KEY,
  type ConfirmDeps,
  canonicalJson,
  cardCapabilities,
  confirmCard,
  createProposeTools,
  formStyle,
  hasHiddenChars,
  isCardCapability,
  proposeCard,
  proposeToolName,
  sha256Hex,
} from "@/server/lira/cards";
import { selectionIds, type PeopleIndex } from "@/server/lira/onboarding-cards";
import type { LiraToolContext } from "@/server/lira/tools";
import type { CardStore } from "@/server/supabase/lira-cards";

import { sourceFiles } from "../helpers/source-files";
import { gapContextAt } from "./fill-gaps-fixture";
import { OPS } from "./ops-fixture";
import { lagosTomorrow, planContextJson } from "../roster/rotation-fixture";

vi.setConfig({ testTimeout: 60_000 });

const ORG = "00000000-0000-4000-8000-0000000000aa";
const USER = "00000000-0000-4000-8000-000000000001";
const CARD = "00000000-0000-4000-8000-0000000000cc";

function ctx(role: ManagerRole, supabase: unknown = null): LiraToolContext {
  return {
    supabase: supabase as LiraToolContext["supabase"],
    userId: USER,
    organisationId: ORG,
    role,
    modules: ALL_MODULES_ON,
    businessType: "workforce",
  };
}

function fakeStore(overrides: Partial<CardStore> = {}) {
  const calls: { op: string; args: unknown }[] = [];
  const store: CardStore = {
    issue: async (card) => {
      calls.push({ op: "issue", args: card });
      return { ok: true, id: CARD };
    },
    take: async (claim) => {
      calls.push({ op: "take", args: claim });
      return { ok: false, reason: "not_found" };
    },
    finish: async (cardId, outcome) => {
      calls.push({ op: "finish", args: { cardId, outcome } });
    },
    ...overrides,
  };
  return { store, calls };
}

const QUICK_ADD = {
  name: "Coastline Logistics",
  billingEmail: "accounts@coastline.ng",
  siteName: "Apapa Warehouse 3",
};

describe("which capabilities can be cards", () => {
  it("are exactly the cards for decisions 1 to 6, 11, 18 and 42", () => {
    expect(
      cardCapabilities()
        .map((c) => c.name)
        .sort(),
    ).toEqual(
      [
        "clients.create",
        "clients.quick_add",
        "clients.update",
        "company.set_modules",
        "contacts.add",
        "invoices.draft_from_unbilled",
        "invoices.refresh_draft",
        "sites.create",
        // Slice L2.7.
        "roster.assign",
        "roster.remove_assignment",
        "team.assign_shift",
        "team.remove_shift",
        "timesheets.fill_and_approve",
        // Owner's decision of 3 Dec 2026.
        "timesheets.adjust_day",
        // Slice L2.15 (decision 44): the strictly clean days.
        "timesheets.approve_clean_strict",
        // Slice L2.6.
        "onboarding.invite",
        "onboarding.resend",
        // Slice L2.11 (decision 30): a site's patrol rounds.
        "patrols.set_schedule",
        // Slice L2.16: renewal reminders for certificates and licences.
        "credentials.remind",
        // Slice 2.2a: remind people of a letter.
        "letters.remind",
        // Slice 2.3: tick or skip one ordinary task on a person's list.
        "checklists.mark",
        // Slice L2.17: log an incident.
        "incidents.log",
        // Slice L2.18: confirm one employee after probation.
        "probation.confirm",
        // Slice L2.14: end employment with preset A's notice, then the final-pay run.
        "people.end_employment",
        "payroll.create_off_cycle_run",
        "people.bulk_invites",
        "payroll.create_run",
        "payroll.submit_run",
        // Slice L2.5: decisions 1 to 3.
        "imports.apply_fix",
        "imports.commit",
        "people.bulk_map",
        "people.bulk_set_department",
        "people.bulk_set_line_manager",
        "people.save_mapping",
        "roster.copy_last_week",
        "roster.publish",
        // Decision 28: the fill-gaps pick card.
        "roster.fill_gaps",
        // Slice L2.19: apply rotations, a pick card.
        "roster.apply_rotations",
        // Slice L2.8: decisions 21, 34 and 38.
        "invoices.discard_draft",
        "team.nudge_no_show",
        "invoices.reminder_text",
        // Role parity HR (owner's decisions of 3 Dec 2026).
        "departments.create",
        "departments.update",
        "leave.adjust_balance",
        "leave.cancel",
        "leave.decide_hr",
        "leave.decide_line_manager",
        "people.lira_add_worker",
        "people.resolve_change_request",
        "people.update_worker",
        "timesheets.approve",
        "timesheets.reject",
        // Role parity Finance (owner's decisions of 3 Dec 2026).
        "invoices.post",
        "payments.allocate",
        "payments.confirm",
        "payroll.add_adjustment",
        "payroll.publish_payslips",
        "payroll.recalculate_run",
        "payroll.remove_adjustment",
        "reminders.pause",
        "reminders.resume",
        // Role parity ops manager (owner's decisions of 3 Dec 2026).
        "checkpoints.add",
        "checkpoints.move",
        "checkpoints.rename",
        "checkpoints.retire",
        "clients.set_status",
        "contacts.remove",
        "contacts.update",
        "contract_documents.remove",
        "contracts.create",
        "contracts.update",
        "headcount.add",
        "headcount.remove",
        "headcount.update",
        "offices.create",
        "sites.set_geofence",
        "sites.set_status",
        "sites.update",
        // Role parity owner and admin (owner's decisions of 3 Dec 2026).
        "company.save_attendance",
        "company.save_business",
        "company.save_invoices",
        // Role parity RP.HR-2 (owner's decisions of 3 Dec 2026).
        "calendar.add_holiday",
        "calendar.copy_holidays",
        "calendar.remove_holiday",
        "calendar.set_work_week",
        "leave.add_entitlement_version",
        "leave.apply_preset",
        "leave.create_type",
        "leave.save_type",
        "staff_ids.request_correction",
        "staff_ids.withdraw_correction",
        "timesheets.correct",
        // Slice L2.13 (decisions 39, 43 and 47).
        "contracts.activate",
        "jobs.record",
        "posts.add",
        "posts.change_requirement",
        "posts.close",
        "rate_cards.add_version",
        // Slice 7.6: one cost, one stock issue.
        "costs.log",
        "stock.issue",
        // Slice 8.6: the project plan pick card.
        "projects.plan",
        "projects.raise_scope_change",
      ].sort(),
    );
  });

  it("only agent writes of kind write with a preview, money only for the three named cards, and the spec the registry names", () => {
    for (const name of Object.keys(LIRA_CARDS)) {
      const c = findCapability(name)!;
      expect(c, name).toBeDefined();
      expect(c.agent, name).toBe(true);
      expect(c.kind, name).toBe(LIRA_MONEY_CARDS.has(name) ? "money" : "write");
      expect(typeof c.preview, name).toBe("function");
      expect(c.input, name).toBe(LIRA_CARDS[name]!.spec.schema);
      // The manager roles and any extra pack (slice 8.6: Projects) are exactly the spec's.
      expect(capabilityPacks(c), name).toEqual(
        LIRA_CARDS[name]!.spec.roles.filter((r: string) => r !== "worker"),
      );
    }
    for (const c of CAPABILITIES) {
      if ((c.kind === "money" && !LIRA_MONEY_CARDS.has(c.name)) || !c.agent || c.kind === "read")
        expect(isCardCapability(c), c.name).toBe(false);
    }
  });

  it("refuses a capability whose agent flag is off, even with a spec listed", () => {
    const c = findCapability("clients.quick_add")!;
    expect(isCardCapability({ ...c, agent: false })).toBe(false);
    expect(isCardCapability({ ...c, kind: "money" })).toBe(false);
    expect(isCardCapability({ ...c, preview: undefined })).toBe(false);
  });
});

describe("propose", () => {
  it("offers only the cards the person's role could make", () => {
    const { store } = fakeStore();
    const ops = Object.keys(createProposeTools(ctx("ops_manager"), store).tools);
    const finance = Object.keys(createProposeTools(ctx("finance"), store).tools);
    expect(ops).toContain(proposeToolName("clients.quick_add"));
    expect(finance).not.toContain(proposeToolName("clients.quick_add"));
    expect(finance).toContain(proposeToolName("contacts.add"));
    // No confirm tool exists, for any role.
    for (const role of [
      "owner",
      "admin",
      "hr",
      "finance",
      "ops_manager",
      "line_manager",
    ] as const) {
      const names = Object.keys(createProposeTools(ctx(role), store).tools);
      expect(
        names.every((n) => n.startsWith("propose__")),
        role,
      ).toBe(true);
    }
  });

  it("previews and stores the card, bound to person and company, with the input's hash", async () => {
    const { store, calls } = fakeStore();
    const out = await proposeCard(
      ctx("ops_manager"),
      findCapability("clients.quick_add")!,
      QUICK_ADD,
      store,
    );
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.summary).toBe("Adds Coastline Logistics with 1 contact and 1 site.");
    expect(out.card.title).toBe("Add a client");
    expect(out.card.token).toMatch(LIRA_CARD_TOKEN);
    expect(out.card.token.startsWith(`${CARD}.`)).toBe(true);
    const issued = calls[0]!.args as Record<string, unknown>;
    expect(issued).toMatchObject({
      organisationId: ORG,
      userId: USER,
      capability: "clients.quick_add",
      input: QUICK_ADD,
      inputSha256: sha256Hex(canonicalJson(QUICK_ADD)),
    });
    // Only the hash of the token's secret is stored.
    const secret = out.card.token.split(".")[1]!;
    expect(issued.tokenSha256).toBe(createHash("sha256").update(secret, "utf8").digest("hex"));
  });

  it("refuses a role outside the capability's roles before any preview or card", async () => {
    const { store, calls } = fakeStore();
    const out = await proposeCard(
      ctx("finance"),
      findCapability("clients.quick_add")!,
      QUICK_ADD,
      store,
    );
    expect(out).toMatchObject({ ok: false });
    expect(!out.ok && out.refusal).toContain("can't make this change");
    expect(calls).toEqual([]);
  });

  it("refuses input its schema refuses, and money capabilities", async () => {
    const { store, calls } = fakeStore();
    const bad = await proposeCard(
      ctx("ops_manager"),
      findCapability("clients.quick_add")!,
      { name: "", billingEmail: "not-an-email" },
      store,
    );
    expect(bad.ok).toBe(false);
    const money = await proposeCard(
      ctx("owner"),
      findCapability("invoices.add_manual_line")!,
      {},
      store,
    );
    expect(money).toEqual({ ok: false, refusal: "Lira can't offer that change." });
    expect(calls).toEqual([]);
  });

  it("caps the cards in one answer and tells the model nothing changed", async () => {
    const { store } = fakeStore();
    const proposals = createProposeTools(ctx("ops_manager"), store);
    const t = proposals.tools[proposeToolName("clients.quick_add")]!;
    const run = (input: unknown) =>
      t.execute!(input as never, { toolCallId: "x", messages: [] } as never) as Promise<unknown>;
    const first = (await run(QUICK_ADD)) as { ok: boolean; data: Record<string, unknown> };
    expect(first.ok).toBe(true);
    expect(JSON.stringify(first.data)).not.toContain("accounts@coastline.ng");
    expect(first.data.note).toContain("Nothing has changed");
    await run({ ...QUICK_ADD, name: "Two" });
    await run({ ...QUICK_ADD, name: "Three" });
    expect(await run({ ...QUICK_ADD, name: "Four" })).toMatchObject({ ok: false });
    expect(proposals.cards()).toHaveLength(3);
  });

  it("turns parts of the app on only, keeping the switches not mentioned", async () => {
    const supabase = {
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: { shifts_enabled: true, people_enabled: false, payroll_enabled: false },
              error: null,
            }),
          }),
        }),
      }),
    };
    const { store, calls } = fakeStore();
    const cap = findCapability("company.set_modules")!;
    const on = await proposeCard(
      ctx("owner", supabase),
      cap,
      { people: true, payroll: true },
      store,
    );
    expect(on.ok).toBe(true);
    expect((calls[0]!.args as { input: unknown }).input).toEqual({
      shifts: "on",
      people: "on",
      payroll: "on",
    });
    const off = await proposeCard(ctx("owner", supabase), cap, { shifts: false }, store);
    expect(off).toMatchObject({ ok: false });
    expect(!off.ok && off.refusal).toContain("only turn parts of the app on");
  });

  it("writes form-style input the screens' schemas read", () => {
    expect(formStyle({ a: true, b: false, c: 30, d: ["x", "y"], e: null, f: "t" })).toEqual({
      a: "on",
      b: "",
      c: "30",
      d: "x,y",
      f: "t",
    });
  });
});

describe("confirm", () => {
  const session = { userId: USER, organisationId: ORG, role: "ops_manager" as const };
  const secret = "s".repeat(43);
  const token = `${CARD}.${secret}`;

  it("refuses a tampered token without asking the store", async () => {
    const { store, calls } = fakeStore();
    const run = vi.fn();
    for (const bad of ["", "abc", `${CARD}.short`, `${CARD}.${secret}x`, `not-a-uuid.${secret}`]) {
      const out = await confirmCard(session, bad, { store, run });
      expect(out, bad).toEqual({
        ok: false,
        message: "That card can't be confirmed. Ask Lira again.",
      });
    }
    expect(calls).toEqual([]);
    expect(run).not.toHaveBeenCalled();
  });

  it("refuses an unknown, expired or used card, and runs nothing", async () => {
    for (const [reason, message] of [
      ["not_found", "That card can't be confirmed. Ask Lira again."],
      ["expired", "That card has expired. Ask Lira again for a fresh one."],
      ["used", "That card was already used."],
    ] as const) {
      const { store } = fakeStore({ take: async () => ({ ok: false, reason }) });
      const run = vi.fn();
      expect(await confirmCard(session, token, { store, run })).toEqual({ ok: false, message });
      expect(run).not.toHaveBeenCalled();
    }
  });

  it("refuses a stored input that doesn't match its hash", async () => {
    const { store, calls } = fakeStore({
      take: async () => ({
        ok: true,
        capability: "clients.quick_add",
        input: { ...QUICK_ADD, name: "Changed" },
        inputSha256: sha256Hex(canonicalJson(QUICK_ADD)),
      }),
    });
    const run = vi.fn();
    const out = await confirmCard(session, token, { store, run });
    expect(out.ok).toBe(false);
    expect(run).not.toHaveBeenCalled();
    expect(calls.at(-1)).toEqual({ op: "finish", args: { cardId: CARD, outcome: "refused" } });
  });

  it("runs the stored input once through the screen's spec, with a server-only arm token", async () => {
    const { store, calls } = fakeStore({
      take: async (claim) => {
        calls.push({ op: "take", args: claim });
        return {
          ok: true,
          capability: "clients.quick_add",
          input: QUICK_ADD,
          inputSha256: sha256Hex(canonicalJson(QUICK_ADD)),
        };
      },
    });
    const run = vi.fn(async () => ({ id: "00000000-0000-4000-8000-0000000000dd" }));
    const out = await confirmCard(session, token, { store, run });
    expect(out).toMatchObject({
      ok: true,
      message: "Client added.",
      link: { href: "/app/clients/00000000-0000-4000-8000-0000000000dd" },
    });
    const claim = calls[0]!.args as Record<string, string>;
    expect(claim).toMatchObject({ cardId: CARD, organisationId: ORG, userId: USER });
    expect(claim.tokenSha256).toBe(sha256Hex(secret));
    expect(run).toHaveBeenCalledTimes(1);
    const [spec, input, arm] = run.mock.calls[0] as unknown as [unknown, unknown, string];
    expect(spec).toBe(LIRA_CARDS["clients.quick_add"]!.spec);
    expect(input).toEqual(QUICK_ADD);
    expect(sha256Hex(arm)).toBe(claim.armSha256);
    expect(arm).not.toContain(secret);
    expect(calls.at(-1)).toEqual({ op: "finish", args: { cardId: CARD, outcome: "done" } });
  });

  it("says why the change was refused, and finishes the card", async () => {
    const { store, calls } = fakeStore({
      take: async () => ({
        ok: true,
        capability: "clients.quick_add",
        input: QUICK_ADD,
        inputSha256: sha256Hex(canonicalJson(QUICK_ADD)),
      }),
    });
    const run = vi.fn(async () => {
      throw new MutationError("invalid", "Check the highlighted fields.", {
        name: "A client with this name already exists.",
      });
    });
    expect(await confirmCard(session, token, { store, run })).toEqual({
      ok: false,
      message: "A client with this name already exists.",
    });
    expect(calls.at(-1)).toEqual({ op: "finish", args: { cardId: CARD, outcome: "refused" } });
  });
});

const SHA_STORED = "a".repeat(64);
const SHA_MODEL = "b".repeat(64);
const PIN_1 = "c".repeat(64);
const PIN_2 = "d".repeat(64);
const INVOICE = "00000000-0000-4000-8000-0000000000ee";
const L25_BATCH = "00000000-0000-4000-8000-0000000000e5";
const L25_SITE = "00000000-0000-4000-8000-0000000000f1";
const COST_CATEGORY = "00000000-0000-4000-8000-00000000c071";
const STOCK_STORE = "00000000-0000-4000-8000-00000000c072";
const STOCK_ITEM = "00000000-0000-4000-8000-00000000c073";
const CLIENT_ID = "00000000-0000-4000-8000-0000000000c1";

/** A capability with its preview replaced (the card path's own checks still run). */
function withPreview(name: string, preview: CapabilityPreview) {
  return { ...findCapability(name)!, preview: async () => preview };
}

/** A Supabase stand-in that answers one `maybeSingle()` read. */
function oneRow(data: unknown, error: unknown = null) {
  const builder: Record<string, unknown> = {};
  for (const m of ["select", "eq"]) builder[m] = () => builder;
  builder.maybeSingle = async () => ({ data, error });
  return { from: () => builder };
}

type Row = Record<string, unknown>;

/**
 * A Supabase stand-in over a few tables: `eq` filters on the columns a row has, `maybeSingle()`
 * gives the first match, and awaiting the query gives them all.
 */
function fakeDb(tables: Record<string, Row[]>) {
  return {
    // The billing columns come only through client_billing (they aren't granted on clients).
    rpc: async (fn: string, args: { p_client_id?: string }) => {
      // Other functions answer from a table of the same name (slice L2.8's masked bank account).
      if (fn !== "client_billing") {
        return Object.hasOwn(tables, fn)
          ? { data: tables[fn], error: null }
          : { data: null, error: { code: "42883" } };
      }
      const rows = (tables.clients ?? []).filter(
        (r) => args.p_client_id === undefined || r.id === args.p_client_id,
      );
      return { data: rows.map((r) => ({ ...r, client_id: r.id })), error: null };
    },
    from(table: string) {
      let rows = tables[table] ?? [];
      const builder: Record<string, unknown> = {};
      // Range filters (slice L2.16's expiry window) keep every row: the samples hold only rows inside.
      for (const m of ["select", "limit", "order", "in", "not", "lte", "lt"]) {
        builder[m] = () => builder;
      }
      builder.eq = (column: string, value: unknown) => {
        rows = rows.filter((r) => !(column in r) || r[column] === value);
        return builder;
      };
      // Slice PR.1: `is` filters as `eq` (the draft lookup leaves out discarded runs).
      builder.is = builder.eq;
      // Slice 13.13: the project list is read in pages by id, so the page after the last is empty.
      builder.gt = (column: string, value: string) => {
        rows = rows.filter((r) => String(r[column]) > value);
        return builder;
      };
      builder.maybeSingle = async () => ({ data: rows[0] ?? null, error: null });
      builder.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
        Promise.resolve({ data: rows, error: null }).then(resolve, reject);
      return builder;
    },
  };
}

const CLIENT_ROW = {
  id: "00000000-0000-4000-8000-0000000000c1",
  name: "Greenfield Foods",
  legal_name: null,
  rc_number: null,
  tin: null,
  billing_address: null,
  state: null,
  billing_terms_days: null,
  notes: null,
  status: "active",
};

/** One priced draft, as planDrafts gives it (only what the preview and the pin read). */
function pricedDraft(sha: string, client = "Greenfield Foods", period = "October 2026") {
  return {
    inputsSha256: sha,
    inputs: { contracts: [{ clientName: client }] },
    draft: {
      periodLabel: period,
      heldOut: [],
      totals: { subtotalKobo: 59750000n, vatKobo: 4481250n, totalKobo: 64231250n },
    },
  };
}

function draftPlan(...drafts: ReturnType<typeof pricedDraft>[]) {
  return { today: "2026-11-30", drafts, billedEarlyReason: null };
}

/** The draft as it is and re-priced, as refreshPlan gives it. */
function refreshPlanOf(pricedSha: string) {
  return {
    head: {
      id: "00000000-0000-4000-8000-0000000000ee",
      clientId: CLIENT_ROW.id,
      periodFrom: "2026-10-01",
      periodTo: "2026-10-31",
      inputsSha256: "a".repeat(64),
      subtotalKobo: 59750000n,
      vatKobo: 4481250n,
      totalKobo: 64231250n,
      lineCount: 2,
    },
    priced: {
      inputsSha256: pricedSha,
      draft: {
        lines: [{}, {}, {}],
        vatTreatment: "standard",
        vatRateBps: 750,
        totals: { subtotalKobo: 64000000n, vatKobo: 4800000n, totalKobo: 68800000n },
      },
    },
  };
}

/** Runs the spec Confirm hands over, as mutate() would after its own checks. */
function runSpec(supabase: unknown = {}): ConfirmDeps["run"] {
  return async (spec, input) =>
    spec.run({
      supabase,
      userId: USER,
      organisationId: ORG,
      role: "owner",
      data: spec.schema.parse(input),
    } as never);
}

function takes(capability: string, input: Record<string, unknown>) {
  return fakeStore({
    take: async () => ({
      ok: true,
      capability,
      input,
      inputSha256: sha256Hex(canonicalJson(input)),
    }),
  });
}

describe("what a card shows is what Confirm writes", () => {
  beforeEach(() => {
    for (const fn of Object.values(plans)) fn.mockReset();
  });

  it("refuses a field the card doesn't show: an injected billingTermsDays on a quick add", async () => {
    const { store, calls } = fakeStore();
    const out = await proposeCard(
      ctx("ops_manager"),
      findCapability("clients.quick_add")!,
      { ...QUICK_ADD, billingTermsDays: 90 },
      store,
    );
    expect(out).toEqual({
      ok: false,
      refusal: 'Lira can\'t set "billingTermsDays" on this card. Make that change on the screen.',
    });
    expect(calls).toEqual([]);
  });

  it("adds a row for every set field its preview leaves out (new client terms, contact phone)", async () => {
    const { store } = fakeStore();
    const client = await proposeCard(
      ctx("ops_manager"),
      findCapability("clients.create")!,
      { name: "Coastline Logistics", billingTermsDays: 90, tin: "12345678-0001" },
      store,
    );
    expect(client.ok && client.card.changes).toEqual(
      expect.arrayContaining([
        { label: "Payment terms (days)", after: "90" },
        { label: "TIN", after: "12345678-0001" },
      ]),
    );
    const contact = await proposeCard(
      ctx("ops_manager", fakeDb({ clients: [CLIENT_ROW] })),
      withPreview("contacts.add", {
        summary: "Adds Kemi Lawal as the primary approver contact.",
        changes: [{ label: "Approver contact", after: "Kemi Lawal (kemi@greenfield.ng), primary" }],
      }),
      {
        clientId: CLIENT_ID,
        name: "Kemi Lawal",
        email: "kemi@greenfield.ng",
        phone: "0803 555 0101",
        role: "approver",
      },
      store,
    );
    expect(contact.ok && contact.card.changes.at(-1)).toEqual({
      label: "Phone",
      after: "0803 555 0101",
    });
  });

  it("never shortens a value: a value too long to show refuses the card", async () => {
    const { store, calls } = fakeStore();
    const out = await proposeCard(
      ctx("ops_manager"),
      withPreview("clients.quick_add", {
        summary: "Adds a client.",
        changes: [{ label: "Client", after: "x".repeat(201) }],
      }),
      QUICK_ADD,
      store,
    );
    expect(out).toMatchObject({
      ok: false,
      refusal: expect.stringContaining("too long to show in full"),
    });
    expect(calls).toEqual([]);
  });

  it("shows a preview's own short rows for a card, when it has them (slice 12.4)", async () => {
    const { store } = fakeStore();
    const out = await proposeCard(
      ctx("ops_manager"),
      withPreview("clients.quick_add", {
        summary: "Adds a client.",
        changes: [{ label: "Client", after: "x".repeat(201) }],
        cardChanges: [{ label: "Client", after: "Short" }],
      }),
      QUICK_ADD,
      store,
    );
    expect(out).toMatchObject({ ok: true });
    expect(JSON.stringify(out)).toContain("Short");
    expect(JSON.stringify(out)).not.toContain("xxx");
  });

  it("refuses more rows than a card holds, except invoice drafts, which say how many more", async () => {
    const rows = Array.from({ length: 35 }, (_, i) => ({ label: `Row ${i}`, after: "₦1.00" }));
    const { store } = fakeStore();
    const client = await proposeCard(
      ctx("ops_manager"),
      withPreview("clients.quick_add", { summary: "Adds a client.", changes: rows }),
      QUICK_ADD,
      store,
    );
    expect(client).toMatchObject({ ok: false, refusal: expect.stringContaining("too many rows") });

    // Work up to, 4 totals and 31 drafts: 36 rows, so the card keeps 29 and counts the rest.
    plans.planDrafts.mockResolvedValue(
      draftPlan(...Array.from({ length: 31 }, (_, i) => pricedDraft(PIN_1, `Client ${i}`))),
    );
    const drafts = await proposeCard(
      ctx("finance"),
      findCapability("invoices.draft_from_unbilled")!,
      { upTo: "2026-10-31", clientIds: [CLIENT_ID] },
      store,
    );
    expect(drafts.ok).toBe(true);
    if (!drafts.ok) return;
    expect(drafts.card.changes).toHaveLength(30);
    expect(drafts.card.changes.at(-1)).toEqual({ label: "And 7 more invoices", after: "" });
  });
});

describe("invoice draft cards", () => {
  beforeEach(() => {
    for (const fn of Object.values(plans)) fn.mockReset();
  });

  it("refuses billing a running period early: the reason is the person's own, on the screen", async () => {
    const { store, calls } = fakeStore();
    for (const extra of [{ billToToday: true }, { reason: "Client asked for it" }]) {
      const out = await proposeCard(
        ctx("finance"),
        findCapability("invoices.draft_from_unbilled")!,
        { upTo: "2026-10-31", clientIds: [CLIENT_ID], ...extra },
        store,
      );
      expect(out).toMatchObject({
        ok: false,
        refusal: expect.stringContaining("Lira can't bill a period that is still running"),
      });
    }
    expect(calls).toEqual([]);
  });

  it("pins the drafts' priced inputs; Confirm refuses when the figures changed", async () => {
    plans.planDrafts.mockResolvedValue(draftPlan(pricedDraft(PIN_2), pricedDraft(PIN_1)));
    const { store, calls } = fakeStore();
    const out = await proposeCard(
      ctx("finance"),
      findCapability("invoices.draft_from_unbilled")!,
      { upTo: "2026-10-31", clientIds: [CLIENT_ID] },
      store,
    );
    expect(out.ok).toBe(true);
    // Planned once: the figures shown are the figures pinned.
    expect(plans.planDrafts).toHaveBeenCalledTimes(1);
    const input = (calls[0]!.args as { input: Record<string, unknown> }).input;
    expect(input).toEqual({
      upTo: "2026-10-31",
      clientIds: CLIENT_ID,
      [PIN_KEY]: sha256Hex(`${PIN_1},${PIN_2}`),
    });

    // More work was approved before the click: the plan's inputs differ.
    plans.planDrafts.mockResolvedValue(draftPlan(pricedDraft(PIN_1)));
    const taken = takes("invoices.draft_from_unbilled", input);
    const run = runSpec();
    const confirm = await confirmCard(
      { userId: USER, organisationId: ORG, role: "finance" },
      `${CARD}.${"s".repeat(43)}`,
      { store: taken.store, run },
    );
    expect(confirm).toEqual({ ok: false, message: "The figures changed. Ask Lira again." });
    expect(taken.calls.at(-1)).toEqual({
      op: "finish",
      args: { cardId: CARD, outcome: "refused" },
    });
  });

  it("refresh: refuses a hash the model sent, and pins the stored draft's", async () => {
    plans.refreshPlan.mockResolvedValue(refreshPlanOf(PIN_1));
    const db = fakeDb({ invoices: [{ inputs_sha256: SHA_STORED }], clients: [CLIENT_ROW] });
    const { store, calls } = fakeStore();
    const sent = await proposeCard(
      ctx("ops_manager", db),
      findCapability("invoices.refresh_draft")!,
      { invoiceId: INVOICE, expectedSha: SHA_MODEL },
      store,
    );
    expect(sent).toMatchObject({ ok: false, refusal: expect.stringContaining("without a hash") });
    expect(calls).toEqual([]);

    const out = await proposeCard(
      ctx("ops_manager", db),
      findCapability("invoices.refresh_draft")!,
      { invoiceId: INVOICE },
      store,
    );
    expect(out.ok).toBe(true);
    expect(plans.refreshPlan).toHaveBeenCalledTimes(1);
    expect((calls[0]!.args as { input: unknown }).input).toEqual({
      invoiceId: INVOICE,
      expectedSha: SHA_STORED,
      [PIN_KEY]: PIN_1,
    });
    expect(plans.refreshPlan).toHaveBeenCalledWith(expect.anything(), INVOICE, SHA_STORED);
  });

  it("refresh: refuses a deposit draft or a draft that deducts a deposit (FP.5 security L4)", async () => {
    const db = fakeDb({ invoices: [{ inputs_sha256: SHA_STORED }], clients: [CLIENT_ROW] });
    const { store, calls } = fakeStore();
    for (const [extra, words] of [
      [{ deposit: { amountKobo: 29_875_000n }, deductions: [] }, "deposit invoice's draft"],
      [{ deposit: null, deductions: [{ depositInvoiceId: INVOICE }] }, "deducts a deposit"],
    ] as const) {
      const plan = refreshPlanOf(PIN_1);
      plans.refreshPlan.mockResolvedValueOnce({
        ...plan,
        priced: { ...plan.priced, draft: { ...plan.priced.draft, ...extra } },
      });
      const out = await proposeCard(
        ctx("ops_manager", db),
        findCapability("invoices.refresh_draft")!,
        { invoiceId: INVOICE },
        store,
      );
      expect(out).toMatchObject({ ok: false, refusal: expect.stringContaining(words) });
    }
    expect(calls).toEqual([]);
  });

  it("refresh: refuses a posted or discarded invoice, or a failed read, before any card", async () => {
    const { store, calls } = fakeStore();
    const gone = await proposeCard(
      ctx("ops_manager", oneRow(null)),
      findCapability("invoices.refresh_draft")!,
      { invoiceId: INVOICE },
      store,
    );
    expect(gone).toMatchObject({
      ok: false,
      refusal: expect.stringContaining("posted or discarded"),
    });
    const failed = await proposeCard(
      ctx("ops_manager", oneRow(null, { code: "XX000" })),
      findCapability("invoices.refresh_draft")!,
      { invoiceId: INVOICE },
      store,
    );
    expect(failed).toMatchObject({
      ok: false,
      refusal: expect.stringContaining("couldn't be read"),
    });
    expect(calls).toEqual([]);
    expect(plans.refreshPlan).not.toHaveBeenCalled();
  });

  it("refresh: Confirm refuses a draft changed, posted or discarded after the card was made", async () => {
    const input = { invoiceId: INVOICE, expectedSha: SHA_STORED, [PIN_KEY]: PIN_1 };
    for (const message of [
      "Someone changed this draft while you were looking at it. Reload it and check again.",
      "This invoice is posted and never changes. Credit it instead.",
      "This draft was discarded.",
    ]) {
      // The invoice module's draftHead refuses these (tested with the invoice module).
      plans.refreshPlan.mockRejectedValueOnce(new MutationError("invalid", message));
      const taken = takes("invoices.refresh_draft", input);
      const run = runSpec();
      const out = await confirmCard(
        { userId: USER, organisationId: ORG, role: "owner" },
        `${CARD}.${"s".repeat(43)}`,
        { store: taken.store, run },
      );
      expect(out).toEqual({ ok: false, message });
      expect(plans.refreshPlan).toHaveBeenLastCalledWith(expect.anything(), INVOICE, SHA_STORED);
    }
    // Re-priced differently since the card: refused too.
    plans.refreshPlan.mockResolvedValueOnce(refreshPlanOf(PIN_2));
    const taken = takes("invoices.refresh_draft", input);
    const out = await confirmCard(
      { userId: USER, organisationId: ORG, role: "owner" },
      `${CARD}.${"s".repeat(43)}`,
      { store: taken.store, run: runSpec() },
    );
    expect(out).toEqual({ ok: false, message: "The figures changed. Ask Lira again." });
  });

  it("Confirm writes the very plan whose pin it checked, planned once", async () => {
    const plan = draftPlan(pricedDraft(PIN_1));
    plans.planDrafts.mockResolvedValue(plan);
    plans.writeDrafts.mockResolvedValue({ invoiceIds: [INVOICE] });
    const input = {
      upTo: "2026-10-31",
      clientIds: CLIENT_ID,
      [PIN_KEY]: sha256Hex(PIN_1),
    };
    const taken = takes("invoices.draft_from_unbilled", input);
    const out = await confirmCard(
      { userId: USER, organisationId: ORG, role: "finance" },
      `${CARD}.${"s".repeat(43)}`,
      { store: taken.store, run: runSpec() },
    );
    expect(out).toMatchObject({
      ok: true,
      message: "1 draft invoice made. Nothing is posted or sent.",
    });
    expect(plans.planDrafts).toHaveBeenCalledTimes(1);
    expect(plans.writeDrafts).toHaveBeenCalledTimes(1);
    expect(plans.writeDrafts.mock.calls[0]![1]).toBe(plan);

    const refresh = refreshPlanOf(PIN_1);
    plans.refreshPlan.mockResolvedValue(refresh);
    plans.writeRefresh.mockResolvedValue({ invoiceId: INVOICE });
    const again = takes("invoices.refresh_draft", {
      invoiceId: INVOICE,
      expectedSha: SHA_STORED,
      [PIN_KEY]: PIN_1,
    });
    const refreshed = await confirmCard(
      { userId: USER, organisationId: ORG, role: "owner" },
      `${CARD}.${"s".repeat(43)}`,
      { store: again.store, run: runSpec() },
    );
    expect(refreshed).toMatchObject({ ok: true });
    expect(plans.refreshPlan).toHaveBeenCalledTimes(1);
    const [, head, priced, event] = plans.writeRefresh.mock.calls[0]!;
    expect(head).toBe(refresh.head);
    expect(priced).toBe(refresh.priced);
    expect(event).toBe("refreshed");
  });

  it("refresh: the card names the draft's client and period", async () => {
    plans.refreshPlan.mockResolvedValue(refreshPlanOf(PIN_1));
    const { store } = fakeStore();
    const out = await proposeCard(
      ctx(
        "ops_manager",
        fakeDb({ invoices: [{ inputs_sha256: SHA_STORED }], clients: [CLIENT_ROW] }),
      ),
      findCapability("invoices.refresh_draft")!,
      { invoiceId: INVOICE },
      store,
    );
    expect(out.ok && out.card.changes.slice(0, 3)).toEqual([
      { label: "Client", after: "Greenfield Foods" },
      { label: "Period", after: "1 Oct 2026 to 31 Oct 2026" },
      { label: "Invoice", after: "Draft, no number yet" },
    ]);
  });

  it("refuses a pinned card whose stored pin is missing", async () => {
    const taken = takes("invoices.refresh_draft", { invoiceId: INVOICE, expectedSha: SHA_STORED });
    const run = vi.fn();
    const out = await confirmCard(
      { userId: USER, organisationId: ORG, role: "owner" },
      `${CARD}.${"s".repeat(43)}`,
      { store: taken.store, run },
    );
    expect(out.ok).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });
});

describe("client update cards", () => {
  it("refuse when the billing details can't be read, so none are written as blanks", async () => {
    const { store, calls } = fakeStore();
    const db = {
      ...fakeDb({ clients: [CLIENT_ROW] }),
      rpc: async () => ({ data: [], error: null }),
    };
    const out = await proposeCard(
      ctx("owner", db),
      findCapability("clients.update")!,
      { clientId: CLIENT_ROW.id, name: "Greenfield Foods Ltd" },
      store,
    );
    expect(out).toEqual({ ok: false, refusal: expect.stringContaining("billing details") });
    expect(calls).toEqual([]);
  });

  it("Confirm refuses when the client changed after the card was made", async () => {
    const { store, calls } = fakeStore();
    const made = await proposeCard(
      ctx("owner", fakeDb({ clients: [CLIENT_ROW] })),
      findCapability("clients.update")!,
      { clientId: CLIENT_ROW.id, name: "Greenfield Foods Ltd" },
      store,
    );
    expect(made.ok).toBe(true);
    const input = (calls[0]!.args as { input: Row }).input;
    const taken = takes("clients.update", input);
    const out = await confirmCard(
      { userId: USER, organisationId: ORG, role: "owner" },
      `${CARD}.${"s".repeat(43)}`,
      {
        store: taken.store,
        run: runSpec(fakeDb({ clients: [{ ...CLIENT_ROW, tin: "12345678-0001" }] })),
      },
    );
    expect(out).toEqual({
      ok: false,
      message: "That client changed since the card was made. Ask Lira again.",
    });
  });
});

describe("the card store", () => {
  it("is the one Lira file that reaches the secret key, and calls only the card functions", () => {
    const store = sourceFiles().find(({ file }) => file === "src/server/supabase/lira-cards.ts")!;
    expect(store).toBeDefined();
    expect(store.text).not.toMatch(/\.from\(/);
    const rpcs = [...store.text.matchAll(/\.rpc\("([a-z_]+)"/g)].map((m) => m[1]).sort();
    // Slice L2.21: a crew supervisor's cards have their own issue and take.
    expect(rpcs).toEqual([
      "lira_card_finish",
      "lira_card_issue",
      "lira_card_take",
      "lira_supervisor_card_issue",
      "lira_supervisor_card_take",
      // Slice 9.7: a worker's own cards have their own issue and take.
      "lira_worker_card_issue",
      "lira_worker_card_take",
    ]);
  });

  it("is never imported by browser code", () => {
    const offenders = sourceFiles()
      .filter(({ text }) => /supabase\/lira-cards/.test(text))
      .map(({ file }) => file)
      .filter((file) => !file.startsWith("src/server/") && !file.startsWith("tests/"));
    expect(offenders).toEqual([]);
  });
});

/** Slice L2.8: a draft as readHead reads it, a posted invoice, the masked account in force. */
const DRAFT_ROW: Row = {
  id: INVOICE,
  contract_id: "00000000-0000-4000-8000-0000000000c9",
  client_id: CLIENT_ID,
  lifecycle: "draft",
  period_from: "2026-10-01",
  period_to: "2026-10-31",
  inputs_sha256: SHA_STORED,
  billed_early_reason: null,
  subtotal_kobo: "59750000",
  vat_kobo: "4481250",
  total_kobo: "64231250",
  invoice_lines: [{ count: 2 }],
};
const BANK_ID = "00000000-0000-4000-8000-0000000000ba";
const POSTED_ROW: Row = {
  id: "00000000-0000-4000-8000-0000000000e4",
  lifecycle: "posted",
  number: "INV-0412",
  client_id: "00000000-0000-4000-8000-0000000000c1",
  currency: "NGN",
  organisation_bank_account_id: BANK_ID,
  clients: { name: "Greenfield Foods" },
};
const BANK_MASKED: Row = {
  id: BANK_ID,
  bank_name: "GTBank",
  account_name: "Coastline Security Ltd",
  bank_account_last4: "4410",
  in_force_from: "2026-01-05T00:00:00Z",
};

/**
 * Every field a card leaves to its preview (`null` in LIRA_CARDS) must be on the card, so the
 * person sees everything Confirm writes. One sample per card, with the text each field puts on it.
 */
/** Slice L2.16: one guard licence expiring in 3 days, never reminded (both embeds the reads use). */
const CERT_ID = "00000000-0000-4000-8000-0000000000e7";
const CERT_WORKER = "00000000-0000-4000-8000-0000000000a7";
function certificateTables(): Record<string, Row[]> {
  const soon = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
  return {
    worker_certificates: [
      {
        id: CERT_ID,
        worker_id: CERT_WORKER,
        certificate_type_id: "00000000-0000-4000-8000-0000000000e1",
        number_last4: "0442",
        issued_on: null,
        expires_on: soon,
        file_id: null,
        status: "active",
        source: "manager",
        created_at: "2025-12-01T09:00:00Z",
        removed_reason: null,
        certificate_types: { name: "Guard licence", warn_days: 30 },
        workers: { first_name: "Bisi", last_name: "Ade", status: "active" },
      },
    ],
    workers: [
      {
        id: CERT_WORKER,
        first_name: "Bisi",
        last_name: "Ade",
        staff_id: "EMP-7",
        status: "active",
      },
    ],
    worker_assignments: [],
    certificate_reminders: [],
  };
}
const CERTIFICATE_TABLES = certificateTables();

/** Slice 2.2a: Bisi Ade hasn't read the Leave policy (as public.unanswered_letters answers, and its row). */
const LETTER_ID = "00000000-0000-4000-8000-0000000022a1";
function letterTables(canRemind = true): Record<string, Row[]> {
  return {
    organisations: [{ id: ORG, people_enabled: true, letters_enabled: true }],
    memberships: [{ worker_id: null, role: "hr" }],
    letters: [
      {
        id: LETTER_ID,
        name: "Leave policy",
        status: "sent",
        due_on: "2026-12-28",
        reminded_at: null,
        worker_id: "00000000-0000-4000-8000-0000000022b1",
        workers: { first_name: "Bisi", last_name: "Ade", status: "active" },
      },
    ],
    unanswered_letters: {
      total: 1,
      people: 1,
      rows: [
        {
          id: LETTER_ID,
          worker_id: "00000000-0000-4000-8000-0000000022b1",
          person: "Bisi Ade",
          staff_id: "EMP-7",
          letter: "Leave policy",
          kind: "confirm",
          due_on: "2026-12-28",
          sent_at: "2026-12-01T09:00:00Z",
          late: false,
          can_remind: canRemind,
        },
      ],
    } as never,
  };
}
const LETTER_TABLES = letterTables();

/** Slice 2.3: Bisi Ade starts on 28 Dec; her uniform is a tick, her bank details are the app's. */
const TASK_ID = "00000000-0000-4000-8000-0000000023a1";
function checklistTables(over: { on?: boolean; canTick?: boolean } = {}): Record<string, Row[]> {
  const canTick = over.canTick ?? true;
  const task = (id: string, name: string, byHand: boolean) => ({
    id,
    task: name,
    due_on: "2026-12-27",
    late: false,
    who: "hr",
    who_name: null,
    by_hand: byHand,
    can_tick: byHand && canTick,
    can_skip: canTick,
  });
  return {
    organisations: [{ id: ORG, people_enabled: true, checklists_enabled: over.on ?? true }],
    memberships: [{ worker_id: null, role: "hr" }],
    checklists_left: {
      people: 1,
      tasks: 2,
      rows: [
        {
          worker_id: "00000000-0000-4000-8000-0000000023b1",
          person: "Bisi Ade",
          staff_id: "EMP-7",
          kind: "joiner",
          counts_from: "2026-12-28",
          left: [
            task(TASK_ID, "Give a uniform", true),
            task("00000000-0000-4000-8000-0000000023a2", "Bank details approved", false),
          ],
        },
      ],
    } as never,
    checklist_task: {
      id: TASK_ID,
      worker_id: "00000000-0000-4000-8000-0000000023b1",
      person: "Bisi Ade",
      kind: "joiner",
      task: "Give a uniform",
      state: "open",
      due_on: "2026-12-27",
      by_hand: true,
      can_tick: canTick,
      can_skip: canTick,
    } as never,
  };
}

const SHOWN: Record<
  string,
  {
    input: Row;
    texts: Record<string, string>;
    tables?: Record<string, Row[]>;
    /** Slice L2.13: the company's business type when the card needs another ("workforce"). */
    business?: LiraToolContext["businessType"];
  }
> = {
  "clients.create": {
    input: {
      name: "Coastline Logistics",
      contactName: "Ada Obi",
      contactEmail: "ada@coastline.ng",
    },
    texts: {
      name: "Coastline Logistics",
      contactName: "Ada Obi",
      contactEmail: "ada@coastline.ng",
    },
  },
  "clients.quick_add": {
    input: QUICK_ADD,
    texts: {
      name: "Coastline Logistics",
      billingEmail: "accounts@coastline.ng",
      siteName: "Apapa Warehouse 3",
    },
  },
  "clients.update": {
    input: {
      clientId: CLIENT_ROW.id,
      name: "Greenfield Foods Ltd",
      legalName: "Greenfield Foods Limited",
      rcNumber: "RC 123456",
      tin: "12345678-0001",
      billingAddress: "12 Creek Road, Apapa",
      state: "Lagos",
      billingTermsDays: "45",
      notes: "Bills go to the Apapa office",
    },
    texts: {
      clientId: "Greenfield Foods",
      name: "Greenfield Foods Ltd",
      legalName: "Greenfield Foods Limited",
      rcNumber: "RC 123456",
      tin: "12345678-0001",
      billingAddress: "12 Creek Road, Apapa",
      state: "Lagos",
      billingTermsDays: "45 days",
      notes: "Bills go to the Apapa office",
    },
  },
  "contacts.add": {
    input: {
      clientId: CLIENT_ROW.id,
      name: "Kemi Lawal",
      email: "kemi@greenfield.ng",
      role: "approver",
      isPrimary: true,
    },
    texts: {
      clientId: "Greenfield Foods",
      name: "Kemi Lawal",
      email: "kemi@greenfield.ng",
      role: "Approver",
      isPrimary: "primary",
    },
  },
  "sites.create": {
    input: {
      clientId: CLIENT_ROW.id,
      name: "Apapa Warehouse 1",
      address: "4 Wharf Road, Apapa",
      state: "Lagos",
      landmark: "Opposite the port gate",
    },
    texts: {
      clientId: "Greenfield Foods",
      name: "Apapa Warehouse 1",
      address: "4 Wharf Road, Apapa",
      state: "Lagos",
      landmark: "Opposite the port gate",
    },
  },
  "company.set_modules": {
    input: { shifts: true, people: true, payroll: true },
    texts: { shifts: "Shifts", people: "People", payroll: "Payroll" },
  },
  "invoices.draft_from_unbilled": {
    input: { upTo: "2026-10-31", clientIds: [CLIENT_ROW.id] },
    texts: { upTo: "31 Oct 2026", clientIds: "Greenfield Foods" },
  },
  "invoices.refresh_draft": {
    input: { invoiceId: INVOICE },
    texts: { invoiceId: "Greenfield Foods" },
  },
  "timesheets.fill_and_approve": {
    input: {
      from: "2026-11-20",
      to: "2026-11-21",
      client: "Greenfield Foods",
      site: "Apapa Warehouse 1",
      team: "Night guards",
    },
    texts: {
      from: "20 Nov 2026",
      to: "21 Nov 2026",
      client: "Greenfield Foods",
      site: "Apapa Warehouse 1",
      team: "Night guards",
    },
  },
  "timesheets.approve_clean_strict": {
    input: {
      from: "2026-11-20",
      to: "2026-11-21",
      client: "Greenfield Foods",
      site: "Apapa Warehouse 1",
      team: "Night guards",
    },
    texts: {
      from: "20 Nov 2026",
      to: "21 Nov 2026",
      client: "Greenfield Foods",
      site: "Apapa Warehouse 1",
      team: "Night guards",
    },
  },
  "timesheets.adjust_day": {
    input: {
      worker: "Musa Bello",
      date: "2026-11-20",
      reason: "Was on post, phone battery was flat",
      approve: true,
    },
    texts: {
      worker: "Musa Bello (EMP-1)",
      date: "20 Nov 2026",
      reason: "Was on post, phone battery was flat (via Lira)",
      approve: "Yes, as you asked",
    },
  },
  // Slice L2.7: the card names the person, post, site and day, never the ids.
  "roster.assign": {
    input: { postId: roster.ids.post, date: "2026-12-04", workerId: roster.ids.bisi },
    texts: { postId: "Gate A · Day", date: "Fri 4 Dec", workerId: "Bisi Ade (EMP-7)" },
  },
  "roster.remove_assignment": {
    input: { assignmentId: roster.ids.assignment, reason: "Sick" },
    texts: { assignmentId: "Musa Bello (EMP-1)", reason: "Sick" },
  },
  "team.assign_shift": {
    input: { postId: roster.ids.post, date: "2026-12-04", workerId: roster.ids.bisi },
    texts: { postId: "Gate A · Day", date: "Fri 4 Dec", workerId: "Bisi Ade (EMP-7)" },
  },
  "team.remove_shift": {
    input: { assignmentId: roster.ids.assignment, reason: "Sick" },
    texts: { assignmentId: "Musa Bello (EMP-1)", reason: "Sick" },
  },
  "onboarding.invite": {
    input: { email: "ada@example.ng", role: "staff", jobTitle: "Cashier" },
    texts: { email: "ada@example.ng", role: "Phone app", jobTitle: "Cashier" },
  },
  "onboarding.resend": {
    input: { email: "ada@example.ng" },
    texts: { email: "ada@example.ng" },
  },
  "people.bulk_invites": {
    input: { action: "resend" },
    texts: { action: "will be emailed" },
  },
  "payroll.create_run": {
    input: { periodStart: "2026-09-20", payDate: "2026-10-25" },
    texts: { periodStart: "20 Sep to 19 Oct 2026", payDate: "paid 25 Oct 2026" },
  },
  "payroll.submit_run": {
    input: { periodStart: "2026-09-20" },
    texts: { periodStart: "20 Sep to 19 Oct 2026" },
  },
  // Slice L2.5.
  "imports.apply_fix": {
    input: { batchId: L25_BATCH, rowNumber: 12, column: "Line manager" },
    texts: { batchId: "staff-december.csv", rowNumber: "Row 12", column: "Line manager" },
  },
  "imports.commit": {
    input: { batchId: L25_BATCH },
    texts: { batchId: "staff-december.csv" },
  },
  "people.bulk_set_department": {
    input: { people: "Bisi Ade, CS-0002", department: "Security" },
    texts: { people: "Tunde Bakare", department: "Security" },
  },
  "people.bulk_set_line_manager": {
    input: { people: ["Bisi Ade"], lineManager: "Kola Adebayo" },
    texts: { people: "Bisi Ade", lineManager: "Kola Adebayo" },
  },
  "people.bulk_map": {
    input: {
      people: "Bisi Ade",
      site: "Apapa Warehouse 1",
      client: "Greenfield Foods",
      projects: "Night patrol",
      mode: "replace",
    },
    texts: {
      people: "Bisi Ade",
      site: "Apapa Warehouse 1",
      client: "Greenfield Foods",
      projects: "Night patrol",
      mode: "Replace",
    },
  },
  "people.save_mapping": {
    input: {
      person: "CS-0001",
      department: "Security",
      lineManager: "Kola Adebayo",
      site: "Apapa Warehouse 1",
      client: "Greenfield Foods",
      projects: "Night patrol",
    },
    texts: {
      person: "Bisi Ade",
      department: "Security",
      lineManager: "Kola Adebayo",
      site: "Apapa Warehouse 1",
      client: "Greenfield Foods",
      projects: "Night patrol",
    },
  },
  "roster.copy_last_week": {
    input: { site: "Apapa Warehouse 1", client: "Greenfield Foods", weekStart: "2026-12-07" },
    texts: { site: "Apapa Warehouse 1", client: "Greenfield Foods", weekStart: "7 Dec 2026" },
  },
  "roster.publish": {
    input: { site: "Apapa Warehouse 1", client: "Greenfield Foods", weekStart: "2026-12-07" },
    texts: { site: "Apapa Warehouse 1", client: "Greenfield Foods", weekStart: "7 Dec 2026" },
  },
  // Decision 28.
  "roster.fill_gaps": {
    input: { date: "2026-12-07", site: "Apapa Warehouse 1", client: "Greenfield Foods" },
    texts: { date: "7 Dec 2026", site: "Apapa Warehouse 1", client: "Greenfield Foods" },
  },
  // Slice L2.19: the plan comes from rotation_plan_context (the fixture follows tomorrow).
  "roster.apply_rotations": {
    // The site is found by name in the sites table; its row label comes from loadRosterSites.
    input: { weeks: 2, site: "Apapa Warehouse 1", client: "Greenfield Foods" },
    texts: { weeks: "2 weeks", site: "Apapa Warehouse 1", client: "Dangote" },
    tables: {
      rotation_plan_context: planContextJson({
        from: lagosTomorrow(),
        days: 14,
      }) as unknown as Row[],
    },
  },
  // Slice L2.8.
  "invoices.discard_draft": {
    input: { client: "Greenfield Foods", reason: "Raised twice by mistake" },
    texts: { client: "Greenfield Foods", invoiceId: "Draft, no number yet" },
    tables: { invoices: [DRAFT_ROW] },
  },
  "team.nudge_no_show": {
    input: { worker: "Bisi Ade", site: "Apapa Warehouse 1" },
    texts: { worker: "Bisi Ade", site: "You were due at Apapa Warehouse 1 at 07:00." },
  },
  "invoices.reminder_text": {
    input: {
      invoiceNumber: "inv 412",
      wording: "Good morning, a gentle reminder about the invoice below.",
    },
    texts: {
      invoiceNumber: "INV-0412",
      wording: "Good morning, a gentle reminder about the invoice below.",
    },
    tables: { invoices: [POSTED_ROW], org_bank_account_masked: [BANK_MASKED] },
  },
  // Role parity HR (owner's decisions of 3 Dec 2026).
  "timesheets.approve": {
    input: { worker: "Bisi Ade", date: "2026-11-20", reason: "Checked with the site" },
    texts: { worker: "Bisi Ade", date: "20 Nov 2026", reason: "Checked with the site" },
  },
  "timesheets.reject": {
    input: { worker: "CS-0001", date: "2026-11-20", reason: "Was not on site" },
    texts: { worker: "Bisi Ade", date: "20 Nov 2026", reason: "Was not on site" },
  },
  "leave.decide_line_manager": {
    input: { worker: "Kola Adebayo", from: "2026-12-14", decision: "approved" },
    texts: { worker: "Kola Adebayo", from: "14 Dec 2026", decision: "With HR for step 2" },
  },
  "leave.decide_hr": {
    input: { worker: "Tunde Bakare", from: "2026-12-14", decision: "approved" },
    texts: { worker: "Tunde Bakare", from: "14 Dec 2026", decision: "Approved" },
  },
  "leave.cancel": {
    input: { worker: "Tunde Bakare", from: "2026-12-14", reason: "Moved to January" },
    texts: { worker: "Tunde Bakare", from: "14 Dec 2026", reason: "Moved to January" },
  },
  "leave.adjust_balance": {
    input: {
      worker: "Bisi Ade",
      leaveType: "Annual leave",
      year: "2026",
      days: "2",
      reason: "Long service",
    },
    texts: {
      worker: "Bisi Ade",
      leaveType: "Annual leave",
      year: "2026",
      days: "12 days",
      reason: "Long service",
    },
  },
  "people.resolve_change_request": {
    input: { worker: "Bisi Ade", topic: "name", decision: "done", note: "Changed on your record" },
    texts: { worker: "Bisi Ade", topic: "Name", decision: "Done", note: "Changed on your record" },
  },
  "people.update_worker": {
    input: {
      person: "Bisi Ade",
      firstName: "Bisola",
      lastName: "Adeyemi",
      jobTitle: "Senior guard",
      employmentType: "contract",
      startDate: "2026-02-01",
    },
    texts: {
      person: "Bisi Ade",
      firstName: "Bisola",
      lastName: "Adeyemi",
      jobTitle: "Senior guard",
      employmentType: "Contract",
      startDate: "1 Feb 2026",
    },
  },
  "people.lira_add_worker": {
    input: {
      firstName: "Ada",
      lastName: "Obi",
      jobTitle: "Cleaner",
      employmentType: "casual",
      startDate: "2026-12-07",
      department: "Security",
      lineManager: "Kola Adebayo",
    },
    texts: {
      firstName: "Ada Obi",
      lastName: "Ada Obi",
      jobTitle: "Cleaner",
      employmentType: "Casual",
      startDate: "7 Dec 2026",
      department: "Security",
      lineManager: "Kola Adebayo",
    },
  },
  "departments.create": {
    input: { name: "Cleaning services", head: "Kola Adebayo" },
    texts: { name: "Cleaning services", head: "Kola Adebayo" },
  },
  "departments.update": {
    input: { department: "Security", name: "Security and patrol", head: "CS-0003" },
    texts: { department: "Security", name: "Security and patrol", head: "Kola Adebayo" },
  },
  // Role parity Finance (owner's decisions of 3 Dec 2026), the golden INV-0414 rows.
  "invoices.post": {
    input: { client: "Greenfield", period: "2026-11", issueDate: "2026-12-04" },
    texts: { client: "Greenfield Foods", period: "30 Nov 2026", issueDate: "4 Dec 2026" },
  },
  "payments.confirm": {
    input: { amount: "417,780", date: "2026-12-02", invoices: "INV-0414" },
    texts: { amount: "₦417,780.00", date: "2 Dec 2026", invoices: "INV-0414" },
  },
  "payments.allocate": {
    input: { client: "Greenfield Foods", invoice: "INV 414", amount: "50000", date: "2026-11-28" },
    texts: {
      client: "Greenfield Foods",
      invoice: "INV-0414",
      amount: "₦50,000.00",
      date: "28 Nov 2026",
    },
  },
  "payroll.add_adjustment": {
    input: {
      worker: "Bisi Ade",
      kind: "earning",
      label: "Night allowance",
      amount: "5000",
      instalments: 3,
      pensionable: true,
      regular: true,
      reason: "Covered extra nights",
      period: "2026-12",
    },
    texts: {
      worker: "Bisi Ade",
      kind: "Earning",
      label: "Night allowance",
      amount: "₦5,000.00",
      instalments: "1 of 3 instalments",
      pensionable: "Pensionable",
      regular: "Recurring allowance",
      reason: "Covered extra nights",
      period: "19 Dec 2026",
    },
  },
  "payroll.remove_adjustment": {
    input: { worker: "Bisi Ade", item: "transport", reason: "Paid in cash", period: "2026-12" },
    texts: {
      worker: "Bisi Ade",
      item: "Transport",
      reason: "Paid in cash",
      period: "19 Dec 2026",
    },
  },
  "payroll.recalculate_run": {
    input: { period: "2026-12" },
    texts: { period: "19 Dec 2026" },
  },
  "payroll.publish_payslips": {
    input: { period: "2026-11" },
    texts: { period: "19 Nov 2026" },
  },
  "reminders.pause": {
    input: { client: "Greenfield Foods", invoice: "INV-0414", reason: "Paying on the 10th" },
    texts: { client: "Greenfield Foods", invoice: "INV-0414", reason: "Paying on the 10th" },
  },
  "reminders.resume": {
    input: { client: "Greenfield Foods", invoice: "INV-0414" },
    texts: { client: "Greenfield Foods", invoice: "INV-0414" },
  },
  // Role parity ops manager: the rows in ./ops-fixture.ts.
  "clients.set_status": {
    input: { client: "Marina VI Tower", status: "archived" },
    texts: { client: "Marina VI Tower", status: "Archived" },
  },
  "contacts.update": {
    input: {
      client: "Coastline Logistics",
      contact: "Bayo Ade",
      role: "billing",
      name: "Bayo Adewale",
      email: "bayo.a@coastline.example",
      phone: "08030000009",
      makePrimary: "yes",
    },
    texts: {
      client: "Coastline Logistics",
      contact: "Bayo Ade",
      role: "billing",
      name: "Bayo Adewale",
      email: "bayo.a@coastline.example",
      phone: "08030000009",
      makePrimary: "Primary billing contact",
    },
  },
  "contacts.remove": {
    input: { client: "Coastline Logistics", contact: "Ada Obi", role: "billing" },
    texts: { client: "Coastline Logistics", contact: "Ada Obi", role: "Billing" },
  },
  "offices.create": {
    input: {
      name: "Ikeja office",
      address: "4 Allen Avenue",
      state: "Lagos",
      landmark: "By the bank",
    },
    texts: {
      name: "Ikeja office",
      address: "4 Allen Avenue",
      state: "Lagos",
      landmark: "By the bank",
    },
  },
  "sites.update": {
    input: {
      site: "Apapa Warehouse 1",
      client: "Coastline Logistics",
      name: "Apapa Warehouse One",
      address: "14 Wharf Road",
      state: "Ogun",
      landmark: "Opposite the port gate",
    },
    texts: {
      site: "Apapa Warehouse 1",
      client: "Coastline Logistics",
      name: "Apapa Warehouse One",
      address: "14 Wharf Road",
      state: "Ogun",
      landmark: "Opposite the port gate",
    },
  },
  "sites.set_geofence": {
    input: {
      site: "Apapa Warehouse 1",
      client: "Coastline Logistics",
      lat: "6.45",
      lng: "3.37",
      radiusM: "200",
    },
    texts: {
      site: "Apapa Warehouse 1",
      client: "Coastline Logistics",
      lat: "6.45",
      lng: "3.37",
      radiusM: "200 m",
    },
  },
  "sites.set_status": {
    input: { site: "Lekki Yard", client: "Coastline Logistics", status: "archived" },
    texts: { site: "Lekki Yard", client: "Coastline Logistics", status: "Archived" },
  },
  // Slice L2.16: the window, type and names are rows of their own; the preview lists each one.
  "credentials.remind": {
    input: { window: "this month", names: "Bisi Ade" },
    texts: {},
    tables: CERTIFICATE_TABLES,
  },
  // Slice 2.2a: the letter, late and names as said; the preview lists each letter.
  "letters.remind": {
    input: { letter: "Leave policy", names: "Bisi Ade" },
    texts: {},
    tables: LETTER_TABLES,
  },
  // Slice 2.3: the person, the task and what happened as said; the preview names the task found.
  "checklists.mark": {
    input: { person: "Bisi Ade", task: "uniform", what: "done" },
    texts: {},
    tables: checklistTables(),
  },
  // Slice L2.14: Bisi Ade (l25) leaves at the end of the season, with HR's 5 days' notice.
  "people.end_employment": {
    input: {
      people: "Bisi Ade",
      endDate: "2026-12-31",
      category: "end_of_season",
      reason: "Season over at the site",
      noticeDays: 5,
      noticeReason: "Contract notice",
      noticeOn: "2026-12-01",
      noticeInLieu: "yes",
    },
    texts: {
      people: "Bisi Ade",
      endDate: "31 Dec 2026",
      category: "End of season",
      noticeDays: "5 for everyone here",
      noticeOn: "1 Dec 2026",
      noticeInLieu: "Paid for the notice days not worked by the last day",
    },
  },
  "payroll.create_off_cycle_run": {
    input: { people: "Bisi Ade", payDate: "2026-12-15" },
    texts: { people: "Bisi Ade · CS-0001", payDate: "15 Dec 2026" },
    tables: {
      workers: [
        {
          id: l25.W1,
          first_name: "Bisi",
          last_name: "Ade",
          staff_id: "CS-0001",
          status: "active",
          start_date: "2026-01-05",
          end_date: "2026-12-15",
        },
      ],
      payroll_period: [{ period_start: "2026-11-20", period_end: "2026-12-19" }],
    },
  },
  // Slice L2.18: Bisi Ade (l25) on probation, undecided.
  "probation.confirm": {
    input: { person: "Bisi Ade", note: "Strong first three months" },
    texts: { person: "Bisi Ade", note: "Strong first three months" },
    tables: {
      workers: [
        {
          id: l25.W1,
          first_name: "Bisi",
          last_name: "Ade",
          staff_id: "CS-0001",
          job_title: "Guard",
          status: "active",
        },
      ],
      worker_probations: [
        {
          id: "00000000-0000-4000-8000-0000000018a1",
          worker_id: l25.W1,
          starts_on: "2026-10-01",
          ends_on: "2026-12-31",
          months: 3,
        },
      ],
      probation_decisions: [],
    },
  },
  // Slice L2.17: the site from ./ops-fixture.ts, the kind from incident_kinds.
  "incidents.log": {
    input: {
      site: "Apapa Warehouse 1",
      client: "Coastline Logistics",
      when: "2026-06-03 23:40",
      kind: "security",
      severity: "high",
      title: "Side gate forced",
      description: "The side gate chain was cut. Nothing was taken from the store.",
    },
    texts: {
      site: "Apapa Warehouse 1",
      client: "Coastline Logistics",
      when: "3 Jun 2026, 23:40",
      kind: "Security",
      severity: "High",
      title: "Side gate forced",
      description: "The side gate chain was cut. Nothing was taken from the store.",
    },
    tables: {
      incident_kinds: [
        {
          id: "00000000-0000-4000-8000-0000000017a1",
          name: "Security",
          status: "active",
          sort_order: 1,
        },
      ],
    },
  },
  // Slice L2.11: the rows in ./ops-fixture.ts (Apapa Warehouse 1 of Coastline has 3 checkpoints).
  "patrols.set_schedule": {
    input: {
      site: "Apapa Warehouse 1",
      client: "Coastline Logistics",
      from: "2099-12-05",
      days: "weekdays",
      start: "22:00",
      end: "06:00",
      every: "2 hours",
      grace: "10",
      checkpoints: "Main gate, Back fence",
    },
    texts: {
      site: "Apapa Warehouse 1",
      client: "Coastline Logistics",
      from: "5 Dec 2099",
      days: "Mon–Fri",
      start: "22:00",
      end: "06:00",
      every: "every 2 hours",
      grace: "10 minutes",
      checkpoints: "Main gate, Back fence",
    },
  },
  "checkpoints.add": {
    input: { site: "Apapa Warehouse 1", client: "Coastline Logistics", name: "Generator house" },
    texts: { site: "Apapa Warehouse 1", client: "Coastline Logistics", name: "Generator house" },
  },
  "checkpoints.rename": {
    input: {
      site: "Apapa Warehouse 1",
      client: "Coastline Logistics",
      checkpoint: "Store room",
      name: "Cold store",
    },
    texts: {
      site: "Apapa Warehouse 1",
      client: "Coastline Logistics",
      checkpoint: "Store room",
      name: "Cold store",
    },
  },
  "checkpoints.move": {
    input: {
      site: "Apapa Warehouse 1",
      client: "Coastline Logistics",
      checkpoint: "Back fence",
      direction: "up",
    },
    texts: {
      site: "Apapa Warehouse 1",
      client: "Coastline Logistics",
      checkpoint: "Back fence",
      direction: "Place 2",
    },
  },
  "checkpoints.retire": {
    input: { site: "Apapa Warehouse 1", client: "Coastline Logistics", checkpoint: "Main gate" },
    texts: { site: "Apapa Warehouse 1", client: "Coastline Logistics", checkpoint: "Main gate" },
  },
  "contracts.create": {
    input: {
      client: "Coastline Logistics",
      reference: "CTR-0100",
      name: "Lekki patrols",
      type: "per_visit",
      startDate: "2027-02-01",
      endDate: "2027-12-31",
      billingFrequency: "weekly",
      billingTermsDays: "14",
      vat: "no",
      sites: "Lekki Yard",
      coverageTargetBps: "97.5",
      responseMinutes: "45",
      slaNotes: "Two patrols a night",
    },
    texts: {
      client: "Coastline Logistics",
      reference: "CTR-0100",
      name: "Lekki patrols",
      type: "Per visit",
      startDate: "1 Feb 2027",
      endDate: "31 Dec 2027",
      billingFrequency: "Weekly",
      billingTermsDays: "14 days",
      vat: "Not charged",
      sites: "Lekki Yard",
      coverageTargetBps: "97.5%",
      responseMinutes: "45 minutes",
      slaNotes: "Two patrols a night",
    },
  },
  "contracts.update": {
    input: {
      contract: "CTR-0002",
      client: "Coastline Logistics",
      name: "Apapa guarding 2027",
      type: "fixed_monthly",
      startDate: "2027-01-15",
      endDate: "2027-12-31",
      billingFrequency: "fortnightly",
      billingTermsDays: "45",
      vat: "no",
      sites: "Apapa Warehouse 1, Lekki Yard",
      coverageTargetBps: "95",
      responseMinutes: "20",
      slaNotes: "Gate log kept daily",
    },
    texts: {
      contract: "CTR-0002",
      client: "Coastline Logistics",
      name: "Apapa guarding 2027",
      type: "Fixed monthly",
      startDate: "15 Jan 2027",
      endDate: "31 Dec 2027",
      billingFrequency: "Every two weeks",
      billingTermsDays: "45 days",
      vat: "Not charged",
      sites: "Lekki Yard",
      coverageTargetBps: "95%",
      responseMinutes: "20 minutes",
      slaNotes: "Gate log kept daily",
    },
  },
  "contract_documents.remove": {
    input: {
      contract: "CTR-0002",
      client: "Coastline Logistics",
      document: "Insurance cover",
      reason: "Uploaded to the wrong contract",
    },
    texts: {
      contract: "CTR-0002",
      client: "Coastline Logistics",
      document: "Insurance cover",
      reason: "Uploaded to the wrong contract",
    },
    tables: {
      contract_documents: [
        { id: OPS.insurance, title: "Insurance cover", kind: "insurance", status: "active" },
      ],
    },
  },
  "headcount.add": {
    input: {
      contract: "CTR-0002",
      client: "Coastline Logistics",
      site: "Apapa Warehouse 1",
      post: "Gate B",
      role: "Guard",
      band: "Day",
      unit: "shift",
      days: "Mon-Fri",
      startTime: "07:00",
      endTime: "19:00",
      people: "3",
      notes: "Bring a torch",
    },
    texts: {
      contract: "CTR-0002",
      client: "Coastline Logistics",
      site: "Apapa Warehouse 1",
      post: "Gate B",
      days: "Mon",
      startTime: "07:00",
      endTime: "19:00",
      people: "× 3",
    },
  },
  "headcount.update": {
    input: {
      contract: "CTR-0002",
      client: "Coastline Logistics",
      site: "Apapa Warehouse 1",
      post: "Gate A · Night",
      newPost: "Gate C",
      days: "weekends",
      startTime: "19:00",
      endTime: "07:00",
      people: "4",
    },
    texts: {
      contract: "CTR-0002",
      client: "Coastline Logistics",
      site: "Apapa Warehouse 1",
      newPost: "Gate C",
      days: "Sat",
      startTime: "19:00",
      endTime: "07:00",
      people: "× 4",
    },
  },
  "headcount.remove": {
    input: {
      contract: "CTR-0002",
      client: "Coastline Logistics",
      site: "Apapa Warehouse 1",
      post: "Gate A · Day",
    },
    texts: {
      contract: "CTR-0002",
      client: "Coastline Logistics",
      site: "Apapa Warehouse 1",
      post: "Gate A · Day",
    },
  },
  // Slice L2.13: the billing cards over ./billing-fixture.ts.
  "jobs.record": {
    business: "services",
    input: {
      client: "Kestrel Media",
      contract: "CTR-0201",
      day: "2026-12-03",
      rate: "Logo design",
      quantity: "2",
      description: "Two logo options for the launch",
      site: "Kestrel Studio",
    },
    texts: {
      contract: "CTR-0201",
      client: "Kestrel Media",
      day: "3 Dec 2026",
      rate: "Logo design",
      quantity: "2",
      description: "Two logo options for the launch",
      site: "Kestrel Studio",
    },
  },
  "contracts.activate": {
    input: { client: "Harbour Freight", goLiveDate: "2027-01-04" },
    texts: { contract: "CTR-0204", client: "Harbour Freight", goLiveDate: "4 Jan 2027" },
  },
  "posts.change_requirement": {
    input: {
      client: "Harbour Freight",
      contract: "CTR-0203",
      post: "Gate A · Night",
      site: "Tin Can Gate",
      from: "2026-12-15",
      days: "weekdays",
      startTime: "19:00",
      endTime: "07:00",
      people: "3",
    },
    texts: {
      contract: "CTR-0203",
      client: "Harbour Freight",
      post: "Gate A · Night",
      site: "Tin Can Gate",
      from: "15 Dec 2026",
      days: "Mon",
      startTime: "19:00",
      endTime: "07:00",
      people: "3",
    },
  },
  "posts.add": {
    input: {
      client: "Harbour Freight",
      site: "Tin Can Yard",
      post: "Yard gate",
      role: "Guard",
      band: "Night",
      unit: "shift",
      from: "2026-12-20",
      days: "every day",
      startTime: "18:00",
      endTime: "06:00",
      people: "2",
    },
    texts: {
      contract: "CTR-0203",
      client: "Harbour Freight",
      site: "Tin Can Yard",
      post: "Yard gate",
      from: "20 Dec 2026",
      days: "Every day",
      startTime: "18:00",
      endTime: "06:00",
      people: "2",
    },
  },
  "posts.close": {
    input: {
      client: "Harbour Freight",
      post: "Gate A · Day",
      lastDay: "2026-12-31",
      reason: "The client moved day cover in-house",
    },
    texts: {
      contract: "CTR-0203",
      client: "Harbour Freight",
      post: "Gate A · Day",
      site: "Tin Can Gate",
      lastDay: "31 Dec 2026",
    },
  },
  "rate_cards.add_version": {
    input: { client: "Harbour Freight", percent: "+12%", from: "2027-01-01", overtime: "no" },
    texts: {
      contract: "CTR-0203",
      client: "Harbour Freight",
      percent: "+12%",
      from: "1 Jan 2027",
      overtime: "overtime unchanged",
    },
  },
  // Slice 7.6: one cost and one stock issue, at the L2.5 sample site (Apapa Warehouse 1).
  "costs.log": {
    input: {
      category: "Transport to site",
      amount: "45,000",
      date: "2026-12-01",
      schedule: "every month",
      endMonth: "2027-03",
      site: "Apapa Warehouse 1",
      client: "Greenfield Foods",
      rebillable: "yes",
      description: "Bus hire for the night team",
    },
    tables: {
      cost_categories: [
        { id: COST_CATEGORY, name: "Transport to site", kind: "direct", status: "active" },
      ],
      cost_entries: [],
    },
    texts: {
      category: "Transport to site · Direct",
      amount: "₦45,000.00",
      date: "1 Dec 2026",
      schedule: "Every month from December 2026",
      endMonth: "to March 2027",
      site: "Site: Apapa Warehouse 1",
      client: "(Greenfield Foods)",
      rebillable: "Yes: it waits on Ready to bill",
      description: "Bus hire for the night team",
    },
  },
  "stock.issue": {
    input: {
      store: "Apapa store",
      item: "Bleach",
      quantity: "2.5",
      site: "Apapa Warehouse 1",
      client: "Greenfield Foods",
      date: "2026-12-01",
    },
    tables: {
      stores: [
        {
          id: STOCK_STORE,
          name: "Apapa store",
          site_id: L25_SITE,
          keeper_membership_id: null,
          status: "active",
        },
      ],
      items: [
        { id: STOCK_ITEM, name: "Bleach", unit: "litre", is_equipment: false, status: "active" },
      ],
      stock_on_hand: [
        { store_id: STOCK_STORE, item_id: STOCK_ITEM, qty_milli: "10000", value_kobo: "800000" },
      ],
    },
    texts: {
      store: "Apapa store",
      item: "Bleach",
      quantity: "2.5",
      site: "Apapa Warehouse 1",
      client: "(Greenfield Foods)",
      date: "1 Dec 2026",
    },
  },
  // Slice 8.6: the project plan pick card; the items are on its pick rows.
  "projects.plan": {
    input: {
      project: "Lekki Fit-out",
      client: "Greenfield Foods",
      scope: [{ part: "deliverable", text: "Fitted reception and two offices" }],
      phases: [{ name: "Build", start: "2027-01-04", end: "2027-02-26" }],
      tasks: [{ title: "Order partition boards", phase: "Build", due: "2027-01-08" }],
      kpis: [{ name: "Snags closed", unit: "%", direction: "higher", target: 95, amber: 85 }],
      metrics: [{ kpi: "Snags closed", value: 40, date: "2026-12-01" }],
      risks: [{ kind: "risk", title: "Board delivery late", likelihood: "medium", impact: "high" }],
    },
    tables: {
      projects: [
        {
          id: "00000000-0000-4000-8000-0000000008a1",
          name: "Lekki Fit-out",
          project_type: "client",
          kind: "physical",
          client_id: "00000000-0000-4000-8000-0000000000c1",
          status: "active",
          created_at: "2026-12-01T09:00:00Z",
        },
      ],
      project_phases: [],
      project_kpis: [],
      project_scope_versions: [],
      // Slice PJ.S: this card holds every kind, so the company uses Advanced project tools.
      organisations: [{ id: ORG, project_tools: "advanced" }],
    },
    texts: {
      project: "Lekki Fit-out",
      client: "Lekki Fit-out (Greenfield Foods)",
      scope: "Fitted reception and two offices",
      phases: "Build",
      tasks: "Order partition boards",
      kpis: "Snags closed: Target 95% or more",
      metrics: "Snags closed: 40%",
      risks: "Board delivery late",
    },
  },
  // Slice 8.8: Lira drafts a scope change request on a project with a scope in force.
  "projects.raise_scope_change": {
    input: {
      project: "Lekki Fit-out",
      client: "Greenfield Foods",
      summary: "Server room comes into scope",
      reason: "The client asked for it",
      impact: "About one more week for the fit-out crew",
      add: [{ part: "in scope", text: "Server room fit-out" }],
      remove: [{ part: "out of scope", text: "Furniture" }],
    },
    tables: {
      projects: [
        {
          id: "00000000-0000-4000-8000-0000000008a1",
          name: "Lekki Fit-out",
          project_type: "client",
          kind: "physical",
          client_id: "00000000-0000-4000-8000-0000000000c1",
          status: "active",
          created_at: "2026-12-01T09:00:00Z",
        },
      ],
      // The rpc answers from the table of its name: project_scope_history's JSON.
      project_scope_history: {
        versions: [
          {
            id: "00000000-0000-4000-8000-0000000008f1",
            version: 1,
            deliverables: "Open-plan office fitted out",
            in_scope: "Partitions and ceilings",
            out_of_scope: "Furniture",
          },
        ],
        changes: [],
      } as never,
    },
    texts: {
      project: "Lekki Fit-out",
      summary: "Server room comes into scope",
      reason: "The client asked for it",
      impact: "About one more week for the fit-out crew",
      add: "Partitions and ceilings; Server room fit-out",
      remove: "Furniture",
    },
  },
  // Role parity owner and admin: the company in ./owner-fixture.ts.
  "company.save_business": {
    input: {
      legalName: "Coastline Security Group Limited",
      tradingName: "Coastline Group",
      rcNumber: "RC 7654321",
      tin: "87654321-0001",
      industry: "Cleaning",
      headOfficeState: "Ogun",
      address: "4 Allen Avenue, Ikeja",
    },
    texts: {
      legalName: "Coastline Security Group Limited",
      tradingName: "Coastline Group",
      rcNumber: "RC 7654321",
      tin: "87654321-0001",
      industry: "Cleaning",
      headOfficeState: "Ogun",
      address: "4 Allen Avenue, Ikeja",
    },
  },
  "company.save_invoices": {
    input: { paymentTermsDays: "45 days", invoiceNumberStart: "101" },
    texts: { paymentTermsDays: "45 days", invoiceNumberStart: "INV-0101" },
  },
  "company.save_attendance": {
    input: { lateGraceMinutes: "15", noShowAfterMinutes: "2 hours" },
    texts: { lateGraceMinutes: "15 minutes", noShowAfterMinutes: "120 minutes" },
  }, // Role parity RP.HR-2 (the rows are tests/unit/lira/hr2-fixture.ts).
  "staff_ids.request_correction": {
    input: { worker: "Bisi Ade", newStaffId: "CS-0010", reason: "Typo at import" },
    texts: { worker: "Bisi Ade", newStaffId: "CS-0010", reason: "Typo at import" },
  },
  "staff_ids.withdraw_correction": {
    input: { worker: "Tunde Bakare" },
    texts: { worker: "Tunde Bakare" },
  },
  "calendar.add_holiday": {
    input: { date: "2026-12-07", name: "Eid-el-Maulud" },
    texts: { date: "7 Dec 2026", name: "Eid-el-Maulud" },
  },
  "calendar.remove_holiday": {
    input: { name: "Independence Day", year: "2026" },
    texts: { date: "1 Oct 2026", name: "Independence Day", year: "2026" },
  },
  "calendar.copy_holidays": {
    input: { fromYear: "2026", toYear: "2027" },
    texts: { fromYear: "from 2026", toYear: "into 2027" },
  },
  "calendar.set_work_week": {
    input: { days: "Monday to Saturday" },
    texts: { days: "Sat" },
  },
  "leave.create_type": {
    input: {
      name: "Study leave",
      daysPerYear: "5",
      paid: "paid",
      payPercent: "50",
      counting: "calendar days",
      needsCertificate: "yes",
      minServiceMonths: "6",
      carryOverCapDays: "2",
    },
    texts: {
      name: "Study leave",
      daysPerYear: "5 calendar days",
      paid: "Paid at 50%",
      payPercent: "50%",
      counting: "Calendar days",
      needsCertificate: "Needs a certificate",
      minServiceMonths: "6 months",
      carryOverCapDays: "Up to 2 days",
    },
  },
  "leave.save_type": {
    input: {
      leaveType: "Annual leave",
      name: "Yearly leave",
      counting: "calendar days",
      paid: "unpaid",
      needsCertificate: "yes",
      minServiceMonths: "3",
      status: "retired",
    },
    texts: {
      leaveType: "Annual leave",
      name: "Yearly leave",
      counting: "Calendar days",
      paid: "Unpaid from",
      needsCertificate: "Needs a certificate",
      minServiceMonths: "3 months",
      status: "Retired",
    },
  },
  "leave.add_entitlement_version": {
    input: {
      leaveType: "Annual leave",
      from: "2027-01-01",
      daysPerYear: "20",
      payPercent: "50",
      carryOverCapDays: "5",
      payMinServiceMonths: "6",
    },
    texts: {
      leaveType: "Annual leave",
      from: "1 Jan 2027",
      daysPerYear: "20 days a year",
      payPercent: "50% pay",
      carryOverCapDays: "Up to 5 days",
      payMinServiceMonths: "6 months",
    },
  },
  "leave.apply_preset": {
    input: { preset: "A", from: "2027-01-01" },
    texts: { preset: "Preset A", from: "1 Jan 2027" },
  },
  "timesheets.correct": {
    input: {
      worker: "Bisi Ade",
      date: "2026-11-20",
      change: "clock_out",
      time: "19:00",
      reason: "Clocked out at the gate by mistake",
    },
    texts: {
      worker: "Bisi Ade",
      date: "20 Nov 2026",
      change: "Clock-out",
      reason: "Clocked out at the gate by mistake (via Lira)",
    },
  },
};

/** A plan with one filled day, as planFillApprove would return it for the sample above. */
function fillPlanSample() {
  return {
    range: { from: "2026-11-20", to: "2026-11-21" },
    scope: { client: "Greenfield Foods", site: "Apapa Warehouse 1", team: "Night guards" },
    reason: "Filled to rota hours via Lira on request of Ada Obi",
    approveReason: "Approved via Lira on request of Ada Obi",
    selection: selectFillDays([
      {
        id: "00000000-0000-4000-8000-0000000000f1",
        workerId: "00000000-0000-4000-8000-0000000000f2",
        workerName: "Musa Bello",
        staffId: "EMP-1",
        workDate: "2026-11-20",
        status: "pending",
        hasShift: true,
        shiftAssignmentId: "00000000-0000-4000-8000-0000000000f5",
        postId: "00000000-0000-4000-8000-0000000000f6",
        siteId: null,
        siteName: "Apapa Warehouse 1",
        office: false,
        clientId: "00000000-0000-4000-8000-0000000000f4",
        clientName: "Greenfield Foods",
        contractType: "manned_post",
        postUnit: "shift",
        scheduledMinutes: 720,
        workedMinutes: 0,
        otMinutes: 0,
        exceptions: ["no_clock_out"],
        needsReview: false,
        running: false,
        canDecide: true,
        inPunch: { id: "00000000-0000-4000-8000-0000000000f3", geofence: "inside", source: "self" },
        outPunch: null,
        own: false,
        posted: false,
      },
    ]),
  };
}

/** The days the strict clean card (L2.15) reads: Musa's 20 Nov with both punches, no flag. */
function strictDaysSample() {
  const day = fillPlanSample().selection.fills[0]!.day;
  return {
    range: { from: "2026-11-20", to: "2026-11-21" },
    scope: { client: "Greenfield Foods", site: "Apapa Warehouse 1", team: "Night guards" },
    days: [
      {
        ...day,
        workedMinutes: 720,
        exceptions: [],
        outPunch: {
          id: "00000000-0000-4000-8000-0000000000f7",
          geofence: "inside",
          source: "self",
        },
      },
    ],
    person: "Ada Obi",
  };
}

/** The adjust-day card's plan for Musa's no-show on 20 Nov (a clock-out only). */
function adjustPlanSample() {
  const day = fillPlanSample().selection.fills[0]!.day;
  return {
    day: { ...day, exceptions: ["no_show", "out_without_in"], inPunch: null },
    approve: true,
    reason: "Was on post, phone battery was flat (via Lira)",
    approveReason: "Approved via Lira on request of Ada Obi",
  };
}

/** The rows the L2.5 cards read through the person's client. */
const L25_TABLES: Record<string, Row[]> = {
  sites: [{ id: L25_SITE, name: "Apapa Warehouse 1", client_id: CLIENT_ROW.id, status: "active" }],
  projects: [
    { id: "00000000-0000-4000-8000-0000000000f2", name: "Night patrol", client_id: CLIENT_ROW.id },
  ],
  import_batches: [{ id: L25_BATCH, file_name: "staff-december.csv", status: "validated" }],
  import_rows: [
    {
      row_number: 12,
      status: "held",
      errors: [
        {
          code: "line_manager_unknown",
          column: "line_manager_employee_id",
          message: "Line manager ID MO-0090 is not in the file or in your account.",
          fix: { label: "Set to Kola Adebayo" },
        },
      ],
    },
  ],
};

/** The L2.5 loaders' answers for the sample company. */
function mockL25() {
  l25.directory.mockResolvedValue({
    everyone: l25.people,
    departments: [
      {
        id: "00000000-0000-4000-8000-0000000000d1",
        name: "Security",
        headWorkerId: null,
        headName: null,
        count: 0,
      },
    ],
  });
  l25.reassign.mockImplementation(
    async (c: { data: { change: string; selection: { ids: string[] } } }) => ({
      field: c.data.change === "department" ? "Department" : "Line manager",
      to: c.data.change === "department" ? "Security" : "Kola Adebayo",
      people: c.data.selection.ids.map((id) => ({
        workerId: id,
        name: l25.nameOf(id)?.name ?? "",
        staffId: l25.nameOf(id)?.staffId ?? "",
        before: null,
        refusal: null,
      })),
      notFound: 0,
      selection: { ids: c.data.selection.ids, count: 1, digest: "e".repeat(64) },
    }),
  );
  l25.bulkMap.mockImplementation(
    async (c: { data: { mode: "replace" | "add"; selection: { ids: string[] } } }) => ({
      mode: c.data.mode,
      siteName: "Apapa Warehouse 1",
      rows: c.data.selection.ids.map((id) => ({
        workerId: id,
        name: l25.nameOf(id)?.name ?? null,
        staffId: l25.nameOf(id)?.staffId ?? null,
        before: { sites: "No site", projects: "No projects" },
        after: { sites: "Apapa Warehouse 1", projects: "Night patrol" },
        effectiveFrom: "2026-12-05",
        changed: true,
        refusal: null,
      })),
      selection: {
        ids: c.data.selection.ids,
        count: c.data.selection.ids.length,
        act: c.data.selection.ids,
        digest: `${Date.now()}.${"a".repeat(64)}`,
      },
    }),
  );
  l25.planImport.mockResolvedValue({
    batchId: L25_BATCH,
    fileName: "staff-december.csv",
    importable: 3,
    held: 1,
    alreadyImported: 0,
    withPayRate: 3,
    needsPayDetails: 0,
    withBankDetails: 2,
    newNames: { departments: ["Security"], clients: [], sites: [], projects: [] },
    pin: PIN_1,
  });
  l25.rowKeys.mockResolvedValue(["a1:w1:s1", "a2:w2:s2"]);
  l25.rosterSites.mockResolvedValue([
    {
      id: L25_SITE,
      name: "Apapa Warehouse 1",
      clientName: "Dangote",
      archived: false,
      kind: "client",
      scope: "all",
    },
  ]);
  l25.copyWeek.mockResolvedValue({
    weekStart: "2026-12-07",
    source: 5,
    copied: 4,
    already: 0,
    skipped: [{ postName: "Gate", date: "2026-12-08", workerName: "Bisi Ade", reason: "on leave" }],
    outsideTeam: 0,
    dryRun: true,
  });
  l25.publishWeek.mockResolvedValue({
    publicationId: null,
    version: 2,
    previousVersion: 1,
    publishedAt: null,
    siteId: L25_SITE,
    siteName: "Apapa Warehouse 1",
    timeZone: "Africa/Lagos",
    weekStart: "2026-12-07",
    assigned: 4,
    open: 0,
    dryRun: true,
    nothingChanged: false,
    counts: { added: 1, removed: 0, changed: 0 },
    affected: [{ workerId: l25.W1, workerName: "Bisi Ade", kind: "added", shifts: [] }],
  });
}

const WORKER_1 = "00000000-0000-4000-8000-0000000000a1";
const WORKER_2 = "00000000-0000-4000-8000-0000000000a2";
const RUN_ID = "00000000-0000-4000-8000-0000000000f1";
const INVITE_ID = "00000000-0000-4000-8000-0000000000b1";

describe("every value a card leaves to its preview is on the card", () => {
  beforeEach(() => {
    for (const fn of Object.values(plans)) fn.mockReset();
    plans.planDrafts.mockResolvedValue(draftPlan(pricedDraft(PIN_1)));
    plans.refreshPlan.mockResolvedValue(refreshPlanOf(PIN_1));
    fill.planFillApprove.mockReset();
    fill.planFillApprove.mockResolvedValue(fillPlanSample());
    fill.planAdjustDay.mockReset();
    fill.planAdjustDay.mockResolvedValue(adjustPlanSample());
    fill.loadCardDays.mockReset();
    fill.loadCardDays.mockResolvedValue(strictDaysSample());
    mockL25();
    gaps.load.mockReset();
    gaps.load.mockResolvedValue(gapContextAt(L25_SITE));
    gaps.days.mockResolvedValue({
      today: "2026-12-06",
      tomorrow: "2026-12-07",
      last: "2026-12-20",
      timeZone: "Africa/Lagos",
    });
  });

  it("has a sample for exactly the fields marked null", () => {
    expect(Object.keys(SHOWN).sort()).toEqual(Object.keys(LIRA_CARDS).sort());
    for (const [name, config] of Object.entries(LIRA_CARDS)) {
      const nulls = Object.entries(config.fields)
        .filter(([, label]) => label === null)
        .map(([key]) => key)
        .sort();
      expect(Object.keys(SHOWN[name]!.texts).sort(), name).toEqual(nulls);
    }
  });

  for (const [name, sample] of Object.entries(SHOWN)) {
    it(name, async () => {
      const db = fakeDb({
        clients: [CLIENT_ROW],
        client_contacts: [],
        invoices: [{ inputs_sha256: SHA_STORED }],
        organisations: [
          { id: ORG, shifts_enabled: false, people_enabled: false, payroll_enabled: false },
        ],
        onboarding_invites: [
          { id: INVITE_ID, email: "ada@example.ng", role: "guard", status: "sent" },
        ],
        memberships: [{ worker_id: null, role: "owner" }],
        payroll_runs: [
          { id: RUN_ID, kind: "regular", status: "draft", period_start: "2026-09-20" },
        ],
        payroll_anomalies: [],
        ...L25_TABLES,
        // The roster cards' rows (slice L2.7) for those cards; the invites' (L2.6) for the rest.
        workers: /^(roster|team)\./.test(name)
          ? [
              { id: roster.ids.bisi, first_name: "Bisi", last_name: "Ade", staff_id: "EMP-7" },
              { id: roster.ids.musa, first_name: "Musa", last_name: "Bello", staff_id: "EMP-1" },
            ]
          : [
              { id: WORKER_1, status: "active" },
              { id: WORKER_2, status: "active" },
            ],
        sites: [...L25_TABLES.sites!, { id: roster.ids.site, name: "Apapa Warehouse 3" }],
        posts: [{ id: roster.ids.post, name: "Gate A · Day" }],
        shifts: [{ id: roster.ids.shift, post_id: roster.ids.post, shift_date: "2026-12-04" }],
        shift_assignments: [
          {
            id: roster.ids.assignment,
            worker_id: roster.ids.musa,
            shift_id: roster.ids.shift,
            site_id: roster.ids.site,
            shift_date: "2026-12-04",
            starts_at: "2026-12-04T06:00:00Z",
            ends_at: "2026-12-04T18:00:00Z",
            status: "assigned",
          },
        ],
        ...(sample.tables ?? {}),
      });
      const { store } = fakeStore();
      const out = await proposeCard(
        { ...ctx("owner", db), businessType: sample.business ?? "workforce" },
        findCapability(name)!,
        sample.input,
        store,
      );
      expect(out, name).toMatchObject({ ok: true });
      if (!out.ok) return;
      const text = [
        out.card.summary,
        ...out.card.changes.flatMap((c) => [c.label, c.before ?? "", c.after]),
        // A pick card's rows are on the card too (slice 8.6's plan items).
        ...(out.card.pick?.rows ?? []).flatMap((r) => [r.label, r.after, r.note ?? ""]),
      ].join("\n");
      for (const [field, shown] of Object.entries(sample.texts)) {
        expect(text, `${name}: ${field}`).toContain(shown);
      }
    });
  }
});

describe("which client a card is for", () => {
  it("names the client on a contact card, as a row and in its sentence", async () => {
    const { store } = fakeStore();
    const out = await proposeCard(
      ctx("owner", fakeDb({ clients: [CLIENT_ROW], client_contacts: [] })),
      findCapability("contacts.add")!,
      SHOWN["contacts.add"]!.input,
      store,
    );
    expect(out.ok && out.card.changes[0]).toEqual({ label: "Client", after: "Greenfield Foods" });
    expect(out.ok && out.summary).toContain("Client: Greenfield Foods.");
  });

  it("adds the TIN, else the state, when another client's name looks alike", async () => {
    const alike = {
      ...CLIENT_ROW,
      id: "00000000-0000-4000-8000-0000000000c2",
      name: "GREENFIELD-FOODS",
    };
    for (const [row, after] of [
      [
        { ...CLIENT_ROW, tin: "12345678-0001", state: "Lagos" },
        "Greenfield Foods (TIN 12345678-0001)",
      ],
      [{ ...CLIENT_ROW, state: "Lagos" }, "Greenfield Foods (Lagos)"],
      [
        { ...CLIENT_ROW, billing_address: "12 Creek Road, Apapa" },
        "Greenfield Foods (12 Creek Road)",
      ],
    ] as const) {
      for (const name of ["sites.create", "clients.update"]) {
        const { store } = fakeStore();
        const out = await proposeCard(
          ctx("owner", fakeDb({ clients: [row, alike] })),
          findCapability(name)!,
          { ...SHOWN[name]!.input, clientId: CLIENT_ROW.id },
          store,
        );
        expect(out.ok && out.card.changes[0], name).toEqual({ label: "Client", after });
        // The model gets the name only; the telling detail stays on the person's card.
        expect(out.ok && out.summary, name).toContain("Client: Greenfield Foods.");
        expect(out.ok && out.summary, name).not.toContain(after);
      }
    }
  });
});

describe("contact cards", () => {
  it("pin the client's current primary contact: Confirm refuses if it changed", async () => {
    const primary = {
      id: "00000000-0000-4000-8000-0000000000f1",
      client_id: CLIENT_ROW.id,
      role: "approver",
      status: "active",
      is_primary: true,
      name: "Tunde Bello",
      email: "tunde@greenfield.ng",
    };
    const { store, calls } = fakeStore();
    const out = await proposeCard(
      ctx("owner", fakeDb({ clients: [CLIENT_ROW], client_contacts: [primary] })),
      findCapability("contacts.add")!,
      SHOWN["contacts.add"]!.input,
      store,
    );
    expect(out.ok).toBe(true);
    const input = (calls[0]!.args as { input: Row }).input;
    expect(typeof input[PIN_KEY]).toBe("string");

    // Someone made another contact the primary before the click.
    const taken = takes("contacts.add", input);
    const changed = await confirmCard(
      { userId: USER, organisationId: ORG, role: "owner" },
      `${CARD}.${"s".repeat(43)}`,
      {
        store: taken.store,
        run: runSpec(fakeDb({ client_contacts: [{ ...primary, name: "Ngozi Eze", id: CARD }] })),
      },
    );
    expect(changed).toEqual({
      ok: false,
      message: "That client's contacts changed since the card was made. Ask Lira again.",
    });
  });
});

describe("card input hardening", () => {
  it("never copies keys that reach an object's prototype", () => {
    const raw = JSON.parse(
      '{"__proto__": {"polluted": "yes"}, "constructor": "x", "prototype": "y", "name": "A"}',
    ) as Row;
    const out = formStyle(raw);
    expect(Object.keys(out)).toEqual(["name"]);
    expect(Object.getPrototypeOf(out)).toBeNull();
    expect(({} as Row).polluted).toBeUndefined();
  });

  it("checks refusals and fields as own keys only", async () => {
    const { store, calls } = fakeStore();
    // Inherited names (toString, valueOf) are neither a refusal nor a field.
    for (const key of ["toString", "hasOwnProperty", "valueOf"]) {
      const out = await proposeCard(
        ctx("finance"),
        findCapability("invoices.draft_from_unbilled")!,
        { upTo: "2026-10-31", clientIds: [CLIENT_ID], [key]: "x" },
        store,
      );
      expect(out, key).toEqual({
        ok: false,
        refusal: `Lira can't set "${key}" on this card. Make that change on the screen.`,
      });
    }
    expect(calls).toEqual([]);

    // A prototype key is dropped before anything reads the input.
    plans.planDrafts.mockResolvedValue(draftPlan(pricedDraft(PIN_1)));
    const out = await proposeCard(
      ctx("finance"),
      findCapability("invoices.draft_from_unbilled")!,
      { upTo: "2026-10-31", clientIds: [CLIENT_ID], constructor: "x" },
      store,
    );
    expect(out.ok).toBe(true);
    expect(Object.keys((calls[0]!.args as { input: Row }).input).sort()).toEqual(
      ["clientIds", PIN_KEY, "upTo"].sort(),
    );
  });

  it("refuses hidden format characters (text-direction and zero-width marks) on a card", async () => {
    expect(hasHiddenChars("Coastline\u202eLogistics")).toBe(true);
    expect(hasHiddenChars("Coastline\u200bLogistics")).toBe(true);
    expect(hasHiddenChars("Coastline Logistics, Ikeja")).toBe(false);
    const { store, calls } = fakeStore();
    for (const name of ["Coastline\u202eLogistics", "Coast\u200bline", "Coast\u2066line\u2069"]) {
      const out = await proposeCard(
        ctx("ops_manager"),
        findCapability("clients.quick_add")!,
        { ...QUICK_ADD, name },
        store,
      );
      expect(out, JSON.stringify(name)).toMatchObject({
        ok: false,
        refusal: expect.stringContaining("hidden characters"),
      });
    }
    // A value on a row the card adds (a contact's phone) is checked too.
    const phone = await proposeCard(
      ctx("ops_manager", fakeDb({ clients: [CLIENT_ROW], client_contacts: [] })),
      findCapability("contacts.add")!,
      { ...SHOWN["contacts.add"]!.input, phone: "0803\u200b555 0101" },
      store,
    );
    expect(phone.ok).toBe(false);
    // A line or paragraph separator in the raw input is refused before anything is shown.
    const separator = await proposeCard(
      ctx("ops_manager", fakeDb({ clients: [CLIENT_ROW], client_contacts: [] })),
      findCapability("contacts.add")!,
      { ...SHOWN["contacts.add"]!.input, name: "Tunde\u2028Bello" },
      store,
    );
    expect(separator).toEqual({ ok: false, refusal: expect.stringContaining("hidden characters") });
    expect(calls).toEqual([]);
  });
});

describe("the L2.5 cards (onboarding, mapping, roster)", () => {
  const D1 = "00000000-0000-4000-8000-0000000000d1";
  const P1 = "00000000-0000-4000-8000-0000000000f2";
  const session = { userId: USER, organisationId: ORG, role: "owner" as const };
  const token = `${CARD}.${"s".repeat(43)}`;
  const db = () => fakeDb({ clients: [CLIENT_ROW], ...L25_TABLES });

  beforeEach(() => {
    for (const fn of Object.values(l25))
      if (typeof fn === "function" && "mockReset" in fn) fn.mockReset();
    mockL25();
  });

  it("finds people on the server and refuses a name that fits two people or nobody", async () => {
    l25.directory.mockResolvedValue({
      everyone: [
        ...l25.people,
        { ...l25.people[0]!, id: "00000000-0000-4000-8000-0000000000b9", staffId: "CS-0009" },
      ],
      departments: [
        { id: D1, name: "Security", parentId: null, headWorkerId: null, headName: null, count: 0 },
      ],
    });
    const { store, calls } = fakeStore();
    const cap = findCapability("people.bulk_set_department")!;
    expect(
      await proposeCard(
        ctx("owner", db()),
        cap,
        { people: "Bisi Ade", department: "Security" },
        store,
      ),
    ).toEqual({ ok: false, refusal: "2 employees are called Bisi Ade. Name them by staff ID." });
    expect(
      await proposeCard(
        ctx("owner", db()),
        cap,
        { people: "Ngozi Eze", department: "Security" },
        store,
      ),
    ).toEqual({ ok: false, refusal: "No active employee called Ngozi Eze was found." });
    expect(
      await proposeCard(
        ctx("owner", db()),
        cap,
        { people: "CS-0001", department: "Finance" },
        store,
      ),
    ).toEqual({
      ok: false,
      refusal: "No department called Finance was found. Add it under People > Departments first.",
    });
    expect(calls).toEqual([]);
    expect(l25.reassign).not.toHaveBeenCalled();
  });

  it("stores the ids and the screen's own selection digest, which the model can't send", async () => {
    const { store, calls } = fakeStore();
    const cap = findCapability("people.bulk_set_department")!;
    const out = await proposeCard(
      ctx("owner", db()),
      cap,
      { people: "CS-0001, Tunde Bakare", department: "Security" },
      store,
    );
    expect(out.ok).toBe(true);
    expect((calls[0]!.args as { input: Row }).input).toEqual({
      selection: { kind: "ids", ids: [l25.W1, l25.W2] },
      departmentId: D1,
      expectedDigest: "e".repeat(64),
    });
    const forged = await proposeCard(
      ctx("owner", db()),
      cap,
      { people: "CS-0001", department: "Security", expectedDigest: "f".repeat(64) },
      store,
    );
    expect(forged.ok).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it("refuses a bulk change when the screen's preview blocks someone", async () => {
    l25.reassign.mockResolvedValueOnce({
      field: "Department",
      to: "Security",
      people: [
        {
          workerId: l25.W1,
          name: "Bisi Ade",
          staffId: "CS-0001",
          before: null,
          refusal: "Has left",
        },
      ],
      notFound: 0,
      selection: { ids: [l25.W1], count: 1, digest: "e".repeat(64) },
    });
    const { store, calls } = fakeStore();
    const out = await proposeCard(
      ctx("owner", db()),
      findCapability("people.bulk_set_department")!,
      { people: "CS-0001", department: "Security" },
      store,
    );
    expect(out).toEqual({
      ok: false,
      refusal: "1 of these people can't be changed. Open People to see why.",
    });
    expect(calls).toEqual([]);
  });

  it("an import card takes the row's own fix and a fresh count, never the model's", async () => {
    const { store, calls } = fakeStore();
    expect(
      await proposeCard(
        ctx("owner", db()),
        findCapability("imports.apply_fix")!,
        { batchId: L25_BATCH, rowNumber: 12, fixLabel: "Set to Tunde Bakare" },
        store,
      ),
    ).toEqual({
      ok: false,
      refusal: "Lira uses the row's own suggested fix. Ask again with the row number only.",
    });
    expect(
      await proposeCard(
        ctx("owner", db()),
        findCapability("imports.commit")!,
        { batchId: L25_BATCH, expected: 5000 },
        store,
      ),
    ).toEqual({
      ok: false,
      refusal: "Lira counts the rows from a fresh check itself. Ask again without a count.",
    });
    expect(calls).toEqual([]);

    const fix = await proposeCard(
      ctx("owner", db()),
      findCapability("imports.apply_fix")!,
      { batchId: L25_BATCH, rowNumber: 12 },
      store,
    );
    expect(fix.ok).toBe(true);
    expect((calls[0]!.args as { input: Row }).input).toEqual({
      batchId: L25_BATCH,
      rowNumber: "12",
      fixLabel: "Set to Kola Adebayo",
    });
    // The person sees the row's own message on the card; only the card's summary is for Lira.
    expect(fix.ok && fix.card.changes).toContainEqual({
      label: "Row 12 · Line manager",
      before: "Line manager ID MO-0090 is not in the file or in your account.",
      after: "Set to Kola Adebayo",
    });
  });

  it("an import card says bank details wait for a second approver", async () => {
    const { store } = fakeStore();
    const out = await proposeCard(
      ctx("owner", db()),
      findCapability("imports.commit")!,
      { batchId: L25_BATCH },
      store,
    );
    expect(out.ok).toBe(true);
    expect(out.ok && out.card.summary).toBe(
      "Imports 3 employees; 1 row stays held back. Bank details for 2 employees wait for a second approver.",
    );
    expect(out.ok && out.card.changes).toContainEqual({
      label: "Bank details",
      after: "2 wait for a second approver in Bank-detail approvals",
    });
  });

  it("Confirm imports the count from its own fresh check, and refuses when the rows moved", async () => {
    l25.commitRun.mockResolvedValue({
      status: "imported",
      created: 3,
      alreadyImported: 0,
      departments: 1,
      clients: 0,
      sites: 0,
      projects: 0,
      bankDetailsSaved: 0,
    });
    const input = { batchId: L25_BATCH, expected: "0", [PIN_KEY]: PIN_1 };
    const out = await confirmCard(session, token, {
      store: takes("imports.commit", input).store,
      run: runSpec(),
    });
    expect(out).toMatchObject({
      ok: true,
      message:
        "3 people imported. Any bank details wait for a second approver in Bank-detail approvals.",
    });
    expect(l25.planImport).toHaveBeenCalledTimes(1);
    expect(l25.commitRun).toHaveBeenCalledTimes(1);
    // The count and the pin come from Confirm's own plan; the spec re-pins just before the write.
    expect(l25.commitRun.mock.calls[0]![0].data).toEqual({
      batchId: L25_BATCH,
      expected: 3,
      pin: PIN_1,
    });

    l25.commitRun.mockClear();
    l25.planImport.mockResolvedValueOnce({ ...(await l25.planImport()), pin: PIN_2 });
    const moved = await confirmCard(session, token, {
      store: takes("imports.commit", input).store,
      run: runSpec(),
    });
    expect(moved).toEqual({
      ok: false,
      message: "The file's rows changed since the card was made. Ask Lira again.",
    });
    expect(l25.commitRun).not.toHaveBeenCalled();
  });

  it("one person's mapping keeps what the model doesn't mention", async () => {
    l25.directory.mockResolvedValue({
      everyone: [
        { ...l25.people[0]!, departmentId: D1, siteIds: [L25_SITE], projectIds: [P1] },
        ...l25.people.slice(1),
      ],
      departments: [
        { id: D1, name: "Security", parentId: null, headWorkerId: null, headName: null, count: 1 },
      ],
    });
    const { store, calls } = fakeStore();
    const out = await proposeCard(
      ctx("owner", db()),
      findCapability("people.save_mapping")!,
      { person: "Bisi Ade", lineManager: "Kola Adebayo" },
      store,
    );
    expect(out.ok).toBe(true);
    expect((calls[0]!.args as { input: Row }).input).toEqual({
      workerId: l25.W1,
      departmentId: D1,
      lineManagerWorkerId: l25.W3,
      siteId: L25_SITE,
      projectIds: [P1],
      [PIN_KEY]: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
  });

  it("refuses one person's mapping at Confirm when it changed since the card", async () => {
    const mapped = {
      everyone: [
        { ...l25.people[0]!, departmentId: D1, siteIds: [L25_SITE], projectIds: [P1] },
        ...l25.people.slice(1),
      ],
      departments: [
        { id: D1, name: "Security", parentId: null, headWorkerId: null, headName: null, count: 1 },
      ],
    };
    l25.directory.mockResolvedValue(mapped);
    const { store, calls } = fakeStore();
    const made = await proposeCard(
      ctx("owner", db()),
      findCapability("people.save_mapping")!,
      { person: "Bisi Ade", lineManager: "Kola Adebayo" },
      store,
    );
    expect(made.ok).toBe(true);
    const input = (calls[0]!.args as { input: Row }).input;
    // Someone else moved her to another project meanwhile.
    l25.directory.mockResolvedValue({
      ...mapped,
      everyone: [{ ...mapped.everyone[0]!, projectIds: [] }, ...mapped.everyone.slice(1)],
    });
    const out = await confirmCard(session, token, {
      store: takes("people.save_mapping", input).store,
      run: async (spec, stored) =>
        spec.run({
          supabase: db(),
          userId: USER,
          organisationId: ORG,
          role: "owner",
          data: spec.schema.parse(stored),
        } as never),
    });
    expect(out).toEqual({
      ok: false,
      message: "This employee's mapping changed since the card was made. Ask Lira again.",
    });
  });

  it("refuses a name that is one person's staff ID and another's name", async () => {
    l25.directory.mockResolvedValue({
      everyone: [
        ...l25.people,
        {
          ...l25.people[1]!,
          id: "00000000-0000-4000-8000-0000000000b9",
          name: "CS-0001",
          firstName: "CS-0001",
          lastName: "",
        },
      ],
      departments: [
        { id: D1, name: "Security", parentId: null, headWorkerId: null, headName: null, count: 0 },
      ],
    });
    const { store, calls } = fakeStore();
    expect(
      await proposeCard(
        ctx("owner", db()),
        findCapability("people.bulk_set_department")!,
        { people: "CS-0001", department: "Security" },
        store,
      ),
    ).toEqual({
      ok: false,
      refusal:
        "CS-0001 is one employee's staff ID and another employee's name. Name them another way.",
    });
    expect(calls).toEqual([]);
  });

  it("takes everyone in a department and the ones under it (slice 12.6)", async () => {
    const D2 = "00000000-0000-4000-8000-0000000000d2";
    const top = { id: D1, name: "Operations" };
    const [bisi, tunde, kola] = l25.people;
    const index = {
      people: [
        { ...bisi!, departmentId: D1, departmentPath: [top] },
        { ...tunde!, departmentId: D2, departmentPath: [top, { id: D2, name: "Warehouse" }] },
        kola!,
      ],
      departments: [
        { id: D1, name: "Operations", path: "Operations" },
        { id: D2, name: "Warehouse", path: "Operations > Warehouse" },
      ],
    } as unknown as PeopleIndex;
    expect(selectionIds(index, { fromDepartment: "Operations" })).toEqual([bisi!.id, tunde!.id]);
    expect(selectionIds(index, { fromDepartment: "warehouse" })).toEqual([tunde!.id]);
    expect(selectionIds(index, { fromDepartment: "Operations > Warehouse" })).toEqual([tunde!.id]);
  });

  it("says on the card that departments under the one named are included (review L1)", async () => {
    const D2 = "00000000-0000-4000-8000-0000000000d2";
    const D3 = "00000000-0000-4000-8000-0000000000d3";
    const top = { id: D1, name: "Operations" };
    const [bisi, tunde, kola] = l25.people;
    l25.directory.mockResolvedValue({
      everyone: [
        { ...bisi!, departmentId: D1, departmentPath: [top] },
        { ...tunde!, departmentId: D2, departmentPath: [top, { id: D2, name: "Warehouse" }] },
        kola!,
      ],
      departments: [
        { ...top, parentId: null },
        { id: D2, name: "Warehouse", parentId: D1 },
        { id: D3, name: "Dispatch", parentId: D2 },
      ].map((d) => ({ ...d, headWorkerId: null, headName: null, count: 1 })),
    });
    const shown = async (fromDepartment: string) => {
      const { store, calls } = fakeStore();
      const out = await proposeCard(
        ctx("owner", db()),
        findCapability("people.bulk_set_line_manager")!,
        { fromDepartment, lineManager: "Kola Adebayo" },
        store,
      );
      if (!out.ok) throw new Error(out.refusal);
      // Shown only: never part of what is stored or confirmed.
      expect(JSON.stringify(calls[0]!.args)).not.toContain("liraShown");
      return out.card.changes.find((c) => c.label === "Everyone in department")?.after;
    };
    expect(await shown("operations")).toBe("Operations and 2 departments under it");
    expect(await shown("Operations > Warehouse")).toBe("Warehouse and 1 department under it");
  });

  it("refuses two departments with one name, and more than 30 people before any dry run", async () => {
    l25.directory.mockResolvedValue({
      everyone: l25.people,
      departments: [
        { id: D1, name: "Security", parentId: null, headWorkerId: null, headName: null, count: 0 },
        {
          id: "00000000-0000-4000-8000-0000000000d2",
          name: "security",
          headWorkerId: null,
          headName: null,
          count: 0,
        },
      ],
    });
    const { store } = fakeStore();
    const cap = findCapability("people.bulk_set_department")!;
    expect(
      await proposeCard(
        ctx("owner", db()),
        cap,
        { people: "CS-0001", department: "Security" },
        store,
      ),
    ).toEqual({
      ok: false,
      refusal: "2 departments are called Security. Rename one under People > Departments first.",
    });
    const many = Array.from({ length: 31 }, (_, i) => `XX-${String(i).padStart(4, "0")}`).join(
      ", ",
    );
    expect(
      await proposeCard(ctx("owner", db()), cap, { people: many, department: "Security" }, store),
    ).toEqual({
      ok: false,
      refusal:
        "That is 31 people; a card shows at most 30. Make this change on the People screen, or ask for a smaller group.",
    });
    expect(l25.reassign).not.toHaveBeenCalled();
  });

  it("finds a roster card's site by name and client, never by an id from the model", async () => {
    const { store, calls } = fakeStore();
    const cap = findCapability("roster.copy_last_week")!;
    const byId = await proposeCard(
      ctx("ops_manager", db()),
      cap,
      { siteId: L25_SITE, weekStart: "2026-12-07" },
      store,
    );
    expect(byId.ok).toBe(false);
    const unknown = await proposeCard(
      ctx("ops_manager", db()),
      cap,
      { site: "Ikeja Mall", weekStart: "2026-12-07" },
      store,
    );
    expect(unknown).toEqual({ ok: false, refusal: "No open site called Ikeja Mall was found." });
    expect(calls).toEqual([]);
    const found = await proposeCard(
      ctx("ops_manager", db()),
      cap,
      { site: "Apapa Warehouse 1", weekStart: "2026-12-07" },
      store,
    );
    expect(found.ok).toBe(true);
    expect((calls[0]!.args as { input: Row }).input).toMatchObject({
      siteId: L25_SITE,
      weekStart: "2026-12-07",
    });
    expect(l25.rowKeys).toHaveBeenCalledWith(expect.anything(), ORG, L25_SITE, "2026-12-07");
  });

  it("rosters an office for HR, and never a client's site HR doesn't roster (slice HO.2)", async () => {
    const OFFICE = "00000000-0000-4000-8000-0000000000f9";
    const officeDb = () =>
      fakeDb({
        clients: [CLIENT_ROW],
        ...L25_TABLES,
        sites: [
          ...L25_TABLES.sites!,
          { id: OFFICE, name: "Head office", client_id: null, status: "active" },
        ],
      });
    l25.rosterSites.mockResolvedValueOnce([
      {
        id: OFFICE,
        name: "Head office",
        clientName: "",
        archived: false,
        kind: "office",
        scope: "office",
      },
    ]);
    const { store, calls } = fakeStore();
    const cap = findCapability("roster.copy_last_week")!;
    const refused = await proposeCard(
      ctx("hr", officeDb()),
      cap,
      { site: "Apapa Warehouse 1", weekStart: "2026-12-07" },
      store,
    );
    expect(refused).toEqual({
      ok: false,
      refusal: "You don't plan the rota for Apapa Warehouse 1. Ask your operations manager.",
    });
    expect(calls).toEqual([]);
    l25.rosterSites.mockResolvedValueOnce([
      {
        id: OFFICE,
        name: "Head office",
        clientName: "",
        archived: false,
        kind: "office",
        scope: "office",
      },
    ]);
    const office = await proposeCard(
      ctx("hr", officeDb()),
      cap,
      { site: "Head office", client: "office", weekStart: "2026-12-07" },
      store,
    );
    expect(office.ok).toBe(true);
    expect((calls[0]!.args as { input: Row }).input).toMatchObject({
      siteId: OFFICE,
      weekStart: "2026-12-07",
    });
    expect(JSON.stringify(office)).toContain("Head office · Your office");
  });

  it("a line manager's copy card counts people outside their team, never names them (HO.2)", async () => {
    const OFFICE = "00000000-0000-4000-8000-0000000000f9";
    const officeDb = () =>
      fakeDb({
        clients: [CLIENT_ROW],
        ...L25_TABLES,
        sites: [
          ...L25_TABLES.sites!,
          { id: OFFICE, name: "Head office", client_id: null, status: "active" },
        ],
      });
    const teamOffice = [
      {
        id: OFFICE,
        name: "Head office",
        clientName: "",
        archived: false,
        kind: "office",
        scope: "team",
      },
    ];
    l25.rosterSites.mockResolvedValueOnce(teamOffice);
    l25.copyWeek.mockResolvedValueOnce({
      weekStart: "2026-12-07",
      source: 5,
      copied: 3,
      already: 0,
      skipped: [],
      outsideTeam: 2,
      dryRun: true,
    });
    const { store } = fakeStore();
    const cap = findCapability("roster.copy_last_week")!;
    const out = await proposeCard(
      ctx("line_manager", officeDb()),
      cap,
      { site: "Head office", client: "office", weekStart: "2026-12-07" },
      store,
    );
    expect(out.ok).toBe(true);
    const text = JSON.stringify(out);
    expect(text).toContain("2 shifts of people outside your team not copied, ask HR");
    expect(text).not.toContain("Bisi");
    l25.rosterSites.mockResolvedValueOnce(teamOffice);
    l25.copyWeek.mockResolvedValueOnce({
      weekStart: "2026-12-07",
      source: 2,
      copied: 0,
      already: 0,
      skipped: [],
      outsideTeam: 2,
      dryRun: true,
    });
    const none = await proposeCard(
      ctx("line_manager", officeDb()),
      cap,
      { site: "Head office", client: "office", weekStart: "2026-12-07" },
      store,
    );
    expect(JSON.stringify(none)).toContain("outside your team");
    expect(JSON.stringify(none)).not.toContain("Bisi");
  });

  it("one person's mapping is refused for someone at more than one site", async () => {
    l25.directory.mockResolvedValue({
      everyone: [{ ...l25.people[0]!, siteIds: [L25_SITE, P1] }, ...l25.people.slice(1)],
      departments: [],
    });
    const { store, calls } = fakeStore();
    const out = await proposeCard(
      ctx("owner", db()),
      findCapability("people.save_mapping")!,
      { person: "Bisi Ade", lineManager: "Kola Adebayo" },
      store,
    );
    expect(out).toEqual({
      ok: false,
      refusal: "Bisi Ade is at more than one site. Make this change on the People screen.",
    });
    expect(calls).toEqual([]);
  });

  it("a roster card refuses when there is nothing to copy or publish", async () => {
    l25.copyWeek.mockResolvedValueOnce({
      weekStart: "2026-12-07",
      source: 0,
      copied: 0,
      already: 0,
      skipped: [],
      outsideTeam: 0,
      dryRun: true,
    });
    const { store, calls } = fakeStore();
    const copy = await proposeCard(
      ctx("ops_manager", db()),
      findCapability("roster.copy_last_week")!,
      { site: "Apapa Warehouse 1", weekStart: "2026-12-07" },
      store,
    );
    expect(copy.ok).toBe(false);
    l25.publishWeek.mockResolvedValueOnce({ ...(await l25.publishWeek()), nothingChanged: true });
    const publish = await proposeCard(
      ctx("ops_manager", db()),
      findCapability("roster.publish")!,
      { site: "Apapa Warehouse 1", weekStart: "2026-12-07" },
      store,
    );
    expect(publish.ok).toBe(false);
    expect(calls).toEqual([]);
  });

  it("adds the notices' sentence after a publish, and a failed notice doesn't fail the change", async () => {
    const input = { siteId: L25_SITE, weekStart: "2026-12-07", [PIN_KEY]: PIN_1 };
    const published = { version: 2, organisationId: ORG };
    const run: ConfirmDeps["run"] = async () => published;
    l25.followPublish.mockResolvedValueOnce("1 person told.");
    const told = await confirmCard(session, token, {
      store: takes("roster.publish", input).store,
      run,
    });
    expect(told).toMatchObject({ ok: true, message: "Published version 2. 1 person told." });
    // The one follow hook gets the saved result and the confirming session.
    expect(l25.followPublish).toHaveBeenCalledWith(published, session);

    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    l25.followPublish.mockRejectedValueOnce(new TypeError("Resend is down for bisi@example.com"));
    const failed = await confirmCard(session, token, {
      store: takes("roster.publish", input).store,
      run,
    });
    expect(failed).toMatchObject({ ok: true, message: "Published version 2." });
    expect(quiet).toHaveBeenCalledWith("lira.card_follow_failed: roster.publish TypeError");
    quiet.mockRestore();
  });
});

describe("credentials.remind (slice L2.16)", () => {
  const remind = findCapability("credentials.remind")!;

  it("lists each certificate by name, type and expiry, and the words used", async () => {
    const { store } = fakeStore();
    const out = await proposeCard(
      ctx("hr", fakeDb(certificateTables())),
      remind,
      { window: "this month", names: "Bisi Ade" },
      store,
    );
    expect(out).toMatchObject({ ok: true });
    if (!out.ok) return;
    expect(out.card.changes).toEqual(
      expect.arrayContaining([
        { label: "Bisi Ade", after: expect.stringContaining("Guard licence") },
        { label: "When", after: "this month" },
        { label: "Only", after: "Bisi Ade" },
      ]),
    );
    // The number's last four never reach the card or the model.
    expect(JSON.stringify(out)).not.toContain("0442");
  });

  it("refuses ids from the model, and a role that doesn't manage certificates", async () => {
    const { store } = fakeStore();
    const withIds = await proposeCard(
      ctx("owner", fakeDb(certificateTables())),
      remind,
      { certificateIds: CERT_ID },
      store,
    );
    expect(withIds).toMatchObject({ ok: false });
    const finance = await proposeCard(
      ctx("finance", fakeDb(certificateTables())),
      remind,
      { window: "this month" },
      store,
    );
    expect(finance).toMatchObject({ ok: false });
  });

  it("leaves off anyone reminded in the last 7 days, and a name with nothing due", async () => {
    const { store } = fakeStore();
    const tables = certificateTables();
    tables.certificate_reminders = [
      { certificate_id: CERT_ID, created_at: new Date(Date.now() - 86_400_000).toISOString() },
    ];
    const recent = await proposeCard(ctx("owner", fakeDb(tables)), remind, {}, store);
    expect(!recent.ok && recent.refusal).toContain("reminded in the last 7 days");
    const nobody = await proposeCard(
      ctx("owner", fakeDb(certificateTables())),
      remind,
      { names: "Musa Bello" },
      store,
    );
    expect(!nobody.ok && nobody.refusal).toContain("Musa Bello has no certificate expiring");
  });
});

describe("checklists.mark (slice 2.3)", () => {
  const mark = findCapability("checklists.mark")!;
  const ask = async (
    input: Record<string, string>,
    tables = checklistTables(),
    role: Parameters<typeof ctx>[0] = "hr",
  ) => {
    const { store, calls } = fakeStore();
    const out = await proposeCard(ctx(role, fakeDb(tables)), mark, input, store);
    return { out, issued: calls.find((c) => c.op === "issue")?.args as { input: unknown } };
  };

  it("shows the person, the task found and what will be said of it", async () => {
    const { out, issued } = await ask({ person: "bisi ade", task: "uniform", what: "done" });
    expect(out).toMatchObject({ ok: true });
    if (!out.ok) return;
    expect(out.card.changes).toEqual(
      expect.arrayContaining([
        { label: "Person", after: "Bisi Ade" },
        { label: "Task", after: "Give a uniform · due 27 Dec 2026" },
        { label: "Now", after: "Done" },
      ]),
    );
    expect(issued.input).toMatchObject({ taskId: TASK_ID, mark: "done" });
  });

  it("needs a reason to skip, and never ticks what the app ticks", async () => {
    const no = await ask({ person: "Bisi Ade", task: "uniform", what: "not needed" });
    expect(!no.out.ok && no.out.refusal).toContain("Say why");
    const yes = await ask({
      person: "Bisi Ade",
      task: "uniform",
      what: "not needed",
      reason: "Works from home",
    });
    expect(yes.issued.input).toMatchObject({ mark: "skip", note: "Works from home" });
    const bank = await ask({ person: "Bisi Ade", task: "bank details", what: "done" });
    expect(!bank.out.ok && bank.out.refusal).toContain("The app ticks");
  });

  it("refuses an id from the model, an unknown task, somebody else's task, and while it is off", async () => {
    expect((await ask({ taskId: TASK_ID })).out.ok).toBe(false);
    const unknown = await ask({ person: "Bisi Ade", task: "Order a laptop", what: "done" });
    expect(!unknown.out.ok && unknown.out.refusal).toContain("isn't one of Bisi Ade's open tasks");
    const theirs = await ask(
      { person: "Bisi Ade", task: "uniform", what: "done" },
      checklistTables({ canTick: false }),
      "ops_manager",
    );
    expect(!theirs.out.ok && theirs.out.refusal).toContain("somebody else's");
    const off = await ask(
      { person: "Bisi Ade", task: "uniform", what: "done" },
      checklistTables({ on: false }),
    );
    expect(!off.out.ok && off.out.refusal).toContain("switched off");
  });
});

describe("letters.remind (slice 2.2a)", () => {
  const remind = findCapability("letters.remind")!;

  it("lists each person with the letter and its date, and the words used", async () => {
    const { store, calls } = fakeStore();
    const out = await proposeCard(
      ctx("hr", fakeDb(letterTables())),
      remind,
      { letter: "leave policy", names: "Bisi Ade" },
      store,
    );
    expect(out).toMatchObject({ ok: true });
    if (!out.ok) return;
    expect(out.card.changes).toEqual(
      expect.arrayContaining([
        { label: "Bisi Ade", after: "Leave policy · answer by 28 Dec 2026" },
        { label: "Letter", after: "leave policy" },
        { label: "Only", after: "Bisi Ade" },
      ]),
    );
    const issued = calls.find((c) => c.op === "issue")!.args as { input: Record<string, unknown> };
    expect(issued.input.letterIds).toBe(LETTER_ID);
  });

  it("refuses ids from the model, and roles that don't handle letters", async () => {
    const { store } = fakeStore();
    const ids = await proposeCard(
      ctx("owner", fakeDb(letterTables())),
      remind,
      { letterIds: LETTER_ID },
      store,
    );
    expect(ids).toMatchObject({ ok: false });
    for (const role of ["finance", "line_manager"] as const) {
      const out = await proposeCard(ctx(role, fakeDb(letterTables())), remind, {}, store);
      expect(out, role).toMatchObject({ ok: false });
    }
  });

  it("says so when everybody was told lately, for an unknown name, and while Letters is off", async () => {
    const { store } = fakeStore();
    const lately = await proposeCard(ctx("hr", fakeDb(letterTables(false))), remind, {}, store);
    expect(!lately.ok && lately.refusal).toContain("told in the last 3 days");
    const nobody = await proposeCard(
      ctx("hr", fakeDb(letterTables())),
      remind,
      { names: "Musa Bello" },
      store,
    );
    expect(!nobody.ok && nobody.refusal).toContain("Musa Bello has no letter waiting");
    const off = letterTables();
    off.organisations = [{ id: ORG, people_enabled: true, letters_enabled: false }];
    const switched = await proposeCard(ctx("hr", fakeDb(off)), remind, {}, store);
    expect(!switched.ok && switched.refusal).toContain("switched off");
  });
});

describe("probation.confirm (slice L2.18)", () => {
  const confirm = findCapability("probation.confirm")!;
  const PROBATION = "00000000-0000-4000-8000-0000000018a1";
  function tables(extra: Record<string, Row[]> = {}): Record<string, Row[]> {
    return {
      organisations: [{ id: ORG }],
      memberships: [{ worker_id: null, role: "hr" }],
      workers: [
        {
          id: l25.W1,
          first_name: "Bisi",
          last_name: "Ade",
          staff_id: "CS-0001",
          job_title: "Guard",
          status: "active",
        },
      ],
      worker_probations: [
        {
          id: PROBATION,
          worker_id: l25.W1,
          starts_on: "2026-10-01",
          ends_on: "2026-12-31",
          months: 3,
        },
      ],
      probation_decisions: [],
      ...extra,
    };
  }

  beforeEach(() => mockL25());

  it("shows who, their dates and the status, with the model's name found on the server", async () => {
    const { store, calls } = fakeStore();
    const out = await proposeCard(
      ctx("hr", fakeDb(tables())),
      confirm,
      { person: "Bisi Ade" },
      store,
    );
    expect(out).toMatchObject({ ok: true });
    if (!out.ok) return;
    expect(out.card.summary).toContain("Confirms Bisi Ade (CS-0001) after probation.");
    expect(out.card.changes).toEqual(
      expect.arrayContaining([
        { label: "Employee", after: "Bisi Ade · CS-0001" },
        { label: "Started", after: "1 Oct 2026" },
        expect.objectContaining({ label: "Status", after: "Confirmed" }),
      ]),
    );
    const issued = calls.find((c) => c.op === "issue")!.args as { input: Record<string, unknown> };
    expect(issued.input.workerId).toBe(l25.W1);
  });

  it("refuses ids, ending employment and roles that don't decide probation", async () => {
    const { store } = fakeStore();
    for (const input of [
      { workerId: l25.W1 },
      { person: "Bisi Ade", endDate: "2026-12-31" },
      { person: "Bisi Ade", reason: "Not a fit" },
    ]) {
      const out = await proposeCard(ctx("owner", fakeDb(tables())), confirm, input, store);
      expect(out, JSON.stringify(input)).toMatchObject({ ok: false });
    }
    for (const role of ["admin", "finance", "ops_manager", "line_manager"] as const) {
      const out = await proposeCard(
        ctx(role, fakeDb(tables())),
        confirm,
        { person: "Bisi Ade" },
        store,
      );
      expect(out, role).toMatchObject({ ok: false });
    }
  });

  // One's own probation: loadOwnWorkerIds is mocked empty in this file; the database refuses it
  // (MLPB7, tests/rls/probation.test.ts).
  it("refuses a decided probation and someone with none", async () => {
    const { store } = fakeStore();
    const decided = await proposeCard(
      ctx(
        "hr",
        fakeDb(
          tables({
            probation_decisions: [
              {
                probation_id: PROBATION,
                decision: "confirmed",
                note: null,
                decided_on: "2026-12-01",
              },
            ],
          }),
        ),
      ),
      confirm,
      { person: "Bisi Ade" },
      store,
    );
    expect(decided).toMatchObject({ ok: false });
    const none = await proposeCard(
      ctx("hr", fakeDb(tables({ worker_probations: [] }))),
      confirm,
      { person: "Bisi Ade" },
      store,
    );
    expect(none).toMatchObject({ ok: false });
  });
});
