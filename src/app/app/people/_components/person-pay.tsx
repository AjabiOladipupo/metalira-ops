import Link from "next/link";
import { Suspense } from "react";

import { DataTable, type Column } from "@/components/data-table";
import { NameCheckStatus, TestLookupBadge } from "@/components/name-check";
import { Status } from "@/components/status";
import { matchPersonName } from "@/lib/bank-name-match";
import { bankFromName } from "@/lib/banks";
import { addDays, firstOfNextMonth, formatDate, formatDateTime } from "@/lib/dates";
import { maskAccount, maskRsaPin, ninStatus } from "@/lib/mask";
import { formatNaira, koboToMajorString, type Kobo } from "@/lib/money";
import {
  PAY_PERIOD,
  PAY_TYPE_LABELS,
  currentPayVersion,
  payHeadline,
  payVersionState,
} from "@/lib/people";
import { pageSay } from "@/server/identity/company-words";
import { loadPayRateEarliestStart } from "@/server/payroll/run-data";
import { canViewBankChanges, loadBankChanges } from "@/server/people/bank-changes";
import type { PayRateVersion } from "@/server/people/pay-rates";
import type { WorkerProfile } from "@/server/people/people-data";
import { canSeePii } from "@/server/people/pii-access";

import { BankChangeCard } from "./bank-change-card";
import { BankChangeRequestForm, CheckBankDetails } from "./bank-change-forms";
import { CancelPayButton } from "./cancel-pay-button";
import { CostSplitSection } from "./cost-split-section";
import { DetailList, NotSet, Section } from "./display";
import { PayChangeForm } from "./pay-change-form";
import { PayGradeForm } from "./pay-grade-card";
import { gradeOfPayRate, gradeTotal, listGrades, payGradesOn } from "@/server/payroll/pay-grades";
import { listActivePayItems } from "@/server/payroll/pay-items";
import { PayExclusionSection } from "./pay-exclusion-section";
import type { PersonTabProps } from "./person-tab";
import { RevealValue } from "./reveal-value";
import { TaxReliefsSection } from "./tax-reliefs";

function money(kobo: Kobo | null): string | null {
  return kobo === null ? null : formatNaira(kobo);
}

function payBreakdown(rate: PayRateVersion): string {
  if (rate.payType !== "monthly")
    return `${formatNaira(payHeadline(rate))} ${PAY_PERIOD[rate.payType]}`;
  const parts = [`${formatNaira(rate.basic ?? 0n)} basic`];
  if (rate.housing) parts.push(`${formatNaira(rate.housing)} housing`);
  if (rate.transport) parts.push(`${formatNaira(rate.transport)} transport`);
  if (rate.otherAllowances) parts.push(`${formatNaira(rate.otherAllowances)} other`);
  for (const i of rate.items ?? []) parts.push(`${formatNaira(i.amount)} ${i.name}`);
  return parts.join(" + ");
}

function PayHistory({
  versions,
  today,
  canEdit,
}: {
  versions: PayRateVersion[];
  today: string;
  canEdit: boolean;
}) {
  const latestId = versions.at(-1)?.id;
  const columns: Column<PayRateVersion>[] = [
    { key: "from", header: "From", cell: (v) => formatDate(v.effectiveFrom) },
    {
      key: "to",
      header: "To",
      cell: (v) => (v.effectiveTo ? formatDate(v.effectiveTo) : <NotSet>Open</NotSet>),
    },
    { key: "type", header: "Pay type", cell: (v) => PAY_TYPE_LABELS[v.payType] },
    {
      key: "amount",
      header: "Amount",
      kind: "money",
      cell: (v) => `${formatNaira(payHeadline(v))} ${PAY_PERIOD[v.payType]}`,
    },
    {
      key: "detail",
      header: "Made up of",
      className: "min-w-56 whitespace-normal",
      cell: (v) => payBreakdown(v),
    },
    {
      key: "state",
      header: "Status",
      cell: (v) => {
        const state = payVersionState(v, today);
        if (state === "current") return <Status tone="done">Current</Status>;
        if (state === "scheduled") {
          return (
            <span className="inline-flex flex-wrap items-center gap-2">
              <Status tone="pending">Scheduled</Status>
              {canEdit && v.id === latestId ? (
                <CancelPayButton
                  payRateId={v.id}
                  label={`Cancel pay change from ${formatDate(v.effectiveFrom)}`}
                />
              ) : null}
            </span>
          );
        }
        return <span className="text-fg-muted">Ended</span>;
      },
    },
  ];
  return (
    <DataTable
      caption="Pay history"
      columns={columns}
      rows={[...versions].reverse()}
      getRowId={(v) => v.id}
      className="pay-history"
    />
  );
}

function amountsForForm(rate: PayRateVersion | null): Partial<Record<string, string>> {
  if (!rate) return {};
  const str = (kobo: Kobo | null) => (kobo === null ? undefined : koboToMajorString(kobo));
  return {
    basic: str(rate.basic),
    housing: str(rate.housing),
    transport: str(rate.transport),
    otherAllowances: str(rate.otherAllowances),
    dailyRate: str(rate.dailyRate),
    hourlyRate: str(rate.hourlyRate),
    ...Object.fromEntries(
      (rate.items ?? []).map((i) => [`allowance.${i.id}`, koboToMajorString(i.amount)]),
    ),
  };
}

/** The last bank check of the details on file, compared with the employee's name now. */
function BankCheckSummary({ worker }: { worker: WorkerProfile }) {
  if (!worker.bankCheck) {
    return (
      <span className="flex flex-col gap-1">
        <NameCheckStatus status="not_checked" />
        <span className="text-xs text-fg-muted">
          Saved without a check with the bank (for example, imported).
        </span>
      </span>
    );
  }
  const check = matchPersonName(worker.bankCheck.accountName, worker);
  return (
    <span className="flex flex-col gap-1" data-testid="worker-bank-check">
      <span className="flex flex-wrap items-center gap-2">
        <NameCheckStatus status={check.result} />
        {worker.bankCheck.test ? <TestLookupBadge /> : null}
      </span>
      <span className="text-xs text-fg-muted">
        The bank gave {worker.bankCheck.accountName} on {formatDateTime(worker.bankCheck.at)}.
      </span>
    </span>
  );
}

/**
 * Pay and bank: pay, whether pay runs include them, tax records, bank details, tax and pension.
 * Never offered to a line manager (src/lib/person-tabs.ts), whose read of the person has none of it.
 */
export async function PersonPay({ ctx, worker, viewer }: PersonTabProps) {
  const say = await pageSay();
  const { today, canEdit, canSeePay, canEditPay, access } = ctx;
  const active = worker.status === "active";
  const own = viewer.ownWorkerIds.includes(worker.id);
  const [bankChanges, payFloor, allowances] = await Promise.all([
    canViewBankChanges(access)
      ? loadBankChanges(ctx.supabase, ctx.organisationId, { workerId: worker.id, limit: 5 })
      : Promise.resolve([]),
    canEditPay ? loadPayRateEarliestStart(ctx.supabase, ctx.organisationId) : Promise.resolve(null),
    canEditPay ? listActivePayItems(ctx.supabase, ctx.organisationId) : Promise.resolve([]),
  ]);
  // Slice 3.7: nothing at all unless the company switched pay grades on.
  const grades =
    canSeePay && (await payGradesOn(ctx.supabase, ctx.organisationId))
      ? await listGrades(ctx.supabase, ctx.organisationId)
      : null;
  const current = currentPayVersion(worker.payRates, today);
  const onGrade =
    grades && current ? await gradeOfPayRate(ctx.supabase, ctx.organisationId, current.id) : null;
  const gradeOptions = (grades ?? []).flatMap((g) =>
    g.steps.map((s) => {
      const inForce = s.versions.filter((v) => v.effectiveFrom <= today).at(-1);
      const shown = inForce ?? s.versions[0]!;
      return {
        value: `${g.id}:${s.step}`,
        label: `${g.name}, step ${s.step}: ${formatNaira(gradeTotal(shown))}${
          inForce ? "" : ` from ${formatDate(shown.effectiveFrom)}`
        }`,
      };
    }),
  );
  const latest = worker.payRates.at(-1) ?? null;
  // A new version starts after the latest one, and never before the floor: today until payroll
  // posts, then back to the day after the latest posted pay period (Phase 1 decision 17).
  const floor = payFloor ?? today;
  const minFrom =
    latest && latest.effectiveFrom >= floor ? addDays(latest.effectiveFrom, 1) : floor;
  const nextMonth = firstOfNextMonth(today);
  const defaultFrom = nextMonth > minFrom ? nextMonth : minFrom;

  return (
    <>
      {/* Owner decision, 23 Nov 2026: pay amounts for owner, hr and finance only. */}
      {canSeePay ? (
        <Section
          id="pay"
          title="Pay"
          description="Each change is a dated version. Versions already in force are never edited."
        >
          {worker.payRates.length === 0 ? (
            <p className="m-0 text-sm text-fg-muted">
              {say("No pay on record yet. Payroll skips this {employee} until pay is added.")}
            </p>
          ) : (
            <>
              <DetailList
                items={[
                  {
                    label: "Current pay",
                    value: current
                      ? `${formatNaira(payHeadline(current))} ${PAY_PERIOD[current.payType]}`
                      : "None in force today",
                    testId: "current-pay",
                  },
                  {
                    label: "Pay type",
                    value: current ? PAY_TYPE_LABELS[current.payType] : null,
                  },
                  ...(onGrade
                    ? [
                        {
                          label: "Pay grade",
                          value: `${grades?.find((g) => g.id === onGrade.gradeId)?.name ?? ""}, step ${onGrade.step}`,
                        },
                      ]
                    : []),
                  {
                    label: "In force since",
                    value: current ? formatDate(current.effectiveFrom) : null,
                  },
                ]}
              />
              <PayHistory versions={worker.payRates} today={today} canEdit={canEditPay && active} />
            </>
          )}
          {canEditPay && active ? (
            <PayChangeForm
              workerId={worker.id}
              defaultPayType={(current ?? latest)?.payType ?? "monthly"}
              defaultAmounts={amountsForForm(current ?? latest)}
              allowances={allowances}
              dropped={((current ?? latest)?.items ?? [])
                .filter((i) => !allowances.some((a) => a.id === i.id))
                .map((i) => i.name)}
              defaultFrom={
                worker.payRates.length === 0 && worker.startDate > today
                  ? worker.startDate
                  : defaultFrom
              }
              minFrom={worker.payRates.length === 0 ? worker.startDate : minFrom}
            />
          ) : null}
          {canEditPay && active && !own && gradeOptions.length > 0 ? (
            <PayGradeForm
              workerId={worker.id}
              options={gradeOptions}
              defaultFrom={
                worker.payRates.length === 0 && worker.startDate > today
                  ? worker.startDate
                  : defaultFrom
              }
              minFrom={worker.payRates.length === 0 ? worker.startDate : minFrom}
            />
          ) : null}
        </Section>
      ) : null}

      {/* Slice 3.11: how reports share their cost. Never their pay. */}
      {canSeePay ? (
        <Suspense fallback={<p className="m-0 text-sm text-fg-muted">Loading cost split…</p>}>
          <CostSplitSection ctx={ctx} workerId={worker.id} />
        </Suspense>
      ) : null}

      {/* Slice 12.4: whether pay runs include them (owner, hr, finance with Payroll shown). */}
      {canSeePay ? (
        <Suspense fallback={<p className="m-0 text-sm text-fg-muted">Loading pay run details…</p>}>
          <PayExclusionSection
            ctx={ctx}
            workerId={worker.id}
            own={own}
            leftBefore={worker.endDate}
          />
        </Suspense>
      ) : null}

      {/* Slice 5.9a: opening balance, reliefs with proof, NHF number (owner, hr, finance). */}
      {canSeePay ? (
        <Suspense fallback={<p className="m-0 text-sm text-fg-muted">Loading tax records…</p>}>
          <TaxReliefsSection workerId={worker.id} ctx={ctx} active={active} />
        </Suspense>
      ) : null}

      <Section
        id="bank"
        title="Bank details"
        description="Changes need a second person to approve, then wait 72 hours before payouts use them."
        actions={
          canViewBankChanges(access) ? (
            <Link href="/app/people/approvals" className="text-sm">
              All bank changes
            </Link>
          ) : null
        }
      >
        <DetailList
          items={[
            { label: "Bank", value: worker.bankName },
            { label: "Account name", value: worker.accountName },
            {
              label: "Account number",
              value: worker.bankAccountLast4 ? (
                <RevealValue
                  workerId={worker.id}
                  field="bank_account"
                  masked={maskAccount(worker.bankAccountLast4)}
                  canReveal={canSeePii(access, "bank_account")}
                  testId="bank-account"
                />
              ) : null,
            },
            ...(worker.bankAccountLast4
              ? [
                  {
                    label: "Account name check",
                    value: <BankCheckSummary worker={worker} />,
                  },
                ]
              : []),
          ]}
        />
        {canEdit && active && worker.bankAccountLast4 ? (
          <CheckBankDetails
            workerId={worker.id}
            defaultBankCode={worker.bankCode ?? bankFromName(worker.bankName)?.code ?? ""}
            bankFixed={worker.bankCode !== null}
          />
        ) : null}
        {bankChanges.map((change) => (
          <BankChangeCard key={change.id} change={change} viewer={viewer} showWorker={false} />
        ))}
        {canEdit && active ? (
          bankChanges.some((c) => c.status === "pending" || c.status === "approved") ? (
            <p className="m-0 text-sm text-fg-muted">
              A new change can be raised once this one is applied, rejected or withdrawn.
            </p>
          ) : (
            <BankChangeRequestForm workerId={worker.id} />
          )
        ) : null}
      </Section>

      <Section id="tax-pension" title="Tax and pension">
        <DetailList
          items={[
            {
              label: "NIN",
              value: worker.ninOnFile ? (
                <span className="inline-flex flex-wrap items-center gap-x-3">
                  <span>{ninStatus(true)}</span>
                  {canSeePii(access, "nin") ? (
                    <RevealValue
                      workerId={worker.id}
                      field="nin"
                      masked=""
                      canReveal
                      testId="nin"
                    />
                  ) : null}
                </span>
              ) : (
                ninStatus(false)
              ),
            },
            { label: "TIN", value: worker.tin },
            { label: "Tax state", value: worker.taxState },
            { label: "Pension fund (PFA)", value: worker.pfaName },
            {
              label: "RSA PIN",
              value: worker.rsaPinOnFile ? (
                <RevealValue
                  workerId={worker.id}
                  field="rsa_pin"
                  masked={maskRsaPin(worker.rsaPinLast4) || "On file"}
                  canReveal={canSeePii(access, "rsa_pin")}
                  testId="rsa-pin"
                />
              ) : null,
            },
            { label: "National Housing Fund", value: worker.nhfOptIn ? "Contributes" : "No" },
            { label: "Annual rent declared", value: money(worker.annualRentDeclared) },
          ]}
        />
      </Section>
    </>
  );
}
