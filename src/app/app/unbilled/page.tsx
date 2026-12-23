import { canSeeArea, hasAnyPack } from "@/lib/access";
import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { BillingTabs } from "@/components/billing-tabs";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import { MILESTONE_WAITING_LABELS, milestoneKey } from "@/lib/billing/milestones";
import { formatMinutes } from "@/lib/billing/pricing";
import { rebillKey, REBILL_WAITING_LABELS } from "@/lib/billing/rebill";
import { formatVatRate } from "@/lib/billing/vat";
import { defaultUpTo, periodChoices, type HeldOutGroup } from "@/lib/billing/unbilled";
import { formatDate } from "@/lib/dates";
import { billingTabs } from "@/lib/nav";
import { createServerSupabase } from "@/lib/supabase/server";
import { organisationToday } from "@/server/business/contracts-data";
import { BILLING_FREQUENCY_LABELS } from "@/server/business/contract-schemas";
import { INVOICE_DRAFTERS } from "@/server/business/invoicing/invoices";
import { loadUnbilledQueue, UNBILLED_READERS } from "@/server/business/invoicing/unbilled";
import { canEditContracts } from "@/server/business/contracts";
import { loadWaitingForRates } from "@/server/business/rates-waiting";
import { getActiveCompany } from "@/server/identity/company-data";
import { pageSay } from "@/server/identity/company-words";
import { getPageSession } from "@/server/identity/session";
import { MILESTONE_BILLING_STOPPERS } from "@/server/projects/reviews";

import { canOpenPages } from "../_shell/can-open";
import { BusinessChain } from "../_shell/business-chain";
import { RouteGate } from "../_shell/slots";
import { UnbilledBoard, type BoardClient } from "./_components/unbilled-board";
import { WaitingRates } from "./_components/waiting-rates";

export const metadata: Metadata = { title: "Ready to bill" };

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const PLAIN = /^[^\p{Cc}<>]*$/u;

function one(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value) ?? "";
}

/** "14 Oct", "14 Oct and 15 Oct", "14 Oct, 15 Oct and 3 more". */
function datesText(dates: readonly string[]): string {
  const short = dates.map((d) => formatDate(d).split(" ").slice(0, 2).join(" "));
  if (short.length <= 2) return short.join(" and ");
  return `${short.slice(0, 2).join(", ")} and ${short.length - 2} more`;
}

function countText(group: HeldOutGroup): string {
  const noun = group.unit === "hour" ? "day" : group.unit;
  return `${group.count} ${group.count === 1 ? noun : `${noun}s`}`;
}

/** "No rate for Guard · Night on 14 Oct: 2 shifts". */
function heldOutText(group: HeldOutGroup): string {
  if (group.reason === "minutes_over_a_day") {
    return `${group.label} on ${datesText(group.dates)}: ${countText(group)} with more than 24 hours. Correct the timesheet`;
  }
  if (group.reason === "no_minutes") {
    return `${group.label} on ${datesText(group.dates)}: ${countText(group)} with no minutes worked. Check the timesheet`;
  }
  if (group.reason === "overtime_only_no_rate") {
    return `${group.label} on ${datesText(group.dates)}: ${countText(group)} with overtime only and no overtime rate`;
  }
  if (group.reason === "before_go_live") {
    return `${group.label} before the contract went live, on ${datesText(group.dates)}: ${countText(group)}`;
  }
  if (group.reason === "after_contract_end") {
    return `${group.label} after the contract ended, on ${datesText(group.dates)}: ${countText(group)}`;
  }
  return `No rate for ${group.label} on ${datesText(group.dates)}: ${countText(group)}`;
}

/**
 * Ready to bill (slice 6.1, prototype Unbilled.dc.html): approved, billable Work Units and
 * recorded jobs not yet on an invoice, priced at each contract's rate card, by client, contract
 * and billing period. Read through public.unbilled_inputs, which decides who may see it. Nothing
 * is stored; "Draft N invoices" makes draft invoices (6.2).
 */
async function UnbilledPage({
  searchParams,
}: {
  searchParams: PageProps<"/app/unbilled">["searchParams"];
}) {
  const query = await searchParams;
  const say = await pageSay();
  const session = await getPageSession();
  if (!session?.active || !hasAnyPack(session.active.access, UNBILLED_READERS)) {
    redirect(NO_ACCESS_PATH);
  }
  const { organisationId } = session.active;
  const supabase = await createServerSupabase();
  const today = await organisationToday(supabase, organisationId);

  // "Bill to today" needs a reason (decision 3); without one the latest month end is shown.
  const rawUpTo = one(query.upTo);
  const reason = one(query.reason).replace(/\s+/g, " ").trim().slice(0, 300);
  const wantsToday = rawUpTo === "today";
  const reasonOk = reason.length >= 3 && PLAIN.test(reason) && !/:\/\/|www\./i.test(reason);
  const billToToday = wantsToday && reasonOk;
  let upTo = defaultUpTo(today);
  if (billToToday) upTo = today;
  else if (ISO_DATE.test(rawUpTo) && rawUpTo <= today) upTo = rawUpTo;

  const queue = await loadUnbilledQueue(supabase, organisationId, { upTo, billToToday });
  // Slice 11.8: in Simple mode Ready to bill is the first tab of Invoices.
  const company = await getActiveCompany();
  const tabs = billingTabs(session.active.access, company?.modules, company?.appMode);

  const opens = await canOpenPages("/app/timesheets", "/app/invoices");

  // Slice 13.7: work whose price isn't agreed has its own section, up to today whatever the period
  // chosen, and never a card at ₦0.
  const waitingRates = await loadWaitingForRates(supabase, organisationId);
  const mayAgree =
    canEditContracts(session.active.access) && canSeeArea(session.active.access, "clients");
  const priced = queue.clients
    .map((c) => ({
      ...c,
      contracts: c.contracts.filter((k) => k.ratesAgreed || k.drafts.length > 0),
    }))
    .filter((c) => c.contracts.length > 0);

  const clients: BoardClient[] = priced.map((client) => {
    const first = client.contracts[0];
    const sites = [...new Set(client.contracts.flatMap((c) => c.siteNames))];
    const siteText =
      sites.slice(0, 2).join(", ") + (sites.length > 2 ? ` and ${sites.length - 2} more` : "");
    const meta = first
      ? [
          siteText,
          client.contracts.length === 1 ? first.name : `${client.contracts.length} contracts`,
          client.contracts.length === 1
            ? `${BILLING_FREQUENCY_LABELS[first.billingFrequency].toLowerCase()} in arrears`
            : "",
        ]
          .filter(Boolean)
          .join(" · ")
      : "";
    const draftCount = client.contracts.reduce((s, c) => s + c.drafts.length, 0);
    return {
      id: client.clientId,
      name: client.clientName,
      meta,
      invoiceCount: client.invoiceCount,
      subtotalKobo: client.subtotalKobo.toString(),
      vatKobo: client.vatKobo.toString(),
      totalKobo: client.totalKobo.toString(),
      ageDays: client.ageDays,
      drafts: client.contracts.flatMap((contract) =>
        contract.drafts.map((draft) => ({
          key: `${contract.id}:${draft.period.from}`,
          heading: draftCount > 1 ? `${contract.reference} · ${draft.periodLabel}` : null,
          lines: draft.lines.map((line) => ({
            description: line.description,
            source: line.sourceSummary,
            // Hours read as "152 h" on the board; the engine counts them in minutes.
            quantity:
              line.unit === "hour"
                ? formatMinutes(
                    line.sources.reduce(
                      (m, src) => m + (src.kind === "work_unit" ? src.minutes : 0),
                      0,
                    ),
                  )
                : line.quantity,
            unitRateKobo: line.unitRateKobo.toString(),
            amountKobo: line.amountKobo.toString(),
          })),
        })),
      ),
      notes: client.contracts.flatMap((contract) => {
        const href = `/app/clients/${client.clientId}/contracts/${contract.id}?tab=rates`;
        // Its days are in "No rate agreed yet" below.
        if (!contract.ratesAgreed) return [];
        return [
          ...contract.heldOut.map((g) => ({
            key: `${contract.id}:${g.reason}:${g.label}:${g.unit}`,
            kind: "held" as const,
            text: heldOutText(g),
            href,
          })),
          ...contract.overtimeNotBilled.map((g) => ({
            key: `${contract.id}:ot:${g.label}:${g.unit}`,
            kind: "overtime" as const,
            text: `Overtime not billed for ${g.label} on ${datesText(g.dates)}: no overtime rate`,
            href,
          })),
          ...contract.rateGaps.map((gap) => ({
            key: `${contract.id}:gap:${gap.from}`,
            kind: "held" as const,
            text: `No monthly rate for ${formatDate(gap.from)} to ${formatDate(gap.to)}`,
            href,
          })),
        ];
      }),
    };
  });

  return (
    <div className="flex flex-col gap-5">
      <BusinessChain current="ready" known={{ toDraft: queue.invoiceCount }} />
      <BillingTabs tabs={tabs} current="/app/unbilled" />
      <UnbilledBoard
        upTo={upTo}
        upToLabel={billToToday ? "today" : formatDate(upTo)}
        billToToday={billToToday}
        reason={wantsToday ? reason : ""}
        reasonMissing={wantsToday && !reasonOk}
        choices={periodChoices(today)}
        canDraft={hasAnyPack(session.active.access, INVOICE_DRAFTERS)}
        canOpenTimesheets={opens["/app/timesheets"]}
        canOpenInvoices={opens["/app/invoices"]}
        openDrafts={queue.openDrafts}
        noRateDays={waitingRates.reduce((n, w) => n + w.days, 0)}
        noRate={<WaitingRates rows={waitingRates} mayAgree={mayAgree} say={say} />}
        waitingCosts={queue.waitingCosts.slice(0, 50).map((c) => ({
          key: rebillKey(c),
          text: `${c.description} (${formatDate(c.itemDate)})`,
          amountKobo: c.costKobo.toString(),
          reason: c.waitingReason ? REBILL_WAITING_LABELS[c.waitingReason] : "",
        }))}
        waitingMilestones={queue.waitingMilestones.slice(0, 50).map((m) => ({
          key: milestoneKey(m),
          text: `${m.description} (approved ${formatDate(m.approvedOn)})`,
          amountKobo: m.amountKobo.toString(),
          reason: m.waitingReason ? MILESTONE_WAITING_LABELS[m.waitingReason] : "",
          projectId: m.projectId,
        }))}
        returnedMilestones={queue.returnedMilestones.slice(0, 50).map((m) => ({
          reviewId: m.reviewId,
          projectId: m.projectId,
          text: `${m.description} (approved ${formatDate(m.approvedOn)})`,
          amountKobo: m.amountKobo.toString(),
        }))}
        canStopMilestones={hasAnyPack(session.active.access, MILESTONE_BILLING_STOPPERS)}
        subtotalKobo={queue.subtotalKobo.toString()}
        vatLabel={`VAT ${formatVatRate(queue.vatRateBps)}`}
        clients={clients}
        pending={{
          days: queue.pending.days,
          estimateKobo: queue.pending.estimateKobo.toString(),
          unpricedDays: queue.pending.unpricedDays,
        }}
      />
    </div>
  );
}

export default function Page({
  searchParams,
}: {
  searchParams: PageProps<"/app/unbilled">["searchParams"];
}) {
  return (
    <RouteGate href="/app/unbilled">
      <UnbilledPage searchParams={searchParams} />
    </RouteGate>
  );
}
