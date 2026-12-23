import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { PageHeader } from "@/components/page-header";
import { Status } from "@/components/status";
import { billingOff, hasAnyPack } from "@/lib/access";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import { addDays, formatDate, lagosToday } from "@/lib/dates";
import { formatNaira } from "@/lib/money";
import {
  lastMonthWorkersLine,
  NO_REFUND_LINE,
  PLAN_CANCELLED_LINE,
  cancelEffectiveDate,
  cancelNotTodayLine,
  keepUntilLine,
  lastDayOfPlan,
  trialEndLine,
} from "@/lib/subscriptions/cancel";
import { periodLabel } from "@/lib/subscriptions/periods";
import {
  GRACE_DAYS,
  LIRA_PACK,
  PLAN_VERSIONS_V1,
  TRIAL,
  planInForce,
  planName,
  type PlanVersion,
} from "@/lib/subscriptions/plans";
import { countLabel, monthlyPrice, priceLabel } from "@/lib/subscriptions/pricing";
import { createServerSupabase } from "@/lib/supabase/server";
import { loadSubscription, type SubscriptionInvoiceView } from "@/server/billing/subscriptions";
import { getPageSession } from "@/server/identity/session";

import { RouteGate } from "../../_shell/slots";
import {
  BuyLiraPackForm,
  CancelPlanForm,
  ChoosePlanForm,
  ExtendTrialForm,
  PayInvoiceForm,
  StartPlanNowForm,
  UndoCancelForm,
  type PlanOption,
} from "./_components/subscription-forms";

export const metadata: Metadata = { title: "Your Metalira plan" };

const STATUS_WORDS: Record<string, string> = {
  trialing: "Trial",
  active: "Paid up",
  past_due: "Invoice due today",
  grace: "Invoice overdue",
  read_only: "Read-only until paid",
  cancelled: "Account closed",
};

function planOption(p: PlanVersion, vat: boolean): PlanOption {
  const summary = PLAN_VERSIONS_V1.find((v) => v.code === p.code)?.summary ?? "";
  const fee = formatNaira(p.companyFeeKobo, { whole: true });
  const worker = p.includesWorkers
    ? ` + ${formatNaira(p.workerRateKobo, { whole: true })} an active worker`
    : "";
  const vatWord = vat ? " + VAT" : "";
  return {
    code: p.code,
    name: p.name,
    summary: `${summary}. ${p.managerLogins ? `${p.managerLogins} manager logins` : "Unlimited manager logins"}, ${countLabel(p.liraQuestions)} Lira questions a month.`,
    priceLine: `${fee}${worker} a month${vatWord}`,
    annualLine: `${formatNaira(p.companyFeeKobo * BigInt(p.annualMonths), { whole: true })} a year${p.includesWorkers ? " plus the committed workers × 10 months" : ""}${vatWord}.`,
    includesWorkers: p.includesWorkers,
  };
}

function InvoiceRow({
  inv,
  canPay,
  connected,
}: {
  inv: SubscriptionInvoiceView;
  canPay: boolean;
  connected: boolean;
}) {
  return (
    <li
      className="flex flex-col gap-3 rounded-xl border border-line p-4"
      data-testid="subscription-invoice"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-[15px] font-semibold">
            {inv.number} · {formatNaira(inv.totalKobo)}
          </span>
          <span className="text-[13px] text-fg-muted">
            {inv.kind === "lira_pack"
              ? "Lira questions"
              : periodLabel(inv.periodStart, inv.periodEnd)}{" "}
            · issued {formatDate(inv.issueDate)}
            {inv.providerEnv === "sandbox" ? " · test payment" : ""}
          </span>
        </div>
        {inv.credited ? (
          <Status tone="done">Cancelled · {inv.credited.number}</Status>
        ) : inv.paid ? (
          <Status tone="done">Paid · {inv.paid.receiptNumber}</Status>
        ) : (
          <Status tone="action">Due {formatDate(inv.dueDate)}</Status>
        )}
      </div>
      <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[13px]">
        {inv.lines.map((l, i) => (
          <li key={i} className="flex justify-between gap-3">
            <span className="min-w-0 break-words">{l.description}</span>
            <span className="shrink-0">{formatNaira(l.amountKobo)}</span>
          </li>
        ))}
        {inv.discountKobo > 0n ? (
          <li className="flex justify-between gap-3">
            <span>Discount</span>
            <span>-{formatNaira(inv.discountKobo)}</span>
          </li>
        ) : null}
        {inv.vatKobo > 0n ? (
          <li className="flex justify-between gap-3">
            <span>VAT</span>
            <span>{formatNaira(inv.vatKobo)}</span>
          </li>
        ) : null}
      </ul>
      <div className="flex flex-wrap items-center gap-3">
        <a
          href={`/app/settings/subscription/invoices/${inv.id}/pdf`}
          className="text-sm text-signal"
          download
        >
          Download PDF
        </a>
        {!inv.paid && !inv.credited && canPay && connected ? (
          <PayInvoiceForm invoiceId={inv.id} label={`Pay ${formatNaira(inv.totalKobo)}`} />
        ) : null}
      </div>
    </li>
  );
}

async function SubscriptionPage({
  searchParams,
}: {
  searchParams: PageProps<"/app/settings/subscription">["searchParams"];
}) {
  const [session, query] = await Promise.all([getPageSession(), searchParams]);
  if (!session?.active) redirect(NO_ACCESS_PATH);
  const { organisationId, access } = session.active;
  // Slice 12.0: nothing here mentions clients or their invoices while that part is off.
  const billing = !billingOff(access);
  const supabase = await createServerSupabase();
  const sub = await loadSubscription(supabase, organisationId);
  const today = lagosToday();
  const isOwner = hasAnyPack(access, ["owner"]);
  const canPay = hasAnyPack(access, ["owner", "super_admin", "finance"]);
  const paying = typeof query.paying === "string" ? query.paying : undefined;

  if (!sub) {
    return (
      <>
        <PageHeader
          back={{ href: "/app/settings", label: "Settings" }}
          eyebrow="Settings"
          title="Your Metalira plan"
        />
        <p className="m-0 text-sm">No subscription is set up for this company yet.</p>
      </>
    );
  }

  const vat = sub.seller.vatRegistered;
  const plansToday = (["services", "workforce", "operations", "complete"] as const)
    .map((code) => planInForce(sub.plans, code, today))
    .filter((p): p is PlanVersion => p !== null);
  const current = planInForce(sub.plans, sub.planCode, today);
  const unpaid = sub.invoices.filter((i) => !i.paid && !i.credited && i.kind !== "lira_pack");
  const oldestDue = unpaid.reduce<string | null>(
    (d, i) => (d === null || i.dueDate < d ? i.dueDate : d),
    null,
  );
  const trialLastDay = addDays(sub.trialEndsOn, -1);
  // Slice 11.16: cancelling the plan. Pending until the paid period ends; owners only act on it.
  const cancelPending = sub.cancel.kind === "pending";
  const cancelOn =
    isOwner && !cancelPending
      ? cancelEffectiveDate(
          {
            status: sub.status,
            trialEndsOn: sub.trialEndsOn,
            periodStart: sub.periodStart,
            periodEnd: sub.periodEnd,
            cycle: sub.cycle,
            annualEnd: sub.annualEnd,
          },
          today,
        )
      : null;
  const planEnded =
    sub.cancel.kind === "ended" && sub.periodStart === null && sub.status === "read_only";
  const estimate =
    current && sub.status !== "trialing" && sub.cycle === "monthly"
      ? monthlyPrice(current, sub.workersSoFar.length)
      : null;

  return (
    <>
      <PageHeader
        back={{ href: "/app/settings", label: "Settings" }}
        eyebrow="Settings"
        title="Your Metalira plan"
        description={`${sub.status === "trialing" ? `Trial of the Complete plan until ${formatDate(trialLastDay)}` : `${planName(sub.planCode)} plan, ${sub.cycle}`}. Prices are before VAT${vat ? "; VAT is added at the rate in force on the invoice date" : "; Metalira doesn't charge VAT yet"}.`}
      />

      {!sub.payments.connected ? (
        <p
          role="status"
          data-testid="payments-not-connected"
          className="m-0 rounded-lg border border-line px-3 py-2.5 text-sm"
        >
          Payments not connected yet. Invoices are made and can be downloaded; paying online opens
          once Metalira connects its payment account. Nothing is charged until then.
        </p>
      ) : sub.payments.env === "sandbox" ? (
        <p
          role="status"
          data-testid="payments-sandbox"
          className="m-0 rounded-lg border border-line px-3 py-2.5 text-sm"
        >
          Test payments: the payment page is the provider&apos;s sandbox. No real money moves.
        </p>
      ) : null}
      {paying ? (
        <p role="status" className="m-0 rounded-lg border border-line px-3 py-2.5 text-sm">
          Payment for {paying} started. Access comes back within minutes of the payment being
          confirmed; this page shows it as paid once it is.
        </p>
      ) : null}

      <section aria-labelledby="status" className="flex flex-col gap-3">
        <h2 id="status" className="m-0 type-h2">
          Status
        </h2>
        <div
          className="flex flex-col gap-2 rounded-xl border border-foreground bg-surface px-4 py-3"
          data-testid="subscription-status"
        >
          <Status tone={sub.status === "active" || sub.status === "trialing" ? "done" : "action"}>
            {planEnded ? PLAN_CANCELLED_LINE : (STATUS_WORDS[sub.status] ?? sub.status)}
          </Status>
          {sub.status === "trialing" ? (
            <p className="m-0 text-sm">
              Everything on the Complete plan, up to {TRIAL.workerLimit} workers, until{" "}
              {formatDate(trialLastDay)}.{" "}
              {sub.chosen && !cancelPending
                ? `${planName(sub.chosen.planCode)} (${sub.chosen.cycle}) starts after the trial; its first invoice comes on ${formatDate(sub.trialEndsOn)}.`
                : null}
            </p>
          ) : null}
          {sub.status === "trialing" && !sub.chosen && !cancelPending ? (
            <p className="m-0 text-sm" data-testid="trial-end-line">
              {trialEndLine(sub.trialEndsOn)}
            </p>
          ) : null}
          {cancelPending && sub.cancel.kind === "pending" ? (
            <p className="m-0 text-sm" data-testid="cancel-pending">
              Your plan is cancelled. {keepUntilLine(sub.cancel.effectiveOn)}
            </p>
          ) : null}
          {(sub.status === "past_due" || sub.status === "grace") && oldestDue ? (
            <p className="m-0 text-sm">
              An invoice was due on {formatDate(oldestDue)}. Everything works until{" "}
              {formatDate(addDays(oldestDue, GRACE_DAYS))}; from the next day the account is
              read-only until paid.
            </p>
          ) : null}
          {sub.status === "read_only" ? (
            <p className="m-0 text-sm">
              {planEnded && sub.cancel.kind === "ended"
                ? `You cancelled your plan and it ended on ${formatDate(lastDayOfPlan(sub.cancel.effectiveOn))}. ${unpaid.length > 0 ? "Your last invoice, for the workers of your final month, is unpaid: pay it, " : ""}${unpaid.length > 0 ? "choose" : "Choose"} a plan below, then pay its first invoice to start again. `
                : unpaid.length > 0
                  ? "An invoice is unpaid, so new work is paused until it is paid. "
                  : "The trial ended without a plan. Choose one below, then pay its first invoice. "}
              Nothing is deleted. Workers keep clocking in; timesheets and leave can be approved;
              payroll already approved can be released; invoices already posted, statements and
              every export keep working. Paused: new payroll runs, invoices and credit notes, adding
              people, publishing rotas, Lira and client emails.
            </p>
          ) : null}
          {sub.status === "active" && sub.periodEnd && !cancelPending ? (
            <p className="m-0 text-sm">
              Next invoice on {formatDate(sub.periodEnd)}
              {estimate !== null
                ? `: about ${formatNaira(estimate, { whole: true })}${vat ? " + VAT" : ""} at today's ${countLabel(sub.workersSoFar.length)} active workers.`
                : "."}
            </p>
          ) : null}
          {sub.discountBps > 0 ? (
            <p className="m-0 text-sm">
              Discount on subscription invoices: {sub.discountBps / 100}%.
            </p>
          ) : null}
        </div>
        {isOwner && sub.status === "trialing" && !sub.trialExtended ? <ExtendTrialForm /> : null}
        {isOwner && sub.status === "trialing" && sub.chosen && !cancelPending ? (
          <StartPlanNowForm />
        ) : null}
      </section>

      <section aria-labelledby="plan" className="flex flex-col gap-3">
        <h2 id="plan" className="m-0 type-h2">
          Plan
        </h2>
        {sub.chosen && sub.status !== "trialing" && !cancelPending ? (
          <p className="m-0 text-sm">
            From the next invoice: {planName(sub.chosen.planCode)}, {sub.chosen.cycle}
            {sub.chosen.committedWorkers !== null
              ? `, ${countLabel(sub.chosen.committedWorkers)} committed workers`
              : ""}
            .
          </p>
        ) : null}
        {isOwner && cancelPending ? (
          <p className="m-0 text-sm" data-testid="plan-locked-by-cancel">
            Your plan is cancelled. Undo the cancel below to choose or change a plan.
          </p>
        ) : isOwner ? (
          <ChoosePlanForm
            options={plansToday.map((p) => planOption(p, vat))}
            current={{
              planCode:
                sub.chosen?.planCode ??
                (sub.status === "trialing"
                  ? // Slice 12.0: Operations adds clients and invoices; without them Workforce fits.
                    billing
                    ? "operations"
                    : "workforce"
                  : sub.planCode),
              cycle: sub.chosen?.cycle ?? sub.cycle,
              committedWorkers: sub.chosen?.committedWorkers ?? sub.committedWorkers,
            }}
          />
        ) : (
          <ul className="m-0 grid list-none grid-cols-1 gap-3 p-0 sm:grid-cols-2 xl:grid-cols-4">
            {plansToday.map((p) => {
              const o = planOption(p, vat);
              return (
                <li key={o.code} className="flex flex-col gap-1 rounded-xl border border-line p-4">
                  <span className="text-[15px] font-semibold">{o.name}</span>
                  <span className="text-[13px] text-fg-muted">{o.summary}</span>
                  <span className="text-sm">{o.priceLine}</span>
                </li>
              );
            })}
          </ul>
        )}
        <p className="m-0 text-[13px] text-fg-muted">
          Per-worker prices: workers 1 to 300 at the plan rate, 301 to 1,000 at 80% of it, above
          1,000 at 65%. A change applies from the next invoice; nothing is prorated. Only an owner
          changes the plan. Prices are reviewed each January with 60 days&apos; notice.
        </p>
      </section>

      {isOwner ? (
        <section aria-labelledby="cancel" className="flex flex-col gap-3">
          <h2 id="cancel" className="m-0 type-h2">
            Cancel my plan
          </h2>
          {sub.cancel.kind === "pending" ? (
            <>
              <p className="m-0 text-sm">
                Your plan is cancelled. {keepUntilLine(sub.cancel.effectiveOn)} Changed your mind?
                Undo it before then and the plan carries on as before.
              </p>
              <UndoCancelForm />
            </>
          ) : cancelOn ? (
            <>
              <p className="m-0 text-sm" data-testid="cancel-keep-line">
                {keepUntilLine(cancelOn)}
              </p>
              <p className="m-0 text-[13px] text-fg-muted">{NO_REFUND_LINE}</p>
              {sub.periodStart !== null ? (
                <p className="m-0 text-[13px] text-fg-muted" data-testid="cancel-last-month">
                  {lastMonthWorkersLine(sub.cycle)}
                </p>
              ) : null}
              <CancelPlanForm keepLine={keepUntilLine(cancelOn)} />
            </>
          ) : ["trialing", "active", "past_due", "grace"].includes(sub.status) && !planEnded ? (
            <p className="m-0 text-sm text-fg-muted" data-testid="cancel-renewing">
              {cancelNotTodayLine({
                periodStart: sub.periodStart,
                hasChosenPlan: sub.chosen !== null,
              })}
            </p>
          ) : (
            <p className="m-0 text-sm text-fg-muted" data-testid="cancel-none">
              There is no running plan to cancel.
            </p>
          )}
          <p className="m-0 text-[13px] text-fg-muted">
            Cancelling deletes nothing. To close the account instead, which starts the deletion of
            your company&apos;s data, see{" "}
            <Link href="/app/settings/data" className="text-signal">
              Close the account
            </Link>{" "}
            under Data and export.
          </p>
        </section>
      ) : null}

      <section aria-labelledby="workers" className="flex flex-col gap-3">
        <h2 id="workers" className="m-0 type-h2">
          Active workers
        </h2>
        <p className="m-0 text-sm" data-testid="active-workers">
          {countLabel(sub.workersSoFar.length)} so far
          {sub.workersPeriod
            ? ` in ${periodLabel(sub.workersPeriod.start, sub.workersPeriod.end)}`
            : ""}
          . A worker counts in a month with a clock-in, a timesheet day or a payslip in it. Managers
          without an employee record and workers who did nothing that month are free.
        </p>
        {sub.workersSoFar.length > 0 ? (
          <details className="rounded-xl border border-line p-4">
            <summary className="cursor-pointer text-sm font-semibold">Who is counted</summary>
            <ul className="m-0 mt-3 grid list-none grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))] gap-1 p-0 text-[13px]">
              {sub.workersSoFar.map((w) => (
                <li key={w.id} className="min-w-0 break-words">
                  {w.name ? `${w.name} · ${w.staffId}` : w.staffId}
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </section>

      <section aria-labelledby="lira" className="flex flex-col gap-3">
        <h2 id="lira" className="m-0 type-h2">
          Lira questions
        </h2>
        {sub.lira ? (
          <p className="m-0 text-sm" data-testid="lira-allowance">
            {countLabel(sub.lira.used)} of {countLabel(sub.lira.allowance)} used this month
            {sub.lira.packQuestions > 0
              ? `, including ${countLabel(sub.lira.packQuestions)} bought`
              : ""}
            . Managers and supervisors share them. When they run out Lira says so; nothing else
            stops.
          </p>
        ) : null}
        {isOwner && sub.status !== "read_only" && sub.status !== "cancelled" ? (
          <BuyLiraPackForm price={priceLabel(LIRA_PACK.priceKobo, vat)} />
        ) : null}
      </section>

      <section aria-labelledby="invoices" className="flex flex-col gap-3">
        <h2 id="invoices" className="m-0 type-h2">
          Invoices
        </h2>
        {sub.invoices.length === 0 ? (
          <p className="m-0 text-sm text-fg-muted">No invoices yet.</p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-3 p-0">
            {sub.invoices.map((inv) => (
              <InvoiceRow
                key={inv.id}
                inv={inv}
                canPay={canPay}
                connected={sub.payments.connected}
              />
            ))}
          </ul>
        )}
        <p className="m-0 text-[13px] text-fg-muted">
          From Meta Lira Technology LTD
          {sub.seller.tin ? `, TIN ${sub.seller.tin}` : ", TIN to be added"}. Paid by card or bank
          transfer through Metalira&apos;s payment page; your company&apos;s own bank account is
          never used for this.
          {billing ? (
            <>
              {" "}
              See also{" "}
              <Link href="/app/settings/billing" className="text-signal">
                Invoice settings
              </Link>{" "}
              for your own invoices to clients.
            </>
          ) : null}
        </p>
      </section>
    </>
  );
}

export default function Page({ searchParams }: PageProps<"/app/settings/subscription">) {
  return (
    <RouteGate href="/app/settings/subscription">
      <SubscriptionPage searchParams={searchParams} />
    </RouteGate>
  );
}
