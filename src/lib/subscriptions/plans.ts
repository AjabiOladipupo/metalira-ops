/**
 * Metalira's own subscription plans (slice 9.4; docs/SUBSCRIPTION_MODEL.md section 1, approved by
 * the owner on 12 Dec 2026: "go with the subscription proposal"). Pure and browser-safe: the
 * Subscription page renders these, the daily job prices from them.
 *
 * Prices are before VAT and whole naira, so every figure is an exact kobo amount (rule 1). A plan
 * is a dated version (rule 3): `PLAN_VERSIONS_V1` must equal the rows migration
 * 20261212150000_subscriptions.sql seeds in `public.subscription_plans` (tests/rls/subscriptions.test.ts
 * compares them). A price change is a new version from a later date, never an edit.
 */

import type { Kobo } from "@/lib/money";

export const PLAN_CODES = ["services", "workforce", "operations", "complete"] as const;
export type PlanCode = (typeof PLAN_CODES)[number];

export function isPlanCode(value: unknown): value is PlanCode {
  return typeof value === "string" && (PLAN_CODES as readonly string[]).includes(value);
}

export const BILLING_CYCLES = ["monthly", "annual"] as const;
export type BillingCycle = (typeof BILLING_CYCLES)[number];

export interface PlanVersion {
  code: PlanCode;
  name: string;
  /** Who it is for, one line. */
  summary: string;
  effectiveFrom: string;
  /** Null until a later version starts. */
  effectiveTo: string | null;
  companyFeeKobo: Kobo;
  /** Per active worker a month, workers 1 to 300. */
  workerRateKobo: Kobo;
  /** Workers 301 to 1,000 (80% of the plan rate). */
  workerRateBand2Kobo: Kobo;
  /** Workers above 1,000 (65% of the plan rate). */
  workerRateBand3Kobo: Kobo;
  /** First worker billed at band 2 and band 3. */
  band2From: number;
  band3From: number;
  /** False for Services: no workers on the plan. */
  includesWorkers: boolean;
  /** Manager logins allowed; null means unlimited. */
  managerLogins: number | null;
  /** Lira questions a month for managers and supervisors, shared by the company. */
  liraQuestions: number;
  /** Worker Lira (slices 9.6 and 9.7) included. */
  workerLira: boolean;
  /** Annual billing: pay this many months, get 12. */
  annualMonths: number;
}

const naira = (n: number): Kobo => BigInt(n) * 100n;

/** First version of every plan, from 1 Dec 2026. Equal to the migration's seed rows. */
export const PLAN_VERSIONS_V1: readonly PlanVersion[] = [
  {
    code: "services",
    name: "Services",
    summary: "Freelancers and small services companies, no shift workers",
    effectiveFrom: "2026-12-01",
    effectiveTo: null,
    companyFeeKobo: naira(15_000),
    workerRateKobo: 0n,
    workerRateBand2Kobo: 0n,
    workerRateBand3Kobo: 0n,
    band2From: 301,
    band3From: 1001,
    includesWorkers: false,
    managerLogins: 3,
    liraQuestions: 100,
    workerLira: false,
    annualMonths: 10,
  },
  {
    code: "workforce",
    name: "Workforce",
    summary: "People, rosters, clock-in, timesheets, leave and payroll",
    effectiveFrom: "2026-12-01",
    effectiveTo: null,
    companyFeeKobo: naira(15_000),
    workerRateKobo: naira(800),
    workerRateBand2Kobo: naira(640),
    workerRateBand3Kobo: naira(520),
    band2From: 301,
    band3From: 1001,
    includesWorkers: true,
    managerLogins: null,
    liraQuestions: 300,
    workerLira: false,
    annualMonths: 10,
  },
  {
    code: "operations",
    name: "Operations",
    summary: "Workforce plus clients, contracts, invoices and collections",
    effectiveFrom: "2026-12-01",
    effectiveTo: null,
    companyFeeKobo: naira(25_000),
    workerRateKobo: naira(1_200),
    workerRateBand2Kobo: naira(960),
    workerRateBand3Kobo: naira(780),
    band2From: 301,
    band3From: 1001,
    includesWorkers: true,
    managerLogins: null,
    liraQuestions: 1_500,
    workerLira: true,
    annualMonths: 10,
  },
  {
    code: "complete",
    name: "Complete",
    summary: "Operations plus margins, costs, stores and projects",
    effectiveFrom: "2026-12-01",
    effectiveTo: null,
    companyFeeKobo: naira(45_000),
    workerRateKobo: naira(1_600),
    workerRateBand2Kobo: naira(1_280),
    workerRateBand3Kobo: naira(1_040),
    band2From: 301,
    band3From: 1001,
    includesWorkers: true,
    managerLogins: null,
    liraQuestions: 4_000,
    workerLira: true,
    annualMonths: 10,
  },
];

/** The trial: 30 days of Complete, up to 50 workers, extendable once by 15 days by an owner. */
export const TRIAL = {
  plan: "complete" as PlanCode,
  days: 30,
  extensionDays: 15,
  workerLimit: 50,
} as const;

/** Lira top-up: ₦10,000 for 1,000 questions, valid for the calendar month it is paid in (Lagos). */
export const LIRA_PACK = { questions: 1_000, priceKobo: naira(10_000) } as const;

/** Missed payment (section 1): grace days 1 to 14, reminders on days 3, 7 and 12, read-only from 15. */
export const GRACE_DAYS = 14;
export const REMINDER_DAYS = [3, 7, 12] as const;
/** Read-only this long sends the one "pay, export or close" email (Q6: never closed by itself). */
export const LONG_READ_ONLY_DAYS = 365;

export function planName(code: string): string {
  return PLAN_VERSIONS_V1.find((p) => p.code === code)?.name ?? code;
}

/** The version of `code` in force on `date` (ISO), from a list of versions. */
export function planInForce(
  versions: readonly PlanVersion[],
  code: PlanCode,
  date: string,
): PlanVersion | null {
  let best: PlanVersion | null = null;
  for (const v of versions) {
    if (v.code !== code || v.effectiveFrom > date) continue;
    if (v.effectiveTo !== null && v.effectiveTo <= date) continue;
    if (!best || v.effectiveFrom > best.effectiveFrom) best = v;
  }
  return best;
}
