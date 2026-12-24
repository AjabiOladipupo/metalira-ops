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

export type ExpenseStatus =
  "waiting_manager" | "waiting_finance" | "approved" | "rejected" | "withdrawn" | "cancelled";

export const EXPENSE_STATUS_TEXT: Record<ExpenseStatus, string> = {
  waiting_manager: "Waiting for the line manager",
  waiting_finance: "Waiting for Finance",
  // Paying with salary is not built yet, so nothing here says "paid".
  approved: "Approved, waiting to be paid with salary",
  rejected: "Not approved",
  withdrawn: "Taken back",
  cancelled: "Cancelled after approval",
};

/** Said wherever approved claims are shown, until claims can go on a payslip. */
export const EXPENSE_NOT_PAID_YET =
  "The app doesn't put claims on payslips yet. Approved claims wait here to be paid with salary.";

export const DEFAULT_EXPENSE_LIMIT_KOBO = 5_000_000n;
export const MAX_EXPENSE_KOBO = 1_000_000_000n;

export const EXPENSE_RECEIPTS_BUCKET = "expense-receipts";
export const MAX_RECEIPT_BYTES = 1_500_000;
export const RECEIPT_MAX_SIDE = 2000;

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

export interface ExpenseClaim {
  id: string;
  workerId: string;
  category: string;
  amountKobo: string;
  spentOn: string;
  note: string;
  siteName: string | null;
  needsFinance: boolean;
  sentAt: string;
  status: ExpenseStatus;
  reason: string | null;
}

export interface ReviewClaim extends ExpenseClaim {
  siteId: string | null;
  workerName: string;
  staffId: string;
  own: boolean;
  /** The step the viewer may take now. */
  can: "manager" | "finance" | null;
  lookAlikes: number;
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
