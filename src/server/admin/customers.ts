import "server-only";

import { z } from "zod";

import { customerHealth, type Health } from "@/lib/admin/health";
import { PLAN_CODES } from "@/lib/subscriptions/plans";
import { createServerSupabase } from "@/lib/supabase/server";

/**
 * Slice AP.2: the admin portal's overview and customers, read as the signed-in admin (the database
 * checks the role and the aal2 session in every function; docs/ADMIN_PORTAL.md "What AP.2
 * built"). Kobo arrives as strings and is turned into bigint here; formatNaira() only in the page.
 */

const kobo = z
  .union([z.string().regex(/^-?\d{1,19}$/), z.null()])
  .transform((v) => (v === null ? null : BigInt(v)));
const koboOrZero = z
  .string()
  .regex(/^-?\d{1,19}$/)
  .transform((v) => BigInt(v));
const month = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const moneyRow = z.object({
  net: koboOrZero,
  vat: koboOrZero,
  total: koboOrZero,
  subscriptions_net: koboOrZero,
  packs_net: koboOrZero,
});

const revenueSchema = z.object({
  to_date: moneyRow,
  months: z.array(moneyRow.extend({ month })),
  mrr: z.object({
    total: koboOrZero,
    companies: z.number().int(),
    by_plan: z.object({
      services: koboOrZero,
      workforce: koboOrZero,
      operations: koboOrZero,
      complete: koboOrZero,
    }),
  }),
  mrr_by_month: z.array(z.object({ month, mrr: koboOrZero })),
  sandbox: z.object({ payments: z.number().int(), total: koboOrZero }),
});

const overviewSchema = z.object({
  today: month,
  statuses: z.object({
    total: z.number().int(),
    trialing: z.number().int(),
    trial_ending_7: z.number().int(),
    active: z.number().int(),
    past_due: z.number().int(),
    grace: z.number().int(),
    read_only: z.number().int(),
    closing: z.number().int(),
  }),
  signups_by_month: z.array(z.object({ month, count: z.number().int() })),
  signups_by_week: z.array(z.object({ week: month, count: z.number().int() })),
  lost_by_month: z.array(
    z.object({ month, count: z.number().int(), reasons: z.record(z.string(), z.number().int()) }),
  ),
  lira_by_month: z.array(
    z.object({
      month,
      manager: z.number().int(),
      supervisor: z.number().int(),
      worker: z.number().int(),
    }),
  ),
  revenue: revenueSchema.nullable(),
});

export type AdminOverview = z.output<typeof overviewSchema>;
export type AdminRevenue = z.output<typeof revenueSchema>;

export async function loadAdminOverview(): Promise<AdminOverview> {
  const supabase = await createServerSupabase();
  const { data, error } = await supabase.rpc("platform_admin_overview");
  if (error) throw new Error(`Could not load the overview: ${error.code}`);
  return overviewSchema.parse(data);
}

export const CUSTOMER_STATUSES = [
  "trialing",
  "trial_ending",
  "active",
  "past_due",
  "grace",
  "read_only",
  "closing",
] as const;
export type CustomerStatusFilter = (typeof CUSTOMER_STATUSES)[number];
export const BUSINESS_TYPES = ["workforce", "services"] as const;

export const customerFilters = z.object({
  q: z.string().trim().max(100).optional().catch(undefined),
  status: z.enum(CUSTOMER_STATUSES).optional().catch(undefined),
  plan: z.enum(PLAN_CODES).optional().catch(undefined),
  type: z.enum(BUSINESS_TYPES).optional().catch(undefined),
  risk: z.literal("1").optional().catch(undefined),
  after: z.string().max(200).optional().catch(undefined),
  afterId: z.uuid().optional().catch(undefined),
});
export type CustomerFilters = z.output<typeof customerFilters>;

export interface CustomerRow {
  id: string;
  name: string;
  businessType: string;
  planCode: string | null;
  cycle: string | null;
  status: string | null;
  closing: boolean;
  trialEndsOn: string | null;
  periodEnd: string | null;
  createdAt: string;
  owners: number;
  managers: number;
  managersSignedIn30: number;
  activeWorkers: number;
  clockIns7: number;
  lastActivityAt: string | null;
  isMine: boolean;
  health: Health;
}

type RpcRow = {
  organisation_id: string;
  name: string;
  business_type: string;
  plan_code: string | null;
  cycle: string | null;
  status: string | null;
  closing: boolean;
  trial_ends_on: string | null;
  period_end: string | null;
  chosen_plan_code: string | null;
  created_at: string;
  owners: number;
  managers: number;
  managers_signed_in_7: number;
  managers_signed_in_30: number;
  last_sign_in_at: string | null;
  active_workers: number;
  clock_ins_7: number;
  clock_ins_prev_28: number;
  last_clock_in_at: string | null;
  manager_actions_7: number;
  manager_actions_prev_28: number;
  invoices_posted_30: number;
  payroll_runs_30: number;
  is_mine: boolean;
  today: string;
};

function latest(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  return Date.parse(a) >= Date.parse(b) ? a : b;
}

export function toCustomerRow(r: RpcRow): CustomerRow {
  return {
    id: r.organisation_id,
    name: r.name,
    businessType: r.business_type,
    planCode: r.plan_code,
    cycle: r.cycle,
    status: r.status,
    closing: r.closing,
    trialEndsOn: r.trial_ends_on,
    periodEnd: r.period_end,
    createdAt: r.created_at,
    owners: r.owners,
    managers: r.managers,
    managersSignedIn30: r.managers_signed_in_30,
    activeWorkers: r.active_workers,
    clockIns7: r.clock_ins_7,
    lastActivityAt: latest(r.last_sign_in_at, r.last_clock_in_at),
    isMine: r.is_mine,
    health: customerHealth({
      status: r.status,
      closing: r.closing,
      trialEndsOn: r.trial_ends_on,
      chosenPlanCode: r.chosen_plan_code,
      managers: r.managers,
      managersSignedIn7: r.managers_signed_in_7,
      managersSignedIn30: r.managers_signed_in_30,
      activeWorkers: r.active_workers,
      clockIns7: r.clock_ins_7,
      clockInsPrev28: r.clock_ins_prev_28,
      managerActions7: r.manager_actions_7,
      managerActionsPrev28: r.manager_actions_prev_28,
      invoicesPosted30: r.invoices_posted_30,
      payrollRuns30: r.payroll_runs_30,
      today: r.today,
    }),
  };
}

export const CUSTOMER_PAGE = 50;
/** The at-risk list and the "at risk only" filter read every company, in pages of 500. */
const ALL_PAGE = 500;
const ALL_MAX_PAGES = 20;

async function fetchCustomers(
  filters: Omit<CustomerFilters, "risk">,
  limit: number,
): Promise<RpcRow[]> {
  const supabase = await createServerSupabase();
  const { data, error } = await supabase.rpc("platform_admin_customers", {
    p_search: filters.q || undefined,
    p_status: filters.status,
    p_plan: filters.plan,
    p_business_type: filters.type,
    p_limit: limit,
    p_after_name: filters.after,
    p_after_id: filters.afterId,
  });
  if (error) throw new Error(`Could not load the customers: ${error.code}`);
  return (data ?? []) as RpcRow[];
}

/** Every company matching the filters (for the at-risk list and filter), paged through. */
export async function loadAllCustomers(
  filters: Omit<CustomerFilters, "risk" | "after" | "afterId"> = {},
): Promise<{ rows: CustomerRow[]; truncated: boolean }> {
  const rows: CustomerRow[] = [];
  let after: { name: string; id: string } | null = null;
  for (let page = 0; page < ALL_MAX_PAGES; page += 1) {
    const batch = await fetchCustomers(
      { ...filters, after: after?.name, afterId: after?.id },
      ALL_PAGE,
    );
    rows.push(...batch.map(toCustomerRow));
    const last = batch.at(-1);
    if (batch.length < ALL_PAGE || !last) return { rows, truncated: false };
    after = { name: last.name, id: last.organisation_id };
  }
  return { rows, truncated: true };
}

/** One page of the customer list (by name), or every at-risk company when `risk` is set. */
export async function loadCustomers(
  filters: CustomerFilters,
): Promise<{ rows: CustomerRow[]; next: { after: string; afterId: string } | null }> {
  if (filters.risk) {
    const { q, status, plan, type } = filters;
    const all = await loadAllCustomers({ q, status, plan, type });
    return { rows: all.rows.filter((r) => r.health.atRisk), next: null };
  }
  const batch = await fetchCustomers(filters, CUSTOMER_PAGE + 1);
  const page = batch.slice(0, CUSTOMER_PAGE).map(toCustomerRow);
  const last = page.at(-1);
  return {
    rows: page,
    next: batch.length > CUSTOMER_PAGE && last ? { after: last.name, afterId: last.id } : null,
  };
}

const nullableDate = z.string().nullable();

const customerSchema = z.object({
  organisation_id: z.string(),
  name: z.string(),
  business_type: z.string(),
  industry: z.string().nullable(),
  head_office_state: z.string().nullable(),
  created_at: z.string(),
  setup_completed_at: nullableDate,
  expected_workers: z.number().int().nullable(),
  modules: z.object({
    shifts: z.boolean(),
    people: z.boolean(),
    payroll: z.boolean(),
    lira: z.boolean(),
  }),
  subscription: z
    .object({
      status: z.string(),
      status_since: z.string(),
      plan_code: z.string(),
      cycle: z.string(),
      committed_workers: z.number().int().nullable(),
      chosen_plan_code: z.string().nullable(),
      chosen_cycle: z.string().nullable(),
      trial_started_on: z.string(),
      trial_ends_on: z.string(),
      trial_extended: z.boolean(),
      period_start: nullableDate,
      period_end: nullableDate,
      annual_start: nullableDate,
      annual_end: nullableDate,
      discount_bps: z.number().int().nullable(),
    })
    .nullable(),
  owners: z.array(z.object({ name: z.string().nullable(), email: z.string(), since: z.string() })),
  counts: z.object({
    active_workers: z.number().int(),
    ended_workers: z.number().int(),
    managers: z.number().int(),
    managers_signed_in_7: z.number().int(),
    managers_signed_in_30: z.number().int(),
    last_sign_in_at: nullableDate,
    sites: z.number().int(),
    clock_ins_7: z.number().int(),
    last_clock_in_at: nullableDate,
    last_manager_action_at: nullableDate,
  }),
  payroll_runs: z.record(z.string(), z.number().int()),
  client_invoices: z.record(z.string(), z.number().int()),
  subscription_invoices: z.array(
    z.object({
      number: z.string(),
      kind: z.string(),
      plan_code: z.string(),
      cycle: z.string(),
      period_start: z.string(),
      period_end: z.string(),
      issue_date: z.string(),
      due_date: z.string(),
      provider_env: z.string(),
      credited: z.boolean(),
      paid_on: nullableDate,
      receipt_number: z.string().nullable(),
      net_kobo: kobo,
      vat_kobo: kobo,
      total_kobo: kobo,
    }),
  ),
  subscription_credit_notes: z.array(
    z.object({
      number: z.string(),
      invoice_number: z.string().nullable(),
      issue_date: z.string(),
      refund_due: z.boolean(),
      total_kobo: kobo,
    }),
  ),
  closure: z
    .object({ closed_on: z.string(), deletion_due_on: z.string(), reason: z.string().nullable() })
    .nullable(),
  lira: z.object({ this_month: z.number().int(), last_30_days: z.number().int() }),
  amounts_shown: z.boolean(),
  today: z.string(),
});

export type AdminCustomer = z.output<typeof customerSchema>;

export type CustomerLoad =
  { ok: true; customer: AdminCustomer } | { ok: false; code: "MLPAC" | "MLPAI" };

/** One company. Logged in the platform log by the database (customer.viewed). */
export async function loadCustomer(organisationId: string): Promise<CustomerLoad> {
  const supabase = await createServerSupabase();
  const { data, error } = await supabase.rpc("platform_admin_customer", {
    p_organisation_id: organisationId,
  });
  if (error) {
    if (error.code === "MLPAC" || error.code === "MLPAI") return { ok: false, code: error.code };
    throw new Error(`Could not load the customer: ${error.code}`);
  }
  return { ok: true, customer: customerSchema.parse(data) };
}
