import { expensesRepaidKobo } from "@/lib/expenses";
import { labelInWords } from "@/lib/label-words";
import { pageSay } from "@/server/identity/company-words";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { CorrectionExplainer } from "@/components/correction-explainer";
import { Illustration } from "@/components/illustration";
import { PageHeader } from "@/components/page-header";
import { Status } from "@/components/status";
import { formatDate, formatDateTime, lagosToday } from "@/lib/dates";
import { formatLeaveRange } from "@/lib/leave/requests";
import { formatNaira, sumKobo, toKobo, type Kobo } from "@/lib/money";
import { noticeInLieuWarning } from "@/lib/offboarding/probation-ending";
import { describeAnomaly } from "@/lib/payroll/anomaly-text";
import { bankCutoffText } from "@/lib/payroll/bank-cutoff";
import { openStep, type RunTurn } from "@/lib/payroll/run-turn";
import {
  APPROVER_TAX_NOTE,
  payrollTeamHow,
  runFinishableText,
  seesTeamGap,
  type PayrollTeam,
} from "@/lib/setup/readiness";
import {
  BANK_CUTOFF_ANOMALIES,
  EXPLAINED_ANOMALIES,
  anomalyFixLinks,
  isTaxRecordAnomaly,
  type FixLink,
} from "@/lib/worker-fix-link";
import { loadHolidaysBefore } from "@/server/payroll/next-pay-day";
import { loadExpenseClaimsNotOnRun } from "@/server/people/expenses";
import { loadPayrollTeam, loadRunFinishable } from "@/server/setup/readiness";
import {
  ANOMALY_KIND_FILTERS,
  ANOMALY_KIND_LABEL,
  NO_ANOMALY_FILTERS,
  anomalyFilterCounts,
  anomalyFiltersHref,
  filterAnomalies,
  parseAnomalyFilters,
  type AnomalyFilters,
} from "@/lib/payroll/anomaly-filters";
import { rotaEditorText, type RotaEditor } from "@/lib/payroll/office-pay";
import { TAX_ADVISER_LINE } from "@/lib/payroll/rule-set";
import {
  approveReversalExplainer,
  correctPayslipExplainer,
  returnRunExplainer,
  reverseRunExplainer,
} from "@/lib/corrections/payroll";
import { negatedTotals } from "@/lib/payroll/reversal";
import {
  OFF_CYCLE_REASONS,
  REVERSAL_STATUS,
  RUN_STATUS,
  runMonth,
  runTitle,
} from "@/lib/payroll/run-format";
import { authorityLabel } from "@/lib/payroll/statutory";
import { traceLess, traceNaira } from "@/lib/payroll/trace";
import { cn } from "@/lib/utils";
import { loadPayslipTrace, loadRunDetail, type RunDetail } from "@/server/payroll/run-data";
import { loadWeeklyAttention } from "@/server/payroll/weekly-attention";
import { WeeklyWarnings } from "../_components/weekly-warnings";
import { canMakeBankFile } from "@/server/payroll/payouts";
import { loadRunComparison } from "@/server/payroll/run-compare";
import { loadRunTurn } from "@/server/payroll/run-turn";
import { payrollConfirmationPending } from "@/server/payroll/approver-confirmation";
import { PAYROLL_CONFIRMATION_NOTE } from "@/lib/pay-access";
import { canDecidePayroll, canPreparePayroll } from "@/server/payroll/runs";
import { loadLeaveDays } from "@/server/payroll/leave-days";
import { peoplePageContext } from "@/server/people/page-context";

import { RouteGate } from "../../_shell/slots";
import {
  AcknowledgeForm,
  AddAdjustmentForm,
  ApproveRunForm,
  CarryInstalmentForm,
  DiscardOffCycleForm,
  DiscardRegularForm,
  RecalculateForm,
  RemoveAdjustmentForm,
  ReturnRunForm,
  SubmitRunForm,
} from "../_components/run-forms";
import { ComparePanel } from "../_components/compare-panel";
import { PayStep } from "../_components/pay-step";
import { PinStep } from "../_components/pin-step";
import { RunFootNav, RunNav, RunTurnCard } from "../_components/run-top";
import { PayrollTeamNotice } from "../_components/team-notice";
import { canOpenPages } from "../../_shell/can-open";
import { LeaverTasksNote } from "../_components/leaver-tasks-note";
import { LeaveDaysPanel } from "../_components/leave-days-panel";
import { BroughtBackPanel, LeftOutPanel, NothingDuePanel } from "../_components/left-out-panel";
import { RotaOfficesPanel, RotaPayExceptionsPanel } from "../_components/rota-offices-panel";
import { usualDaysCanFix } from "@/lib/payroll/office-pay";
import { loadRotaPayExceptions } from "@/server/payroll/rota-pay-exception";
import { loadRotaEditors, loadRotaOffices } from "@/server/payroll/office-pay";
import { AnomalyFilterForm } from "../_components/anomaly-filter-form";
import { StillHeld } from "../../people/_components/still-held";
import { AddFinalPayItemForm, type FinalPayWorker } from "../_components/final-pay-form";
import { finalPayDue } from "@/lib/payroll/final-pay";
import { isRotationAdjustmentLabel } from "@/lib/payroll/earnings";
import {
  FinalSetOffForm,
  SetOffAgreementForm,
  SetOffScanButton,
  VoidSetOffAgreementForm,
  type SetOffAgreementItem,
  type SetOffSeriesItem,
} from "../_components/set-off-section";
import { agreementLine, loadSeriesLeft, loadSetOffAgreements } from "@/server/payroll/set-off";
import {
  loadFinalPayPrefill,
  loadStandingNoticeItemWorkerIds,
  staleExemptItems,
} from "@/server/payroll/final-pay";
import {
  loadOffboardingNotices,
  loadProbationEndedIds,
  type WorkerNotice,
} from "@/server/people/offboarding";
import {
  AddCorrectionForm,
  ApproveReversalForm,
  DeclineReversalForm,
  ReverseRunForm,
} from "../_components/reversal-forms";

export const metadata: Metadata = { title: "Payroll run" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const naira = (k: Kobo) => formatNaira(k, { whole: true });
const TH = "px-3 py-2.5 text-left font-semibold whitespace-nowrap";
const THN = "px-3 py-2.5 text-right font-semibold whitespace-nowrap";
const TD = "px-3 py-3 whitespace-nowrap";
const TDN = "px-3 py-3 text-right tabular-nums whitespace-nowrap";
const DECISION_LABEL = {
  submitted: "Submitted",
  returned: "Returned",
  approved: "Approved",
  released: "Released",
  reversed: "Reversed",
} as const;

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function Tile({ label, value, testId }: { label: string; value: string; testId?: string }) {
  return (
    <div className="flex flex-col gap-1.5 rounded-xl border border-line p-4" data-testid={testId}>
      <span className="type-label text-fg-muted">{label}</span>
      <span className="font-heading text-xl font-medium">{value}</span>
    </div>
  );
}

async function PeriodStep({ d, canPrepare, canDecide }: StepProps) {
  const say = await pageSay();
  const { run } = d;
  // Slice 3.9: only the monthly and weekly runs carry weekly pay's warnings.
  const weeklyRun = run.offCycleReason === "weekly";
  const ctx = run.kind === "regular" || weeklyRun ? await peoplePageContext() : null;
  const weeklyAttention = ctx ? await loadWeeklyAttention(ctx.supabase, ctx.organisationId) : null;
  const sites = new Set(
    d.anomalies.filter((a) => a.code === "open_timesheet_days").map((a) => a.detail.site_name),
  );
  return (
    <section aria-labelledby="period" className="flex flex-col gap-4">
      <h2 id="period" className="sr-only">
        Period
      </h2>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))] gap-3">
        <Tile label="Pay period" value={formatLeaveRange(run.periodStart, run.periodEnd)} />
        <Tile label="Pay date" value={formatDate(run.payDate)} />
        <Tile
          label={say("{Workers} in run")}
          value={`${run.totals.workerCount}${sites.size > 0 ? say` · ${sites.size} {sites} with open days` : ""}`}
          testId="workers-in-run"
        />
      </div>
      {weeklyAttention ? (
        <WeeklyWarnings
          attention={weeklyAttention}
          show={run.kind === "regular" ? ["claims"] : ["unpaid", "leavers", "claims"]}
        />
      ) : null}
      {run.kind === "off_cycle" ? <OffCyclePanel d={d} canPrepare={canPrepare} /> : null}
      {run.kind === "regular" ? <RegularDiscardPanel d={d} canPrepare={canPrepare} /> : null}
      <p className="m-0 text-sm text-fg-muted">
        Rule set {d.ruleSet?.name ?? "not found"}
        {d.ruleSet ? `, in force from ${formatDate(d.ruleSet.effectiveFrom)}` : ""}: the version in
        force on the pay date, for the whole run.{" "}
        {run.calculatedAt
          ? `Last worked out ${formatDateTime(run.calculatedAt)}.`
          : "Not worked out yet."}
        {run.needsRecalculation ? " Something changed since: recalculate before submitting." : ""}
      </p>
      {run.status === "review" && run.kind !== "reversal" ? (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-line p-6 text-center">
          <Illustration name="payroll-ready" size="empty" decorative />
          <p className="m-0 type-body-lg">
            Waiting for Finance approval. A different person from the one who prepared it must
            approve.
          </p>
        </div>
      ) : null}
      {run.kind !== "reversal" && (run.status === "approved" || run.status === "released") ? (
        <PostedNote d={d} />
      ) : null}
      {canDecide ? <ReversePanel d={d} /> : null}
      {run.status === "draft" && canPrepare && !run.discardedAt ? (
        <div className="flex flex-col gap-2 rounded-xl border border-line p-5">
          <h3 className="m-0 type-h3">Recalculate</h3>
          <p className="m-0 text-sm text-fg-muted">
            Works the run out again from today&apos;s pay rates, approved timesheets, leave and
            adjustments. You see the new totals against this draft before saving.
          </p>
          <RecalculateForm runId={run.id} />
        </div>
      ) : null}
      {run.status === "review" && canDecide && run.kind !== "reversal" ? (
        <div className="flex flex-col gap-2 rounded-xl border border-line p-5">
          <h3 className="m-0 type-h3">Return to HR</h3>
          <CorrectionExplainer {...returnExplainerFor(d)} />
          <p className="m-0 text-sm text-fg-muted">To approve it instead, open Approve.</p>
          <ReturnRunForm runId={run.id} />
        </div>
      ) : null}
      {d.decisions.length > 0 ? (
        <section aria-labelledby="history" className="flex flex-col gap-2">
          <h3 id="history" className="m-0 type-h3">
            History
          </h3>
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {d.decisions.map((x) => (
              <li key={x.id} className="rounded-lg border border-line px-3 py-2.5 text-sm">
                {DECISION_LABEL[x.decision]} by {x.actorName ?? "a manager"} ·{" "}
                {formatDateTime(x.createdAt)}
                {x.reason ? <span className="block text-fg-muted">{x.reason}</span> : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </section>
  );
}

async function TimesheetsStep({ d }: StepProps) {
  const say = await pageSay();
  const open = d.anomalies.filter((a) => a.code === "open_timesheet_days");
  const days = open.reduce(
    (n, a) => n + (typeof a.detail.days === "number" ? a.detail.days : 0),
    0,
  );
  return (
    <section aria-labelledby="timesheets" className="flex flex-col gap-3">
      <h2 id="timesheets" className="m-0 type-h2">
        {days === 0
          ? "No timesheet days still open"
          : `${days} timesheet ${days === 1 ? "day still blocks" : "days still block"} this run`}
      </h2>
      <p className="m-0 text-[15px] text-fg-muted">
        Only approved days are paid. Pending and disputed days wait for a decision, or are marked as
        checked under Problems and paid next run.
      </p>
      {open.length > 0 ? (
        <div className="relative overflow-x-auto rounded-xl border border-line">
          <table className="w-full border-collapse text-sm" aria-label={say("Open days by {site}")}>
            <thead className="bg-surface">
              <tr>
                <th className={TH}>{say("{Site}")}</th>
                <th className={THN}>Open</th>
                <th className={TH}>Flags</th>
                <th className={TH}>
                  <span className="sr-only">Review</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {open.map((a) => (
                <tr key={a.id} className="border-t border-line">
                  <td className={cn(TD, "font-semibold")}>{String(a.detail.site_name ?? "")}</td>
                  <td className={TDN}>{String(a.detail.days ?? 0)}</td>
                  <td className="px-3 py-3">
                    {Array.isArray(a.detail.reasons)
                      ? (a.detail.reasons as string[]).join(" · ").replace(/_/g, " ")
                      : ""}
                  </td>
                  <td className={cn(TD, "text-right")}>
                    <Link
                      href={`/app/timesheets${typeof a.detail.site_id === "string" ? `?site=${a.detail.site_id}` : ""}`}
                      className="inline-flex min-h-11 items-center text-signal"
                    >
                      Review
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}

async function EarningsStep({
  d,
  canPrepare,
  finalPayWorkers,
  staleItems,
  setOff,
  stillHeld,
}: StepProps & {
  /** Slice 2.4: what the leavers still hold. A note only: it holds nothing back and takes nothing. */
  stillHeld: React.ReactNode;
  finalPayWorkers: FinalPayWorker[] | null;
  staleItems: Set<string>;
  setOff: { agreements: SetOffAgreementItem[]; series: SetOffSeriesItem[] } | null;
}) {
  const say = await pageSay();
  const draft = d.run.status === "draft" && !d.run.discardedAt;
  const offCycle = d.run.kind === "off_cycle";
  const finalPay = offCycle && d.run.offCycleReason === "final_pay";
  return (
    <section aria-labelledby="earnings" className="flex flex-col gap-3">
      <h2 id="earnings" className="m-0 type-h2">
        Earnings and one-off changes
      </h2>
      {d.items.length + d.adjustments.length === 0 ? (
        <p className="m-0 text-[15px] text-fg-muted">
          Salaries only this run: no overtime, off-day, holiday or leave lines, and no one-off
          changes.
        </p>
      ) : (
        <div className="relative overflow-x-auto rounded-xl border border-line">
          <table className="w-full border-collapse text-sm" aria-label="Earnings and changes">
            <thead className="bg-surface">
              <tr>
                <th className={TH}>{say("{Worker}")}</th>
                <th className={TH}>Item</th>
                <th className={THN}>Amount</th>
                <th className={TH}>Added by</th>
              </tr>
            </thead>
            <tbody>
              {d.items.map((i, n) => (
                <tr key={`${i.payslipId}-${n}`} className="border-t border-line">
                  <td className={cn(TD, "font-semibold")}>{i.workerName}</td>
                  <td className="px-3 py-3">{i.label}</td>
                  <td className={TDN}>{formatNaira(i.amountKobo)}</td>
                  <td className={cn(TD, "text-fg-muted")}>
                    {i.code === "leave_deduction"
                      ? isRotationAdjustmentLabel(i.label)
                        ? "From the rotation"
                        : "From leave"
                      : "From timesheets"}
                  </td>
                </tr>
              ))}
              {d.adjustments.map((a) => (
                <tr key={a.id} className="border-t border-line align-top">
                  <td className={cn(TD, "font-semibold")}>{a.workerName}</td>
                  <td className="px-3 py-3">
                    {a.label}
                    {a.finalPayItemId ? (
                      <span className="block text-xs font-medium">
                        Final pay ·{" "}
                        {a.taxable
                          ? "taxable, not pensionable"
                          : "exempt from PAYE, not pensionable"}
                      </span>
                    ) : null}
                    {a.finalPayItemId && staleItems.has(a.finalPayItemId) ? (
                      <span className="block text-xs font-medium" data-testid="stale-exempt">
                        More of this payment can now be exempt (a run that used the exemption was
                        discarded or reversed). Remove it and add it again.
                      </span>
                    ) : null}
                    <span className="block text-xs text-fg-muted">{a.reason}</span>
                  </td>
                  <td className={TDN}>
                    {a.kind === "deduction" ? "−" : ""}
                    {formatNaira(a.amountKobo)}
                  </td>
                  <td className="px-3 py-3 text-fg-muted">
                    {a.createdByName ?? "HR"}
                    {a.instalmentCount > 1
                      ? ` · ${a.instalmentNumber} of ${a.instalmentCount}`
                      : " · one-off"}
                    {draft && canPrepare ? (
                      <details className="mt-2">
                        <summary className="cursor-pointer text-signal">Remove</summary>
                        <div className="mt-2 w-64 max-w-full">
                          <RemoveAdjustmentForm adjustmentId={a.id} label={a.label} />
                        </div>
                      </details>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="m-0 text-[13px] text-fg-muted">
        Gross pay on the Gross to net step already includes these items. Earnings are taxed and
        count toward pension only when marked; deductions come off after tax.
      </p>
      {draft && canPrepare && finalPay && finalPayWorkers ? (
        <div
          className="flex flex-col gap-3 rounded-xl border border-line p-5"
          data-testid="final-pay-items"
        >
          <h3 className="m-0 type-h3">Add a final-pay item</h3>
          <p className="m-0 text-sm text-fg-muted">
            {say(
              "Pay in lieu of untaken leave or notice is pre-filled from the annual entitlement for the months worked this leave year, less leave taken, and the basic pay on the last day; change it with a reason. None of these items counts toward pension. Redundancy pay is exempt from PAYE up to ₦50,000,000 {a worker}; only the excess is taxed.",
            )}
          </p>
          {stillHeld}
          <AddFinalPayItemForm runId={d.run.id} workers={finalPayWorkers} />
        </div>
      ) : null}
      {draft && canPrepare && finalPay && setOff ? (
        <div
          className="flex flex-col gap-3 rounded-xl border border-line p-5"
          data-testid="final-set-off"
        >
          <h3 className="m-0 type-h3">Set off a loan, advance or company property</h3>
          <p className="m-0 text-sm text-fg-muted">
            {say(
              "A loan, an advance or unreturned company property comes off final pay only under a written agreement the {worker} signed. Without one, nothing extra comes off: recover it outside payroll. The one-third cap doesn't apply to a final payslip, but net pay never goes below ₦0.",
            )}
          </p>
          {setOff.agreements.length > 0 ? (
            <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="set-off-agreements">
              {setOff.agreements.map((a) => (
                <li key={a.id} className="flex flex-col gap-1 text-sm">
                  <span>
                    {d.offCycleWorkers.find((w) => w.id === a.workerId)?.name ?? say("{A worker}")}{" "}
                    · {a.line}
                    {a.voided ? ` · voided: ${a.voided}` : ""}
                  </span>
                  <span className="flex flex-wrap items-start gap-3">
                    {a.hasScan ? <SetOffScanButton agreementId={a.id} /> : null}
                    {a.voided ? null : (
                      <details>
                        <summary className="cursor-pointer text-sm text-signal">Void</summary>
                        <div className="mt-2 w-72 max-w-full">
                          <VoidSetOffAgreementForm agreementId={a.id} />
                        </div>
                      </details>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="m-0 text-sm" data-testid="set-off-none">
              {say("No signed agreement is recorded for the {workers} on this run.")}
            </p>
          )}
          <details className="rounded-lg border border-line px-3 py-2.5">
            <summary className="cursor-pointer text-sm font-medium">
              Record a signed agreement
            </summary>
            <div className="pt-3">
              <SetOffAgreementForm
                workers={d.offCycleWorkers.map((w) => ({ id: w.id, name: w.name }))}
                series={setOff.series}
                today={lagosToday()}
              />
            </div>
          </details>
          {setOff.agreements.some((a) => !a.voided) ? (
            <FinalSetOffForm
              runId={d.run.id}
              workers={d.offCycleWorkers.map((w) => ({ id: w.id, name: w.name }))}
              agreements={setOff.agreements}
              series={setOff.series}
            />
          ) : null}
        </div>
      ) : null}
      {draft && canPrepare ? (
        <div className="flex flex-col gap-3 rounded-xl border border-line p-5">
          <h3 className="m-0 type-h3">
            {offCycle ? "Add a one-off earning or deduction" : "Add an earning or deduction"}
          </h3>
          {offCycle ? (
            <p className="m-0 text-sm text-fg-muted" data-testid="off-cycle-earnings-hint">
              {finalPay
                ? say(
                    "Off-cycle items are one-off, for the {workers} on this run. Pay in lieu of leave or notice, gratuity and redundancy pay are final-pay items above, each with its own tax and pension rule; use this for anything else, such as a bonus.",
                  )
                : say("Off-cycle items are one-off, for the {workers} on this run.")}
            </p>
          ) : null}
          <AddAdjustmentForm runId={d.run.id} workers={d.workers} oneOffOnly={offCycle} />
        </div>
      ) : null}
      {draft && canPrepare && d.correctable.length > 0 ? (
        <div className="flex flex-col gap-3 rounded-xl border border-line p-5">
          <h3 className="m-0 type-h3">Correct a released payslip</h3>
          <CorrectionExplainer
            {...correctPayslipExplainer({
              count: d.correctable.length,
              newest: d.correctable[0]
                ? {
                    workerName: d.correctable[0].workerName,
                    month: runMonth(d.correctable[0].periodEnd),
                    netKobo: d.correctable[0].netKobo,
                  }
                : null,
            })}
          />
          <AddCorrectionForm
            runId={d.run.id}
            payslips={d.correctable.map((p) => ({
              id: p.id,
              label: `${p.workerName} · ${runMonth(p.periodEnd)} · net ${naira(p.netKobo)}`,
            }))}
          />
        </div>
      ) : null}
    </section>
  );
}

/** Where a problem is put right: the person's section, their site's timesheets, or the working. */
function problemLinks(
  d: RunDetail,
  a: RunDetail["anomalies"][number],
  opts: {
    people: boolean;
    timesheets: boolean;
    taxRecords: boolean;
    nameOf: (id: string) => string;
  },
): FixLink[] {
  // Slice 13.1: straight to the person and the section, for those who open People.
  const links = opts.people ? anomalyFixLinks(a, opts.nameOf, opts.taxRecords) : [];
  if (a.code === "open_timesheet_days" && opts.timesheets) {
    const site = typeof a.detail.site_id === "string" ? `?site=${a.detail.site_id}` : "";
    links.push({ label: "Open the timesheets", href: `/app/timesheets${site}` });
  }
  const payslip = EXPLAINED_ANOMALIES.has(a.code)
    ? d.payslips.find((p) => p.workerId === a.workerId)
    : undefined;
  if (payslip) {
    links.push({
      label: "See how it was worked out",
      href: `/app/payroll/${d.run.id}?step=gross-to-net&explain=${payslip.id}#explain`,
    });
  }
  return links;
}

async function AnomaliesStep({
  d,
  canPrepare,
  canOpenPeople,
  canOpenTimesheets,
  team,
  payHolidays,
  today,
  filters,
}: StepProps & {
  filters: AnomalyFilters;
}) {
  const say = await pageSay();
  const nameOf = (id: string) => d.names.get(id) ?? say("{A worker}");
  const canAcknowledge = canPrepare && d.run.status === "draft" && !d.run.discardedAt;
  const items = d.anomalies.map((a) => ({
    fixes: problemLinks(d, a, {
      people: canOpenPeople,
      timesheets: canOpenTimesheets,
      taxRecords: canAcknowledge,
      nameOf,
    }),
    id: a.id,
    code: a.code,
    severity: a.severity,
    acknowledged: a.acknowledgedAt !== null,
    workerName: a.workerName,
    ...describeAnomaly(a.code, a.detail, a.workerName, nameOf),
  }));
  const blocking = items.filter((a) => a.severity === "blocking").length;
  const open = items.filter((a) => a.severity === "warning" && !a.acknowledged).length;
  // Slice PR.1 (owner, 13 Dec 2026): filters by kind, type and worker name, counts beside each.
  const shown = filterAnomalies(items, filters);
  const counts = anomalyFilterCounts(items, filters);
  const filtered =
    filters.kind !== NO_ANOMALY_FILTERS.kind ||
    filters.type !== NO_ANOMALY_FILTERS.type ||
    filters.who !== NO_ANOMALY_FILTERS.who;
  // Beside the tax-record links: opening one could cost the only approver their approval.
  const taxNote =
    team?.approverKeepsOffTax === true &&
    items.some((a) => a.fixes.length > 0 && isTaxRecordAnomaly(a.code));
  const beforeFile = !d.run.discardedAt && ["draft", "review", "approved"].includes(d.run.status);
  const cutoff =
    beforeFile && items.some((a) => BANK_CUTOFF_ANOMALIES.has(a.code))
      ? bankCutoffText(today, d.run.payDate, payHolidays)
      : null;
  return (
    <section aria-labelledby="anomalies" className="flex flex-col gap-3">
      <h2 id="anomalies" className="m-0 type-h2">
        {items.length === 0
          ? "No problems"
          : blocking + open === 0
            ? `All ${items.length} checked`
            : [
                blocking > 0 ? `${blocking} to fix` : null,
                open > 0 ? `${open} of ${items.length - blocking} to check` : null,
              ]
                .filter((x) => x !== null)
                .join(" · ")}
      </h2>
      <p className="m-0 text-[15px] text-fg-muted">
        Everything under Must fix is put right, then the run is recalculated. Look at each one under
        Please check and mark it as checked. Whoever approves sees the same list.
      </p>
      {cutoff ? (
        <p className="m-0 text-sm" data-testid="bank-cutoff">
          {cutoff}
        </p>
      ) : null}
      {taxNote ? (
        <p className="m-0 text-sm" data-testid="anomaly-tax-note">
          {APPROVER_TAX_NOTE}
        </p>
      ) : null}
      {items.length > 0 ? (
        <AnomalyFilterForm
          action={`/app/payroll/${d.run.id}`}
          current={{ kind: filters.kind, type: filters.type ?? "", who: filters.who }}
          kindOptions={ANOMALY_KIND_FILTERS.map((k) => ({
            value: k,
            label: `${ANOMALY_KIND_LABEL[k]} (${counts.kinds[k]})`,
          }))}
          typeOptions={counts.types.map((t) => ({
            value: t.code,
            label: `${t.label} (${t.count})`,
          }))}
          typePlaceholder={`All types (${counts.types.reduce((n, t) => n + t.count, 0)})`}
          clearHref={filtered ? anomalyFiltersHref(d.run.id, NO_ANOMALY_FILTERS) : null}
        />
      ) : null}
      {items.length > 0 ? (
        <p role="status" className="m-0 text-sm text-fg-muted" data-testid="anomalies-shown">
          Showing {counts.shown} of {counts.total}
        </p>
      ) : null}
      {items.length > 0 ? (
        // Kept mounted when nothing matches, so the last message about what was checked stays shown.
        <AcknowledgeForm
          key={anomalyFiltersHref(d.run.id, filters)}
          runId={d.run.id}
          anomalies={shown}
          canAcknowledge={canAcknowledge}
        />
      ) : null}
      {canPrepare && d.run.status === "draft" && !d.run.discardedAt
        ? d.anomalies
            .filter(
              (a) => a.code === "recurring_not_carried" && typeof a.detail.series_id === "string",
            )
            .map((a) => (
              <div key={a.id} className="flex flex-col gap-2 rounded-xl border border-line p-4">
                <p className="m-0 text-sm font-semibold">
                  Recurring item not carried · {a.workerName ?? say("{A worker}")}
                </p>
                <CarryInstalmentForm
                  runId={d.run.id}
                  seriesId={String(a.detail.series_id)}
                  label={`Carry the next instalment for ${a.workerName ?? say("{a worker}")}`}
                />
              </div>
            ))
        : null}
    </section>
  );
}

// Slice 5.9a: cumulative year-to-date PAYE and the tax adviser's steps join the summary.
const PAYE_STEPS = new Set([
  "pension_threshold",
  "nhf_not_deducted",
  "clawback",
  "year_to_date",
  "annual_gross",
  "annual_pension",
  "annual_nhf",
  "rent_relief",
  "nhis_relief",
  "life_assurance_relief",
  "taxable",
  "minimum_wage",
  "paye_band",
  "tax_to_date",
  "paye_withheld",
  "paye",
  "paye_overwithheld",
  "deduction_cap",
]);
const LESS_STEPS = new Set([
  "annual_pension",
  "annual_nhf",
  "rent_relief",
  "nhis_relief",
  "life_assurance_relief",
  "paye_withheld",
]);

async function ExplainPanel({ d, payslipId }: { d: RunDetail; payslipId: string }) {
  const say = await pageSay();
  const ctx = await peoplePageContext();
  const explained = await loadPayslipTrace(ctx.supabase, ctx.organisationId, payslipId);
  if (!explained) return null;
  const steps = explained.trace.steps ?? [];
  const value = (v: string | null) => (v === null ? null : toKobo(v));
  const paye = steps.filter((s) => PAYE_STEPS.has(s.step));
  const exempt = steps.some((s) => s.step === "daily_worker");
  return (
    <section
      aria-labelledby="explain"
      data-testid="explain"
      className="flex flex-col gap-3 rounded-xl border border-line p-5"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 id="explain" className="m-0 type-h3">
          How {explained.workerName}&apos;s PAYE is worked out
        </h3>
        <span className="type-label text-fg-muted">The tax year so far, scaled to a year</span>
      </div>
      {exempt ? (
        <p className="m-0 text-sm">{say("Daily {worker}: no PAYE, pension, NHF, NSITF or ITF.")}</p>
      ) : (
        <dl className="m-0 grid max-w-2xl grid-cols-[minmax(0,1fr)_auto] gap-x-6 gap-y-2 text-sm">
          {paye.map((s, i) => {
            const raw = value(s.value_kobo);
            const v = raw ?? 0n;
            const strong = s.step === "taxable" || s.step === "paye";
            return (
              <div key={`${s.step}-${i}`} className="contents">
                <dt className={cn(strong && "font-semibold")}>{s.label}</dt>
                <dd className={cn("m-0 text-right tabular-nums", strong && "font-semibold")}>
                  {raw === null ? "" : LESS_STEPS.has(s.step) ? traceLess(v) : traceNaira(v)}
                </dd>
              </div>
            );
          })}
        </dl>
      )}
      <details>
        <summary className="cursor-pointer text-sm text-signal">Every step</summary>
        <ol className="m-0 mt-3 flex list-none flex-col gap-2 p-0">
          {steps.map((s, i) => (
            <li
              key={`${s.step}-${i}`}
              className="flex flex-col gap-0.5 border-b border-line pb-2 text-sm sm:flex-row sm:justify-between sm:gap-4"
            >
              <span>
                <span className="font-medium">{s.label}</span>
                <span className="block text-[13px] text-fg-muted">{s.formula}</span>
              </span>
              <span className="tabular-nums">
                {s.value_kobo === null ? "" : traceNaira(toKobo(s.value_kobo))}
              </span>
            </li>
          ))}
        </ol>
      </details>
      <p className="m-0 text-[13px] text-fg-muted">
        Rule set {d.ruleSet?.name ?? ""}.{" "}
        {d.ruleSet?.adviserConfirmed ? "Confirmed by your tax adviser." : TAX_ADVISER_LINE}
      </p>
    </section>
  );
}

/**
 * "Confirm with a tax adviser before the first live payroll", once per step beside the statutory
 * figures a manager sees on the run (Gross to net; Submit, which holds the approval panel; a
 * reversal), until the adviser's confirmation is recorded on the run's rule set (slice 5.8, owner
 * decision). A run with no saved rule set yet (the starting values) shows it too. Never on the
 * worker's payslip.
 */
function AdviserLine({ d }: { d: RunDetail }) {
  if (d.ruleSet?.adviserConfirmed) return null;
  return (
    <p
      className="m-0 rounded-lg border border-foreground bg-surface px-3 py-2.5 text-sm font-medium"
      data-testid="adviser-line"
    >
      {TAX_ADVISER_LINE}
    </p>
  );
}

async function GrossToNetStep({ d, explain }: StepProps & { explain: string | undefined }) {
  const say = await pageSay();
  const s = d.payslips;
  const total = (pick: (p: (typeof s)[number]) => Kobo) => sumKobo(s.map(pick));
  const nhfAny = s.some((p) => p.nhfKobo > 0n);
  const explainId = explain && s.some((p) => p.id === explain) ? explain : undefined;
  return (
    <section aria-labelledby="gross-to-net" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="gross-to-net" className="m-0 type-h2">
          Gross to net
        </h2>
        <span className="text-[13px] text-fg-muted">
          {s.length} {s.length === 1 ? say("{worker}") : say("{workers}")}
        </span>
      </div>
      <AdviserLine d={d} />
      <div className="relative overflow-x-auto rounded-xl border border-line">
        <table className="w-full border-collapse text-sm" aria-label="Gross to net">
          <thead className="bg-surface">
            <tr>
              <th className={TH}>{say("{Worker}")}</th>
              <th className={THN}>Gross</th>
              <th className={THN}>PAYE</th>
              <th className={THN}>Pension 8%</th>
              <th className={THN}>NHF</th>
              <th className={THN}>Net pay</th>
              <th className={THN}>Employer pension 10%</th>
              <th className={THN}>Employer cost</th>
              <th className={TH}>
                <span className="sr-only">Explain</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {s.map((p) => (
              <tr
                key={p.id}
                data-testid="gross-to-net-row"
                className={cn(
                  "border-t border-line",
                  p.id === explainId && "shadow-[inset_0_0_0_1.5px_var(--signal)]",
                )}
              >
                <td className={TD}>
                  <span className="flex flex-col">
                    <span className="font-semibold">{p.workerName}</span>
                    <span className="text-xs text-fg-muted">
                      {[p.staffId, p.jobTitle].filter(Boolean).join(" · ")}
                    </span>
                  </span>
                </td>
                <td className={TDN}>{naira(p.grossKobo)}</td>
                <td className={TDN}>{naira(p.payeKobo)}</td>
                <td className={TDN}>{naira(p.pensionEmployeeKobo)}</td>
                <td className={cn(TDN, p.nhfKobo === 0n && "text-fg-muted")}>
                  {p.nhfKobo === 0n ? "—" : naira(p.nhfKobo)}
                </td>
                <td className={cn(TDN, "font-semibold")}>{naira(p.netKobo)}</td>
                <td className={TDN}>{naira(p.pensionEmployerKobo)}</td>
                <td className={TDN}>{naira(p.employerCostKobo)}</td>
                <td className={cn(TD, "text-right")}>
                  <Link
                    href={`/app/payroll/${d.run.id}?step=gross-to-net&explain=${p.id}#explain`}
                    className="inline-flex min-h-11 items-center text-signal"
                    aria-label={`Explain ${p.workerName}`}
                  >
                    Explain
                  </Link>
                </td>
              </tr>
            ))}
            <tr className="bg-surface" data-testid="gross-to-net-totals">
              <td className={cn(TD, "font-semibold")}>
                {s.length > 1 && s.length === d.run.totals.workerCount
                  ? say`These ${s.length} {workers}`
                  : "Total"}
              </td>
              <td className={cn(TDN, "font-semibold")}>{naira(total((p) => p.grossKobo))}</td>
              <td className={cn(TDN, "font-semibold")}>{naira(total((p) => p.payeKobo))}</td>
              <td className={cn(TDN, "font-semibold")}>
                {naira(total((p) => p.pensionEmployeeKobo))}
              </td>
              <td className={TDN}>{nhfAny ? naira(total((p) => p.nhfKobo)) : "—"}</td>
              <td className={cn(TDN, "font-semibold")}>{naira(total((p) => p.netKobo))}</td>
              <td className={cn(TDN, "font-semibold")}>
                {naira(total((p) => p.pensionEmployerKobo))}
              </td>
              <td className={cn(TDN, "font-semibold")}>
                {naira(total((p) => p.employerCostKobo))}
              </td>
              <td />
            </tr>
          </tbody>
        </table>
      </div>
      <p className="m-0 text-[13px] text-fg-muted">
        Employer cost adds 10% pension, 1% NSITF
        {d.run.itfApplies
          ? " and a 1% ITF accrual"
          : " (ITF doesn't apply: under 5 in the levy base)"}
        {say(". NHF applies only to {workers} who opted in.")}
        {expensesRepaidKobo(d.run.totals) > 0n
          ? ` Net pay includes ${naira(expensesRepaidKobo(d.run.totals))} of expenses repaid, which is not part of gross or employer cost.`
          : ""}
      </p>
      {explainId ? <ExplainPanel d={d} payslipId={explainId} /> : null}
    </section>
  );
}

async function SubmitStep({
  d,
  canPrepare,
  canDecide,
  viewerTouchedReversal,
  rotaEditors,
  team,
  blocked,
  canOpenPeople,
  canOpenTimesheets,
  canOpenTeam,
  seesGap,
  turnWho,
  compare,
}: StepProps & { compare: React.ReactNode }) {
  const say = await pageSay();
  const { run } = d;
  if (run.kind === "reversal") {
    return <ReversalStep d={d} canDecide={canDecide} viewerTouched={viewerTouchedReversal} />;
  }
  const t = run.totals;
  const byState = new Map<string | null, Kobo>();
  const pfas = new Set<string>();
  for (const p of d.payslips) {
    if (p.payeKobo > 0n) {
      const key = p.taxState;
      byState.set(key, (byState.get(key) ?? 0n) + p.payeKobo);
    }
    if (p.pensionEmployeeKobo + p.pensionEmployerKobo > 0n && p.pfaName) pfas.add(p.pfaName);
  }
  const blocking = d.anomalies.filter((a) => a.severity === "blocking").length;
  const acked = d.anomalies.filter((a) => a.acknowledgedAt !== null).length;
  const preparer = d.names.get(run.preparedBy) ?? "a manager";
  return (
    <section aria-labelledby="submit" className="flex max-w-3xl flex-col gap-4">
      <h2 id="submit" className="m-0 type-h2">
        {run.status === "draft" ? "Submit for approval" : "Approval"}
      </h2>
      <dl
        className="m-0 grid grid-cols-[minmax(0,1fr)_auto] gap-x-6 gap-y-2.5 rounded-xl border border-line p-5 text-[15px]"
        data-testid="control-totals"
      >
        <dt>
          Net pay to {t.workerCount} {t.workerCount === 1 ? say("{worker}") : say("{workers}")}
        </dt>
        <dd className="m-0 text-right font-semibold tabular-nums">{naira(t.netKobo)}</dd>
        {expensesRepaidKobo(t) > 0n ? (
          <div className="contents" data-testid="control-expenses">
            <dt>Of which expenses repaid</dt>
            <dd className="m-0 text-right tabular-nums">{naira(expensesRepaidKobo(t))}</dd>
          </div>
        ) : null}
        {[...byState].map(([state, amount]) => (
          <div key={state ?? ""} className="contents">
            <dt>PAYE to {authorityLabel("paye", state)}</dt>
            <dd className="m-0 text-right tabular-nums">{naira(amount)}</dd>
          </div>
        ))}
        {byState.size === 0 ? (
          <>
            <dt>PAYE</dt>
            <dd className="m-0 text-right tabular-nums">{naira(t.payeKobo)}</dd>
          </>
        ) : null}
        <dt>
          Pension to {pfas.size} {pfas.size === 1 ? "PFA" : "PFAs"} (8% + 10%)
        </dt>
        <dd className="m-0 text-right tabular-nums">
          {naira(t.pensionEmployeeKobo + t.pensionEmployerKobo)}
        </dd>
        <dt>NSITF 1%{run.itfApplies ? " · ITF 1% accrual" : ""}</dt>
        <dd className="m-0 text-right tabular-nums">{naira(t.nsitfKobo + t.itfKobo)}</dd>
        <dt>Problems checked</dt>
        <dd className="m-0 text-right tabular-nums" data-testid="acknowledged-count">
          {acked} of {d.anomalies.length}
          {blocking > 0 ? ` · ${blocking} still to fix` : ""}
        </dd>
      </dl>
      {compare}
      <AdviserLine d={d} />
      <p className="m-0 text-sm text-fg-muted">
        Prepared by {preparer}. A different person must approve it before any payment file is
        released. {team?.ready && !blocked ? `${payrollTeamHow(team)} ` : ""}Metalira never holds
        the money: the company pays from its own bank account.
      </p>
      {/* The top of the run already says it when nobody can finish it. */}
      {turnWho === "nobody" ? null : (
        <PayrollTeamNotice
          team={team}
          blocked={blocked}
          canOpenTeam={canOpenTeam}
          seesGap={seesGap}
        />
      )}
      {run.status === "draft" && canPrepare && !run.discardedAt ? (
        <SubmitRunForm runId={run.id} />
      ) : null}
      {run.status === "review" ? (
        <p role="status" className="m-0 flex items-center gap-2 font-semibold">
          <Status tone="action">Waiting for Finance approval</Status>
          {run.submittedAt ? (
            <span className="text-sm font-normal text-fg-muted">
              · submitted {formatDateTime(run.submittedAt)}
            </span>
          ) : null}
        </p>
      ) : null}
      {run.status === "review" && canDecide ? (
        <ApprovalPanel
          d={d}
          canOpenPeople={canOpenPeople}
          canOpenTimesheets={canOpenTimesheets}
          rotaEditors={rotaEditors}
        />
      ) : null}
      {run.status === "approved" || run.status === "released" ? <PostedNote d={d} /> : null}
      {canDecide ? <ReversePanel d={d} /> : null}
    </section>
  );
}

/**
 * "Reverse this run" (slice 5.7a): on an approved run that isn't released, for Finance or the
 * owner. A reversal waiting for approval is linked from the banner instead. A released run is
 * corrected in a later run, never reversed.
 */
function ReversePanel({ d }: { d: RunDetail }) {
  const { run } = d;
  if (run.kind === "reversal" || run.status !== "approved") return null;
  if (d.reversals.some((r) => r.status === "review")) return null;
  return (
    <section
      aria-labelledby="reverse"
      className="flex flex-col gap-3 rounded-xl border border-line p-5"
      data-testid="reverse-panel"
    >
      <h3 id="reverse" className="m-0 type-h3">
        Reverse this run
      </h3>
      <CorrectionExplainer
        {...reverseRunExplainer({
          month: runMonth(run.periodEnd),
          period: formatLeaveRange(run.periodStart, run.periodEnd),
          netKobo: run.totals.netKobo,
          workerCount: run.totals.workerCount,
          fileDownloaded: d.activeFileDownloaded,
        })}
      />
      <p className="m-0 text-sm text-fg-muted">
        Before release only. A released run is corrected in a later run.
      </p>
      <ReverseRunForm runId={run.id} downloaded={d.activeFileDownloaded} />
    </section>
  );
}

/** A reversal run's Approve step: its negative totals, why, and approve or decline. */
function ReversalStep({
  d,
  canDecide,
  viewerTouched,
}: {
  d: RunDetail;
  canDecide: boolean;
  viewerTouched: boolean;
}) {
  const { run, original } = d;
  const t = negatedTotals(run.totals);
  const asked = d.decisions.find((x) => x.decision === "submitted");
  const requester = d.names.get(run.preparedBy) ?? "a manager";
  const month = runMonth(original?.periodEnd ?? run.periodEnd);
  return (
    <section aria-labelledby="reversal" className="flex max-w-3xl flex-col gap-4">
      <h2 id="reversal" className="m-0 type-h2">
        Reversal of {month}
      </h2>
      <dl
        className="m-0 grid grid-cols-[minmax(0,1fr)_auto] gap-x-6 gap-y-2.5 rounded-xl border border-line p-5 text-[15px]"
        data-testid="reversal-totals"
      >
        <dt>
          Net pay, {t.workerCount} {t.workerCount === 1 ? "payslip" : "payslips"}
        </dt>
        <dd className="m-0 text-right font-semibold tabular-nums">{naira(t.netKobo)}</dd>
        <dt>Gross pay</dt>
        <dd className="m-0 text-right tabular-nums">{naira(t.grossKobo)}</dd>
        <dt>PAYE</dt>
        <dd className="m-0 text-right tabular-nums">{naira(t.payeKobo)}</dd>
        <dt>Pension (8% + 10%)</dt>
        <dd className="m-0 text-right tabular-nums">
          {naira(t.pensionEmployeeKobo + t.pensionEmployerKobo)}
        </dd>
        <dt>NSITF and ITF</dt>
        <dd className="m-0 text-right tabular-nums">{naira(t.nsitfKobo + t.itfKobo)}</dd>
        <dt>Employer cost</dt>
        <dd className="m-0 text-right tabular-nums">{naira(t.employerCostKobo)}</dd>
      </dl>
      <AdviserLine d={d} />
      <p className="m-0 text-sm text-fg-muted">
        Asked for by {requester}
        {asked ? ` · ${formatDateTime(asked.createdAt)}` : ""}
        {asked?.reason ? `: "${asked.reason}"` : ""}. Every payslip of {month} is copied as a
        negative, so the two sum to ₦0. A different person must approve it.
      </p>
      {run.status === "review" ? (
        <p role="status" className="m-0 flex items-center gap-2 font-semibold">
          <Status tone="action">Waiting for approval</Status>
        </p>
      ) : null}
      {run.status === "review" && canDecide ? (
        <section
          aria-labelledby="approve-reversal"
          className="flex flex-col gap-4 rounded-xl border border-line p-5"
          data-testid="reversal-approval"
        >
          <h3 id="approve-reversal" className="m-0 type-h3">
            Approve or decline
          </h3>
          <CorrectionExplainer
            {...approveReversalExplainer({
              month,
              requester,
              reason: asked?.reason ?? null,
              netKobo: run.totals.netKobo,
              workerCount: run.totals.workerCount,
              fileDownloaded: d.activeFileDownloaded,
              ownPay: d.ownPay,
              viewerTouched,
            })}
          />
          <ApproveReversalForm
            runId={run.id}
            downloaded={d.activeFileDownloaded}
            ownPay={d.ownPay}
          />
          <details className="rounded-lg border border-line px-3 py-2.5">
            <summary className="cursor-pointer text-sm font-medium">Decline instead</summary>
            <div className="pt-3">
              <DeclineReversalForm runId={run.id} />
            </div>
          </details>
        </section>
      ) : null}
      {run.status === "approved" ? (
        <p
          role="status"
          className="m-0 flex flex-wrap items-center gap-2 rounded-xl border border-line p-4 text-sm"
          data-testid="reversal-approved"
        >
          <Status tone="done">Reversal approved</Status>
          <span>
            by {(run.approvedBy && d.names.get(run.approvedBy)) ?? "a manager"}
            {run.approvedAt ? ` · ${formatDateTime(run.approvedAt)}` : ""}. {month} is reversed and{" "}
            {formatLeaveRange(run.periodStart, run.periodEnd)} is open for a new run.
          </span>
        </p>
      ) : null}
      {run.status === "draft" ? (
        <p role="status" className="m-0 flex flex-wrap items-center gap-2 text-sm">
          <Status tone="pending">Reversal declined</Status>
          <span className="text-fg-muted">
            The run stays approved. Ask for a new reversal if one is needed.
          </span>
        </p>
      ) : null}
    </section>
  );
}

/** Links between a run and its reversal (slice 5.7a), above the steps. */
function ReversalBanner({ d }: { d: RunDetail }) {
  const { run, original } = d;
  if (run.kind === "reversal") {
    return (
      <p
        className="m-0 flex flex-wrap items-center gap-2 rounded-xl border border-line p-4 text-sm"
        data-testid="reversal-banner"
      >
        <span>
          This reverses{" "}
          {original ? (
            <Link href={`/app/payroll/${original.id}`} className="text-signal">
              {runMonth(original.periodEnd)} payroll
            </Link>
          ) : (
            "a payroll run"
          )}
          . Its amounts count negatively and pay nothing: no bank file and no remittances.
        </span>
      </p>
    );
  }
  const approved = d.reversals.find((r) => r.status === "approved");
  const waiting = d.reversals.find((r) => r.status === "review");
  if (run.status === "reversed") {
    return (
      <p
        role="status"
        className="m-0 flex flex-wrap items-center gap-2 rounded-xl border border-line p-4 text-sm"
        data-testid="reversed-banner"
      >
        <Status tone="partial">Reversed</Status>
        <span>
          These payslips no longer stand: the bank file and remittances are voided and the period is
          open for a new run.
        </span>
        {approved ? (
          <Link href={`/app/payroll/${approved.id}?step=submit`} className="text-signal">
            See the reversal
          </Link>
        ) : null}
      </p>
    );
  }
  if (waiting) {
    return (
      <p
        role="status"
        className="m-0 flex flex-wrap items-center gap-2 rounded-xl border border-line p-4 text-sm"
        data-testid="reversal-waiting"
      >
        <Status tone="action">Reversal waiting for approval</Status>
        <span>The run can&apos;t be released until it is decided.</span>
        <Link href={`/app/payroll/${waiting.id}?step=submit`} className="text-signal">
          Open the reversal
        </Link>
      </p>
    );
  }
  return null;
}

/** Slice 11.13: the three lines above "Return to HR", from the run's own totals. */
function returnExplainerFor(d: RunDetail) {
  const { run } = d;
  return returnRunExplainer({
    month: runMonth(run.periodEnd),
    netKobo: run.totals.netKobo,
    workerCount: run.totals.workerCount,
    preparer: d.names.get(run.preparedBy) ?? "the preparer",
    submittedOn: run.submittedAt ? formatDateTime(run.submittedAt) : null,
  });
}

/** What the approver checks: everything HR marked as checked, then Approve or Return. */
async function ApprovalPanel({
  d,
  canOpenPeople,
  canOpenTimesheets,
  rotaEditors,
}: {
  d: RunDetail;
  canOpenPeople: boolean;
  canOpenTimesheets: boolean;
  rotaEditors: readonly RotaEditor[];
}) {
  const say = await pageSay();
  const nameOf = (id: string) => d.names.get(id) ?? say("{A worker}");
  const acked = d.anomalies.filter((a) => a.acknowledgedAt !== null);
  return (
    <section
      aria-labelledby="approve"
      className="flex flex-col gap-4 rounded-xl border border-line p-5"
      data-testid="approval-panel"
    >
      <h3 id="approve" className="m-0 type-h3">
        Approve or return
      </h3>
      <p className="m-0 text-sm text-fg-muted">
        Check the totals and the changes above, and everything HR marked as checked. Approving
        re-checks the timesheets, pay rates, leave, who clocks in and bank details it was worked out
        from, then posts the payslips: they never change after, and the period&apos;s timesheets
        lock. Only someone who didn&apos;t prepare or change the run can approve it.
      </p>
      {acked.length > 0 ? (
        <ul className="m-0 flex list-none flex-col gap-2 p-0" aria-label="Checked by HR">
          {acked.map((a) => {
            const text = describeAnomaly(a.code, a.detail, a.workerName, nameOf);
            const links = problemLinks(d, a, {
              people: canOpenPeople,
              timesheets: canOpenTimesheets,
              // Opening these could cost the approver their approval (slice 13.1).
              taxRecords: false,
              nameOf,
            });
            return (
              <li key={a.id} className="rounded-lg border border-line px-3 py-2.5 text-sm">
                <span className="block font-medium">{text.title}</span>
                <span className="block text-fg-muted">
                  Checked by {(a.acknowledgedBy && d.names.get(a.acknowledgedBy)) ?? "a manager"}
                  {a.acknowledgedAt ? ` · ${formatDateTime(a.acknowledgedAt)}` : ""}
                </span>
                {links.length > 0 ? (
                  <span className="flex flex-wrap gap-x-4">
                    {links.map((l) => (
                      <Link
                        key={l.href}
                        href={l.href}
                        className="inline-flex min-h-11 items-center text-sm"
                      >
                        {l.label}
                      </Link>
                    ))}
                  </span>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="m-0 text-sm">This run had nothing to check.</p>
      )}
      {rotaEditors.length > 0 ? (
        <ul
          className="m-0 flex list-none flex-col gap-1 p-0 text-sm"
          aria-label="Who changed shifts that decide pay"
          data-testid="rota-editors"
        >
          {rotaEditors.map((e, i) => (
            <li key={i} className="break-words">
              {rotaEditorText(e)}
            </li>
          ))}
        </ul>
      ) : null}
      <ApproveRunForm runId={d.run.id} ownPay={d.ownPay} />
      <details className="rounded-lg border border-line px-3 py-2.5">
        <summary className="cursor-pointer text-sm font-medium">Return to HR instead</summary>
        <div className="flex flex-col gap-3 pt-3">
          <CorrectionExplainer {...returnExplainerFor(d)} />
          <ReturnRunForm runId={d.run.id} />
        </div>
      </details>
    </section>
  );
}

/**
 * Slice LW.1 (the employment lawyer's Lira work answer 1): a final pay is due at the end of notice, or on the
 * termination date when notice is paid in lieu: the worker's last day. Warns when the run's pay
 * date is later.
 */
function FinalPayDue({ d }: { d: RunDetail }) {
  const rows = d.offCycleWorkers.flatMap((w) => {
    const due = finalPayDue(w.endDate, d.run.payDate);
    return due ? [{ w, due }] : [];
  });
  if (rows.length === 0) return null;
  const late = rows.filter((r) => r.due.late);
  return (
    <div className="flex flex-col gap-1" data-testid="final-pay-due">
      <p className="m-0 text-sm">
        Due on the last day (the end of notice, or the termination date when notice is paid in
        lieu): {rows.map((r) => `${r.w.name} ${formatDate(r.due.dueOn)}`).join(", ")}.
      </p>
      {late.length > 0 ? (
        <p
          role="note"
          data-testid="final-pay-late"
          className="m-0 rounded-lg border border-line bg-surface px-3 py-2 text-sm"
        >
          The pay date, {formatDate(d.run.payDate)}, is after the day the final pay is due for{" "}
          {late.map((r) => r.w.name).join(", ")}. If you can, discard this draft and prepare it
          again with an earlier pay date.
        </p>
      ) : null}
    </div>
  );
}

/** An off-cycle run (slice 5.7b): why, for whom, and Discard while it is a draft. */
async function OffCyclePanel({ d, canPrepare }: { d: RunDetail; canPrepare: boolean }) {
  const say = await pageSay();
  const { run } = d;
  const reason = run.offCycleReason ? OFF_CYCLE_REASONS[run.offCycleReason] : null;
  return (
    <section
      aria-labelledby="off-cycle"
      data-testid="off-cycle-panel"
      className="flex flex-col gap-3 rounded-xl border border-line p-5"
    >
      <h3 id="off-cycle" className="m-0 type-h3">
        Off-cycle: {reason ? labelInWords(reason.label, say) : "off-cycle run"}
      </h3>
      {run.offCycleNote ? <p className="m-0 text-[15px]">{run.offCycleNote}</p> : null}
      <p className="m-0 text-sm text-fg-muted">
        {reason ? labelInWords(reason.hint, say) : null} Its own payslips, bank file and
        remittances; it doesn&apos;t lock the period for the regular run.
      </p>
      <p className="m-0 text-sm">
        {d.offCycleWorkers.length}{" "}
        {d.offCycleWorkers.length === 1 ? say("{worker}") : say("{workers}")}:{" "}
        {d.offCycleWorkers.map((w) => (w.staffId ? `${w.name} (${w.staffId})` : w.name)).join(", ")}
      </p>
      {run.offCycleReason === "final_pay" ? <FinalPayDue d={d} /> : null}
      {run.offCycleReason === "final_pay" && !run.discardedAt ? (
        <Suspense fallback={null}>
          <LeaverTasksNote workers={d.offCycleWorkers} />
        </Suspense>
      ) : null}
      {run.discardedAt ? (
        <p role="status" className="m-0 text-sm" data-testid="discarded-note">
          <Status tone="partial">Discarded</Status> by{" "}
          {(run.discardedBy && d.names.get(run.discardedBy)) ?? "a manager"} ·{" "}
          {formatDateTime(run.discardedAt)}: {run.discardReason}. Nothing on this run is paid.
        </p>
      ) : null}
      {run.status === "draft" && !run.discardedAt && canPrepare ? (
        <details className="rounded-lg border border-line p-3">
          <summary className="cursor-pointer text-sm font-medium">
            Discard this off-cycle run
          </summary>
          <div className="pt-3">
            <DiscardOffCycleForm runId={run.id} />
          </div>
        </details>
      ) : null}
    </section>
  );
}

/**
 * Slice PR.1 (owner, 13 Dec 2026: "give me the ability to delete a draft"): a regular draft that
 * was never submitted is discarded with a reason; a discarded one says who, when and why.
 */
function RegularDiscardPanel({ d, canPrepare }: { d: RunDetail; canPrepare: boolean }) {
  const { run } = d;
  if (run.discardedAt) {
    return (
      <p
        role="status"
        className="m-0 rounded-xl border border-line p-5 text-sm"
        data-testid="discarded-note"
      >
        <Status tone="partial">Discarded</Status> by{" "}
        {(run.discardedBy && d.names.get(run.discardedBy)) ?? "a manager"} ·{" "}
        {formatDateTime(run.discardedAt)}: {run.discardReason}. Nothing on this run is paid. The
        period can be prepared again from Payroll.
      </p>
    );
  }
  if (run.status !== "draft" || !canPrepare || d.decisions.length > 0) return null;
  return (
    <details className="rounded-xl border border-line p-4" data-testid="discard-draft">
      <summary className="cursor-pointer text-sm font-medium">Discard this draft</summary>
      <div className="flex flex-col gap-3 pt-3">
        <p className="m-0 text-sm text-fg-muted">
          Removes its draft payslips, problems list and every adjustment added to it (bonuses,
          deductions, corrections). Loan and recurring instalments already started, and a reversed
          run&apos;s items, come back when you prepare the period again; add the rest again by hand.
          Timesheet days, leave and pay rates don&apos;t change. The run stays listed as discarded,
          with your reason.
        </p>
        <DiscardRegularForm runId={run.id} />
      </div>
    </details>
  );
}

/** A posted run: who approved it and what that means. */
function PostedNote({ d }: { d: RunDetail }) {
  const { run } = d;
  return (
    <p
      role="status"
      className="m-0 flex flex-wrap items-center gap-2 rounded-xl border border-line p-4 text-sm"
      data-testid="posted-note"
    >
      <Status tone="done">Approved</Status>
      <span>
        by {(run.approvedBy && d.names.get(run.approvedBy)) ?? "a manager"}
        {run.approvedAt ? ` · ${formatDateTime(run.approvedAt)}` : ""}. The payslips are posted and
        never change;{" "}
        {run.kind === "off_cycle"
          ? "the timesheet days they pay are held, and the period stays open for the regular run."
          : `timesheet days in ${formatLeaveRange(run.periodStart, run.periodEnd)} are locked, and days approved from now on are paid in the next run.`}{" "}
        <Link href={`/app/payroll/remittances?run=${run.id}`} className="text-signal">
          Statutory remittances
        </Link>
      </span>
      <Link href={`/app/payroll/${run.id}/payslips`} className="text-signal">
        Payslips and PDFs
      </Link>
    </p>
  );
}

interface StepProps {
  d: RunDetail;
  canPrepare: boolean;
  canDecide: boolean;
  /**
   * Slice 11.13 (money review M2): the viewer asked for or touched this waiting reversal, so the
   * database refuses their approval (MLRV4). Read with the same check the approve preview uses.
   */
  viewerTouchedReversal: boolean;
  /** Slice 12.7: who can approve and changed shifts that decide this run's pay; review only. */
  rotaEditors: RotaEditor[];
  /** Slice 13.1: whether the team can finish a run; null when it couldn't be read. */
  team: PayrollTeam | null;
  /** Why nobody left can finish this run, by the database's own answer. */
  blocked: string | null;
  /** The company's holidays before pay day. */
  payHolidays: string[];
  /** Slice 13.2: whose turn the top of the page says it is. */
  turnWho: RunTurn["who"] | null;
  canOpenPeople: boolean;
  canOpenTimesheets: boolean;
  canOpenTeam: boolean;
  /** Told exactly what the team lacks (`seesTeamGap`). */
  seesGap: boolean;
  today: string;
}

async function RunPage({
  params,
  searchParams,
}: {
  params: PageProps<"/app/payroll/[id]">["params"];
  searchParams: PageProps<"/app/payroll/[id]">["searchParams"];
}) {
  const say = await pageSay();
  const [{ id }, query] = await Promise.all([params, searchParams]);
  if (!UUID.test(id)) notFound();
  const ctx = await peoplePageContext();
  const d = await loadRunDetail(ctx.supabase, ctx.organisationId, id);
  if (!d) notFound();
  const reversal = d.run.kind === "reversal";
  // Finance a super admin gave waits for an owner before deciding or releasing (3 Dec 2026).
  const confirmationPending =
    canDecidePayroll(ctx.access) &&
    (await payrollConfirmationPending(ctx.supabase, ctx.organisationId, ctx.userId));
  const opens = await canOpenPages("/app/people", "/app/timesheets", "/app/settings/team");
  const toFinish =
    !reversal && !d.run.discardedAt && ["draft", "review", "approved"].includes(d.run.status);
  // Slice 13.2: whose turn it is, and the step that needs them. When it can't be read, the page
  // still opens, with no turn and no ticks.
  const top = await loadRunTurn(ctx.supabase, ctx.organisationId, d, ctx.userId, ctx.today);
  const asked = first(query.step);
  const step = openStep(asked, top?.turn ?? { step: "period" });
  const [team, finishable, payHolidays] = top
    ? [toFinish ? top.team : null, top.finishable, top.holidays]
    : await Promise.all([
        toFinish ? loadPayrollTeam(ctx.supabase, ctx.organisationId) : null,
        toFinish ? loadRunFinishable(ctx.supabase, ctx.organisationId, d.run.id) : null,
        toFinish ? loadHolidaysBefore(ctx.supabase, ctx.organisationId, d.run.payDate) : [],
      ]);
  const comparison =
    step === "submit" ? await loadRunComparison(ctx.supabase, ctx.organisationId, d.run) : null;
  // Slice 3.2: approved claims this run would leave waiting, said before it is submitted.
  const claimsLeft =
    step === "submit" &&
    d.run.status === "draft" &&
    (d.run.kind === "regular" ||
      d.run.offCycleReason === "final_pay" ||
      d.run.offCycleReason === "missed_worker")
      ? await loadExpenseClaimsNotOnRun(ctx.supabase, ctx.organisationId, d.run.id)
      : 0;
  const props: StepProps = {
    d,
    team,
    blocked: runFinishableText(finishable, d.run.status === "approved"),
    payHolidays,
    turnWho: top?.turn.who ?? null,
    canOpenPeople: opens["/app/people"],
    canOpenTimesheets: opens["/app/timesheets"],
    canOpenTeam: opens["/app/settings/team"],
    seesGap: seesTeamGap([...ctx.access.packs]),
    today: ctx.today,
    // A reversal run is made whole by the database: nobody prepares, adjusts or submits it.
    canPrepare: canPreparePayroll(ctx.access) && !reversal,
    canDecide: canDecidePayroll(ctx.access) && !confirmationPending,
    // Only the explainer depends on it: the database still decides.
    viewerTouchedReversal:
      reversal && d.run.status === "review" && !confirmationPending && top?.viewerBarred === true,
    rotaEditors:
      step === "submit" && !reversal && d.run.status === "review"
        ? await loadRotaEditors(ctx.supabase, ctx.organisationId, d.run.id, ctx.userId)
        : [],
  };
  const status = d.run.discardedAt
    ? ({ label: "Discarded", tone: "partial" } as const)
    : (reversal ? REVERSAL_STATUS : RUN_STATUS)[d.run.status];
  const shownNet = reversal ? -d.run.totals.netKobo : d.run.totals.netKobo;
  const offCycle = d.run.kind === "off_cycle";
  // Slice 5.9c: a final-pay draft's pre-fill figures, for the final-pay items form.
  const finalPayDraft =
    step === "earnings" &&
    props.canPrepare &&
    offCycle &&
    d.run.offCycleReason === "final_pay" &&
    d.run.status === "draft" &&
    !d.run.discardedAt;
  const prefillMap = finalPayDraft
    ? await loadFinalPayPrefill(ctx.supabase, ctx.organisationId, d.run.id)
    : null;
  // Money review L1: exempt splits a discarded or reversed run has since left too small.
  const staleItems = prefillMap
    ? await staleExemptItems(ctx.supabase, ctx.organisationId, d.run.id, prefillMap)
    : new Set<string>();
  // Slice 12.10: where the warning is, and where the approver decides.
  const leaveDays =
    d.run.kind !== "reversal" && !d.run.discardedAt && (step === "anomalies" || step === "submit")
      ? await loadLeaveDays(ctx.supabase, ctx.organisationId, d.run.id)
      : [];
  // Slice LW.1: the run's workers' set-off agreements and the loans and advances left.
  const setOff = finalPayDraft
    ? await (async () => {
        const ids = d.offCycleWorkers.map((w) => w.id);
        const [agreements, left] = await Promise.all([
          loadSetOffAgreements(ctx.supabase, ctx.organisationId, ids),
          loadSeriesLeft(ctx.supabase, ctx.organisationId, ids),
        ]);
        return {
          agreements: agreements.map((a): SetOffAgreementItem => ({
            id: a.id,
            workerId: a.workerId,
            kind: a.kind,
            signedOn: a.signedOn,
            seriesId: a.seriesId,
            line: agreementLine(a),
            hasScan: a.hasScan,
            voided: a.voided?.reason ?? null,
          })),
          series: [...left].flatMap(([workerId, list]) =>
            list.map((s): SetOffSeriesItem => ({
              seriesId: s.seriesId,
              workerId,
              label: s.label,
              left: s.left,
              instalmentCount: s.instalmentCount,
              instalmentKobo: s.instalmentKobo.toString(),
              amountKobo: s.amountKobo.toString(),
            })),
          ),
        };
      })()
    : null;
  // Slice L2.14: the notice recorded at each leaver's ending pre-fills Pay in lieu of notice with
  // the notice days not worked by the last day, only from an ending whose last day is the
  // worker's last day now (money review H1 and M2).
  const notices = prefillMap
    ? await loadOffboardingNotices(
        ctx.supabase,
        ctx.organisationId,
        new Map(d.offCycleWorkers.map((w) => [w.id, w.endDate ?? null])),
      )
    : new Map<string, WorkerNotice>();
  // Slice L2.20 (money review L1 and re-review): a leaver with no notice recorded for this
  // ending (a probation decision, an ending before L2.14, plain end employment) has nothing
  // pre-filled; warn (never block) until pay in lieu of notice stands for the current employment.
  // Both reads fail toward the warning; the probation wording only when a decision is readable.
  const startDates = new Map(
    [...(prefillMap?.values() ?? [])].map((p) => [p.workerId, p.startDate] as const),
  );
  const [probationEnded, noticeItems] = prefillMap
    ? await Promise.all([
        loadProbationEndedIds(ctx.supabase, ctx.organisationId, startDates),
        loadStandingNoticeItemWorkerIds(ctx.supabase, ctx.organisationId, startDates),
      ])
    : [new Set<string>(), new Set<string>()];
  const finalPayWorkers: FinalPayWorker[] | null = prefillMap
    ? ((m) =>
        d.offCycleWorkers.flatMap((w) => {
          const p = m.get(w.id);
          return p
            ? [
                {
                  id: w.id,
                  name: w.name,
                  staffId: w.staffId,
                  startDate: p.startDate,
                  endDate: p.endDate,
                  basicMonthlyKobo:
                    p.basicMonthlyKobo === null ? null : p.basicMonthlyKobo.toString(),
                  divisorDays: p.divisorDays,
                  annualWorkingDays: p.annualWorkingDays,
                  leave: p.leave,
                  exemptCapKobo: p.exemptCapKobo.toString(),
                  exemptUsedKobo: p.exemptUsedKobo.toString(),
                  otherRunItemTypes: [...(p.otherRunItemTypes ?? [])],
                  noticeInLieuDays: ((n) => (n?.outcome === "in_lieu" ? n.unworkedDays : null))(
                    notices.get(w.id),
                  ),
                  noticeWarning: noticeInLieuWarning({
                    endedInProbation: probationEnded.has(w.id),
                    noticeRecorded: notices.has(w.id),
                    hasNoticeItem: noticeItems.has(w.id),
                  }),
                },
              ]
            : [];
        }))(prefillMap)
    : null;
  // Slice 12.7: the places whose rota decides working days this cycle.
  const rotaOffices = reversal
    ? []
    : await loadRotaOffices(ctx.supabase, ctx.organisationId, {
        start: d.run.periodStart,
        end: d.run.periodEnd,
      });
  // And the people on their usual days there all the same, for this cycle only.
  const paid = d.run.kind === "off_cycle" ? new Set(d.offCycleWorkers.map((w) => w.id)) : null;
  const rotaExceptions = rotaOffices.length
    ? (await loadRotaPayExceptions(ctx.supabase, ctx.organisationId, d.run.periodStart)).filter(
        (e) => paid === null || paid.has(e.workerId),
      )
    : [];
  const rotaWarned = new Map(
    d.anomalies.flatMap((a) =>
      a.workerId && usualDaysCanFix(a.code, a.detail)
        ? [[a.workerId, a.workerName ?? say("One of your {workers}")] as const]
        : [],
    ),
  );
  for (const e of rotaExceptions) if (!e.putBack) rotaWarned.delete(e.workerId);

  return (
    <>
      <PageHeader
        back={{ href: "/app/payroll", label: say("Pay {staff}") }}
        eyebrow={`${formatLeaveRange(d.run.periodStart, d.run.periodEnd)} · pay date ${formatDate(d.run.payDate)}`}
        title={
          reversal
            ? `Reversal of ${runMonth(d.run.periodEnd)} payroll`
            : offCycle
              ? runTitle(d.run, say)
              : `Run ${runTitle(d.run, say)} payroll`
        }
        description={say`${d.run.totals.workerCount} ${d.run.totals.workerCount === 1 ? say("{worker}") : say("{workers}")} · net pay ${naira(shownNet)} · rule set ${d.ruleSet?.name ?? ""}${d.ruleSet ? ` · effective ${formatDate(d.ruleSet.effectiveFrom)}` : ""}`}
        actions={
          <span className="flex flex-wrap items-center gap-2">
            {offCycle ? (
              <span
                data-testid="off-cycle-label"
                className="rounded-sm border border-line px-2 py-0.5 text-xs font-medium"
              >
                Off-cycle
              </span>
            ) : null}
            <Status tone={status.tone}>{status.label}</Status>
          </span>
        }
      />
      <ReversalBanner d={d} />
      {confirmationPending ? (
        <p
          role="note"
          data-testid="payroll-confirmation-pending"
          className="m-0 rounded-lg border border-line bg-surface px-4 py-3 text-sm"
        >
          {PAYROLL_CONFIRMATION_NOTE}
        </p>
      ) : null}
      {asked === step ? null : <PinStep href={`/app/payroll/${d.run.id}?step=${step}`} />}
      {top ? (
        <RunTurnCard
          runId={d.run.id}
          turn={top.turn}
          place={step}
          canOpenTeam={opens["/app/settings/team"]}
        />
      ) : null}
      <RunNav
        runId={d.run.id}
        place={step}
        progress={top?.progress ?? null}
        opensAt={top?.turn.step ?? null}
        asOf={
          d.run.status === "draft" && !d.run.discardedAt && top && d.run.calculatedAt
            ? formatDateTime(d.run.calculatedAt)
            : null
        }
      />
      <RotaOfficesPanel
        offices={rotaOffices}
        draft={d.run.status === "draft" && !d.run.discardedAt}
      />
      <LeftOutPanel people={d.leftOut} linkPeople={opens["/app/people"]} />
      <NothingDuePanel people={d.nothingDue} linkPeople={opens["/app/people"]} />
      <BroughtBackPanel
        people={d.broughtBack}
        linkPeople={opens["/app/people"]}
        approved={d.run.approvedAt !== null}
      />
      <LeaveDaysPanel
        people={leaveDays}
        asked={
          new Set(
            d.anomalies.filter((a) => a.code === "leave_no_shift").map((a) => a.workerId ?? ""),
          )
        }
        runId={d.run.id}
        canAnswer={props.canPrepare && d.run.status === "draft" && !d.run.discardedAt}
        linkPeople={opens["/app/people"]}
      />
      <RotaPayExceptionsPanel
        periodStart={d.run.periodStart}
        exceptions={rotaExceptions}
        people={[...rotaWarned]
          .map(([id, name]) => ({ id, name }))
          .sort((a, b) => a.name.localeCompare(b.name))}
        canEdit={props.canPrepare && d.run.status === "draft" && !d.run.discardedAt}
      />
      {step === "period" ? <PeriodStep {...props} /> : null}
      {step === "timesheets" ? <TimesheetsStep {...props} /> : null}
      {step === "earnings" ? (
        <EarningsStep
          {...props}
          finalPayWorkers={finalPayWorkers}
          staleItems={staleItems}
          setOff={setOff}
          stillHeld={
            finalPayWorkers ? (
              <Suspense fallback={null}>
                <StillHeld
                  supabase={ctx.supabase}
                  organisationId={ctx.organisationId}
                  people={finalPayWorkers.map((w) => ({ id: w.id, name: w.name }))}
                />
              </Suspense>
            ) : null
          }
        />
      ) : null}
      {step === "anomalies" ? (
        <AnomaliesStep
          {...props}
          filters={parseAnomalyFilters({ sev: query.sev, type: query.type, who: query.who })}
        />
      ) : null}
      {step === "gross-to-net" ? (
        <GrossToNetStep {...props} explain={first(query.explain)} />
      ) : null}
      {step === "submit" ? (
        <SubmitStep
          {...props}
          compare={
            <>
              {claimsLeft > 0 ? (
                <p className="m-0 text-sm font-medium" data-testid="claims-not-on-run">
                  {claimsLeft} approved expense {claimsLeft === 1 ? "claim is" : "claims are"} not
                  on this run. Recalculate to take any that are new; the rest wait.
                </p>
              ) : null}
              {comparison ? (
                <ComparePanel
                  run={d.run}
                  result={comparison}
                  leftOut={d.leftOut}
                  linkPeople={opens["/app/people"]}
                  outOfDate={d.run.needsRecalculation || top?.outOfDate === true}
                />
              ) : null}
            </>
          }
        />
      ) : null}
      {step === "pay" ? (
        <PayStep
          d={d}
          canMake={canMakeBankFile(ctx.access)}
          confirmationPending={confirmationPending}
        />
      ) : null}
      <RunFootNav runId={d.run.id} step={step} />
    </>
  );
}

export default function Page({ params, searchParams }: PageProps<"/app/payroll/[id]">) {
  return (
    <RouteGate href="/app/payroll/[id]">
      <RunPage params={params} searchParams={searchParams} />
    </RouteGate>
  );
}
