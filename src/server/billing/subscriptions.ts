import "server-only";

import { randomBytes } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { addDays, lagosToday } from "@/lib/dates";
import { toKobo, type Kobo } from "@/lib/money";
import { ProviderRequestError } from "@/lib/payments";
import { cancelState, type CancelState } from "@/lib/subscriptions/cancel";
import { monthLabel } from "@/lib/subscriptions/periods";
import {
  BILLING_CYCLES,
  PLAN_CODES,
  isPlanCode,
  type BillingCycle,
  type PlanCode,
  type PlanVersion,
} from "@/lib/subscriptions/plans";
import { invoiceTotals, liraPackLines, type InvoiceLine } from "@/lib/subscriptions/pricing";
import { emailAppUrl } from "@/server/email/config";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import { createAdminSupabase } from "@/server/supabase/admin";
import type { Database } from "@/types/db";

import {
  metaliraSeller,
  metaliraVatRateBps,
  subscriptionPaymentsConfig,
  subscriptionProvider,
} from "./subscription-config";

/**
 * Metalira's own subscription (slice 9.4; docs/SUBSCRIPTION_MODEL.md, owner 12 Dec 2026: "go with
 * the subscription proposal"). Read on Settings > Your Metalira plan by owners, super admins and
 * Finance; the plan, the trial extension and Lira packs are the owner's; paying an invoice is any
 * of the three. Never through Lira (every capability `agent: false`; the database refuses the
 * Lira channel, MLSU5). The server writes with the secret key only here and in the daily job and
 * the webhook (src/server/billing/), after `mutate()` checked the person.
 */

type Client = SupabaseClient<Database>;

/** Who reads the subscription (and pays an invoice). */
export const SUBSCRIPTION_READERS = ["owner", "super_admin", "finance"] as const;
/** Who changes the plan, extends the trial and buys Lira packs (the proposal: the owner). */
export const SUBSCRIPTION_OWNERS = ["owner"] as const;

export type SubscriptionStatus =
  Database["public"]["Tables"]["company_subscriptions"]["Row"]["status"];

export interface SubscriptionInvoiceView {
  id: string;
  number: string;
  kind: "subscription" | "extra_workers" | "lira_pack";
  planCode: string;
  cycle: string;
  periodStart: string;
  periodEnd: string;
  issueDate: string;
  dueDate: string;
  subtotalKobo: Kobo;
  discountKobo: Kobo;
  netKobo: Kobo;
  vatRateBps: number;
  vatKobo: Kobo;
  totalKobo: Kobo;
  providerEnv: "sandbox" | "live";
  paid: { receiptNumber: string; paidAt: string; method: string | null } | null;
  /** Cancelled by a credit note (review M3): never due again. */
  credited: { number: string; refundDue: boolean } | null;
  lines: { description: string; quantity: number; unitKobo: Kobo; amountKobo: Kobo }[];
}

export interface SubscriptionView {
  status: string;
  statusSince: string;
  planCode: PlanCode;
  cycle: BillingCycle;
  committedWorkers: number | null;
  chosen: { planCode: PlanCode; cycle: BillingCycle; committedWorkers: number | null } | null;
  trialStartedOn: string;
  trialEndsOn: string;
  trialExtended: boolean;
  periodStart: string | null;
  periodEnd: string | null;
  annualEnd: string | null;
  discountBps: number;
  /** A request to cancel the plan (slice 11.16): none, pending until the effective date, or ended. */
  cancel: CancelState;
  plans: PlanVersion[];
  invoices: SubscriptionInvoiceView[];
  lira: { allowance: number; used: number; packQuestions: number } | null;
  /** Names only for a role that shows People (review L4); otherwise null. */
  workersSoFar: { id: string; staffId: string; name: string | null }[];
  workersPeriod: { start: string; end: string } | null;
  payments: { connected: boolean; env: "sandbox" | "live" };
  seller: { vatRegistered: boolean; tin: string | null };
}

export function planFromRow(
  r: Database["public"]["Tables"]["subscription_plans"]["Row"],
): PlanVersion {
  if (!isPlanCode(r.code)) throw new Error("Unknown plan code");
  return {
    code: r.code,
    name: r.name,
    summary: "",
    effectiveFrom: r.effective_from,
    effectiveTo: r.effective_to,
    companyFeeKobo: toKobo(r.company_fee_kobo),
    workerRateKobo: toKobo(r.worker_rate_kobo),
    workerRateBand2Kobo: toKobo(r.worker_rate_band2_kobo),
    workerRateBand3Kobo: toKobo(r.worker_rate_band3_kobo),
    band2From: r.band2_from,
    band3From: r.band3_from,
    includesWorkers: r.includes_workers,
    managerLogins: r.manager_logins,
    liraQuestions: r.lira_questions,
    workerLira: r.worker_lira,
    annualMonths: r.annual_months,
  };
}

export async function loadPlanVersions(client: Client): Promise<PlanVersion[]> {
  const { data, error } = await client
    .from("subscription_plans")
    .select("*")
    .order("code")
    .order("effective_from");
  if (error) throw new Error(`Could not read the plans (${error.code})`);
  return (data ?? []).map(planFromRow);
}

/** The company's subscription as its billing readers see it, under their own RLS. */
export async function loadSubscription(
  supabase: Client,
  organisationId: string,
): Promise<SubscriptionView | null> {
  const { data: sub, error } = await supabase
    .from("company_subscriptions")
    .select("*")
    .eq("organisation_id", organisationId)
    .maybeSingle();
  if (error) throw new Error(`Could not read the subscription (${error.code})`);
  if (!sub) return null;
  const [plans, invoices, lines, payments, lira, workers, credits] = await Promise.all([
    loadPlanVersions(supabase),
    supabase
      .from("subscription_invoices")
      .select("*")
      .eq("organisation_id", organisationId)
      .order("issue_date", { ascending: false })
      .order("number", { ascending: false })
      .limit(60),
    supabase
      .from("subscription_invoice_lines")
      .select("invoice_id, line_no, description, quantity, unit_kobo, amount_kobo")
      .eq("organisation_id", organisationId)
      .order("line_no")
      .limit(1000),
    supabase
      .from("subscription_payments")
      .select("invoice_id, receipt_number, paid_at, method")
      .eq("organisation_id", organisationId)
      .limit(1000),
    supabase.rpc("subscription_lira_usage", { p_organisation_id: organisationId }),
    supabase.rpc("subscription_active_workers_so_far", { p_organisation_id: organisationId }),
    supabase
      .from("subscription_credit_notes")
      .select("invoice_id, number, refund_due")
      .eq("organisation_id", organisationId)
      .limit(1000),
  ]);
  if (invoices.error || lines.error || payments.error) {
    throw new Error("Could not read the subscription invoices");
  }
  const paidBy = new Map((payments.data ?? []).map((p) => [p.invoice_id, p]));
  const creditBy = new Map((credits.data ?? []).map((c) => [c.invoice_id, c]));
  const linesBy = new Map<string, SubscriptionInvoiceView["lines"]>();
  for (const l of lines.data ?? []) {
    const list = linesBy.get(l.invoice_id) ?? [];
    list.push({
      description: l.description,
      quantity: l.quantity,
      unitKobo: toKobo(l.unit_kobo),
      amountKobo: toKobo(l.amount_kobo),
    });
    linesBy.set(l.invoice_id, list);
  }
  const liraRow = lira.data?.[0];
  const workerRows = workers.data ?? [];
  const config = subscriptionPaymentsConfig();
  const seller = metaliraSeller();
  return {
    status: sub.status,
    statusSince: sub.status_since,
    planCode: sub.plan_code as PlanCode,
    cycle: sub.cycle as BillingCycle,
    committedWorkers: sub.committed_workers,
    chosen:
      sub.chosen_plan_code && sub.chosen_cycle
        ? {
            planCode: sub.chosen_plan_code as PlanCode,
            cycle: sub.chosen_cycle as BillingCycle,
            committedWorkers: sub.chosen_committed_workers,
          }
        : null,
    trialStartedOn: sub.trial_started_on,
    trialEndsOn: sub.trial_ends_on,
    trialExtended: sub.trial_extended_at !== null,
    periodStart: sub.period_start,
    periodEnd: sub.period_end,
    annualEnd: sub.annual_end,
    discountBps: sub.discount_bps,
    cancel: cancelState({
      cancelRequestedAt: sub.cancel_requested_at,
      cancelEffectiveOn: sub.cancel_effective_on,
      cancelAppliedAt: sub.cancel_applied_at,
    }),
    plans,
    invoices: (invoices.data ?? []).map((i) => {
      const paid = paidBy.get(i.id);
      const credit = creditBy.get(i.id);
      return {
        id: i.id,
        number: i.number,
        kind: i.kind as SubscriptionInvoiceView["kind"],
        planCode: i.plan_code,
        cycle: i.cycle,
        periodStart: i.period_start,
        periodEnd: i.period_end,
        issueDate: i.issue_date,
        dueDate: i.due_date,
        subtotalKobo: toKobo(i.subtotal_kobo),
        discountKobo: toKobo(i.discount_kobo),
        netKobo: toKobo(i.net_kobo),
        vatRateBps: i.vat_rate_bps,
        vatKobo: toKobo(i.vat_kobo),
        totalKobo: toKobo(i.total_kobo),
        providerEnv: i.provider_env as "sandbox" | "live",
        paid: paid
          ? { receiptNumber: paid.receipt_number, paidAt: paid.paid_at, method: paid.method }
          : null,
        credited: credit ? { number: credit.number, refundDue: credit.refund_due } : null,
        lines: linesBy.get(i.id) ?? [],
      };
    }),
    lira: liraRow
      ? { allowance: liraRow.allowance, used: liraRow.used, packQuestions: liraRow.pack_questions }
      : null,
    workersSoFar: workerRows.map((w) => ({
      id: w.worker_id,
      staffId: w.staff_id,
      name: w.first_name && w.last_name ? `${w.first_name} ${w.last_name}` : null,
    })),
    workersPeriod: workerRows[0]
      ? { start: workerRows[0].period_start, end: workerRows[0].period_end }
      : sub.period_start && sub.period_end
        ? { start: sub.period_start, end: sub.period_end }
        : { start: sub.trial_started_on, end: sub.trial_ends_on },
    payments: config,
    seller: { vatRegistered: seller.vatRegistered, tin: seller.tin },
  };
}

// ---------------------------------------------------------------------------------------------
// Refusals
// ---------------------------------------------------------------------------------------------

function refusal(code: string | undefined, message: string | undefined): MutationError {
  if (code === "42501" || code === "MLSU5" || code === "MLAR1") {
    return new MutationError("forbidden", message ?? "Your role can't change the subscription.");
  }
  if (
    code === "MLSU4" ||
    code === "MLSU6" ||
    code === "MLSUA" ||
    code === "MLSU9" ||
    code === "MLSY4"
  ) {
    return new MutationError("invalid", message ?? "That can't be done now.");
  }
  return new MutationError("failed", "That wasn't saved.");
}

// ---------------------------------------------------------------------------------------------
// The owner's choices
// ---------------------------------------------------------------------------------------------

export const choosePlanInput = z
  .object({
    planCode: z.enum(PLAN_CODES, { error: "Choose a plan" }),
    cycle: z.enum(BILLING_CYCLES, { error: "Choose monthly or annual" }),
    committedWorkers: z
      .string()
      .trim()
      .regex(/^\d{0,7}$/, "Enter a whole number")
      .optional()
      .transform((v) => (v ? Number(v) : undefined))
      .refine((v) => v === undefined || v <= 1_000_000, "At most 1,000,000"),
  })
  .superRefine((v, ctx) => {
    if (v.cycle === "annual" && v.planCode !== "services" && v.committedWorkers === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["committedWorkers"],
        message: "Enter the workers you commit to for the year",
      });
    }
  });

export const choosePlanSpec: MutationSpec<
  typeof choosePlanInput,
  { planCode: PlanCode; cycle: BillingCycle }
> = {
  schema: choosePlanInput,
  roles: SUBSCRIPTION_OWNERS,
  area: "settings",
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("choose_subscription_plan", {
      p_organisation_id: organisationId,
      p_plan_code: data.planCode,
      p_cycle: data.cycle,
      // Monthly has no commitment; Services commits to 0 workers.
      p_committed_workers:
        data.cycle === "annual"
          ? data.planCode === "services"
            ? 0
            : (data.committedWorkers ?? 0)
          : (null as unknown as number),
    });
    if (error) throw refusal(error.code, error.message);
    return { planCode: data.planCode, cycle: data.cycle };
  },
  event: ({ data }) => ({
    action: "subscription.plan_chosen",
    entity: "company_subscriptions",
    after: {
      plan_code: data.planCode,
      cycle: data.cycle,
      committed_workers: data.committedWorkers ?? null,
    },
  }),
};

export const extendTrialInput = z.object({});

export const extendTrialSpec: MutationSpec<typeof extendTrialInput, { trialEndsOn: string }> = {
  schema: extendTrialInput,
  roles: SUBSCRIPTION_OWNERS,
  area: "settings",
  run: async ({ supabase, organisationId }) => {
    const { data, error } = await supabase.rpc("extend_subscription_trial", {
      p_organisation_id: organisationId,
    });
    if (error || !data) throw refusal(error?.code, error?.message);
    return { trialEndsOn: data };
  },
  event: ({ result }) => ({
    action: "subscription.trial_extended",
    entity: "company_subscriptions",
    after: { trial_ends_on: result.trialEndsOn },
  }),
};

export const startPlanNowInput = z.object({});

/** Review M4: "Start my plan now", an owner ending the trial early once a plan is chosen. */
export const startPlanNowSpec: MutationSpec<typeof startPlanNowInput, { startsOn: string }> = {
  schema: startPlanNowInput,
  roles: SUBSCRIPTION_OWNERS,
  area: "settings",
  run: async ({ supabase, organisationId }) => {
    const { data, error } = await supabase.rpc("start_subscription_now", {
      p_organisation_id: organisationId,
    });
    if (error || !data) throw refusal(error?.code, error?.message);
    return { startsOn: data };
  },
  event: ({ result }) => ({
    action: "subscription.started_early",
    entity: "company_subscriptions",
    after: { starts_on: result.startsOn },
  }),
};

export const cancelPlanInput = z.object({});

/**
 * Slice 11.16: "Cancel my plan". The plan stops at the end of the paid period (or the trial's end),
 * with no refund for part periods and nothing deleted. An owner only, on screen, never Lira (the
 * database refuses the Lira channel, MLSU5). Throws the database's own error so its code gets plain
 * words (MLSY1 to MLSY6, src/lib/refusals.ts).
 */
export const cancelPlanSpec: MutationSpec<typeof cancelPlanInput, { effectiveOn: string }> = {
  schema: cancelPlanInput,
  roles: SUBSCRIPTION_OWNERS,
  area: "settings",
  run: async ({ supabase, organisationId }) => {
    const { data, error } = await supabase.rpc("cancel_subscription", {
      p_organisation_id: organisationId,
    });
    if (error) throw error;
    if (!data) throw new MutationError("failed", "That wasn't saved.");
    return { effectiveOn: data };
  },
  event: ({ result }) => ({
    action: "subscription.cancel_requested",
    entity: "company_subscriptions",
    after: { effective_on: result.effectiveOn },
  }),
};

export const undoCancelInput = z.object({});

/** Slice 11.16: takes a pending cancel back, before it takes effect; renewal carries on. */
export const undoCancelSpec: MutationSpec<typeof undoCancelInput, { effectiveOn: string | null }> =
  {
    schema: undoCancelInput,
    roles: SUBSCRIPTION_OWNERS,
    area: "settings",
    run: async ({ supabase, organisationId }) => {
      const { data, error } = await supabase.rpc("undo_cancel_subscription", {
        p_organisation_id: organisationId,
      });
      if (error) throw error;
      return { effectiveOn: data ?? null };
    },
    event: ({ result }) => ({
      action: "subscription.cancel_undone",
      entity: "company_subscriptions",
      after: { was_effective_on: result.effectiveOn },
    }),
  };

// ---------------------------------------------------------------------------------------------
// Invoices the person asks for: a Lira pack
// ---------------------------------------------------------------------------------------------

type Admin = Client;

/** Issues one invoice with the secret key, priced here; the database checks the sums. */
export async function issueInvoice(
  admin: Admin,
  input: {
    organisationId: string;
    kind: "subscription" | "extra_workers" | "lira_pack";
    planCode: PlanCode;
    cycle: BillingCycle;
    periodStart: string;
    periodEnd: string;
    issueDate: string;
    workerCountId: string | null;
    lines: readonly InvoiceLine[];
    discountBps: number;
    requestedBy: string | null;
  },
): Promise<{ id: string; number: string; totalKobo: Kobo } | null> {
  const seller = metaliraSeller();
  const vatRateBps = metaliraVatRateBps(seller, input.issueDate);
  const totals = invoiceTotals(input.lines, {
    discountBps: input.kind === "lira_pack" ? 0 : input.discountBps,
    vatRateBps,
  });
  // Review L1: nothing to pay (a 100% discount): no invoice is issued; the period still starts.
  if (totals.totalKobo === 0n) return null;
  const { data, error } = await admin.rpc("issue_subscription_invoice", {
    p_organisation_id: input.organisationId,
    p_kind: input.kind,
    p_plan_code: input.planCode,
    p_cycle: input.cycle,
    p_period_start: input.periodStart,
    p_period_end: input.periodEnd,
    p_issue_date: input.issueDate,
    p_due_date: input.issueDate,
    p_worker_count_id: input.workerCountId as string,
    p_lines: input.lines.map((l) => ({
      kind: l.kind,
      description: l.description,
      quantity: l.quantity,
      unit_kobo: l.unitKobo.toString(),
      amount_kobo: l.amountKobo.toString(),
    })),
    p_vat_registered: seller.vatRegistered,
    p_vat_rate_bps: vatRateBps,
    p_seller_tin: seller.tin as string,
    p_provider_env: subscriptionPaymentsConfig().env,
    // Whole kobo as text: no number ever holds kobo (PostgREST casts it to bigint).
    p_expected_total_kobo: totals.totalKobo.toString() as unknown as number,
    p_requested_by: input.requestedBy as string,
  });
  if (error || !data) {
    throw new Error(`The invoice wasn't issued (${error?.code ?? "no row"})`);
  }
  return { id: data.id, number: data.number, totalKobo: toKobo(data.total_kobo) };
}

export const buyLiraPackInput = z.object({});

export const buyLiraPackSpec: MutationSpec<
  typeof buyLiraPackInput,
  { invoiceId: string; number: string }
> = {
  schema: buyLiraPackInput,
  roles: SUBSCRIPTION_OWNERS,
  area: "settings",
  run: async ({ supabase, organisationId, userId }) => {
    // Read as the owner first: their own RLS decides they may see this subscription.
    const { data: sub, error } = await supabase
      .from("company_subscriptions")
      .select("plan_code, cycle, status")
      .eq("organisation_id", organisationId)
      .maybeSingle();
    if (error || !sub) throw new MutationError("forbidden", "Only an owner buys Lira questions.");
    if (sub.status === "cancelled") {
      throw new MutationError("invalid", "The account is closed.");
    }
    if (sub.status === "read_only") {
      throw new MutationError("invalid", "Pay the open invoice first; Lira is paused until then.");
    }
    const today = lagosToday();
    const admin = createAdminSupabase({ channel: "system" });
    try {
      const invoice = await issueInvoice(admin, {
        organisationId,
        kind: "lira_pack",
        planCode: sub.plan_code as PlanCode,
        cycle: sub.cycle as BillingCycle,
        periodStart: today,
        periodEnd: addDays(today, 1),
        issueDate: today,
        workerCountId: null,
        lines: liraPackLines(monthLabel(today)),
        discountBps: 0,
        requestedBy: userId,
      });
      if (!invoice) throw new Error("A Lira pack always has a price");
      return { invoiceId: invoice.id, number: invoice.number };
    } catch (cause) {
      throw new MutationError(
        "failed",
        "The invoice wasn't made. Try again in a minute.",
        {},
        { cause },
      );
    }
  },
  event: ({ result }) => ({
    action: "subscription.lira_pack_invoiced",
    entity: "subscription_invoices",
    entityId: result.invoiceId,
    after: { number: result.number },
  }),
};

// ---------------------------------------------------------------------------------------------
// Paying an invoice: the provider's checkout
// ---------------------------------------------------------------------------------------------

export const payInvoiceInput = z.object({ invoiceId: z.uuid("Choose an invoice") });

/** Our own payment reference: the invoice number plus random letters, unique per attempt. */
export function newPaymentReference(invoiceNumber: string): string {
  return `MLSUB-${invoiceNumber}-${randomBytes(9)
    .toString("base64url")
    .replace(/[^A-Za-z0-9]/g, "x")}`;
}

export const payInvoiceSpec: MutationSpec<
  typeof payInvoiceInput,
  { checkoutUrl: string; reference: string }
> = {
  schema: payInvoiceInput,
  roles: SUBSCRIPTION_READERS,
  area: "settings",
  run: async ({ supabase, organisationId, userId, data }) => {
    const provider = subscriptionProvider();
    if (!provider) {
      throw new MutationError("invalid", "Payments not connected yet. Nothing was charged.");
    }
    // The invoice is read under the person's own RLS: only this company's, only a reader's.
    const { data: invoice, error } = await supabase
      .from("subscription_invoices")
      .select("id, number, total_kobo, buyer_name")
      .eq("organisation_id", organisationId)
      .eq("id", data.invoiceId)
      .maybeSingle();
    if (error || !invoice) throw new MutationError("invalid", "That invoice wasn't found.");
    const { data: me } = await supabase.auth.getUser();
    const email = me.user?.email;
    if (!email) throw new MutationError("invalid", "Your login has no email address.");

    const reference = newPaymentReference(invoice.number);
    const admin = createAdminSupabase({ channel: "system" });
    const env = subscriptionPaymentsConfig().env;
    const begun = await admin.rpc("begin_subscription_checkout", {
      p_organisation_id: organisationId,
      p_invoice_id: invoice.id,
      p_payment_reference: reference,
      p_provider_env: env,
      p_created_by: userId,
    });
    if (begun.error || !begun.data) throw refusal(begun.error?.code, begun.error?.message);
    try {
      const link = await provider.createPaymentLink({
        txRef: reference,
        amountKobo: toKobo(begun.data.amount_kobo),
        currency: "NGN",
        customer: { email, name: invoice.buyer_name },
        redirectUrl: `${emailAppUrl()}/app/settings/subscription?paying=${encodeURIComponent(invoice.number)}`,
        description: `Metalira Ops invoice ${invoice.number}`,
      });
      return { checkoutUrl: link.url, reference };
    } catch (cause) {
      const kind = cause instanceof ProviderRequestError ? cause.kind : "unavailable";
      throw new MutationError(
        "failed",
        kind === "not_configured"
          ? "Payments not connected yet. Nothing was charged."
          : "The payment page didn't open. Nothing was charged; try again in a minute.",
        {},
        { cause },
      );
    }
  },
  event: ({ data, result }) => ({
    action: "subscription.checkout_started",
    entity: "subscription_invoices",
    entityId: data.invoiceId,
    after: { payment_reference: result.reference },
  }),
};
