import "server-only";

import type { BusinessType, Modules } from "@/lib/modules";
import type { MyTeamSummary } from "@/lib/my-team";
import type { loadAgeingSummary } from "@/server/business/collections/ageing-data";
import type { loadPaymentsSummary } from "@/server/business/collections/payments-data";
import type { loadStatementSummary } from "@/server/business/collections/statements-data";
import type { loadInvoiceSummary } from "@/server/business/invoicing/invoices-data";
import {
  INTEGRITY_FRAMING,
  MINIMUM_WAGE_BASIS,
  MINIMUM_WAGE_BASIS_STATUS,
  type IntegrityChecks,
  type MinimumWageCheck,
  type PayrollReadiness,
} from "@/lib/payroll/checks";
import { VARIANCE_NOTE, type RunVariance } from "@/server/payroll/checks";
import type { PayInputsSummary } from "@/server/payroll/inputs";
import type { RemittanceSummary } from "@/server/payroll/remittance-data";
import type { TeamSummary } from "@/server/people/team";
import type { TodayPunchSummary } from "@/server/workforce/clock-data";

/**
 * Five mixed-sector fixture companies for Lira's acceptance suite (docs/LIRA.md "Stage 2 plan",
 * L2.1): a hospital with nurses on ward shifts, a retailer with outlets, a delivery firm with
 * riders, a construction firm with crews and a digital freelancer. Each has its business type,
 * its module switches and what its summary reads return, typed against the real loaders so a
 * changed read shape fails `pnpm typecheck` here.
 *
 * Every read result is aggregates only: counts, dates, totals in kobo, and (for ageing) client
 * company names with invoice numbers. No worker names, contact details, NINs, BVNs, RSA PINs or
 * account numbers, as the reads themselves return none. The data is invented.
 *
 * A recording in `fixtures/lira/recordings/sector-*.json` names its company with `"company"`;
 * the replay takes the company's name, switches and business type from here and the read
 * results from `reads` (a recording's own `toolResults` win).
 */

type Loaded<F extends (...args: never[]) => Promise<unknown>> = Awaited<ReturnType<F>>;

/** What each read the sector fixtures use returns, as the loader's own type. */
export interface SectorReads {
  "team.summary"?: TeamSummary;
  "team.board_summary"?: MyTeamSummary;
  "attendance.today_summary"?: TodayPunchSummary;
  "payroll.inputs"?: PayInputsSummary;
  "payroll.remittances_summary"?: RemittanceSummary;
  // L2.4: payroll checks (docs/LIRA.md decisions 14, 15, 16 and 23).
  "payroll.readiness"?: PayrollReadiness;
  "payroll.minimum_wage_check"?: MinimumWageCheck;
  "payroll.integrity_checks"?: IntegrityChecks;
  "payroll.run_variance"?: RunVariance;
  "payments.summary"?: Loaded<typeof loadPaymentsSummary>;
  "statements.summary"?: Loaded<typeof loadStatementSummary>;
  "invoices.summary"?: Loaded<typeof loadInvoiceSummary>;
  "ageing.summary"?: Loaded<typeof loadAgeingSummary>;
}

export interface FixtureCompany {
  id: string;
  name: string;
  sector: string;
  businessType: BusinessType;
  modules: Modules;
  /** The fixture file in `fixtures/lira/` whose questions this company asks. */
  fixtureFile: string;
  reads: SectorReads;
}

const NO_FLAGS: TodayPunchSummary["byFlag"] = {
  outside: 0,
  near: 0,
  no_location: 0,
  no_shift: 0,
  late: 0,
  early_out: 0,
  no_selfie: 0,
  clock_drift: 0,
  delayed: 0,
  late_sync: 0,
  time_unverified: 0,
  double_in: 0,
  out_without_in: 0,
  no_geofence: 0,
};

const NO_WAITING = { exact: 0, high: 0, medium: 0, low: 0, amount_only: 0, none: 0 };

const EMPTY_BUCKET = (label: string) => ({ label, invoices: 0, totalKobo: "0", oldest: [] });

export const FIXTURE_COMPANIES: readonly FixtureCompany[] = [
  {
    id: "hospital",
    name: "Lagoon Specialist Hospital",
    sector: "Hospital: nurses and care assistants on day and night shifts across three wards.",
    businessType: "workforce",
    modules: { shifts: true, people: true, payroll: true },
    fixtureFile: "sector-hospital.md",
    reads: {
      "team.board_summary": {
        reportees: 14,
        onSite: 9,
        late: 2,
        noShow: 1,
        onLeaveToday: 1,
        offToday: 1,
        minutesThisWeek: 30240,
        leaveToDecide: 2,
        timesheetDaysOpen: 5,
        openQueries: 0,
        overdueQueries: 0,
        openShifts: 3,
      },
      "team.summary": {
        total: 15,
        byStatus: { active: 14, ended: 1 },
        supervisorClockIn: 0,
        noSite: 0,
      },
      "attendance.today_summary": {
        day: "2026-12-01",
        clockIns: 46,
        clockOuts: 31,
        workers: 46,
        byFlag: { ...NO_FLAGS, late: 4, outside: 1 },
      },
      "payroll.inputs": {
        periodStart: "2026-11-01",
        periodEnd: "2026-11-30",
        payDate: "2026-11-28",
        workers: 62,
        monthlyWorkers: 47,
        dailyWorkers: 14,
        hourlyWorkers: 0,
        workersWithoutPayRate: 1,
        approvedDays: 1180,
        workedMinutes: 849600,
        overtimeMinutes: 12600,
        openDays: 7,
        noShowDays: 3,
        approvedLeaveRequests: 6,
        publicHolidays: 0,
        arrearsDays: 0,
      },
      "payroll.remittances_summary": {
        remittances: 12,
        paid: 9,
        partPaid: 0,
        overpaid: 0,
        due: 3,
        overdue: 0,
        pastPenalty: 0,
        provisional: 1,
        voided: 0,
        outstandingKobo: "418750000",
        nextDueDate: "2026-12-10",
      },
      "payroll.readiness": {
        periodStart: "2026-12-01",
        periodEnd: "2026-12-31",
        payDate: "2026-12-28",
        payDateFrom: "period_default",
        workers: 63,
        timesheetDaysPending: 12,
        workersMissingBankDetails: 2,
        workersMissingPayRate: 1,
        workersMissingRsaPin: 3,
        workersMissingTin: 4,
        workersWithoutLineManager: 1,
        joiners: 2,
        leavers: 1,
        run: null,
        anomaliesOpen: null,
        // Slice L2.R: the names behind each count (fake people). Readiness carries no pay.
        people: {
          timesheetDaysPending: {
            people: [
              { name: "Amaka Obi", staffId: "LSH-0112", days: 5 },
              { name: "Tunde Bakare", staffId: "LSH-0087", days: 4 },
              { name: "Zainab Musa", staffId: "LSH-0140", days: 3 },
            ],
            more: 0,
          },
          missingBankDetails: {
            people: [
              { name: "Ifeoma Nwosu", staffId: "LSH-0161" },
              { name: "Musa Garba", staffId: "LSH-0162" },
            ],
            more: 0,
          },
          missingPayRate: { people: [{ name: "Musa Garba", staffId: "LSH-0162" }], more: 0 },
          missingPensionNumber: {
            people: [
              { name: "Femi Adeyemi", staffId: "LSH-0031" },
              { name: "Ifeoma Nwosu", staffId: "LSH-0161" },
              { name: "Musa Garba", staffId: "LSH-0162" },
            ],
            more: 0,
          },
          missingTaxId: {
            people: [
              { name: "Chioma Eze", staffId: "LSH-0054" },
              { name: "Femi Adeyemi", staffId: "LSH-0031" },
              { name: "Ifeoma Nwosu", staffId: "LSH-0161" },
              { name: "Musa Garba", staffId: "LSH-0162" },
            ],
            more: 0,
          },
          withoutLineManager: { people: [{ name: "Musa Garba", staffId: "LSH-0162" }], more: 0 },
          joiners: {
            people: [
              { name: "Ifeoma Nwosu", staffId: "LSH-0161" },
              { name: "Musa Garba", staffId: "LSH-0162" },
            ],
            more: 0,
          },
          leavers: { people: [{ name: "Kelechi Uba", staffId: "LSH-0019" }], more: 0 },
        },
      },
      "payroll.minimum_wage_check": {
        periodStart: "2026-12-01",
        periodEnd: "2026-12-31",
        payDate: "2026-12-28",
        payDateFrom: "period_default",
        ruleSet: {
          title: "NTA 2025 v2",
          effectiveFrom: "2026-01-01",
          saved: true,
          adviserConfirmed: true,
          sourceNote: null,
          sourceNoteMissing: true,
        },
        floorMonthlyKobo: 7_000_000n,
        // Slice LW.1: ₦70,000 ÷ 22 and × 12 ÷ 2,080, rounded half up.
        floorPerDayKobo: 318_182n,
        floorPerHourKobo: 40_385n,
        basis: MINIMUM_WAGE_BASIS,
        basisStatus: MINIMUM_WAGE_BASIS_STATUS,
        workers: 63,
        monthlyCompared: 47,
        monthlyBelowFloor: 2,
        monthlyAtOrAboveFloor: 45,
        dailyCompared: 12,
        dailyBelowFloor: 0,
        hourlyCompared: 3,
        hourlyBelowFloor: 0,
        dailyOrHourlyNotCompared: 0,
        noPayRate: 1,
        // Slice L2.R: names with pay, as owner, HR and Finance (who see pay on screen) get it.
        belowFloor: {
          people: [
            {
              name: "Blessing Okafor",
              staffId: "LSH-0098",
              payType: "monthly",
              monthlyPayKobo: 6_000_000n,
            },
            {
              name: "Sani Bello",
              staffId: "LSH-0121",
              payType: "monthly",
              monthlyPayKobo: 6_500_000n,
            },
          ],
          more: 0,
        },
        payShown: true,
      },
      "payroll.integrity_checks": {
        framing: INTEGRITY_FRAMING,
        run: {
          periodStart: "2026-11-01",
          periodEnd: "2026-11-30",
          payDate: "2026-11-28",
          status: "review",
        },
        paidWorkers: 61,
        paidWithZeroApprovedDays: 2,
        sharedAccounts: { workers: 2, accounts: 1, noBankDetails: 0, unreadable: 0 },
        neverSignedInToWorkerApp: 5,
        workerAppUnused: false,
        withoutLineManager: 1,
        people: {
          paidWithZeroApprovedDays: {
            people: [
              { name: "Grace Ojo", staffId: "LSH-0077", netPayKobo: 9_250_000n },
              { name: "Peter Udo", staffId: "LSH-0103", netPayKobo: 8_400_000n },
            ],
            more: 0,
          },
          sharedAccountGroups: {
            groups: [
              {
                size: 2,
                people: [
                  { name: "Grace Ojo", staffId: "LSH-0077" },
                  { name: "Peter Udo", staffId: "LSH-0103" },
                ],
                more: 0,
              },
            ],
            more: 0,
          },
          withoutLineManager: { people: [{ name: "Musa Garba", staffId: "LSH-0162" }], more: 0 },
          neverSignedIn: {
            people: [
              { name: "Amaka Obi", staffId: "LSH-0142" },
              { name: "Ifeoma Nwosu", staffId: "LSH-0161" },
              { name: "Kemi Adeleke", staffId: "LSH-0140" },
              { name: "Sani Bello", staffId: "LSH-0143" },
              { name: "Tunde Bakare", staffId: "LSH-0141" },
            ],
            more: 0,
          },
        },
        payShown: true,
      },
      "payroll.run_variance": {
        note: VARIANCE_NOTE,
        run: {
          periodStart: "2026-11-01",
          periodEnd: "2026-11-30",
          payDate: "2026-11-28",
          status: "review",
          needsRecalculation: false,
        },
        previous: {
          periodStart: "2026-10-01",
          periodEnd: "2026-10-31",
          payDate: "2026-10-28",
          status: "released",
        },
        headcount: { before: 58, after: 61, joined: 4, left: 1, inBoth: 57 },
        totals: {
          gross: { beforeKobo: 1_160_000_000n, afterKobo: 1_241_250_000n, percent: 7 },
          paye: { beforeKobo: 52_000_000n, afterKobo: 56_150_000n, percent: 8 },
          pensionEmployee: { beforeKobo: 80_000_000n, afterKobo: 85_200_000n, percent: 7 },
          housingFund: { beforeKobo: 0n, afterKobo: 0n, percent: 0 },
          otherDeductions: { beforeKobo: 0n, afterKobo: 0n, percent: 0 },
          net: { beforeKobo: 1_028_000_000n, afterKobo: 1_099_900_000n, percent: 7 },
          pensionEmployer: { beforeKobo: 104_400_000n, afterKobo: 110_337_500n, percent: 6 },
          nsitf: { beforeKobo: 11_600_000n, afterKobo: 12_412_500n, percent: 7 },
          itf: { beforeKobo: 0n, afterKobo: 0n, percent: 0 },
          employerCost: { beforeKobo: 1_276_000_000n, afterKobo: 1_364_000_000n, percent: 7 },
        },
        totalsReason: null,
        inputs: {
          approvedDays: { before: 1102, after: 1180 },
          workedMinutes: { before: 793440, after: 849600 },
          overtimeMinutes: { before: 6000, after: 12600 },
          noShowDays: { before: 4, after: 3 },
          approvedLeaveRequests: { before: 9, after: 6 },
          publicHolidays: { before: 1, after: 0 },
          arrearsDays: { before: 0, after: 0 },
        },
        adjustments: {
          earnings: { before: 3, after: 5 },
          deductions: { before: 1, after: 1 },
          workers: { before: 4, after: 5 },
        },
        runWarnings: { firstPay: 4, finalPay: 1, netChangedOver10Percent: 6 },
        ruleSet: { before: "NTA 2025 v2", after: "NTA 2025 v2", changed: false, figures: [] },
        people: {
          joined: {
            people: [
              { name: "Adaeze Okeke", staffId: "LSH-0150", netPayKobo: 17_000_000n },
              { name: "Bola Ahmed", staffId: "LSH-0151", netPayKobo: 15_500_000n },
              { name: "Chinedu Ibe", staffId: "LSH-0152", netPayKobo: 16_200_000n },
              { name: "Hauwa Sule", staffId: "LSH-0153", netPayKobo: 14_800_000n },
            ],
            more: 0,
          },
          left: {
            people: [{ name: "Kelechi Uba", staffId: "LSH-0019", netPayKobo: 18_100_000n }],
            more: 0,
          },
          netChangedOver10Percent: { people: [], more: 6 },
        },
        payShown: true,
      },
    },
  },
  {
    id: "retail",
    name: "Kudi Mart",
    sector:
      "Retailer: cashiers and stock staff on shifts across six outlets; payroll run elsewhere.",
    businessType: "workforce",
    modules: { shifts: true, people: true, payroll: false },
    fixtureFile: "sector-retail.md",
    reads: {
      "attendance.today_summary": {
        day: "2026-12-01",
        clockIns: 38,
        clockOuts: 12,
        workers: 38,
        byFlag: { ...NO_FLAGS, late: 5 },
      },
      "team.board_summary": {
        reportees: 7,
        onSite: 5,
        late: 1,
        noShow: 0,
        onLeaveToday: 0,
        offToday: 1,
        minutesThisWeek: 12600,
        leaveToDecide: 0,
        timesheetDaysOpen: 2,
        openQueries: 0,
        overdueQueries: 0,
        openShifts: 1,
      },
      "invoices.summary": {
        drafts: 1,
        draftTotalKobo: "96750000",
        postedThisMonth: 0,
        postedThisMonthKobo: "0",
        overdue: 2,
        overdueKobo: "215000000",
        paid: 9,
        outstandingKobo: "340000000",
        latestNumber: "KM-0031",
      },
      "payments.summary": {
        openInvoices: 3,
        outstandingKobo: "340000000",
        overdueInvoices: 2,
        overdueKobo: "215000000",
        paidInvoices: 9,
        whtVariances: 0,
        paymentsConfirmed: 11,
        paymentsConfirmedAutomatically: 8,
        paymentsKobo: "1262500000",
        cameIn: {
          month: "2026-12",
          paymentsConfirmed: 1,
          paymentsConfirmedAutomatically: 1,
          paymentsKobo: "85000000",
        },
        waitingByLevel: { ...NO_WAITING, exact: 1 },
      },
    },
  },
  {
    id: "riders",
    name: "SwiftDrop Logistics",
    sector: "Delivery firm: dispatch riders working from four hubs, clocking in on the worker app.",
    businessType: "workforce",
    modules: { shifts: true, people: true, payroll: true },
    fixtureFile: "sector-riders.md",
    reads: {
      "attendance.today_summary": {
        day: "2026-12-01",
        clockIns: 84,
        clockOuts: 20,
        workers: 84,
        byFlag: { ...NO_FLAGS, late: 9, outside: 3, no_location: 2 },
      },
      "team.board_summary": {
        reportees: 22,
        onSite: 18,
        late: 2,
        noShow: 1,
        onLeaveToday: 1,
        offToday: 0,
        minutesThisWeek: 40320,
        leaveToDecide: 1,
        timesheetDaysOpen: 4,
        openQueries: 1,
        overdueQueries: 0,
        openShifts: 2,
      },
      "payments.summary": {
        openInvoices: 7,
        outstandingKobo: "865000000",
        overdueInvoices: 3,
        overdueKobo: "312000000",
        paidInvoices: 41,
        whtVariances: 1,
        paymentsConfirmed: 44,
        paymentsConfirmedAutomatically: 30,
        paymentsKobo: "4875000000",
        cameIn: {
          month: "2026-12",
          paymentsConfirmed: 2,
          paymentsConfirmedAutomatically: 1,
          paymentsKobo: "96000000",
        },
        waitingByLevel: { ...NO_WAITING, exact: 2, high: 3, medium: 1 },
      },
      "statements.summary": {
        imports: 5,
        lastImportedAt: "2026-11-30T09:14:00+00:00",
        linesNew: 6,
        suspectedDuplicates: 0,
        ignored: 2,
      },
      "payroll.remittances_summary": {
        remittances: 20,
        paid: 16,
        partPaid: 1,
        overpaid: 0,
        due: 2,
        overdue: 1,
        pastPenalty: 1,
        provisional: 0,
        voided: 0,
        outstandingKobo: "126400000",
        nextDueDate: "2026-11-21",
      },
    },
  },
  {
    id: "construction",
    name: "Ironbridge Builders",
    sector: "Construction firm: site crews on client projects, paid daily; no rosters or clock-in.",
    businessType: "services",
    modules: { shifts: false, people: true, payroll: true },
    fixtureFile: "sector-construction.md",
    reads: {
      "ageing.summary": {
        today: "2026-12-01",
        outstandingInvoices: 4,
        outstandingKobo: "2450000000",
        overdueInvoices: 2,
        overdueKobo: "1380000000",
        buckets: {
          not_due: {
            label: "Not due yet",
            invoices: 2,
            totalKobo: "1070000000",
            oldest: [
              {
                number: "IB-0111",
                client: "Harbour Point Estates",
                daysPastDue: 0,
                outstandingKobo: "620000000",
              },
              {
                number: "IB-0110",
                client: "Ogun State Schools Board",
                daysPastDue: 0,
                outstandingKobo: "450000000",
              },
            ],
          },
          d1_30: {
            label: "1–30 days",
            invoices: 1,
            totalKobo: "480000000",
            oldest: [
              {
                number: "IB-0107",
                client: "Harbour Point Estates",
                daysPastDue: 18,
                outstandingKobo: "480000000",
              },
            ],
          },
          d31_60: EMPTY_BUCKET("31–60 days"),
          d61_90: {
            label: "61–90 days",
            invoices: 1,
            totalKobo: "900000000",
            oldest: [
              {
                number: "IB-0094",
                client: "Ogun State Schools Board",
                daysPastDue: 74,
                outstandingKobo: "900000000",
              },
            ],
          },
          over_90: EMPTY_BUCKET("Over 90 days"),
        },
        clientsOverdue: [
          { client: "Ogun State Schools Board", overdueInvoices: 1, overdueKobo: "900000000" },
          { client: "Harbour Point Estates", overdueInvoices: 1, overdueKobo: "480000000" },
        ],
      },
      "payroll.inputs": {
        periodStart: "2026-11-01",
        periodEnd: "2026-11-30",
        payDate: "2026-11-28",
        workers: 38,
        monthlyWorkers: 6,
        dailyWorkers: 29,
        hourlyWorkers: 0,
        workersWithoutPayRate: 3,
        approvedDays: 712,
        workedMinutes: 341760,
        overtimeMinutes: 9600,
        openDays: 11,
        noShowDays: 4,
        approvedLeaveRequests: 2,
        publicHolidays: 0,
        arrearsDays: 0,
      },
      "team.summary": {
        total: 12,
        byStatus: { active: 12, ended: 0 },
        supervisorClockIn: 0,
        noSite: 0,
      },
      "invoices.summary": {
        drafts: 2,
        draftTotalKobo: "735000000",
        postedThisMonth: 0,
        postedThisMonthKobo: "0",
        overdue: 2,
        overdueKobo: "1380000000",
        paid: 15,
        outstandingKobo: "2450000000",
        latestNumber: "IB-0111",
      },
    },
  },
  {
    id: "freelancer",
    name: "Ada Okafor Studio",
    sector: "Digital freelancer: a brand designer who invoices clients and has no staff.",
    businessType: "services",
    modules: { shifts: false, people: false, payroll: false },
    fixtureFile: "sector-freelancer.md",
    reads: {
      "ageing.summary": {
        today: "2026-12-01",
        outstandingInvoices: 3,
        outstandingKobo: "112500000",
        overdueInvoices: 2,
        overdueKobo: "67500000",
        buckets: {
          not_due: {
            label: "Not due yet",
            invoices: 1,
            totalKobo: "45000000",
            oldest: [
              {
                number: "AO-0019",
                client: "Bloom Skincare",
                daysPastDue: 0,
                outstandingKobo: "45000000",
              },
            ],
          },
          d1_30: {
            label: "1–30 days",
            invoices: 1,
            totalKobo: "30000000",
            oldest: [
              {
                number: "AO-0017",
                client: "Kola Ventures",
                daysPastDue: 12,
                outstandingKobo: "30000000",
              },
            ],
          },
          d31_60: {
            label: "31–60 days",
            invoices: 1,
            totalKobo: "37500000",
            oldest: [
              {
                number: "AO-0014",
                client: "Tasty Bites Kitchen",
                daysPastDue: 41,
                outstandingKobo: "37500000",
              },
            ],
          },
          d61_90: EMPTY_BUCKET("61–90 days"),
          over_90: EMPTY_BUCKET("Over 90 days"),
        },
        clientsOverdue: [
          { client: "Tasty Bites Kitchen", overdueInvoices: 1, overdueKobo: "37500000" },
          { client: "Kola Ventures", overdueInvoices: 1, overdueKobo: "30000000" },
        ],
      },
      "invoices.summary": {
        drafts: 1,
        draftTotalKobo: "25000000",
        postedThisMonth: 1,
        postedThisMonthKobo: "45000000",
        overdue: 2,
        overdueKobo: "67500000",
        paid: 14,
        outstandingKobo: "112500000",
        latestNumber: "AO-0019",
      },
      "payments.summary": {
        openInvoices: 3,
        outstandingKobo: "112500000",
        overdueInvoices: 2,
        overdueKobo: "67500000",
        paidInvoices: 14,
        whtVariances: 0,
        paymentsConfirmed: 15,
        paymentsConfirmedAutomatically: 12,
        paymentsKobo: "486000000",
        cameIn: {
          month: "2026-12",
          paymentsConfirmed: 1,
          paymentsConfirmedAutomatically: 1,
          paymentsKobo: "15000000",
        },
        waitingByLevel: { ...NO_WAITING, high: 1 },
      },
      "statements.summary": {
        imports: 3,
        lastImportedAt: "2026-11-29T18:02:00+00:00",
        linesNew: 2,
        suspectedDuplicates: 0,
        ignored: 1,
      },
    },
  },
];

export function findFixtureCompany(id: string): FixtureCompany | undefined {
  return FIXTURE_COMPANIES.find((c) => c.id === id);
}

export function companyForFixtureFile(file: string): FixtureCompany | undefined {
  return FIXTURE_COMPANIES.find((c) => c.fixtureFile === file);
}
