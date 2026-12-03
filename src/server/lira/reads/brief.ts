import "server-only";

import { lagosToday } from "@/lib/dates";
import type { LiraLink } from "@/lib/lira";
import type { MyTeamSummary } from "@/lib/my-team";
import type { ReadContext } from "@/server/capabilities/types";
import type { loadInvoiceSummary } from "@/server/business/invoicing/invoices-data";
import type { loadPaymentsSummary } from "@/server/business/collections/payments-data";
import type { summariseQueue } from "@/server/business/invoicing/unbilled";
import type { RunSummary } from "@/server/payroll/run-data";
import type { TodayPunchSummary } from "@/server/workforce/clock-data";
import type { RosterSummary } from "@/server/workforce/roster-data";
import type { TimesheetSummary } from "@/server/workforce/timesheets-data";

import {
  distinctLinks,
  readSection,
  registryLookup,
  screenFor,
  withViewer,
  type CapabilityLookup,
  type CompositeContext,
} from "./context";
import type { BillingReadiness } from "./readiness";

/**
 * `lira.brief`: the daily "what needs me" brief (docs/LIRA.md stage 2 decision 7).
 *
 * One section per part of the app, each from the read that part already has: team, attendance,
 * roster, timesheets, leave, payroll, unbilled, invoices, collections and settings. A section
 * appears only when the person's role can run that read and its part is on (`readSection`).
 * Counts and links only: no names, no amounts.
 */

type Loaded<F extends (...args: never[]) => unknown> = Awaited<ReturnType<F>>;
type Counts = Record<string, number | string | null>;

export interface BriefSection {
  key: string;
  label: string;
  /** Something here waits for someone. */
  needsAttention: boolean;
  counts: Counts;
}

export interface LiraBrief {
  today: string;
  sections: (BriefSection | { key: string; label: string; unavailable: true })[];
  /** Sections with something waiting. */
  needingAttention: number;
  links: LiraLink[];
}

interface SectionSpec<T> {
  key: string;
  label: string;
  read: string;
  input?: unknown;
  /** The section's counts, or null to leave it out (nothing to say, such as no reportees). */
  counts: (data: T) => Counts | null;
  needsAttention: (data: T) => boolean;
}

const sum = (...values: number[]) => values.reduce((s, v) => s + v, 0);

function spec<T>(s: SectionSpec<T>): SectionSpec<unknown> {
  return s as SectionSpec<unknown>;
}

/** The brief's sections in the order the decision lists them. */
export const BRIEF_SECTIONS: readonly SectionSpec<unknown>[] = [
  spec<MyTeamSummary>({
    key: "team",
    label: "My team today",
    read: "team.board_summary",
    counts: (d) =>
      d.reportees === 0
        ? null
        : {
            reportees: d.reportees,
            late: d.late,
            noShow: d.noShow,
            onLeaveToday: d.onLeaveToday,
            leaveToDecide: d.leaveToDecide,
            timesheetDaysOpen: d.timesheetDaysOpen,
            overdueQueries: d.overdueQueries,
            openShifts: d.openShifts,
          },
    needsAttention: (d) =>
      sum(d.late, d.noShow, d.leaveToDecide, d.timesheetDaysOpen, d.overdueQueries) > 0,
  }),
  spec<TodayPunchSummary>({
    key: "attendance",
    label: "Clock-ins today",
    read: "attendance.today_summary",
    counts: (d) => ({
      clockIns: d.clockIns,
      workers: d.workers,
      late: d.byFlag.late,
      outsideSite: d.byFlag.outside,
      noSelfie: d.byFlag.no_selfie,
    }),
    needsAttention: (d) => sum(d.byFlag.late, d.byFlag.outside) > 0,
  }),
  spec<RosterSummary>({
    key: "roster",
    label: "Roster this week",
    read: "roster.summary",
    counts: (d) => ({ weekStart: d.weekStart, required: d.required, open: d.open }),
    needsAttention: (d) => d.open > 0,
  }),
  spec<TimesheetSummary>({
    key: "timesheets",
    label: "Timesheets this pay period",
    read: "timesheets.summary",
    counts: (d) => ({
      pending: d.pending,
      disputed: d.disputed,
      flagged: d.flagged,
      needsReview: d.needsReview,
    }),
    needsAttention: (d) => sum(d.pending, d.disputed) > 0,
  }),
  spec<{ waitingForYou: number; onLeaveToday: number; startingIn14Days: number }>({
    key: "leave",
    label: "Leave",
    read: "leave.summary",
    counts: (d) => ({
      waitingForYou: d.waitingForYou,
      onLeaveToday: d.onLeaveToday,
      startingIn14Days: d.startingIn14Days,
    }),
    needsAttention: (d) => d.waitingForYou > 0,
  }),
  spec<RunSummary>({
    key: "payroll",
    label: "Payroll",
    read: "payroll.run_summary",
    counts: (d) => ({
      latestRunStatus: d.latest?.status ?? null,
      latestRunPeriodEnd: d.latest?.periodEnd ?? null,
      anomaliesOpen: d.latest?.anomaliesOpen ?? 0,
      offCycleRunsOpen: d.offCycleOpen.runs,
    }),
    needsAttention: (d) =>
      (d.latest?.anomaliesOpen ?? 0) > 0 ||
      d.latest?.status === "draft" ||
      d.latest?.status === "review",
  }),
  spec<ReturnType<typeof summariseQueue>>({
    key: "unbilled",
    label: "Unbilled work",
    read: "unbilled.summary",
    counts: (d) => ({
      invoicesToCreate: d.invoicesToCreate,
      heldOutWorkUnits: d.heldOutWorkUnits,
      pendingTimesheetDays: d.pendingDays,
    }),
    needsAttention: (d) => sum(d.invoicesToCreate, d.heldOutWorkUnits) > 0,
  }),
  spec<Loaded<typeof loadInvoiceSummary>>({
    key: "invoices",
    label: "Invoices",
    read: "invoices.summary",
    counts: (d) => ({ drafts: d.drafts, overdue: d.overdue }),
    needsAttention: (d) => sum(d.drafts, d.overdue) > 0,
  }),
  spec<Loaded<typeof loadPaymentsSummary>>({
    key: "collections",
    label: "Collections",
    read: "payments.summary",
    counts: (d) => ({
      paymentsWaitingToMatch: sum(...Object.values(d.waitingByLevel)),
      overdueInvoices: d.overdueInvoices,
    }),
    needsAttention: (d) => sum(...Object.values(d.waitingByLevel), d.overdueInvoices) > 0,
  }),
  spec<BillingReadiness>({
    key: "settings",
    label: "Billing setup",
    read: "billing.readiness",
    counts: (d) => ({ itemsToFix: d.itemsToFix }),
    needsAttention: (d) => d.itemsToFix > 0,
  }),
];

export async function liraBrief(
  readCtx: ReadContext,
  deps: { lookup?: CapabilityLookup; today?: string } = {},
): Promise<LiraBrief> {
  const ctx: CompositeContext = withViewer(readCtx);
  const lookup = deps.lookup ?? (await registryLookup());
  const results = await Promise.all(
    BRIEF_SECTIONS.map((s) => readSection<unknown>(ctx, lookup, s.read, s.input ?? {})),
  );
  const sections: LiraBrief["sections"] = [];
  const links: (LiraLink | null)[] = [];
  BRIEF_SECTIONS.forEach((s, i) => {
    const result = results[i]!;
    if (result.status === "hidden") return;
    if (result.status === "failed") {
      sections.push({ key: s.key, label: s.label, unavailable: true });
      return;
    }
    const counts = s.counts(result.data);
    if (counts === null) return;
    const needsAttention = s.needsAttention(result.data);
    sections.push({ key: s.key, label: s.label, needsAttention, counts });
    if (needsAttention) links.push(screenFor(ctx, s.read));
  });
  return {
    today: deps.today ?? lagosToday(),
    sections,
    needingAttention: sections.filter((s) => "needsAttention" in s && s.needsAttention).length,
    links: distinctLinks(links),
  };
}
