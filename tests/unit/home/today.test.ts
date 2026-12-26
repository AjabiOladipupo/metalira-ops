/**
 * Slice 11.1: Home's "Needs you today" list. The pure assembly (src/lib/home/today.ts) and the
 * plan of which rows a person may see (src/server/home/today.ts `todayPlan`, `approvalStanding`).
 */
import { describe, expect, it } from "vitest";

import { accessFromRole, BILLING_AREAS } from "@/lib/access";
import {
  ALL_CLEAR,
  PAYROLL_DUE_WINDOW_DAYS,
  bellBadge,
  bellLabel,
  bellState,
  buildToday,
  daysAgo,
  daysToGo,
  failedToday,
  isAllClear,
  nextPayPeriod,
  payPeriodsAround,
  pickPayPeriod,
  payCycleText,
  payDateFor,
  payrollDueShows,
  type PayrollDueFact,
  type TodayFacts,
} from "@/lib/home/today";
import { ALL_MODULES_ON } from "@/lib/modules";
import { approvalStanding, todayPlan } from "@/server/home/today";
import { workersNotReady, type WorkerRecordFacts } from "@/lib/payroll/checks";
import { parsePayrollInputs } from "@/lib/payroll/inputs";

const keys = (facts: TodayFacts) => buildToday(facts).rows.map((r) => r.key);

describe("buildToday", () => {
  it("shows nothing when every count is zero or left out", () => {
    const list = buildToday({
      payRuns: 0,
      bankChanges: 0,
      leave: 0,
      timesheets: { days: 0, lastPeriodDays: 0, href: "/app/timesheets" },
      overdue: { kobo: 0n, count: 0, oldest: null },
      unbilled: { invoices: 0 },
      overdueTasks: 0,
    });
    expect(list.rows).toEqual([]);
    expect(list.total).toBe(0);
    expect(list.unavailable).toEqual([]);
    expect(ALL_CLEAR).toBe("All clear. Nothing needs you today.");
  });

  it("leaves out rows the person may not see (undefined) and flags a failed read (null)", () => {
    const list = buildToday({ leave: 2, certificates: null });
    expect(list.rows.map((r) => r.key)).toEqual(["leave"]);
    expect(list.unavailable).toEqual([{ key: "certificates", title: "Certificates" }]);
    // A failed read is never counted.
    expect(list.total).toBe(1);
  });

  it("puts decisions first, then pay day, money in, people and own tasks", () => {
    expect(
      keys({
        overdueTasks: 1,
        managerInvites: 1,
        workerInvites: 1,
        unbilled: { invoices: 2 },
        overdue: { kobo: 100_000n, count: 1, oldest: "1–30 days" },
        payrollDue: {
          today: "2026-12-21",
          payDate: "2026-12-25",
          workers: 4,
          notReady: 0,
          runStatus: null,
          canPrepare: true,
        },
        certificates: 1,
        leave: 1,
        timesheets: { days: 4, lastPeriodDays: 0, href: "/app/timesheets" },
        companyBank: 1,
        bankChanges: 1,
        payRuns: 1,
      }),
    ).toEqual([
      "pay_runs",
      "bank_changes",
      "company_bank",
      "timesheets",
      "leave",
      "certificates",
      "payroll_due",
      "overdue",
      "unbilled",
      "worker_invites",
      "manager_invites",
      "tasks",
    ]);
  });

  it("writes a count, a plain sentence and one button to the right screen", () => {
    const { rows } = buildToday({
      payRuns: 1,
      leave: 3,
      timesheets: { days: 12, lastPeriodDays: 5, href: "/app/timesheets?period=2026-11-20" },
      bankChanges: 2,
      workerInvites: 1,
      managerInvites: 2,
      unbilled: { invoices: 4 },
      certificates: 1,
      overdueTasks: 2,
    });
    const by = Object.fromEntries(rows.map((r) => [r.key, r]));
    expect(by.pay_runs).toMatchObject({
      figure: "1",
      sentence: "1 payroll run waiting for approval.",
      action: { label: "Review payroll", href: "/app/payroll" },
    });
    expect(by.leave).toMatchObject({
      figure: "3",
      sentence: "3 leave requests for you to decide.",
      action: { href: "/app/leave" },
    });
    expect(by.timesheets).toMatchObject({
      figure: "12",
      sentence: "12 timesheet days waiting for your decision, 5 from the last pay period.",
      action: { href: "/app/timesheets?period=2026-11-20" },
    });
    expect(by.bank_changes).toMatchObject({
      sentence: "2 bank-detail changes waiting for your approval.",
      action: { href: "/app/people/approvals" },
    });
    expect(by.worker_invites).toMatchObject({
      sentence: "1 worker hasn't used their app invite yet.",
      action: { href: "/app/people/invites" },
    });
    expect(by.manager_invites).toMatchObject({
      sentence: "2 managers invited haven't joined yet.",
      action: { href: "/app/settings/team" },
    });
    expect(by.unbilled).toMatchObject({
      sentence: "4 invoices ready to make from approved work.",
      action: { href: "/app/unbilled" },
    });
    expect(by.certificates).toMatchObject({
      sentence: "1 certificate uploaded by workers waiting for a check.",
      action: { href: "/app/people/certificates" },
    });
    expect(by.tasks).toMatchObject({
      sentence: "2 of your tasks are past the deadline.",
      action: { href: "/app/my-tasks" },
    });
  });

  it("keeps the overdue tile's wording: amount, invoices and the oldest bucket", () => {
    const { rows } = buildToday({
      overdue: { kobo: 214_000_000n, count: 2, oldest: "31–60 days" },
    });
    expect(rows[0]).toMatchObject({
      key: "overdue",
      figure: "2",
      sentence: "₦2,140,000 · 2 invoices · oldest 31–60 days",
      action: { href: "/app/collections/ageing" },
    });
  });

  it("never names a person, an account or a pay figure in any sentence", () => {
    const { rows } = buildToday({
      payRuns: 1,
      bankChanges: 1,
      companyBank: 1,
      leave: 1,
      certificates: 1,
      workerInvites: 1,
      managerInvites: 1,
      overdueTasks: 1,
    });
    for (const r of rows) expect(r.sentence).not.toMatch(/₦|[0-9]{6,}|@/);
  });
});

describe("payroll due", () => {
  const fact = (over: Partial<PayrollDueFact> = {}): PayrollDueFact => ({
    today: "2026-12-21",
    payDate: "2026-12-25",
    workers: 12,
    notReady: 0,
    runStatus: null,
    canPrepare: true,
    ...over,
  });

  it("shows only from a week before pay day to the day itself", () => {
    expect(PAYROLL_DUE_WINDOW_DAYS).toBe(7);
    expect(payrollDueShows(fact({ payDate: "2026-12-28" }))).toBe(true);
    expect(payrollDueShows(fact({ payDate: "2026-12-29" }))).toBe(false);
    expect(payrollDueShows(fact({ payDate: "2026-12-21" }))).toBe(true);
    expect(payrollDueShows(fact({ payDate: "2026-12-20" }))).toBe(false);
    expect(payrollDueShows(fact({ runStatus: "released" }))).toBe(false);
    // Nobody to pay and no run: no row (a new company's Home stays clear).
    expect(payrollDueShows(fact({ workers: 0 }))).toBe(false);
    expect(payrollDueShows(fact({ workers: 0, runStatus: "draft" }))).toBe(true);
  });

  it("says the pay day, how far off it is and how many people aren't ready", () => {
    const { rows } = buildToday({ payrollDue: fact({ notReady: 3, runStatus: "draft" }) });
    expect(rows[0]).toMatchObject({
      key: "payroll_due",
      figure: "25 Dec",
      sentence: "Pay day 25 Dec 2026, in 4 days. 3 people not ready.",
      action: { label: "Open payroll", href: "/app/payroll" },
    });
    expect(buildToday({ payrollDue: fact({ notReady: 1 }) }).rows[0]?.sentence).toContain(
      "1 person not ready.",
    );
  });

  it("offers Prepare payroll while no run exists, and names the run's state otherwise", () => {
    const row = (over: Partial<PayrollDueFact>) => buildToday({ payrollDue: fact(over) }).rows[0]!;
    expect(row({}).action.label).toBe("Prepare payroll");
    expect(row({}).sentence).toContain("Everyone is ready.");
    expect(row({ runStatus: "review" }).sentence).toContain("waiting for approval");
    expect(row({ runStatus: "approved" }).sentence).toContain("ready to release");
  });

  it("lists days with no agreed rate in days, never an amount (slice 13.7)", () => {
    const fact = { days: 12, clients: 1, ageDays: 34, href: "/app/unbilled#no-rate" };
    const row = buildToday({ noRates: fact }).rows[0]!;
    expect(row).toMatchObject({ key: "no_rates", figure: "12", title: "No rate agreed yet" });
    expect(row.sentence).toBe(
      "12 days of work for 1 client can't be invoiced until rates are agreed. The oldest is 34 days old.",
    );
    expect(row.sentence).not.toContain("₦");
    expect(buildToday({ noRates: { ...fact, days: 0 } }).rows).toEqual([]);
  });

  it("keeps showing a past-due run that isn't released, and drops it once released", () => {
    const late = (over: Partial<PayrollDueFact>) =>
      fact({ payDate: "2026-12-18", workers: 0, ...over });
    for (const runStatus of ["draft", "review", "approved"] as const) {
      expect(payrollDueShows(late({ runStatus }))).toBe(true);
    }
    expect(payrollDueShows(late({ runStatus: "released" }))).toBe(false);
    // A past pay day with no run at all is not a row (nothing was prepared; nothing to chase).
    expect(payrollDueShows(late({ runStatus: null }))).toBe(false);
    const { rows } = buildToday({ payrollDue: late({ runStatus: "approved" }) });
    expect(rows[0]?.sentence).toBe(
      "Pay day was 18 Dec 2026, 3 days ago. The run is approved, ready to release.",
    );
    expect(daysAgo("2026-12-21", "2026-12-20")).toBe("yesterday");
  });

  it("says Prepare payroll only to someone who can prepare; Finance is told it is due", () => {
    const label = (canPrepare: boolean, runStatus: PayrollDueFact["runStatus"] = null) =>
      buildToday({ payrollDue: fact({ canPrepare, runStatus }) }).rows[0]!.action;
    expect(label(true).label).toBe("Prepare payroll");
    expect(label(false)).toEqual({ label: "Payroll is due", href: "/app/payroll" });
    expect(label(false, "draft").label).toBe("Open payroll");
  });

  it("counts days to go", () => {
    expect(daysToGo("2026-12-21", "2026-12-21")).toBe("today");
    expect(daysToGo("2026-12-21", "2026-12-22")).toBe("tomorrow");
    expect(daysToGo("2026-12-21", "2026-12-28")).toBe("in 7 days");
  });
});

describe("the company's own pay cycle", () => {
  it("reads the start and pay day from the settings", () => {
    expect(payCycleText(20, 25)).toBe("pay cycle 20th to 19th, paid on the 25th");
    expect(payCycleText(1, 5)).toBe("pay cycle 1st to the end of the month, paid on the 5th");
    expect(payCycleText(23, 28)).toBe("pay cycle 23rd to 22nd, paid on the 28th");
  });

  it("works out the pay date as the database does: the pay day in the period's end month", () => {
    expect(payDateFor("2026-12-19", 25)).toBe("2026-12-25");
    // A short month: the last day.
    expect(payDateFor("2027-02-19", 31)).toBe("2027-02-28");
    expect(payDateFor("2028-02-19", 31)).toBe("2028-02-29");
  });

  it("finds the period whose pay day is next", () => {
    // 20th to 19th, paid on the 25th: on the 21st the November 20 to December 19 period is paid
    // on the 25th; once the 25th has passed the December 20 to January 19 period is next.
    expect(nextPayPeriod("2026-12-21", 20, 25)).toEqual({
      start: "2026-11-20",
      end: "2026-12-19",
      payDate: "2026-12-25",
    });
    expect(nextPayPeriod("2026-12-26", 20, 25)).toEqual({
      start: "2026-12-20",
      end: "2027-01-19",
      payDate: "2027-01-25",
    });
    expect(nextPayPeriod("2026-12-25", 20, 25).payDate).toBe("2026-12-25");
  });

  it("uses the run's own pay date, and moves on once that run is released (13.1 review M3)", () => {
    const around = payPeriodsAround("2026-12-21", 20, 25);
    const start = "2026-11-20";
    const pick = (payDate: string, released: boolean) =>
      pickPayPeriod(around, "2026-12-21", [{ start, payDate, released }]);
    expect(pick("2026-12-23", false)).toEqual({
      start,
      end: "2026-12-19",
      payDate: "2026-12-23",
    });
    // Its pay date has gone and it isn't released: still this period, not next month's.
    expect(pick("2026-12-18", false)).toMatchObject({ start, payDate: "2026-12-18" });
    expect(pick("2026-12-18", true).payDate).toBe("2027-01-25");
    expect(pick("2026-12-23", true).payDate).toBe("2027-01-25");
    // Three periods released early still leave one to come.
    expect(
      pickPayPeriod(
        around,
        "2026-12-21",
        around.slice(0, 3).map((p) => ({ ...p, released: true })),
      ).payDate,
    ).toBe("2027-03-25");
    expect(pickPayPeriod(around, "2026-12-21")).toEqual(nextPayPeriod("2026-12-21", 20, 25));
  });
});

describe("the bell", () => {
  it("says the count for a screen reader and shows 9+ past nine", () => {
    expect(bellLabel(0)).toBe("Needs you today: nothing waiting");
    expect(bellLabel(1)).toBe("Needs you today: 1 thing");
    expect(bellLabel(3)).toBe("Needs you today: 3 things");
    expect(bellBadge(0)).toBeNull();
    expect(bellBadge(4)).toBe("4");
    expect(bellBadge(12)).toBe("9+");
  });

  it("is plain, never 'nothing waiting', when the list is missing or any read failed", () => {
    expect(bellState(buildToday({ leave: 2 }))).toEqual({
      label: "Needs you today: 1 thing",
      badge: "1",
    });
    expect(bellState(buildToday({ leave: 0 }))).toEqual({
      label: "Needs you today: nothing waiting",
      badge: null,
    });
    for (const list of [null, failedToday(), buildToday({ leave: 0, certificates: null })]) {
      const state = bellState(list);
      expect(state.badge).toBeNull();
      expect(state.label).not.toMatch(/nothing waiting/i);
    }
    // Rows and a failure together: still plain (a partial number would be wrong).
    expect(bellState(buildToday({ leave: 3, certificates: null })).badge).toBeNull();
  });
});

describe("all clear", () => {
  it("is only when nothing waits and every read worked", () => {
    expect(isAllClear(buildToday({ leave: 0 }))).toBe(true);
    expect(isAllClear(buildToday({ leave: 1 }))).toBe(false);
    expect(isAllClear(buildToday({ leave: 0, certificates: null }))).toBe(false);
    expect(isAllClear(failedToday())).toBe(false);
  });
});

describe("workersNotReady", () => {
  const PERIOD = { start: "2026-11-20", end: "2026-12-19", pay_date: "2026-12-25" };
  let n = 0;
  const id = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
  type Raw = Record<string, unknown>;
  const rate = (over: Raw = {}): Raw => ({
    id: id(),
    pay_type: "monthly",
    currency: "NGN",
    basic_kobo: "4000000",
    housing_kobo: "2000000",
    transport_kobo: "1000000",
    other_allowances_kobo: "0",
    daily_rate_kobo: null,
    hourly_rate_kobo: null,
    effective_from: "2026-01-01",
    effective_to: null,
    ...over,
  });
  const worker = (workerId: string, over: Raw = {}): Raw => ({
    worker_id: workerId,
    employment_type: "permanent",
    start_date: "2025-01-06",
    end_date: null,
    status: "active",
    usual_work_days: null,
    statutory: {
      tax_state: "Lagos",
      pfa_name: "A PFA",
      nhf_opt_in: false,
      annual_rent_declared_kobo: null,
      has_tin: true,
      has_rsa_pin: true,
    },
    pay_rates: [rate()],
    shifts: [],
    last_rostered: null,
    lines: [],
    arrears: [],
    no_show_dates: [],
    open_line_count: 0,
    leave: [],
    ...over,
  });
  const inputs = (workers: Raw[]) =>
    parsePayrollInputs({
      version: 1,
      organisation: {
        pay_cycle_start_day: 20,
        pay_day: 25,
        standard_shift_minutes: 480,
        hourly_rate_divisor_days: 22,
        work_days_per_week: 5,
        default_work_days: [1, 2, 3, 4, 5],
        shifts_enabled: true,
      },
      period: PERIOD,
      holidays: [],
      workers,
    });
  const ok: WorkerRecordFacts = { bankOnFile: true, hasLineManager: true };

  it("counts a worker once however many gaps they have, and leaves ready workers out", () => {
    const [ready, openDays, noBank, noRate, everything] = [id(), id(), id(), id(), id()];
    const parsed = inputs([
      worker(ready),
      worker(openDays, { open_line_count: 3 }),
      worker(noBank),
      worker(noRate, { pay_rates: [] }),
      worker(everything, { open_line_count: 2, pay_rates: [] }),
    ]);
    const facts = new Map<string, WorkerRecordFacts>([
      [ready, ok],
      [openDays, ok],
      [noBank, { bankOnFile: false, hasLineManager: true }],
      [noRate, ok],
      [everything, { bankOnFile: false, hasLineManager: false }],
    ]);
    expect(workersNotReady(parsed, facts)).toBe(4);
  });

  it("doesn't count a missing RSA PIN, TIN or line manager: they don't stop a run", () => {
    const a = id();
    const parsed = inputs([
      worker(a, {
        statutory: {
          tax_state: "Lagos",
          pfa_name: null,
          nhf_opt_in: false,
          annual_rent_declared_kobo: null,
          has_tin: false,
          has_rsa_pin: false,
        },
      }),
    ]);
    expect(
      workersNotReady(parsed, new Map([[a, { bankOnFile: true, hasLineManager: false }]])),
    ).toBe(0);
  });

  it("treats a worker the workers table didn't return as not ready", () => {
    const a = id();
    expect(workersNotReady(inputs([worker(a)]), new Map())).toBe(1);
  });
});

describe("approvalStanding", () => {
  it("never makes an owner or a super admin wait", () => {
    expect(approvalStanding(["owner"], null)).toEqual({
      payrollConfirmationPending: false,
      bankApprovalPending: false,
    });
    expect(approvalStanding(["super_admin", "finance", "hr"], null)).toEqual({
      payrollConfirmationPending: false,
      bankApprovalPending: false,
    });
  });

  it("makes unconfirmed Finance wait for payroll and bank changes, HR for bank changes only", () => {
    expect(approvalStanding(["finance"], null)).toEqual({
      payrollConfirmationPending: true,
      bankApprovalPending: true,
    });
    expect(approvalStanding(["hr"], null)).toEqual({
      payrollConfirmationPending: false,
      bankApprovalPending: true,
    });
    expect(approvalStanding(["finance", "hr"], "2026-12-01T00:00:00Z")).toEqual({
      payrollConfirmationPending: false,
      bankApprovalPending: false,
    });
  });
});

describe("the payments to match row (slice 13.6)", () => {
  const row = (paymentsToMatch: TodayFacts["paymentsToMatch"]) => buildToday({ paymentsToMatch });

  it("says how many and how much, and opens the tab that holds them", () => {
    const [suggested] = row({ kobo: 417_780_00n, count: 3, suggested: true }).rows;
    expect(suggested).toEqual({
      key: "payments_to_match",
      title: "Payments to match",
      figure: "3",
      sentence: "₦417,780 · 3 payments into your bank account to match to invoices.",
      action: { label: "Match payments", href: "/app/collections?tab=suggested" },
    });
    const [other] = row({ kobo: 5_000_00n, count: 1, suggested: false }).rows;
    expect(other!.sentence).toBe("₦5,000 · 1 payment into your bank account to match to invoices.");
    expect(other!.action.href).toBe("/app/collections?tab=unmatched");
  });

  it("is absent at zero and unchecked when the read failed", () => {
    expect(row({ kobo: 0n, count: 0, suggested: false }).rows).toEqual([]);
    expect(row(null).unavailable).toEqual([
      { key: "payments_to_match", title: "Payments to match" },
    ]);
  });
});

describe("todayPlan", () => {
  const on = ALL_MODULES_ON;
  const standing = { payrollConfirmationPending: false, bankApprovalPending: false };
  const plan = (role: Parameters<typeof accessFromRole>[0], s = standing, m = on) =>
    [...todayPlan(accessFromRole(role), m, s)].sort();

  it("gives an owner every row", () => {
    expect(plan("owner")).toEqual(
      [
        "bank_changes",
        "certificates",
        "chat_reports",
        "checklists",
        "company_bank",
        "equipment",
        "expense_claims",
        "extra_approvals",
        "leave",
        "letters",
        "manager_invites",
        "no_rates",
        "overdue",
        "pay_runs",
        "hand_payments",
        "payments_to_match",
        "payroll_due",
        "purchases",
        "shift_swaps",
        "staff_documents",
        "tasks",
        "timesheets",
        "unbilled",
        "worker_invites",
      ].sort(),
    );
  });

  it("gives a line manager their team's decisions and own tasks, never approvals or money", () => {
    expect(plan("line_manager")).toEqual([
      "checklists",
      "expense_claims",
      "extra_approvals",
      "leave",
      "shift_swaps",
      "tasks",
      "timesheets",
    ]);
  });

  it("gives Finance the money rows and approvals, and of people only tasks given to them", () => {
    expect(plan("finance")).toEqual(
      [
        "bank_changes",
        "checklists",
        "company_bank",
        "expense_claims",
        "extra_approvals",
        "no_rates",
        "overdue",
        "pay_runs",
        "hand_payments",
        "payments_to_match",
        "payroll_due",
        "purchases",
        "tasks",
        "timesheets",
        "unbilled",
      ].sort(),
    );
  });

  it("gives HR people rows and payroll, and never the company bank account", () => {
    const hr = plan("hr");
    expect(hr).toContain("payroll_due");
    expect(hr).toContain("bank_changes");
    expect(hr).toContain("certificates");
    expect(hr).toContain("chat_reports");
    expect(hr).not.toContain("pay_runs");
    expect(hr).not.toContain("company_bank");
    expect(hr).not.toContain("overdue");
  });

  it("holds back approvals while an owner has not confirmed the access", () => {
    const waiting = { payrollConfirmationPending: true, bankApprovalPending: true };
    const rows = plan("finance", waiting);
    expect(rows).not.toContain("pay_runs");
    expect(rows).not.toContain("bank_changes");
    expect(rows).not.toContain("company_bank");
    expect(rows).toContain("overdue");
  });

  it("drops the rows of a part the company switched off", () => {
    const noPayroll = plan("owner", standing, { shifts: true, people: true, payroll: false });
    expect(noPayroll).not.toContain("pay_runs");
    expect(noPayroll).not.toContain("payroll_due");
    const noPeople = plan("owner", standing, { shifts: true, people: false, payroll: true });
    expect(noPeople).not.toContain("timesheets");
    expect(noPeople).not.toContain("leave");
    expect(noPeople).not.toContain("certificates");
    expect(noPeople).not.toContain("worker_invites");
  });

  it("follows a custom role's areas", () => {
    const access = accessFromRole("custom", {
      role: { id: "r", name: "Billing helper" },
      packs: ["finance"],
      areas: ["collections", "unbilled"],
      liraEnabled: false,
    });
    expect([...todayPlan(access, on, standing)].sort()).toEqual([
      "hand_payments",
      "no_rates",
      "overdue",
      "payments_to_match",
      "unbilled",
    ]);
  });

  it("shows payments to match only to those who match them on Money in (slice 13.6)", () => {
    for (const role of ["owner", "super_admin", "finance"] as const) {
      expect(plan(role), role).toContain("payments_to_match");
      expect(plan(role), role).toContain("hand_payments");
    }
    // Admins and operations managers open Money in, where the lines are held back from them.
    for (const role of ["admin", "ops_manager", "hr", "line_manager"] as const) {
      expect(plan(role), role).not.toContain("payments_to_match");
      expect(plan(role), role).not.toContain("hand_payments");
    }
    const billingOff = accessFromRole("owner", undefined, BILLING_AREAS);
    expect(todayPlan(billingOff, on, standing).has("payments_to_match")).toBe(false);
    expect(todayPlan(billingOff, on, standing).has("hand_payments")).toBe(false);
  });

  it("hides the Collections row from a role that hides Collections", () => {
    const access = accessFromRole("custom", {
      role: { id: "r", name: "No money in" },
      packs: ["finance"],
      areas: ["unbilled"],
      liraEnabled: false,
    });
    expect(todayPlan(access, on, standing).has("overdue")).toBe(false);
    expect(todayPlan(access, on, standing).has("unbilled")).toBe(true);
  });
});
