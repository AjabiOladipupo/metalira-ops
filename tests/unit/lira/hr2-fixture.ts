/**
 * Rows for the RP.HR-2 cards (docs/LIRA.md "What RP.HR-2 built"): a made-up company's calendar,
 * pay runs, leave types and staff IDs, as the loaders in src/server/capabilities/hr2-card-data.ts
 * give them. Shared by tests/unit/lira/cards.test.ts and tests/unit/lira/hr2-cards.test.ts. The
 * people match the L2.5 sample directory (Bisi Ade CS-0001, Tunde Bakare CS-0002). All fake.
 */
import type {
  CalendarState,
  DateEffects,
  LeaveSetupState,
  LeaveTypeEffects,
  PayState,
  StaffIdCorrectionRow,
  StaffIdState,
  RunsWaiting,
  WorkWeekEffects,
} from "@/server/capabilities/hr2-card-data";
import type { LeaveTypeRow } from "@/server/people/leave-setup-data";
import type {
  EntitlementChangeResult,
  HolidayCopyResult,
  PresetResult,
} from "@/server/people/leave-setup-data";
import type { CorrectionPreview } from "@/server/workforce/timesheet-approval";

export const HR2_IDS = {
  bisi: "00000000-0000-4000-8000-0000000000b1",
  tunde: "00000000-0000-4000-8000-0000000000b2",
  correction: "00000000-0000-4000-8000-0000000002c1",
  holiday: "00000000-0000-4000-8000-0000000002d1",
  annual: "00000000-0000-4000-8000-0000000000da",
  sick: "00000000-0000-4000-8000-0000000002db",
  version: "00000000-0000-4000-8000-0000000002dc",
  line: "00000000-0000-4000-8000-0000000000e7",
  punchIn: "00000000-0000-4000-8000-0000000002e1",
} as const;

/** The person asking in the tests. */
export const HR2_USER = "u1";

export function hr2Calendar(over: Partial<CalendarState> = {}): CalendarState {
  return {
    today: "2026-12-04",
    workDays: [1, 2, 3, 4, 5],
    payCycleStartDay: 20,
    timeZone: "Africa/Lagos",
    ...over,
  };
}

export function hr2Pay(over: Partial<PayState> = {}): PayState {
  return {
    periods: [{ start: "2026-11-20", end: "2026-12-19" }],
    posted: [],
    locked: [],
    drafts: 0,
    ...over,
  };
}

export function hr2StaffId(over: Partial<StaffIdState> = {}): StaffIdState {
  return {
    workerId: HR2_IDS.bisi,
    name: "Bisi Ade",
    staffId: "CS-0001",
    status: "active",
    pending: null,
    ...over,
  };
}

export function hr2Correction(over: Partial<StaffIdCorrectionRow> = {}): StaffIdCorrectionRow {
  return {
    id: HR2_IDS.correction,
    workerId: HR2_IDS.tunde,
    name: "Tunde Bakare",
    oldStaffId: "CS-0002",
    newStaffId: "CS-0020",
    status: "pending",
    requestedBy: HR2_USER,
    ...over,
  };
}

export function hr2Type(over: Partial<LeaveTypeRow> = {}): LeaveTypeRow {
  return {
    id: HR2_IDS.annual,
    code: "annual",
    name: "Annual leave",
    counting: "working_days",
    paid: true,
    needsCertificate: false,
    minServiceMonths: 12,
    preset: null,
    sourceLabel: null,
    status: "active",
    versions: [
      {
        id: HR2_IDS.version,
        effectiveFrom: "2026-01-01",
        effectiveTo: null,
        daysPerYear: 15,
        carryOverCapDays: null,
        payPercent: 100,
        payMinServiceMonths: null,
      },
    ],
    ...over,
  };
}

export function hr2Setup(types: LeaveTypeRow[] = [hr2Type()]): LeaveSetupState {
  return { today: "2026-12-04", types };
}

export const HR2_HOLIDAYS_2026 = [
  { id: HR2_IDS.holiday, date: "2026-10-01", name: "Independence Day" },
  { id: "00000000-0000-4000-8000-0000000002d2", date: "2026-12-25", name: "Christmas Day" },
];

export function hr2Entitlement(
  over: Partial<EntitlementChangeResult> = {},
): EntitlementChangeResult {
  return {
    leaveTypeId: HR2_IDS.annual,
    name: "Annual leave",
    effectiveFrom: "2027-01-01",
    first: false,
    unchanged: false,
    before: { daysPerYear: 15, carryOverCapDays: null, payPercent: 100, payMinServiceMonths: null },
    after: { daysPerYear: 20, carryOverCapDays: 5, payPercent: 50, payMinServiceMonths: 6 },
    replaces: [],
    ...over,
  };
}

export function hr2Preset(over: Partial<PresetResult> = {}): PresetResult {
  return {
    preset: "A",
    effectiveFrom: "2027-01-01",
    dryRun: true,
    types: [
      {
        code: "sick",
        name: "Sick leave",
        action: "create",
        detailsChanged: false,
        before: null,
        after: {
          daysPerYear: 12,
          carryOverCapDays: null,
          payPercent: 100,
          payMinServiceMonths: null,
          counting: "working_days",
          effectiveFrom: "2026-01-01",
        },
      },
      {
        code: "annual",
        name: "Annual leave",
        action: "version",
        detailsChanged: false,
        before: {
          daysPerYear: 15,
          carryOverCapDays: null,
          payPercent: 100,
          payMinServiceMonths: null,
        },
        after: {
          daysPerYear: 20,
          carryOverCapDays: null,
          payPercent: 100,
          payMinServiceMonths: null,
          counting: "working_days",
          effectiveFrom: "2027-01-01",
        },
      },
    ],
    kept: [],
    ...over,
  };
}

export function hr2Copy(over: Partial<HolidayCopyResult> = {}): HolidayCopyResult {
  return {
    fromYear: 2026,
    toYear: 2027,
    dryRun: true,
    copied: [
      { date: "2027-10-01", name: "Independence Day" },
      { date: "2027-12-25", name: "Christmas Day" },
    ],
    skipped: [],
    ...over,
  };
}

export function hr2CorrectionDryRun(over: Partial<CorrectionPreview> = {}): CorrectionPreview {
  return {
    lineId: HR2_IDS.line,
    current: { workedMinutes: 695, otMinutes: 0, exceptions: ["late"] },
    next: { workedMinutes: 755, otMinutes: 0, exceptions: ["late"] },
    ...over,
  };
}

/**
 * The loaders' answers: an open pay period, nothing paid or in review, one annual leave type, and
 * a staff ID correction for Tunde Bakare raised by `user`.
 */
export function hr2Loaders(user: string = HR2_USER) {
  return {
    loadStaffIdState: async (_c: unknown, id: string) =>
      id === HR2_IDS.tunde
        ? hr2StaffId({
            workerId: HR2_IDS.tunde,
            name: "Tunde Bakare",
            staffId: "CS-0002",
            pending: {
              id: HR2_IDS.correction,
              oldStaffId: "CS-0002",
              newStaffId: "CS-0020",
              requestedBy: user,
              createdAt: "2026-12-02T09:00:00Z",
            },
          })
        : hr2StaffId(),
    loadStaffIdCorrection: async () => hr2Correction({ requestedBy: user }),
    loadCalendarState: async () => hr2Calendar(),
    loadHolidayOn: async (_c: unknown, date: string) =>
      HR2_HOLIDAYS_2026.find((h) => h.date === date) ?? null,
    loadHoliday: async (_c: unknown, id: string) => {
      const h = HR2_HOLIDAYS_2026.find((x) => x.id === id);
      return h ? { ...h, removed: false } : null;
    },
    loadYearHolidays: async (_c: unknown, year: number) => (year === 2026 ? HR2_HOLIDAYS_2026 : []),
    loadPayState: async () => hr2Pay() as PayState | string,
    loadDateEffects: async () =>
      ({ workedDays: 3, approvedDays: 1, leaveRequests: 2 }) as DateEffects | null,
    loadWorkWeekEffects: async () =>
      ({ followers: 4, unrosteredDays: 2, leaveRequests: 1 }) as WorkWeekEffects | null,
    loadLeaveSetupState: async () => hr2Setup(),
    loadLeaveTypeEffects: async () =>
      ({ activeWorkers: 40, waiting: 2, approvedFrom: 3 }) as LeaveTypeEffects | null,
    loadHolidayCopy: async () => hr2Copy(),
    loadEntitlementDryRun: async () => hr2Entitlement(),
    loadPresetDryRun: async () => hr2Preset(),
    loadCorrectionDryRun: async () => hr2CorrectionDryRun(),
    loadRunsWaiting: async () => ({ locked: [], drafts: [] }) as RunsWaiting | string,
  };
}

export type Hr2Loaders = ReturnType<typeof hr2Loaders>;
