import "server-only";

import { lagosToday } from "@/lib/dates";
import type { LiraLink } from "@/lib/lira";
import type { MyTeamSummary } from "@/lib/my-team";
import type { NamedList, PersonRef } from "@/lib/payroll/checks";
import type { ReadContext } from "@/server/capabilities/types";
import type { loadInvoiceSummary } from "@/server/business/invoicing/invoices-data";
import type { loadPaymentsSummary } from "@/server/business/collections/payments-data";
import type { summariseQueue } from "@/server/business/invoicing/unbilled";
import type { MyTeamPeople } from "@/server/people/team-board";
import type { RunSummary } from "@/server/payroll/run-data";
import type { TodayPunchSummary } from "@/server/workforce/clock-data";
import type { RosterSummary } from "@/server/workforce/roster-data";
import type { OpenDaysPerson, TimesheetSummary } from "@/server/workforce/timesheets-data";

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
 * Counts and links, and the people behind the team, leave and timesheet counts by name and staff
 * ID (slice L2.R follow-up, owner 3 Dec 2026), as those reads give them under the person's own
 * RLS. No amounts, so no pay for any role; no contact details or personal numbers.
 *
 * Names are capped again here so the whole brief stays inside Lira's result size
 * (`MAX_RESULT_CHARS`): at most `BRIEF_LIST_CAP` a list and `BRIEF_TOTAL_CAP` in all, in section
 * order; everyone left out is counted in that list's `more`.
 */

/** At most this many names in one of the brief's lists. */
export const BRIEF_LIST_CAP = 5;
/** And at most this many names in the whole brief. */
export const BRIEF_TOTAL_CAP = 30;

type BriefPeople = { readonly [list: string]: NamedList<PersonRef> };

type Loaded<F extends (...args: never[]) => unknown> = Awaited<ReturnType<F>>;
type Counts = Record<string, number | string | null>;

export interface BriefSection {
  key: string;
  label: string;
  /** Something here waits for someone. */
  needsAttention: boolean;
  counts: Counts;
  /** Who is behind the counts, by name (team, leave and timesheets only). */
  people?: BriefPeople;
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
  /** The named lists the read gives, if any; capped again by the brief. */
  people?: (data: T) => BriefPeople | undefined;
}

const sum = (...values: number[]) => values.reduce((s, v) => s + v, 0);

type NoRateYet = ReturnType<typeof summariseQueue>["noRateAgreedYet"][number];

/** Approved days, or calendar days when the client pays by the month. */
const noRateDays = (w: NoRateYet) =>
  "calendarDaysWaiting" in w ? w.calendarDaysWaiting : w.approvedDaysWaiting;

function spec<T>(s: SectionSpec<T>): SectionSpec<unknown> {
  return s as SectionSpec<unknown>;
}

/** The brief's sections in the order the decision lists them. */
export const BRIEF_SECTIONS: readonly SectionSpec<unknown>[] = [
  spec<MyTeamSummary & { people?: MyTeamPeople }>({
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
    people: (d) => d.people,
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
    label: "Rota this week",
    read: "roster.summary",
    counts: (d) => ({ weekStart: d.weekStart, required: d.required, open: d.open }),
    needsAttention: (d) => d.open > 0,
  }),
  spec<TimesheetSummary & { people?: { openDays: NamedList<OpenDaysPerson> } }>({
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
    people: (d) => d.people,
  }),
  spec<{
    waitingForYou: number;
    onLeaveToday: number;
    startingIn14Days: number;
    people?: { onLeaveToday: NamedList; waitingForYou: NamedList };
  }>({
    key: "leave",
    label: "Leave",
    read: "leave.summary",
    counts: (d) => ({
      waitingForYou: d.waitingForYou,
      onLeaveToday: d.onLeaveToday,
      startingIn14Days: d.startingIn14Days,
    }),
    needsAttention: (d) => d.waitingForYou > 0,
    people: (d) => d.people,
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
    label: "Ready to bill",
    read: "unbilled.summary",
    counts: (d) => ({
      invoicesToCreate: d.invoicesToCreate,
      heldOutWorkUnits: d.heldOutWorkUnits,
      pendingTimesheetDays: d.pendingDays,
      // Slice 13.7: said only when there is some, so a 0 above never reads as nothing to bill.
      ...(d.noRateAgreedYet?.length
        ? {
            clientsWithNoRateAgreedYet: new Set(d.noRateAgreedYet.map((w) => w.client)).size,
            daysWithNoRateAgreedYet: sum(...d.noRateAgreedYet.map(noRateDays)),
          }
        : {}),
    }),
    needsAttention: (d) =>
      sum(d.invoicesToCreate, d.heldOutWorkUnits, ...(d.noRateAgreedYet ?? []).map(noRateDays)) > 0,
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
    label: "Money in",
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
  let budget = BRIEF_TOTAL_CAP;
  const capPeople = (people: BriefPeople | undefined): BriefPeople | undefined => {
    if (!people) return undefined;
    const out: Record<string, NamedList<PersonRef>> = {};
    for (const [key, list] of Object.entries(people)) {
      const take = Math.max(0, Math.min(BRIEF_LIST_CAP, budget, list.people.length));
      budget -= take;
      out[key] = {
        people: list.people.slice(0, take),
        more: list.more + list.people.length - take,
      };
    }
    return out;
  };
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
    const people = capPeople(s.people?.(result.data));
    sections.push({
      key: s.key,
      label: s.label,
      needsAttention,
      counts,
      ...(people ? { people } : {}),
    });
    if (needsAttention) links.push(screenFor(ctx, s.read));
  });
  return {
    today: deps.today ?? lagosToday(),
    sections,
    needingAttention: sections.filter((s) => "needsAttention" in s && s.needsAttention).length,
    links: distinctLinks(links),
  };
}
