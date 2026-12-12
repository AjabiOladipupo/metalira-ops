import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { createElement } from "react";
import { z } from "zod";

import { addDays, formatDate, lagosToday } from "@/lib/dates";
import { formatNaira, toKobo } from "@/lib/money";
import { errorSummary } from "@/lib/observability/scrub";
import { daysFrom, periodLabel } from "@/lib/subscriptions/periods";
import {
  GRACE_DAYS,
  LONG_READ_ONLY_DAYS,
  REMINDER_DAYS,
  isPlanCode,
  planInForce,
  type BillingCycle,
  type PlanCode,
  type PlanVersion,
} from "@/lib/subscriptions/plans";
import {
  activeWorkerLines,
  annualInvoiceLines,
  extraWorkerLines,
  monthlyInvoiceLines,
  type InvoiceLine,
} from "@/lib/subscriptions/pricing";
import {
  nextSubscriptionStep,
  type InvoiceToIssue,
  type SubscriptionRow,
} from "@/lib/subscriptions/steps";
import { emailAppUrl } from "@/server/email/config";
import { sendEmail } from "@/server/email/send";
import { emailDisplayName } from "@/server/email/team";
import {
  SubscriptionEmail,
  subscriptionSubject,
  type SubscriptionNoticeKind,
} from "@/server/email/templates/subscription";
import { createAdminSupabase } from "@/server/supabase/admin";
import type { Database } from "@/types/db";

import { issueInvoice, loadPlanVersions } from "./subscriptions";

/**
 * The daily subscription job (slice 9.4, /api/cron/subscriptions). For each company:
 * 1. Starts the paid period at the trial's end (with a plan chosen) and each next period when one
 *    ends, issuing its invoices (src/lib/subscriptions/steps.ts): the active workers of a period
 *    are counted by the database (`subscription_count_active_workers`), the price comes from
 *    src/lib/subscriptions/pricing.ts and the database checks the sums.
 * 2. Works the status out again (`refresh_subscription_status`: past_due on the due day, grace
 *    days 1 to 14, read-only from day 15, read-only after a trial with no plan).
 * 3. Emails every owner the notices due, each once (trial ending 7 days before, trial ended,
 *    invoice, reminders on days 3, 7 and 12, read-only, and after 12 months read-only one email
 *    asking to pay, export or close; owner decision Q6: never closed by itself).
 * Logs error names only; never an amount or an address.
 */

type Admin = SupabaseClient<Database>;
type Row = Database["public"]["Tables"]["company_subscriptions"]["Row"];

export interface SubscriptionJobResult {
  companies: number;
  invoices: number;
  emailed: number;
  readOnly: number;
  failed: number;
}

function toStepRow(r: Row, closed: boolean): SubscriptionRow {
  const code = (v: string | null): PlanCode | null => (v && isPlanCode(v) ? v : null);
  return {
    planCode: code(r.plan_code) ?? "complete",
    cycle: r.cycle as BillingCycle,
    committedWorkers: r.committed_workers,
    chosenPlanCode: code(r.chosen_plan_code),
    chosenCycle: (r.chosen_cycle as BillingCycle | null) ?? null,
    chosenCommittedWorkers: r.chosen_committed_workers,
    chosenOn: r.chosen_at ? lagosToday(new Date(r.chosen_at)) : null,
    trialEndsOn: r.trial_ends_on,
    billingAnchor: r.billing_anchor,
    periodStart: r.period_start,
    periodEnd: r.period_end,
    annualStart: r.annual_start,
    annualEnd: r.annual_end,
    closed,
  };
}

function plan(versions: readonly PlanVersion[], code: PlanCode, date: string): PlanVersion {
  const p = planInForce(versions, code, date);
  if (!p) throw new Error("No plan version in force");
  return p;
}

async function countWorkers(admin: Admin, organisationId: string, start: string, end: string) {
  const { data, error } = await admin.rpc("subscription_count_active_workers", {
    p_organisation_id: organisationId,
    p_from: start,
    p_to: end,
  });
  if (error || !data) throw new Error(`Could not count workers (${error?.code ?? "no row"})`);
  return { id: data.id, count: data.worker_count };
}

/** Prices one invoice of a step and issues it (nothing for no extra workers). */
async function issueStepInvoice(
  admin: Admin,
  versions: readonly PlanVersion[],
  organisationId: string,
  planCode: PlanCode,
  inv: InvoiceToIssue,
  discountBps: number,
  today: string,
): Promise<boolean> {
  const p = plan(versions, planCode, today);
  let lines: InvoiceLine[];
  let workerCountId: string | null = null;
  if (inv.kind === "extra_workers") {
    const counted = await countWorkers(admin, organisationId, inv.periodStart, inv.periodEnd);
    workerCountId = counted.id;
    lines = extraWorkerLines({
      plan: p,
      committedWorkers: inv.committedWorkers,
      activeWorkers: counted.count,
      periodLabel: inv.label,
    });
    if (lines.length === 0) return false;
  } else {
    lines =
      inv.cycle === "annual"
        ? annualInvoiceLines({
            plan: p,
            yearLabel: inv.label,
            committedWorkers: inv.committedWorkers,
          })
        : monthlyInvoiceLines({ plan: p, periodLabel: inv.label, workers: null });
    if (inv.workersFor) {
      const counted = await countWorkers(
        admin,
        organisationId,
        inv.workersFor.start,
        inv.workersFor.end,
      );
      workerCountId = counted.id;
      lines.push(
        ...activeWorkerLines(
          plan(versions, inv.workersFor.planCode, today),
          counted.count,
          periodLabel(inv.workersFor.start, inv.workersFor.end),
        ),
      );
    }
  }
  await issueInvoice(admin, {
    organisationId,
    kind: inv.kind,
    planCode,
    cycle: inv.cycle,
    periodStart: inv.periodStart,
    periodEnd: inv.periodEnd,
    issueDate: today,
    workerCountId,
    lines,
    discountBps,
    requestedBy: null,
  });
  return true;
}

/** Every owner's confirmed email address (at most 10). */
export async function subscriptionOwnerAddresses(
  admin: Admin,
  organisationId: string,
): Promise<string[]> {
  const { data, error } = await admin
    .from("memberships")
    .select("user_id")
    .eq("organisation_id", organisationId)
    .overlaps("packs", ["owner"]);
  if (error) throw new Error(`Could not read the owners (${error.code})`);
  const addresses: string[] = [];
  for (const { user_id: userId } of (data ?? []).slice(0, 10)) {
    const { data: user } = await admin.auth.admin.getUserById(userId);
    const to = user.user?.email;
    if (to && user.user?.email_confirmed_at && z.email().safeParse(to).success) {
      if (!addresses.some((a) => a.toLowerCase() === to.toLowerCase())) addresses.push(to);
    }
  }
  return addresses;
}

/** Emails one notice to every owner, once (claimed first; released if every email failed). */
export async function sendSubscriptionNotice(
  admin: Admin,
  organisationId: string,
  kind: SubscriptionNoticeKind,
  facts: {
    invoiceId?: string | null;
    invoiceNumber?: string;
    amount?: string;
    dueDate?: string;
    receiptNumber?: string;
    date?: string;
  },
): Promise<number> {
  const addresses = await subscriptionOwnerAddresses(admin, organisationId);
  if (addresses.length === 0) return 0;
  const invoiceId = facts.invoiceId ?? null;
  const claim = await admin.rpc("claim_subscription_notice", {
    p_organisation_id: organisationId,
    p_invoice_id: invoiceId as string,
    p_kind: kind,
  });
  if (claim.error) throw new Error(`Could not claim the notice (${claim.error.code})`);
  if (!claim.data) return 0;
  const { data: org } = await admin
    .from("organisations")
    .select("name")
    .eq("id", organisationId)
    .maybeSingle();
  const appUrl = emailAppUrl();
  const organisationName = emailDisplayName(org?.name ?? null);
  let sent = 0;
  for (const [i, to] of addresses.entries()) {
    try {
      await sendEmail({
        to,
        subject: subscriptionSubject(
          kind,
          organisationName,
          kind === "paid" ? facts.receiptNumber : facts.invoiceNumber,
        ),
        react: createElement(SubscriptionEmail, {
          kind,
          organisationName,
          invoiceNumber: facts.invoiceNumber,
          amount: facts.amount,
          dueDate: facts.dueDate,
          receiptNumber: facts.receiptNumber,
          date: facts.date,
          billingUrl: `${appUrl}/app/settings/subscription`,
          appUrl,
        }),
        tags: [{ name: "type", value: `subscription_${kind}` }],
        idempotencyKey: `subscription/${organisationId}/${invoiceId ?? "company"}/${kind}/${i}`,
      });
      sent += 1;
    } catch (sendError) {
      console.error("subscription.email_failed:", errorSummary(sendError));
    }
  }
  if (sent === 0) {
    const released = await admin.rpc("release_subscription_notice", {
      p_organisation_id: organisationId,
      p_invoice_id: invoiceId as string,
      p_kind: kind,
    });
    if (released.error) throw new Error(`Could not release the notice (${released.error.code})`);
  }
  return sent;
}

/** The notices due for one company today, sent once each. */
async function sendDueNotices(
  admin: Admin,
  sub: Row,
  status: string,
  today: string,
): Promise<number> {
  const org = sub.organisation_id;
  let emailed = 0;
  if (status === "trialing" && daysFrom(today, sub.trial_ends_on) <= 7) {
    emailed += await sendSubscriptionNotice(admin, org, "trial_ending", {
      date: formatDate(addDays(sub.trial_ends_on, -1)),
    });
  }
  if (status === "read_only" && sub.period_start === null) {
    emailed += await sendSubscriptionNotice(admin, org, "trial_ended", {});
  }
  const { data: invoices, error } = await admin
    .from("subscription_invoices")
    .select("id, number, total_kobo, due_date, kind")
    .eq("organisation_id", org)
    .neq("kind", "lira_pack")
    .order("due_date")
    .limit(50);
  if (error) throw new Error(`Could not read invoices (${error.code})`);
  const ids = (invoices ?? []).map((i) => i.id);
  const { data: paid } = ids.length
    ? await admin.from("subscription_payments").select("invoice_id").in("invoice_id", ids)
    : { data: [] as { invoice_id: string }[] };
  const paidIds = new Set((paid ?? []).map((p) => p.invoice_id));
  const unpaid = (invoices ?? []).filter((i) => !paidIds.has(i.id));
  for (const inv of unpaid) {
    const facts = {
      invoiceId: inv.id,
      invoiceNumber: inv.number,
      amount: formatNaira(toKobo(inv.total_kobo)),
      dueDate: formatDate(inv.due_date),
      date: formatDate(addDays(inv.due_date, GRACE_DAYS + 1)),
    };
    emailed += await sendSubscriptionNotice(admin, org, "invoice", facts);
    const late = daysFrom(inv.due_date, today);
    // Only the latest reminder due: a missed day never sends three at once.
    const reminder = [...REMINDER_DAYS].reverse().find((d) => late >= d && late <= GRACE_DAYS);
    if (reminder !== undefined) {
      emailed += await sendSubscriptionNotice(
        admin,
        org,
        `reminder_${reminder}` as SubscriptionNoticeKind,
        facts,
      );
    }
    if (late > GRACE_DAYS) {
      emailed += await sendSubscriptionNotice(admin, org, "read_only", facts);
    }
  }
  if (status === "read_only" && daysFrom(sub.status_since, today) >= LONG_READ_ONLY_DAYS) {
    emailed += await sendSubscriptionNotice(admin, org, "long_read_only", {});
  }
  return emailed;
}

/** One company: periods and invoices, status, notices. */
export async function runSubscriptionFor(
  admin: Admin,
  versions: readonly PlanVersion[],
  organisationId: string,
  today: string,
): Promise<{ invoices: number; emailed: number; status: string | null }> {
  let invoices = 0;
  for (let guard = 0; guard < 6; guard += 1) {
    const { data: sub, error } = await admin
      .from("company_subscriptions")
      .select("*")
      .eq("organisation_id", organisationId)
      .maybeSingle();
    if (error || !sub)
      throw new Error(`Could not read the subscription (${error?.code ?? "none"})`);
    const { data: closure } = await admin
      .from("company_closures")
      .select("id")
      .eq("organisation_id", organisationId)
      .is("cancelled_at", null)
      .maybeSingle();
    const step = nextSubscriptionStep(toStepRow(sub, closure !== null), today);
    if (!step) break;
    for (const { planCode, invoice } of step.invoices) {
      if (
        await issueStepInvoice(
          admin,
          versions,
          organisationId,
          planCode,
          invoice,
          sub.discount_bps,
          today,
        )
      ) {
        invoices += 1;
      }
    }
    const moved = await admin.rpc("start_subscription_period", {
      p_organisation_id: organisationId,
      p_expected_start: step.expectedPeriodStart as string,
      p_anchor: step.anchor,
      p_start: step.periodStart,
      p_end: step.periodEnd,
      p_plan_code: step.planCode,
      p_cycle: step.cycle,
      p_committed_workers: step.committedWorkers as number,
      p_annual_start: step.annualStart as string,
      p_annual_end: step.annualEnd as string,
    });
    if (moved.error) throw new Error(`Could not start the period (${moved.error.code})`);
    if (!moved.data) break;
  }
  const refreshed = await admin.rpc("refresh_subscription_status", {
    p_organisation_id: organisationId,
    p_today: today,
  });
  if (refreshed.error) throw new Error(`Could not refresh the status (${refreshed.error.code})`);
  const status = refreshed.data ?? null;
  const { data: sub } = await admin
    .from("company_subscriptions")
    .select("*")
    .eq("organisation_id", organisationId)
    .maybeSingle();
  const emailed = sub && status ? await sendDueNotices(admin, sub, status, today) : 0;
  return { invoices, emailed, status };
}

export async function runSubscriptionJob(
  opts: { today?: string; deadline?: number; admin?: Admin } = {},
): Promise<SubscriptionJobResult> {
  const admin = opts.admin ?? createAdminSupabase({ channel: "system" });
  const today = opts.today ?? lagosToday();
  const deadline = opts.deadline ?? Date.now() + 45_000;
  const versions = await loadPlanVersions(admin);
  const { data, error } = await admin
    .from("company_subscriptions")
    .select("organisation_id")
    .order("organisation_id")
    .limit(5000);
  if (error) throw new Error(`Could not list subscriptions (${error.code})`);
  const result: SubscriptionJobResult = {
    companies: 0,
    invoices: 0,
    emailed: 0,
    readOnly: 0,
    failed: 0,
  };
  for (const { organisation_id: org } of data ?? []) {
    if (Date.now() > deadline) break;
    try {
      const r = await runSubscriptionFor(admin, versions, org, today);
      result.companies += 1;
      result.invoices += r.invoices;
      result.emailed += r.emailed;
      if (r.status === "read_only") result.readOnly += 1;
    } catch (e) {
      result.failed += 1;
      console.error("subscription.company_failed:", errorSummary(e));
    }
  }
  return result;
}
