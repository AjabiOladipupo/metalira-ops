import { loadExtraWaiting } from "@/server/people/extra-approvals";
import type { Say } from "@/lib/words";
import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { hasAnyPack, canSeeArea, type Access } from "@/lib/access";
import { AGEING_BUCKET_LABEL, oldestOverdueBucket } from "@/lib/billing/ageing";
import { defaultUpTo } from "@/lib/billing/unbilled";
import { COMPANY_BANK_APPROVERS } from "@/lib/company-bank";
import { addDays } from "@/lib/dates";
import {
  type PayPeriod,
  PAYROLL_DUE_WINDOW_DAYS,
  buildToday,
  failedToday,
  nextPayPeriod,
  type PayrollDueFact,
  type TodayFacts,
  type TodayKey,
  type TodayList,
} from "@/lib/home/today";
import type { Modules } from "@/lib/modules";
import { toKobo } from "@/lib/money";
import { canAccessHref } from "@/lib/nav";
import { taskCounts } from "@/lib/project-tasks";
import { periodFor } from "@/lib/timesheets/minutes";
import { loadAgeing } from "@/server/business/collections/ageing-data";
import { PAYMENT_EDITORS } from "@/server/business/collections/payments";
import { loadLatestProposals } from "@/server/business/collections/payments-data";
import { AGEING_READERS } from "@/server/business/collections/reminders";
import { organisationToday } from "@/server/business/contracts-data";
import {
  countPayRunsWaiting,
  countPendingRequests,
  notInFilter,
  ownWorkerIds,
} from "@/server/lira/reads/data";
import { within } from "@/server/brief/within";
import { loadLeaveRequests } from "@/server/people/leave-data";
import { PAYROLL_APPROVERS, canPreparePayroll } from "@/server/payroll/runs";
import { BANK_CHANGE_APPROVERS } from "@/server/people/bank-changes";
import { loadWaitingForRates } from "@/server/business/rates-waiting";
import { loadMyTasks } from "@/server/projects/tasks";
import { payrollNotReadyOnce, unbilledOnce } from "@/server/setup/shared-reads";
import { readAllPages } from "@/server/supabase/read-all";
import { loadTimesheetSettings } from "@/server/workforce/timesheets-data";
import { readStaffParts } from "@/server/identity/staff-parts";
import { LETTER_KEEPERS } from "@/lib/letters";
import { loadChecklistCounts } from "@/server/people/checklists-data";
import { loadLetterCounts } from "@/server/people/letters-data";
import { loadOfferCounts } from "@/server/people/offers-data";
import { loadEquipmentToDo } from "@/server/people/equipment-data";
import { loadStaffDocumentCounts } from "@/server/people/staff-documents-data";
import { CONTRACT_ENDING_DAYS, LEAVE_WAITING_DAYS, type ReminderId } from "@/lib/reminders";
import type { Database } from "@/types/db";

import { activeReminders, payWindow } from "./reminders";

/**
 * Home's "Needs you today" list (slice 11.1, docs/PHASE_11.md "11.1"): the reads behind
 * src/lib/home/today.ts, each run as the signed-in person under their own RLS (never the secret
 * key), only for the rows their role packs, the company's modules and their role's areas allow
 * (`todayPlan`, the same `canAccessHref` check the pages use), and all in parallel. Counts only:
 * no name, amount of pay or personal number is read here. A read that fails leaves its row as
 * "Couldn't check" and never stops the rest.
 */

type Client = SupabaseClient<Database>;

/** What `todayPlan` needs to know about the person beyond their access. */
export interface ApprovalStanding {
  /**
   * Finance a super admin gave and no owner has confirmed (MLCR6): can't approve, return,
   * reverse or release payroll. Owners and super admins never wait.
   */
  payrollConfirmationPending: boolean;
  /**
   * HR or Finance a super admin gave and no owner has confirmed (MLCR8): can't approve a
   * worker's bank-detail change or a company bank-account change.
   */
  bankApprovalPending: boolean;
}

/** The standing from a membership's packs and `payroll_approver_confirmed_at`. */
export function approvalStanding(
  packs: readonly string[],
  confirmedAt: string | null,
): ApprovalStanding {
  const held = new Set(packs);
  if (held.has("owner") || held.has("super_admin")) {
    return { payrollConfirmationPending: false, bankApprovalPending: false };
  }
  const unconfirmed = confirmedAt === null;
  return {
    payrollConfirmationPending: held.has("finance") && unconfirmed,
    bankApprovalPending: (held.has("finance") || held.has("hr")) && unconfirmed,
  };
}

const ROW_PAGES: Record<TodayKey, string> = {
  pay_runs: "/app/payroll",
  bank_changes: "/app/people/approvals",
  company_bank: "/app/settings/bank-account",
  timesheets: "/app/timesheets",
  leave: "/app/leave",
  shift_swaps: "/app/roster/swaps",
  chat_reports: "/app/chat/reports",
  certificates: "/app/people/certificates",
  staff_documents: "/app/people/documents",
  letters: "/app/people/letters",
  equipment: "/app/people/equipment/new",
  expense_claims: "/app/expenses",
  purchases: "/app/purchases",
  extra_approvals: "/app/inbox",
  checklists: "/app/people/checklists",
  payroll_due: "/app/payroll",
  payments_to_match: "/app/collections",
  hand_payments: "/app/collections",
  overdue: "/app/collections/ageing",
  unbilled: "/app/unbilled",
  no_rates: "/app/unbilled",
  worker_invites: "/app/people/invites",
  manager_invites: "/app/settings/team",
  tasks: "/app/my-tasks",
  remind_rota: "/app/roster",
  remind_hours: "/app/timesheets",
  remind_leave: "/app/leave",
  remind_contracts: "/app/clients",
  remind_pay: "/app/payroll",
};

/** Slice 4.5: each reminder's row, which shows only while the company has the reminder on. */
export const REMINDER_ROWS = {
  remind_rota: "rota_unpublished",
  remind_hours: "hours_before_payday",
  remind_leave: "leave_waiting",
  remind_contracts: "contract_ending",
  remind_pay: "pay_details_missing",
} as const satisfies Partial<Record<TodayKey, ReminderId>>;

/**
 * The rows this person may see: the screen the row's button opens must open for them (role,
 * module and area, `canAccessHref`), and for an approval they must be someone who may give it
 * and not be waiting for an owner's confirmation. The reads then leave out anything they raised
 * themselves, as the screens do.
 */
export function todayPlan(
  access: Access,
  modules: Modules,
  standing: ApprovalStanding,
  reminders: ReadonlySet<ReminderId> = new Set(),
): ReadonlySet<TodayKey> {
  const keys = new Set<TodayKey>();
  const opens = (key: TodayKey) => canAccessHref(access, ROW_PAGES[key], modules);
  for (const key of Object.keys(ROW_PAGES) as TodayKey[]) {
    if (!opens(key)) continue;
    switch (key) {
      case "pay_runs":
        if (!hasAnyPack(access, PAYROLL_APPROVERS) || standing.payrollConfirmationPending) continue;
        break;
      case "bank_changes":
        if (!hasAnyPack(access, BANK_CHANGE_APPROVERS) || standing.bankApprovalPending) continue;
        break;
      case "company_bank":
        if (!hasAnyPack(access, COMPANY_BANK_APPROVERS) || standing.bankApprovalPending) continue;
        break;
      case "payments_to_match":
      case "hand_payments":
        // Money in lists the waiting credits, with their amounts, only for those who match them.
        if (!hasAnyPack(access, PAYMENT_EDITORS) || !canSeeArea(access, "collections")) continue;
        break;
      case "overdue":
        // Collections' ageing, as the tile read it before: the readers who also show Collections.
        if (!hasAnyPack(access, AGEING_READERS) || !canSeeArea(access, "collections")) continue;
        break;
      case "purchases":
        // Slice 6.2: only those who can ever decide one (first approver or owner).
        if (!hasAnyPack(access, ["owner", "admin", "finance", "ops_manager"])) continue;
        break;
      case "extra_approvals":
        // Slice 4.2a: any manager may be the chosen approver, but a role hiding People gives none.
        if (!canSeeArea(access, "people")) continue;
        break;
      case "remind_rota":
        // Slice 4.5: the company's rota, not a line manager's own team.
        if (!hasAnyPack(access, ["owner", "super_admin", "admin", "ops_manager", "hr"])) continue;
        break;
      case "remind_contracts":
        if (!hasAnyPack(access, ["owner", "super_admin", "admin", "finance", "ops_manager"]))
          continue;
        break;
      case "remind_pay":
        if (!canPreparePayroll(access)) continue;
        break;
      default:
        break;
    }
    if (key in REMINDER_ROWS && !reminders.has(REMINDER_ROWS[key as keyof typeof REMINDER_ROWS])) {
      continue;
    }
    keys.add(key);
  }
  return keys;
}

async function guarded<T>(
  key: TodayKey,
  run: () => Promise<T>,
  limitMs?: number,
): Promise<T | null> {
  try {
    return await (limitMs === undefined ? run() : within(run, limitMs)); // ML.1
  } catch (e) {
    console.error(`home.today_read_failed: ${key} ${e instanceof Error ? e.name : "unknown"}`);
    return null;
  }
}

function counted(result: { count: number | null; error: { code: string } | null }): number {
  if (result.error) throw new Error(`Could not count (${result.error.code})`);
  return result.count ?? 0;
}

const CHUNK = 100;

/** Whose timesheet days the person may decide (also the inbox's, ./inbox.ts). */
export async function timesheetScope(
  supabase: Client,
  organisationId: string,
  userId: string,
  access: Access,
): Promise<{ kind: "all"; notIn: string | null } | { kind: "ids"; ids: string[] }> {
  if (hasAnyPack(access, ["owner", "admin", "ops_manager"])) {
    return {
      kind: "all",
      notIn: notInFilter(await ownWorkerIds(supabase, organisationId, userId)),
    };
  }
  const { data, error } = await supabase.rpc("my_reportees", {
    p_organisation_id: organisationId,
  });
  if (error) throw new Error(`Could not read your team (${error.code})`);
  return { kind: "ids", ids: (data ?? []).map((r) => r.id) };
}

/**
 * Timesheet days the person may decide, open (pending or disputed) before today, in this pay
 * period and the last. As private.timesheet_can_decide: owner, admin and ops manager decide
 * anyone's days but their own; everyone else only their reportees' (public.my_reportees). A day
 * still running (today's shifts) can't be approved yet, so only days before today count.
 */
async function timesheetFact(
  supabase: Client,
  organisationId: string,
  userId: string,
  access: Access,
  today: string,
): Promise<TodayFacts["timesheets"]> {
  const { payCycleStartDay } = await loadTimesheetSettings(supabase, organisationId);
  const current = periodFor(today, payCycleStartDay);
  const previous = periodFor(addDays(current.start, -1), payCycleStartDay);
  const scope = await timesheetScope(supabase, organisationId, userId, access);

  const days = async (from: string, to: string): Promise<number> => {
    if (to < from) return 0;
    const base = () =>
      supabase
        .from("timesheet_lines")
        .select("id", { count: "exact", head: true })
        .eq("organisation_id", organisationId)
        .in("status", ["pending", "disputed"])
        .gte("work_date", from)
        .lte("work_date", to);
    if (scope.kind === "all") {
      const query = base();
      return counted(await (scope.notIn ? query.not("worker_id", "in", scope.notIn) : query));
    }
    let sum = 0;
    for (let i = 0; i < scope.ids.length; i += CHUNK) {
      sum += counted(await base().in("worker_id", scope.ids.slice(i, i + CHUNK)));
    }
    return sum;
  };

  const yesterday = addDays(today, -1);
  const [lastPeriodDays, thisPeriodDays] = await Promise.all([
    days(previous.start, previous.end < yesterday ? previous.end : yesterday),
    days(current.start, yesterday),
  ]);
  return {
    days: lastPeriodDays + thisPeriodDays,
    lastPeriodDays,
    // The older period first: its days are the ones payroll is waiting for.
    href: lastPeriodDays > 0 ? `/app/timesheets?period=${previous.start}` : "/app/timesheets",
  };
}

/** Leave requests at the step this person decides (line manager's step 1, or HR's step 2). */
async function leaveFact(
  supabase: Client,
  organisationId: string,
  /** Slice 4.5: only those asked for before this moment. */
  askedBefore?: number,
): Promise<number> {
  const rows = await loadLeaveRequests(supabase, organisationId, {
    statuses: ["pending_line_manager", "pending_hr"],
  });
  return rows.filter(
    (r) =>
      (r.canDecideStep1 || r.canDecideStep2) &&
      (askedBefore === undefined || Date.parse(r.createdAt) < askedBefore),
  ).length;
}

/** Workers' own certificate uploads waiting for a check, never the person's own. */
async function certificatesFact(
  supabase: Client,
  organisationId: string,
  userId: string,
): Promise<number> {
  const own = notInFilter(await ownWorkerIds(supabase, organisationId, userId));
  const query = supabase
    .from("worker_certificates")
    .select("id", { count: "exact", head: true })
    .eq("organisation_id", organisationId)
    .eq("status", "pending")
    // `neq` alone would drop rows whose created_by is null (a null never differs in SQL).
    .or(`created_by.is.null,created_by.neq.${userId}`);
  return counted(await (own ? query.not("worker_id", "in", own) : query));
}

/**
 * Active workers with an open, unexpired app invite and no PIN set yet: the "Invited" count on
 * People > Worker app invites (src/server/identity/worker-invites.ts), whose status counts a
 * credentials row without a PIN as not signed up, as this does. Invites are read in pages (no
 * 2,000-row cut); past 50,000 the read refuses and the row says it couldn't check.
 */
async function workerInvitesFact(
  supabase: Client,
  organisationId: string,
  now: string,
): Promise<number> {
  const { data, error } = await readAllPages<{ id: string; worker_id: string }>(
    (after, limit) => {
      const query = supabase
        .from("worker_invites")
        .select("id, worker_id")
        .eq("organisation_id", organisationId)
        .is("used_at", null)
        .is("revoked_at", null)
        .gt("expires_at", now)
        .order("id")
        .limit(limit);
      return after ? query.gt("id", after) : query;
    },
    (row) => row.id,
  );
  if (error) throw new Error(`Could not read invites (${error.code})`);
  const invited = [...new Set(data.map((i) => i.worker_id))];
  const pending = new Set<string>();
  for (let i = 0; i < invited.length; i += CHUNK) {
    const ids = invited.slice(i, i + CHUNK);
    const [active, creds] = await Promise.all([
      supabase
        .from("workers")
        .select("id")
        .eq("organisation_id", organisationId)
        .eq("status", "active")
        .in("id", ids),
      supabase
        .from("worker_credentials")
        .select("worker_id")
        .eq("organisation_id", organisationId)
        .not("pin_set_at", "is", null)
        .in("worker_id", ids),
    ]);
    if (active.error) throw new Error(`Could not read workers (${active.error.code})`);
    if (creds.error) throw new Error(`Could not read sign-ins (${creds.error.code})`);
    const joined = new Set((creds.data ?? []).map((c) => c.worker_id));
    for (const w of active.data ?? []) if (!joined.has(w.id)) pending.add(w.id);
  }
  return pending.size;
}

/** Manager invites sent and not yet accepted, revoked or expired. */
async function managerInvitesFact(
  supabase: Client,
  organisationId: string,
  now: string,
): Promise<number> {
  return counted(
    await supabase
      .from("membership_invites")
      .select("id", { count: "exact", head: true })
      .eq("organisation_id", organisationId)
      .is("accepted_at", null)
      .is("revoked_at", null)
      .gt("expires_at", now),
  );
}

/**
 * Payroll due: the oldest regular run whose pay day has passed and isn't released (draft, review
 * or approved, pay day in the last 60 days), else the next pay day when it is within
 * `PAYROLL_DUE_WINDOW_DAYS`, with how many of the coming run's people aren't ready (the payroll
 * readiness check's counts). The readiness read runs only inside the window, so Home stays quick
 * the rest of the month.
 */
async function payrollDueFact(
  supabase: Client,
  organisationId: string,
  userId: string,
  today: string,
  payCycleStartDay: number,
  payDay: number,
  canPrepare: boolean,
): Promise<PayrollDueFact | null> {
  const { data: late, error } = await supabase
    .from("payroll_runs")
    .select("status, pay_date")
    .eq("organisation_id", organisationId)
    .eq("kind", "regular")
    .in("status", ["draft", "review", "approved"])
    .is("discarded_at", null)
    .lt("pay_date", today)
    .gte("pay_date", addDays(today, -60))
    .order("pay_date", { ascending: true })
    .limit(1);
  if (error) throw new Error(`Could not read payroll runs (${error.code})`);
  const overdue = late?.[0];
  if (
    overdue &&
    (overdue.status === "draft" || overdue.status === "review" || overdue.status === "approved")
  ) {
    return {
      today,
      payDate: overdue.pay_date,
      workers: 0,
      notReady: 0,
      runStatus: overdue.status,
      canPrepare,
    };
  }
  const period = nextPayPeriod(today, payCycleStartDay, payDay);
  if (period.payDate > addDays(today, PAYROLL_DUE_WINDOW_DAYS)) {
    return { today, payDate: period.payDate, workers: 0, notReady: 0, runStatus: null, canPrepare };
  }
  // Shared for the request with "Get ready for payroll", which reads the same period (11.7 M1).
  const { readiness, notReady } = await payrollNotReadyOnce(
    supabase,
    organisationId,
    userId,
    period.start,
  );
  const status = readiness.run?.status;
  return {
    today,
    payDate: readiness.payDate,
    workers: readiness.workers,
    notReady,
    runStatus:
      status === "draft" || status === "review" || status === "approved" || status === "released"
        ? status
        : null,
    canPrepare,
  };
}

/** Slice 13.8: the entries on Money in's "Look at these", by the database's own rule. */
async function handPaymentsFact(supabase: Client, organisationId: string): Promise<number> {
  const { data, error } = await readAllPages(
    (after, limit) => {
      const query = supabase
        .rpc("hand_payments_to_look_at", { p_organisation_id: organisationId })
        .order("payment_id")
        .limit(limit);
      return after ? query.gt("payment_id", after) : query;
    },
    (row) => row.payment_id,
  );
  if (error) throw new Error(`Could not read the payments entered by hand (${error.code})`);
  return data.length;
}

/**
 * Slice 13.6: the credits Money in lists as waiting (its Suggested and Not matched tabs), added up.
 * A credit from a suspected duplicate statement line isn't among them there, nor here.
 */
async function paymentsToMatchFact(
  supabase: Client,
  organisationId: string,
): Promise<TodayFacts["paymentsToMatch"]> {
  const { data, error } = await readAllPages(
    (after, limit) => {
      const query = supabase
        .from("bank_statement_lines")
        .select("id, amount_kobo::text")
        .eq("organisation_id", organisationId)
        .eq("direction", "credit")
        .eq("status", "new")
        .order("id")
        .limit(limit);
      return after ? query.gt("id", after) : query;
    },
    (row) => row.id,
  );
  if (error) throw new Error(`Could not read the credits waiting (${error.code})`);
  const ids = data.map((row) => row.id);
  let suggested = false;
  for (let i = 0; i < ids.length && !suggested; i += CHUNK) {
    const chunk = await loadLatestProposals(supabase, organisationId, ids.slice(i, i + CHUNK));
    suggested = [...chunk.values()].some((p) => p.level !== "none");
  }
  return {
    count: ids.length,
    kobo: data.reduce((sum, row) => sum + toKobo(row.amount_kobo), 0n),
    suggested,
  };
}

async function overdueFact(
  supabase: Client,
  organisationId: string,
  today: string,
): Promise<TodayFacts["overdue"]> {
  const { ageing } = await loadAgeing(supabase, organisationId, { today });
  const oldest = oldestOverdueBucket(ageing.totals);
  return {
    kobo: ageing.overdue.kobo,
    count: ageing.overdue.count,
    oldest: oldest ? AGEING_BUCKET_LABEL[oldest] : null,
  };
}

async function unbilledFact(
  supabase: Client,
  organisationId: string,
  userId: string,
  today: string,
): Promise<TodayFacts["unbilled"]> {
  // Shared for the request with "Get ready to bill", which reads the same queue (11.7 M1).
  const { queue } = await unbilledOnce(supabase, organisationId, userId, defaultUpTo(today));
  return { invoices: queue.invoiceCount };
}

/** Slice 13.7: worked days with no agreed price, once a calendar month of them has ended. */
async function noRatesFact(
  supabase: Client,
  organisationId: string,
  today: string,
): Promise<TodayFacts["noRates"]> {
  const month = `${today.slice(0, 7)}-01`;
  const late = (await loadWaitingForRates(supabase, organisationId)).filter(
    (w) => w.oldest !== null && w.oldest < month,
  );
  const [first] = late;
  return {
    days: late.reduce((sum, w) => sum + w.days, 0),
    clients: new Set(late.map((w) => w.clientId)).size,
    ageDays: first?.ageDays ?? 0,
    href: "/app/unbilled#no-rate",
  };
}

/** Slice 14.6. The database leaves out any report that is about this person. */
async function chatReportsFact(supabase: Client, organisationId: string): Promise<number> {
  const { data, error } = await supabase.rpc("chat_reports_waiting", {
    p_organisation_id: organisationId,
  });
  if (error) throw new Error(`Could not count the chat reports (${error.code})`);
  return data;
}

/** Slice 3.1: the database counts only what this person may decide, and nothing while swaps are off. */
async function shiftSwapsFact(supabase: Client, organisationId: string): Promise<number> {
  const { data, error } = await supabase.rpc("shift_claims_waiting", {
    p_organisation_id: organisationId,
  });
  if (error) throw new Error(`Could not count the shift requests (${error.code})`);
  return data;
}

async function tasksFact(supabase: Client, organisationId: string, today: string): Promise<number> {
  const tasks = await loadMyTasks(supabase, organisationId);
  return taskCounts(tasks, today).overdue;
}

async function rotaReminderFact(
  supabase: Client,
  organisationId: string,
): Promise<NonNullable<TodayFacts["remindRota"]>> {
  const { data, error } = await supabase.rpc("reminder_rota_places", {
    p_organisation_id: organisationId,
  });
  if (error) throw new Error(`Could not read the rota (${error.code})`);
  const found = data as { count?: unknown; names?: unknown } | null;
  return {
    count: typeof found?.count === "number" ? found.count : 0,
    names: Array.isArray(found?.names) ? found.names.map(String) : [],
  };
}

async function contractsReminderFact(
  supabase: Client,
  organisationId: string,
  today: string,
): Promise<number> {
  return counted(
    await supabase
      .from("contracts")
      .select("id", { count: "exact", head: true })
      .eq("organisation_id", organisationId)
      .eq("status", "active")
      .gte("end_date", today)
      .lte("end_date", addDays(today, CONTRACT_ENDING_DAYS)),
  );
}

async function hoursReminderFact(
  supabase: Client,
  organisationId: string,
  userId: string,
  access: Access,
  today: string,
  period: PayPeriod,
): Promise<NonNullable<TodayFacts["remindHours"]>> {
  const scope = await timesheetScope(supabase, organisationId, userId, access);
  const href = `/app/timesheets?period=${period.start}`;
  const to = period.end < addDays(today, -1) ? period.end : addDays(today, -1);
  const count = async (ids: string[] | null) => {
    let query = supabase
      .from("timesheet_lines")
      .select("id", { count: "exact", head: true })
      .eq("organisation_id", organisationId)
      .in("status", ["pending", "disputed"])
      .gte("work_date", period.start)
      .lte("work_date", to);
    if (scope.kind === "all" && scope.notIn) query = query.not("worker_id", "in", scope.notIn);
    if (ids) query = query.in("worker_id", ids);
    return counted(await query);
  };
  let days = 0;
  if (scope.kind === "all") days = await count(null);
  else {
    for (let i = 0; i < scope.ids.length; i += CHUNK) {
      days += await count(scope.ids.slice(i, i + CHUNK));
    }
  }
  return { days, payDate: period.payDate, href };
}

async function payDetailsReminderFact(
  supabase: Client,
  organisationId: string,
  userId: string,
  period: PayPeriod,
): Promise<NonNullable<TodayFacts["remindPay"]>> {
  const { readiness } = await payrollNotReadyOnce(supabase, organisationId, userId, period.start);
  return {
    noRate: readiness.workersMissingPayRate,
    noBank: readiness.workersMissingBankDetails,
    payDate: period.payDate,
  };
}

export interface TodayInput {
  /** The company's own words (slice 12.5); left out, the app's. */
  say?: Say;
  supabase: Client;
  organisationId: string;
  userId: string;
  access: Access;
  modules: Modules;
  payCycleStartDay: number;
  payDay: number;
  /** Slice ML.1: a row that takes longer than this says it couldn't be checked. */
  limitMs?: number;
}

/** The person's membership standing for approvals, from their own row. */
export async function loadStanding(
  supabase: Client,
  organisationId: string,
  userId: string,
): Promise<ApprovalStanding> {
  const { data, error } = await supabase
    .from("memberships")
    .select("packs, payroll_approver_confirmed_at")
    .eq("organisation_id", organisationId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Error(`Could not read your membership (${error.code})`);
  // No row reads as waiting: fail closed, so no approval row shows without a confirmed standing.
  if (!data) return { payrollConfirmationPending: true, bankApprovalPending: true };
  return approvalStanding(data.packs, data.payroll_approver_confirmed_at);
}

const APPROVAL_KEYS = ["pay_runs", "bank_changes", "company_bank"] as const;
export const NOT_CONFIRMED: ApprovalStanding = {
  payrollConfirmationPending: true,
  bankApprovalPending: true,
};

/**
 * Everything the person's Home list needs, in parallel, each read under their own RLS. Never
 * throws: a read that fails is "Couldn't check", and a list that can't start (the company's
 * today) is `failedToday()`, so Home never reads a failure as "all clear".
 */
export async function loadTodayList(input: TodayInput): Promise<TodayList> {
  const { supabase, organisationId: org, userId, access, modules } = input;
  let today: string;
  try {
    today = await organisationToday(supabase, org);
  } catch (e) {
    console.error(`home.today_read_failed: today ${e instanceof Error ? e.name : "unknown"}`);
    return failedToday();
  }
  const now = new Date().toISOString();
  const standing = await guarded(
    "pay_runs",
    () => loadStanding(supabase, org, userId),
    input.limitMs,
  );
  // A failed standing read hides the approval rows as rows (fail closed) but the page says it
  // couldn't check them: the rows this person would otherwise have are shown as unavailable.
  const reminders = await activeReminders(supabase, org);
  const plan = todayPlan(access, modules, standing ?? NOT_CONFIRMED, reminders);
  const approvalsUnchecked: ReadonlySet<TodayKey> = standing
    ? new Set()
    : new Set(
        [
          ...todayPlan(access, modules, {
            payrollConfirmationPending: false,
            bankApprovalPending: false,
          }),
        ].filter((key) => (APPROVAL_KEYS as readonly TodayKey[]).includes(key)),
      );
  const read = <T>(key: TodayKey, run: () => Promise<T>): Promise<T | null | undefined> =>
    plan.has(key) ? guarded(key, run, input.limitMs) : Promise.resolve(undefined);

  // Slice 4.5: the two "before pay day" reminders speak only while the next pay day is near.
  const window =
    plan.has("remind_hours") || plan.has("remind_pay")
      ? await guarded(
          "payroll_due",
          () => payWindow(supabase, org, today, input.payCycleStartDay, input.payDay),
          input.limitMs,
        )
      : null;

  const [
    payRuns,
    bankChanges,
    companyBank,
    timesheets,
    leave,
    certificates,
    staffDocuments,
    letters,
    equipment,
    expenseClaims,
    purchases,
    extraApprovals,
    checklists,
    payrollDue,
    paymentsToMatch,
    handPayments,
    overdue,
    unbilled,
    noRates,
    workerInvites,
    managerInvites,
    overdueTasks,
    chatReports,
    shiftSwaps,
    remindRota,
    remindHours,
    remindLeave,
    remindContracts,
    remindPay,
  ] = await Promise.all([
    read("pay_runs", () => countPayRunsWaiting(supabase, org, userId)),
    read("bank_changes", () => countPendingRequests(supabase, org, userId, "bank_detail_change")),
    read("company_bank", () => countPendingRequests(supabase, org, userId, "company_bank")),
    read("timesheets", () => timesheetFact(supabase, org, userId, access, today)),
    read("leave", () => leaveFact(supabase, org)),
    read("certificates", () => certificatesFact(supabase, org, userId)),
    // Slice 2.1: no row at all while the company has Documents off.
    read("staff_documents", async () =>
      (await readStaffParts(supabase, org)).documents
        ? loadStaffDocumentCounts(supabase, org)
        : undefined,
    ),
    // Slice 2.2a: likewise while Letters is off.
    read("letters", async () =>
      (await readStaffParts(supabase, org)).letters
        ? {
            ...(await loadLetterCounts(supabase, org)),
            // Slice 2.2b: only those who may know of job offers.
            ...(hasAnyPack(access, LETTER_KEEPERS)
              ? await loadOfferCounts(supabase, org).then((o) => ({
                  offersToDo: o.todo,
                  offersStuck: o.stuck,
                }))
              : {}),
          }
        : undefined,
    ),
    // Slice 2.4: only for those who keep the register, whose page this row is about.
    read("equipment", async () =>
      (await readStaffParts(supabase, org)).equipment
        ? loadEquipmentToDo(supabase, org)
        : undefined,
    ),
    // Slice 3.2: no row unless some claim waits for this person.
    read("expense_claims", async () => {
      const { data, error } = await supabase.rpc("expense_claims_to_decide", {
        p_organisation_id: org,
      });
      if (error) throw new Error(`Could not count the claims (${error.code})`);
      return data;
    }),
    // Slice 6.2: 0 while Buying is off.
    read("purchases", async () => {
      const { data, error } = await supabase.rpc("purchases_to_decide", {
        p_organisation_id: org,
      });
      if (error) throw new Error(`Could not count the requests (${error.code})`);
      return data;
    }),
    // Slice 4.2a: no row unless a request waits for this person's extra approval.
    read("extra_approvals", async () => (await loadExtraWaiting(supabase, org)).length),
    // Slice 2.3: likewise while Checklists is off.
    read("checklists", async () =>
      (await readStaffParts(supabase, org)).checklists
        ? loadChecklistCounts(supabase, org)
        : undefined,
    ),
    read("payroll_due", () =>
      payrollDueFact(
        supabase,
        org,
        userId,
        today,
        input.payCycleStartDay,
        input.payDay,
        canPreparePayroll(access),
      ),
    ),
    read("payments_to_match", () => paymentsToMatchFact(supabase, org)),
    read("hand_payments", () => handPaymentsFact(supabase, org)),
    read("overdue", () => overdueFact(supabase, org, today)),
    read("unbilled", () => unbilledFact(supabase, org, userId, today)),
    read("no_rates", () => noRatesFact(supabase, org, today)),
    read("worker_invites", () => workerInvitesFact(supabase, org, now)),
    read("manager_invites", () => managerInvitesFact(supabase, org, now)),
    read("tasks", () => tasksFact(supabase, org, today)),
    read("chat_reports", () => chatReportsFact(supabase, org)),
    read("shift_swaps", () => shiftSwapsFact(supabase, org)),
    read("remind_rota", () => rotaReminderFact(supabase, org)),
    window
      ? read("remind_hours", () => hoursReminderFact(supabase, org, userId, access, today, window))
      : undefined,
    read("remind_leave", () =>
      leaveFact(supabase, org, Date.parse(now) - LEAVE_WAITING_DAYS * 86_400_000),
    ),
    read("remind_contracts", () => contractsReminderFact(supabase, org, today)),
    window
      ? read("remind_pay", () => payDetailsReminderFact(supabase, org, userId, window))
      : undefined,
  ]);

  return buildToday(
    {
      payRuns: approvalsUnchecked.has("pay_runs") ? null : payRuns,
      bankChanges: approvalsUnchecked.has("bank_changes") ? null : bankChanges,
      companyBank: approvalsUnchecked.has("company_bank") ? null : companyBank,
      timesheets,
      leave,
      shiftSwaps,
      certificates,
      staffDocuments,
      letters,
      equipment,
      expenseClaims,
      purchases,
      extraApprovals,
      checklists,
      payrollDue,
      paymentsToMatch,
      handPayments,
      overdue,
      unbilled,
      noRates,
      workerInvites,
      managerInvites,
      overdueTasks,
      chatReports,
      remindRota,
      remindHours,
      remindLeave,
      remindContracts,
      remindPay,
    },
    input.say,
  );
}
