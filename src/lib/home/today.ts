import { plainSay, type Say } from "@/lib/words";
import { addDays, formatDate } from "@/lib/dates";
import { formatNaira } from "@/lib/money";
import { ordinal } from "@/lib/company";
import { periodFor } from "@/lib/timesheets/minutes";

/**
 * Home's "Needs you today" list (slice 11.1, docs/PHASE_11.md "11.1"): pure assembly, no I/O.
 * src/server/home/today.ts reads the facts under the person's own RLS, only for the rows their
 * role packs, the company's modules and their role's areas allow; a fact left out is a row the
 * person may not see, `null` is a read that failed. Counts and a sentence each, never a name.
 */

/** Pay day shows on Home from this many days before it (Claude default, 21 Dec 2026). */
export const PAYROLL_DUE_WINDOW_DAYS = 7;

export type TodayKey =
  | "pay_runs"
  | "bank_changes"
  | "company_bank"
  | "timesheets"
  | "leave"
  | "shift_swaps"
  | "chat_reports"
  | "certificates"
  | "staff_documents"
  | "letters"
  | "equipment"
  | "expense_claims"
  | "purchases"
  | "extra_approvals"
  | "checklists"
  | "payroll_due"
  | "payments_to_match"
  | "hand_payments"
  | "overdue"
  | "unbilled"
  | "no_rates"
  | "worker_invites"
  | "manager_invites"
  | "tasks"
  // Slice 4.5: the ready-made reminders, only while the company has each switched on.
  | "remind_rota"
  | "remind_hours"
  | "remind_leave"
  | "remind_contracts"
  | "remind_pay";

export interface PayrollDueFact {
  today: string;
  payDate: string;
  /** Workers in the coming run: with none and no run there is nothing to pay, so no row. */
  workers: number;
  /** Distinct workers with open timesheet days, no bank details or no pay rate. */
  notReady: number;
  /** The period's regular run, if one is prepared. */
  runStatus: "draft" | "review" | "approved" | "released" | null;
  /** Whether this person may prepare the run (owner, super admin, HR): decides the button. */
  canPrepare: boolean;
}

export interface TodayFacts {
  payRuns?: number | null;
  bankChanges?: number | null;
  companyBank?: number | null;
  timesheets?: { days: number; lastPeriodDays: number; href: string } | null;
  leave?: number | null;
  /** Slice 3.1: workers' requests for shifts that this person may decide. */
  shiftSwaps?: number | null;
  chatReports?: number | null;
  certificates?: number | null;
  /** Slice 2.1: uploads this person may check, and papers near or past their expiry date. */
  staffDocuments?: { waiting: number; expiring: number } | null;
  /** Slice 2.2a: letters past their date, ones people don't agree to, and policies that stopped going out. */
  letters?: {
    late: number;
    declined: number;
    paused: number;
    /** Signed or read since yesterday: news for the morning email only. */
    answered?: number;
    /** Slice 2.2b, job offers: accepted and nobody joined on it yet; waiting for a new link or to be withdrawn. */
    offersToDo?: number;
    offersStuck?: number;
    /** For the morning email only: answered since yesterday, and links that ended with no answer. */
    offersAnswered?: number;
    offersNoAnswer?: number;
  } | null;
  /** Slice 2.4: things with people who left, and ones somebody says are wrong. */
  equipment?: { leavers: number; wrong: number } | null;
  /** Slice 3.2: expense claims waiting for this person's approval. */
  expenseClaims?: number | null;
  /** Slice 6.2: purchase requests waiting for this person. */
  purchases?: number | null;
  extraApprovals?: number | null;
  /** Slice 2.3: this person's own joiner and leaver tasks past their date, and for how many people. */
  checklists?: { tasks: number; people: number } | null;
  payrollDue?: PayrollDueFact | null;
  /**
   * Slice 13.6: credits on the bank statements still to match. `suggested`: whether any has an
   * invoice suggested, which decides the tab the button opens.
   */
  paymentsToMatch?: { kobo: bigint; count: number; suggested: boolean } | null;
  /** Slice 13.8: payments entered by hand that want a look (cash to check, or no statement shows them). */
  handPayments?: number | null;
  overdue?: { kobo: bigint; count: number; oldest: string | null } | null;
  unbilled?: { invoices: number } | null;
  /** Slice 13.7: worked days whose price isn't agreed, once a month of them has ended. */
  noRates?: { days: number; clients: number; ageDays: number; href: string } | null;
  workerInvites?: number | null;
  managerInvites?: number | null;
  overdueTasks?: number | null;
  /** Slice 4.5. `names`: up to 3 places, for Home only (the morning email has counts). */
  remindRota?: { count: number; names: string[] } | null;
  remindHours?: { days: number; payDate: string; href: string } | null;
  remindLeave?: number | null;
  remindContracts?: number | null;
  remindPay?: { noRate: number; noBank: number; payDate: string } | null;
}

export interface TodayRow {
  key: TodayKey;
  /** The number (or date) the row leads with. */
  figure: string;
  title: string;
  sentence: string;
  action: { label: string; href: string };
}

export interface TodayList {
  rows: TodayRow[];
  /** Rows whose read failed just now: shown as "Couldn't check", never counted. */
  unavailable: { key: TodayKey; title: string }[];
  /** Things that need the person: one a row (the number beside Home's heading and the bell). */
  total: number;
  /** True when the whole list couldn't be read (the company's today, the session): never "all clear". */
  failed?: boolean;
}

/** A list that couldn't be read at all: Home says so and the bell stays plain. */
const offersOf = (l: NonNullable<TodayFacts["letters"]>): number =>
  (l.offersToDo ?? 0) + (l.offersStuck ?? 0) + (l.offersAnswered ?? 0) + (l.offersNoAnswer ?? 0);

export function failedToday(): TodayList {
  return { rows: [], unavailable: [], total: 0, failed: true };
}

/** Whether nothing is waiting and every read worked: the only time Home says "All clear". */
export function isAllClear(list: TodayList): boolean {
  return !list.failed && list.rows.length === 0 && list.unavailable.length === 0;
}

/** What couldn't be read just now, in one sentence, or null when every read worked. */
export function couldntCheck(list: TodayList): string | null {
  if (list.failed) return "Couldn't check what needs you just now.";
  if (list.unavailable.length === 0) return null;
  return `Couldn't check ${list.unavailable.map((u) => u.title.toLowerCase()).join(", ")} just now.`;
}

const n = (count: number) => count.toLocaleString("en-NG");
const plural = (count: number, one: string, many = `${one}s`) =>
  `${n(count)} ${count === 1 ? one : many}`;

/** "3 days ago", "yesterday" or "today" for a date already past (or today). */
export function daysAgo(today: string, date: string): string {
  const days = Math.round(
    (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / 86_400_000,
  );
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  return `${n(days)} days ago`;
}

/** "today", "tomorrow" or "in 4 days". */
export function daysToGo(today: string, date: string): string {
  const days = Math.round(
    (Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000,
  );
  if (days <= 0) return "today";
  if (days === 1) return "tomorrow";
  return `in ${days} days`;
}

/**
 * The pay date of the period ending `periodEnd`: the company's pay day in that month, or the
 * month's last day when it is shorter (as private.payroll_period_for works it out).
 */
export function payDateFor(periodEnd: string, payDay: number): string {
  const [y, m] = periodEnd.split("-").map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const day = Math.min(Math.max(1, payDay), last);
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export interface PayPeriod {
  start: string;
  end: string;
  payDate: string;
}

/**
 * The periods whose pay day may be the next one, oldest first, each with its default pay date: the
 * period before today's (its pay day often falls after it ends), today's, and the two after.
 */
export function payPeriodsAround(today: string, startDay: number, payDay: number): PayPeriod[] {
  const current = periodFor(today, startDay);
  const next = periodFor(addDays(current.end, 1), startDay);
  return [
    periodFor(addDays(current.start, -1), startDay),
    current,
    next,
    periodFor(addDays(next.end, 1), startDay),
  ].map((p) => ({ ...p, payDate: payDateFor(p.end, payDay) }));
}

/**
 * The first period still to be paid: one with its run waiting, or a default pay date from `today`
 * on. A regular run's own pay date replaces the default, and a released run's period is left behind
 * (slice 13.1 review M3). A run not released yet keeps its period even once its pay date has gone:
 * those people are still owed.
 */
export function pickPayPeriod(
  periods: readonly PayPeriod[],
  today: string,
  runs: readonly { start: string; payDate: string; released: boolean }[] = [],
): PayPeriod {
  for (const p of periods) {
    const run = runs.find((r) => r.start === p.start);
    if (run?.released) continue;
    if (run) return { ...p, payDate: run.payDate };
    if (p.payDate >= today) return p;
  }
  return periods[periods.length - 1]!;
}

/** The pay period whose default pay date is the next one on or after `today`. */
export function nextPayPeriod(today: string, startDay: number, payDay: number): PayPeriod {
  return pickPayPeriod(payPeriodsAround(today, startDay, payDay), today);
}

/** "pay cycle 20th to 19th, paid on the 25th", from the company's own settings. */
export function payCycleText(startDay: number, payDay: number): string {
  const end = startDay === 1 ? "the end of the month" : ordinal(startDay - 1);
  return `pay cycle ${ordinal(startDay)} to ${end}, paid on the ${ordinal(payDay)}`;
}

/**
 * Whether the payroll due row shows: pay day within the window, someone to pay (or a run
 * already prepared) and the run not released yet. A run whose pay day has passed and that isn't
 * released (still in draft, review or approved) keeps showing: it is the most overdue thing.
 */
export function payrollDueShows(fact: PayrollDueFact): boolean {
  if (fact.runStatus === "released") return false;
  if (fact.payDate < fact.today) return fact.runStatus !== null;
  return (
    (fact.workers > 0 || fact.runStatus !== null) &&
    fact.payDate <= addDays(fact.today, PAYROLL_DUE_WINDOW_DAYS)
  );
}

function payrollDueRow(f: PayrollDueFact): TodayRow {
  const past = f.payDate < f.today;
  const when = past
    ? `Pay day was ${formatDate(f.payDate)}, ${daysAgo(f.today, f.payDate)}.`
    : `Pay day ${formatDate(f.payDate)}, ${daysToGo(f.today, f.payDate)}.`;
  const ready =
    f.notReady > 0
      ? `${plural(f.notReady, "person", "people")} not ready.`
      : f.runStatus === "review"
        ? "The run is waiting for approval."
        : f.runStatus === "approved"
          ? "The run is approved, ready to release."
          : f.runStatus === "draft"
            ? "The run is in draft."
            : "Everyone is ready.";
  return {
    key: "payroll_due",
    figure: formatDate(f.payDate).replace(/ \d{4}$/, ""),
    title: "Payroll due",
    sentence: `${when} ${ready}`,
    action: {
      // Finance can't prepare a run: they are told it is due and open the same page.
      label:
        f.runStatus === null
          ? f.canPrepare
            ? "Prepare payroll"
            : "Payroll is due"
          : "Open payroll",
      href: "/app/payroll",
    },
  };
}

const TITLES: Record<TodayKey, string> = {
  pay_runs: "Payroll to approve",
  bank_changes: "Bank-detail changes",
  company_bank: "Company bank account",
  timesheets: "Timesheets",
  leave: "Leave",
  shift_swaps: "Shift requests",
  chat_reports: "Chat reports",
  certificates: "Certificates",
  staff_documents: "Documents",
  letters: "Letters",
  equipment: "Equipment",
  expense_claims: "Expense claims",
  purchases: "Purchase requests",
  extra_approvals: "Extra approvals",
  checklists: "Joining and leaving",
  payroll_due: "Payroll due",
  payments_to_match: "Payments to match",
  hand_payments: "Payments entered by hand",
  overdue: "Overdue invoices",
  unbilled: "Ready to bill",
  no_rates: "No rate agreed yet",
  worker_invites: "Worker app invites",
  manager_invites: "Manager invites",
  tasks: "My tasks",
  remind_rota: "Next week's rota",
  remind_hours: "Hours before pay day",
  remind_leave: "Leave waiting",
  remind_contracts: "Contracts ending",
  remind_pay: "Pay details missing",
};

/**
 * The rows in order, in the company's words (slice 12.5; the daily email keeps the app's): decisions waiting first, then pay day, money in, people, own tasks.
 */
export function buildToday(facts: TodayFacts, say: Say = plainSay): TodayList {
  const rows: TodayRow[] = [];
  const unavailable: TodayList["unavailable"] = [];
  const add = <T>(
    key: TodayKey,
    fact: T | null | undefined,
    shows: (f: T) => boolean,
    row: (f: T) => Omit<TodayRow, "key" | "title">,
  ) => {
    if (fact === undefined) return;
    if (fact === null) {
      unavailable.push({ key, title: TITLES[key] });
      return;
    }
    if (!shows(fact)) return;
    rows.push({ key, title: TITLES[key], ...row(fact) });
  };
  const count = (c: number) => c > 0;

  add("pay_runs", facts.payRuns, count, (c) => ({
    figure: n(c),
    // Not "your": the count can include a run this person helped prepare and so can't approve
    // (private.payroll_run_touchers); the payroll page says which they may approve.
    sentence: `${plural(c, "payroll run")} waiting for approval.`,
    action: { label: "Review payroll", href: "/app/payroll" },
  }));
  add("bank_changes", facts.bankChanges, count, (c) => ({
    figure: n(c),
    sentence: `${plural(c, "bank-detail change")} waiting for your approval.`,
    action: { label: "Review changes", href: "/app/people/approvals" },
  }));
  add("company_bank", facts.companyBank, count, (c) => ({
    figure: n(c),
    sentence: `${plural(c, "change")} to the company bank account waiting for your approval.`,
    action: { label: "Review the change", href: "/app/settings/bank-account" },
  }));
  add(
    "timesheets",
    facts.timesheets,
    (t) => t.days > 0,
    (t) => ({
      figure: n(t.days),
      sentence: `${plural(t.days, "timesheet day")} waiting for your decision${
        t.lastPeriodDays > 0 ? `, ${n(t.lastPeriodDays)} from the last pay period` : ""
      }.`,
      action: { label: "Review days", href: t.href },
    }),
  );
  add("leave", facts.leave, count, (c) => ({
    figure: n(c),
    sentence: `${plural(c, "leave request")} for you to decide.`,
    action: { label: "Decide leave", href: "/app/leave" },
  }));
  add("shift_swaps", facts.shiftSwaps, count, (c) => ({
    figure: n(c),
    sentence: `${plural(c, "shift request")} for you to decide.`,
    action: { label: "Decide requests", href: "/app/roster/swaps" },
  }));
  add("chat_reports", facts.chatReports, count, (c) => ({
    figure: n(c),
    sentence: `${plural(c, "chat message")} reported, waiting for you to look.`,
    action: { label: "See reports", href: "/app/chat/reports" },
  }));
  add("certificates", facts.certificates, count, (c) => ({
    figure: n(c),
    sentence: say`${plural(c, "certificate")} uploaded by {workers} waiting for a check.`,
    action: { label: "Check certificates", href: "/app/people/certificates" },
  }));
  add(
    "staff_documents",
    facts.staffDocuments,
    (d) => d.waiting + d.expiring > 0,
    (d) => ({
      figure: n(d.waiting + d.expiring),
      sentence: [
        d.waiting > 0 ? `${plural(d.waiting, "document")} to check.` : null,
        d.expiring > 0 ? `${plural(d.expiring, "document")} expired or expiring soon.` : null,
      ]
        .filter(Boolean)
        .join(" "),
      action:
        d.waiting > 0
          ? { label: "Check documents", href: "/app/people/documents?list=waiting" }
          : { label: "See whose", href: "/app/people/documents?list=expiring" },
    }),
  );
  add(
    "letters",
    facts.letters,
    (l) => l.late + l.declined + l.paused + (l.answered ?? 0) + offersOf(l) > 0,
    (l) => ({
      figure: n(l.late + l.declined + l.paused + offersOf(l) || (l.answered ?? 0)),
      sentence: [
        l.declined > 0
          ? `${plural(l.declined, "person doesn't", "people don't")} agree to a letter.`
          : null,
        l.late > 0 ? `${plural(l.late, "letter")} past the date and not answered.` : null,
        l.paused > 0
          ? `${plural(l.paused, "policy", "policies")} stopped going to people who join.`
          : null,
        l.answered ? `${plural(l.answered, "letter")} signed or read since yesterday.` : null,
        l.offersToDo ? `${plural(l.offersToDo, "accepted job offer")} to act on.` : null,
        l.offersStuck
          ? `${plural(l.offersStuck, "job offer needs", "job offers need")} a new link, or withdrawing.`
          : null,
        l.offersAnswered
          ? `${plural(l.offersAnswered, "job offer")} answered since yesterday.`
          : null,
        l.offersNoAnswer
          ? `${plural(l.offersNoAnswer, "job offer")} had no answer in 14 days.`
          : null,
      ]
        .filter(Boolean)
        .join(" "),
      action:
        l.declined > 0
          ? { label: "See why", href: "/app/people/letters?list=declined" }
          : l.late > 0
            ? { label: "See whose", href: "/app/people/letters?list=late" }
            : l.paused > 0
              ? { label: "Send it again", href: "/app/people/letters#groups" }
              : offersOf(l) > 0
                ? {
                    label: "See offers",
                    href: `/app/people/letters/offers?list=${l.offersToDo ? "todo" : l.offersAnswered ? "all" : "waiting"}`,
                  }
                : { label: "See whose", href: "/app/people/letters?list=answered" },
    }),
  );
  add(
    "equipment",
    facts.equipment,
    (e) => e.leavers + e.wrong > 0,
    (e) => ({
      figure: n(e.leavers + e.wrong),
      sentence: [
        e.wrong > 0 ? `${plural(e.wrong, "thing")} somebody says is wrong.` : null,
        e.leavers > 0 ? `${plural(e.leavers, "thing")} still with people who left.` : null,
      ]
        .filter(Boolean)
        .join(" "),
      action:
        e.wrong > 0
          ? { label: "See what", href: "/app/people/equipment?list=wrong" }
          : { label: "See whose", href: "/app/people/equipment?list=leavers" },
    }),
  );
  add(
    "expense_claims",
    facts.expenseClaims,
    (count) => count > 0,
    (count) => ({
      figure: n(count),
      sentence: `${plural(count, "expense claim")} waiting for you.`,
      action: { label: "See claims", href: "/app/expenses" },
    }),
  );
  add(
    "purchases",
    facts.purchases,
    (count) => count > 0,
    (count) => ({
      figure: n(count),
      sentence: `${plural(count, "purchase request")} waiting for you.`,
      action: { label: "See requests", href: "/app/purchases?list=to_decide" },
    }),
  );
  add(
    "extra_approvals",
    facts.extraApprovals,
    (count) => count > 0,
    (count) => ({
      figure: n(count),
      sentence: `${plural(count, "request")} waiting for your extra approval.`,
      action: { label: "Open inbox", href: "/app/inbox" },
    }),
  );
  add(
    "checklists",
    facts.checklists,
    (c) => c.tasks > 0,
    (c) => ({
      figure: n(c.tasks),
      sentence: `${plural(c.tasks, "task")} of yours for ${plural(c.people, "person", "people")} joining or leaving ${c.tasks === 1 ? "is" : "are"} late.`,
      action: { label: "See which", href: "/app/people/checklists?list=mine" },
    }),
  );
  add(
    "remind_rota",
    facts.remindRota,
    (r) => r.count > 0,
    (r) => {
      const more = r.count - r.names.length;
      const where = r.names.length
        ? ` for ${r.names.join(", ")}${more > 0 ? ` and ${n(more)} more` : ""}`
        : ` for ${plural(r.count, "place")}`;
      return {
        figure: n(r.count),
        sentence: `Next week's rota isn't published${where}.`,
        action: { label: "Open the rota", href: "/app/roster" },
      };
    },
  );
  add(
    "remind_hours",
    facts.remindHours,
    (h) => h.days > 0,
    (h) => ({
      figure: n(h.days),
      sentence: `${plural(h.days, "day")} of hours still ${h.days === 1 ? "needs" : "need"} approval before pay day, ${formatDate(h.payDate)}.`,
      action: { label: "Approve hours", href: h.href },
    }),
  );
  add("remind_leave", facts.remindLeave, count, (c) => ({
    figure: n(c),
    sentence: `${plural(c, "leave request has", "leave requests have")} waited over 2 days.`,
    action: { label: "Decide them", href: "/app/leave" },
  }));
  add("remind_contracts", facts.remindContracts, count, (c) => ({
    figure: n(c),
    sentence: `${plural(c, "client contract ends", "client contracts end")} in the next 30 days.`,
    action: { label: "See clients", href: "/app/clients" },
  }));
  add(
    "remind_pay",
    facts.remindPay,
    (p) => p.noRate + p.noBank > 0,
    (p) => ({
      figure: n(p.noRate + p.noBank),
      sentence: `${[
        p.noRate > 0 ? `${n(p.noRate)} with no pay rate` : null,
        p.noBank > 0 ? `${n(p.noBank)} with no bank details` : null,
      ]
        .filter(Boolean)
        .join(", ")}, before pay day ${formatDate(p.payDate)}.`,
      action: { label: "Open payroll", href: "/app/payroll" },
    }),
  );
  add("payroll_due", facts.payrollDue, payrollDueShows, payrollDueRow);
  add(
    "payments_to_match",
    facts.paymentsToMatch,
    (p) => p.count > 0,
    (p) => ({
      figure: n(p.count),
      sentence: `${formatNaira(p.kobo, { whole: true })} · ${plural(p.count, "payment")} into your bank account to match to invoices.`,
      action: {
        label: "Match payments",
        href: p.suggested ? "/app/collections?tab=suggested" : "/app/collections?tab=unmatched",
      },
    }),
  );
  add("hand_payments", facts.handPayments, count, (c) => ({
    figure: n(c),
    sentence: `${plural(c, "payment")} entered by hand ${c === 1 ? "isn't" : "aren't"} on a bank statement, or ${
      c === 1 ? "is" : "are"
    } cash to check.`,
    action: { label: "Look at them", href: "/app/collections?tab=hand" },
  }));
  add(
    "overdue",
    facts.overdue,
    (o) => o.count > 0,
    (o) => ({
      figure: n(o.count),
      sentence: `${formatNaira(o.kobo, { whole: true })} · ${plural(o.count, "invoice")}${
        o.oldest ? ` · oldest ${o.oldest}` : ""
      }`,
      action: { label: "See who owes", href: "/app/collections/ageing" },
    }),
  );
  add(
    "unbilled",
    facts.unbilled,
    (u) => u.invoices > 0,
    (u) => ({
      figure: n(u.invoices),
      sentence: `${plural(u.invoices, "invoice")} ready to make from approved work.`,
      action: { label: "Bill the work", href: "/app/unbilled" },
    }),
  );
  add(
    "no_rates",
    facts.noRates,
    (r) => r.days > 0,
    (r) => ({
      figure: n(r.days),
      sentence: `${plural(r.days, "day")} of work for ${plural(r.clients, "client")} can't be invoiced until rates are agreed. The oldest is ${plural(r.ageDays, "day")} old.`,
      action: { label: "Agree the rates", href: r.href },
    }),
  );
  add("worker_invites", facts.workerInvites, count, (c) => ({
    figure: n(c),
    sentence: `${n(c)} ${say(c === 1 ? "{worker}" : "{workers}")} ${c === 1 ? "hasn't" : "haven't"} used their app invite yet.`,
    action: { label: "See invites", href: "/app/people/invites" },
  }));
  add("manager_invites", facts.managerInvites, count, (c) => ({
    figure: n(c),
    sentence: `${plural(c, "manager")} invited ${c === 1 ? "hasn't" : "haven't"} joined yet.`,
    action: { label: "See your team", href: "/app/settings/team" },
  }));
  add("tasks", facts.overdueTasks, count, (c) => ({
    figure: n(c),
    sentence: `${n(c)} of your tasks ${c === 1 ? "is" : "are"} past the deadline.`,
    action: { label: "Open my tasks", href: "/app/my-tasks" },
  }));

  return { rows, unavailable, total: rows.length };
}

/**
 * What the bell shows for a list: a plain bell when the list is missing or any read failed
 * (never "nothing waiting" on a guess), else the number.
 */
export function bellState(list: TodayList | null): { label: string; badge: string | null } {
  if (list === null) return { label: "Needs you today", badge: null };
  if (list.failed || list.unavailable.length > 0) {
    return { label: "Needs you today: couldn't check everything", badge: null };
  }
  return { label: bellLabel(list.total), badge: bellBadge(list.total) };
}

/** The bell's label: "3 things need you today", or nothing waiting. */
export function bellLabel(total: number): string {
  if (total === 0) return "Needs you today: nothing waiting";
  return `Needs you today: ${plural(total, "thing")}`;
}

/** The bell's badge: the number, or "9+". */
export function bellBadge(total: number): string | null {
  if (total <= 0) return null;
  return total > 9 ? "9+" : String(total);
}

export const ALL_CLEAR = "All clear. Nothing needs you today.";
