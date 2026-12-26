import { formatDate } from "@/lib/dates";
import type { ManagerRole } from "@/lib/roles";

/**
 * Expense claims (slice 3.2; docs/PHASE_12_WAVE_3.md). Isomorphic. The database repeats every rule
 * (migration 20270113110000): who may approve, the second person above the limit, and never one's own.
 */
export const EXPENSE_CATEGORIES = [
  ["transport", "Transport"],
  ["meals", "Meals"],
  ["accommodation", "Accommodation"],
  ["phone_data", "Phone and data"],
  ["supplies", "Supplies"],
  ["repairs", "Repairs"],
  ["other", "Something else"],
] as const;

export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number][0];

export const EXPENSE_CATEGORY_IDS = EXPENSE_CATEGORIES.map(([id]) => id) as [
  ExpenseCategory,
  ...ExpenseCategory[],
];

export function expenseCategoryLabel(id: string): string {
  return EXPENSE_CATEGORIES.find(([key]) => key === id)?.[1] ?? "Expense";
}

/** The same words, for the payroll engine: "what it was spent on", not a staff category. */
export const expenseSpentFor = expenseCategoryLabel;

export type ExpenseStatus =
  | "waiting_manager"
  | "waiting_finance"
  | "approved"
  | "rejected"
  | "withdrawn"
  | "cancelled"
  | "paid_outside";

export const EXPENSE_STATUS_TEXT: Record<ExpenseStatus, string> = {
  waiting_manager: "Waiting for the line manager",
  waiting_finance: "Waiting for Finance",
  approved: "Approved, waiting to be paid with salary",
  rejected: "Not approved",
  withdrawn: "Taken back",
  cancelled: "Cancelled after approval",
  paid_outside: "Paid outside payroll",
};

/** Said wherever approved claims are shown. */
export const EXPENSE_HOW_PAID =
  "Approved claims are paid with the next monthly pay run, as Expenses repaid on the payslip.";

/** What an approver ticks, stored with the approval. */
export const EXPENSE_CONFIRM_TEXT =
  "This was a business expense, and not more than the receipt shows.";

/** What can't be claimed (docs/RULES_NIGERIA.md, the accountant's answer of 24 Dec 2026). */
export const EXPENSE_NOT_CLAIMABLE =
  "Personal or household items, and travel between home and your usual workplace, can't be claimed. Confirm unusual cases with a tax adviser.";

export const DEFAULT_EXPENSE_LIMIT_KOBO = 5_000_000n;
export const MAX_EXPENSE_KOBO = 1_000_000_000n;

export const EXPENSE_RECEIPTS_BUCKET = "expense-receipts";
export const MAX_RECEIPT_BYTES = 1_500_000;
export const RECEIPT_MAX_SIDE = 2000;

/**
 * The expenses repaid inside a run's (or payslip's) net pay: what net holds beyond gross less
 * what was taken out. ₦0 on anything that repays none.
 */
export function expensesRepaidKobo(t: {
  grossKobo: bigint;
  payeKobo: bigint;
  pensionEmployeeKobo: bigint;
  nhfKobo: bigint;
  otherDeductionsKobo: bigint;
  netKobo: bigint;
}): bigint {
  return (
    t.netKobo -
    (t.grossKobo - t.payeKobo - t.pensionEmployeeKobo - t.nhfKobo - t.otherDeductionsKobo)
  );
}

/** Who changes the switch and the limit. */
export const EXPENSE_SETTERS = ["owner", "super_admin"] as const satisfies readonly ManagerRole[];

export interface ExpenseState {
  enabled: boolean;
  financeLimitKobo: bigint;
  /** The signed-in person's own employee record, when they have one and still work there. */
  workerId: string | null;
  hasOwnClaims: boolean;
  today: string;
}

/** Where an approved claim is in payroll. */
export interface ExpensePay {
  state: "in_run" | "paid";
  payDate: string;
}

export function expenseStatusText(c: { status: ExpenseStatus; pay: ExpensePay | null }): string {
  if (c.status === "approved" && c.pay) {
    const day = formatDate(c.pay.payDate);
    return c.pay.state === "paid"
      ? `Paid with salary, pay date ${day}`
      : `In the pay run for ${day}`;
  }
  return EXPENSE_STATUS_TEXT[c.status];
}

export interface ExpenseClaim {
  id: string;
  workerId: string;
  category: string;
  amountKobo: string;
  spentOn: string;
  note: string;
  siteName: string | null;
  needsFinance: boolean;
  /** Slice 4.2a: who the company's extra approval waits for, else null. */
  extraWaiting: string | null;
  /** Slice 4.6: the person reading already approved a step, so they can only reject. */
  barred: boolean;
  /** Slice 4.2b: "X, for Y" for each step a stand-in answered, else null. */
  standIn?: string | null;
  sentAt: string;
  status: ExpenseStatus;
  reason: string | null;
  pay: ExpensePay | null;
}

export interface ReviewClaim extends ExpenseClaim {
  siteId: string | null;
  workerName: string;
  staffId: string;
  own: boolean;
  /** The step the viewer may take now. */
  can: "manager" | "finance" | null;
  lookAlikes: number;
  /** Why salary may never pay it: the person has left, or is left off payroll. */
  payrollWarning: "ended" | "left_off" | null;
  cost: {
    tagKind: "site" | "client" | "overhead" | string;
    siteId: string | null;
    clientId: string | null;
    projectId: string | null;
    rebillable: boolean;
    billed: boolean;
  } | null;
}

export interface Named {
  id: string;
  name: string;
}

export interface ExpenseTagOptions {
  sites: Named[];
  clients: Named[];
  projects: Named[];
}

export type ExpenseGroup = "waiting" | "approved" | "closed";

export const EXPENSE_GROUPS: readonly (readonly [ExpenseGroup, string])[] = [
  ["waiting", "Waiting"],
  ["approved", "Approved"],
  ["closed", "Closed"],
];

export const EXPENSE_PAGE_SIZE = 20;
