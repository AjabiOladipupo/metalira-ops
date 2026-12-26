import { labelInWords } from "@/lib/label-words";
import { pageSay, titleInWords } from "@/server/identity/company-words";
import Link from "next/link";

import { FilterBar, type DashboardFilter } from "@/components/dashboard/filter-bar";
import { EmptyState } from "@/components/empty-state";
import { ListSelectionBar } from "@/components/list-export";
import { PageHeader } from "@/components/page-header";
import {
  RowCheckbox,
  RowSelection,
  SelectAllCheckbox,
  selectableRowClass,
} from "@/components/row-selection";
import { Status } from "@/components/status";
import { Button } from "@/components/ui/button";
import { loadContractorsEnabled } from "@/server/payroll/contractors";
import { loadExpenseState } from "@/server/people/expenses";
import { addDays, formatDate } from "@/lib/dates";
import { countUnder, departmentOptions, withUnderLabel } from "@/lib/departments";
import { payCycleText } from "@/lib/home/today";
import { formatLeaveRange } from "@/lib/leave/requests";
import { formatNaira } from "@/lib/money";
import { buildPayDashboard, howCounted, monthOfRun, paySentence } from "@/lib/payroll/dashboard";
import { OFF_CYCLE_REASONS, REVERSAL_STATUS, RUN_STATUS, runMonth } from "@/lib/payroll/run-format";
import { NONE } from "@/lib/people-filters";
import { addMonths, monthLabel, parseMonthParam, type Month } from "@/lib/revenue/costs";
import { seesTeamGap } from "@/lib/setup/readiness";
import { getActiveCompany } from "@/server/identity/company-data";
import { loadCarriedDeductions } from "@/server/payroll/carried-data";
import {
  isOpenRun,
  loadOpenTurns,
  loadPayDashboard,
  OPEN_RUNS_SHOWN,
} from "@/server/payroll/dashboard-data";
import { listAllRuns, type PayrollRunRow } from "@/server/payroll/run-data";
import { canPreparePayroll } from "@/server/payroll/runs";
import { peoplePageContext, type PeoplePageContext } from "@/server/people/page-context";
import { loadPayrollTeam } from "@/server/setup/readiness";

import { canOpenPages } from "../_shell/can-open";
import { payReviewsOn } from "@/server/payroll/pay-reviews";
import { RouteGate } from "../_shell/slots";
import { CarriedPanel } from "./_components/carried-panel";
import { PayOverview, runWords } from "./_components/pay-overview";
import { latePeriodsText } from "@/lib/payroll/period-choice";
import { readAllById } from "@/server/supabase/read-all";
import { WeeklyPanel } from "./_components/weekly-panel";
import { CreateRunForm, OffCycleRunForm, type OffCycleWorkerOption } from "./_components/run-forms";
import { RunTurnCard } from "./_components/run-top";
import { PayrollApproverTaxNote, PayrollTeamNotice } from "./_components/team-notice";

export const generateMetadata = titleInWords("Pay {staff}");

/** Runs in the list until "Show all runs" (?runs=all). */
const LISTED = 60;

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

/**
 * The dashboard's month, filters and figures (slice 13.9), or null when there is no counted run
 * yet. A read that fails only takes the figures away: the open runs, the forms and the list stay.
 */
async function loadDashboard(
  ctx: PeoplePageContext,
  runs: readonly PayrollRunRow[],
  asked: { month?: string; dept?: string },
  thisMonth: Month,
) {
  const months = runs.filter((r) => howCounted(r) !== null).map(monthOfRun);
  const newest = months.reduce<Month | null>((m, x) => (m === null || x > m ? x : m), null);
  if (newest === null) return null;
  const oldest = months.reduce((m, x) => (x < m ? x : m), newest);
  const month = parseMonthParam(asked.month) ?? newest;
  const data = await loadPayDashboard(ctx.supabase, ctx.organisationId, runs, month);
  const options = departmentOptions(data.departments);
  // Filters only narrow: a department that isn't the company's is ignored.
  const chosen =
    asked.dept === NONE
      ? { value: NONE, label: "No department" }
      : (options.find((o) => o.value === asked.dept) ?? null);
  const dashboard = buildPayDashboard({
    runs,
    ...data,
    month,
    department: chosen?.value ?? null,
  });
  const last = [newest, thisMonth, month].sort().at(-1) ?? newest;
  const choices: Month[] = [];
  for (let m = last; m >= oldest || m >= month; m = addMonths(m, -1)) {
    choices.push(m);
    // Ten years of months, then the menu stops; an address can still ask for an older one.
    if (choices.length >= 120) break;
  }
  if (!choices.includes(month)) choices.push(month);
  const href = (to: { month?: Month; dept?: string | null }) => {
    const p = new URLSearchParams({ month: (to.month ?? month).slice(0, 7) });
    const dept = to.dept === undefined ? chosen?.value : to.dept;
    if (dept) p.set("dept", dept);
    return `/app/payroll?${p.toString()}`;
  };
  const filters: DashboardFilter[] = [
    {
      id: "month",
      label: "Month",
      value: month,
      on: true,
      short: `${monthLabel(month).slice(0, 3)} ${month.slice(0, 4)}`,
      options: choices.map((m) => ({ value: m, label: monthLabel(m), href: href({ month: m }) })),
    },
    {
      id: "department",
      label: "Department",
      value: chosen?.value ?? "",
      on: chosen !== null,
      options: [
        { value: "", label: "All departments", href: href({ dept: null }) },
        ...options.map((o) => ({ ...o, href: href({ dept: o.value }) })),
        { value: NONE, label: "No department", href: href({ dept: NONE }) },
      ],
    },
  ];
  return {
    dashboard,
    month,
    newest,
    filters,
    nested: data.departments.some((d) => d.parentId !== null),
    unpaidRead: data.stillUnpaid !== null,
    // "Operations and 2 departments under it": the figures take those in.
    department: chosen
      ? chosen.value === NONE
        ? chosen.label
        : withUnderLabel(chosen.label, countUnder(data.departments, chosen.value))
      : null,
    departmentKey: chosen?.value ?? null,
    href,
  };
}

async function PayrollRunsPage({ searchParams }: Pick<PageProps<"/app/payroll">, "searchParams">) {
  const say = await pageSay();
  const query = await searchParams;
  const ctx = await peoplePageContext();
  const [runs, company] = await Promise.all([
    // Read once: the open runs, the figures and the list all come from every run.
    listAllRuns(ctx.supabase, ctx.organisationId),
    // A failed company read only drops the cycle text; the runs page never breaks for it.
    getActiveCompany().catch(() => null),
  ]);
  // Slice 11.1: the company's own cycle and pay day (Settings > Company details), not a fixed text.
  const cycleText = company ? `${payCycleText(company.payCycleStartDay, company.payDay)}. ` : "";
  const canPrepare = canPreparePayroll(ctx.access);
  // The panel degrades to its error state; the run list never fails because of it.
  const carried = await loadCarriedDeductions(ctx.supabase, ctx.organisationId).catch(
    (e: unknown) => {
      console.error("payroll.carried_read_failed:", e instanceof Error ? e.name : "unknown");
      return null;
    },
  );

  // The period holding today and the five before it, without a regular run yet.
  const periods: { value: string; label: string; payDate: string }[] = [];
  // Off-cycle runs (slice 5.7b) may share a period with the regular run and with each other.
  const offCyclePeriods: { value: string; label: string }[] = [];
  if (canPrepare) {
    let date = ctx.today;
    // Off-cycle runs reach back a year (a correction or one-off for a former worker, money
    // review L3); the regular run's choice stays the six latest periods.
    for (let i = 0; i < 13; i += 1) {
      const { data } = await ctx.supabase.rpc("payroll_period", {
        p_organisation_id: ctx.organisationId,
        p_date: date,
      });
      const p = data?.[0];
      if (!p) break;
      offCyclePeriods.push({
        value: p.period_start,
        label: `${runMonth(p.period_end)}: ${formatLeaveRange(p.period_start, p.period_end)}`,
      });
      // A reversed run (slice 5.7a) no longer holds its period: it may be run again.
      if (
        i < 6 &&
        !runs.some(
          (r) =>
            r.kind === "regular" &&
            r.status !== "reversed" &&
            // Slice PR.1: nor does a discarded draft.
            r.discardedAt === null &&
            r.periodStart === p.period_start,
        )
      ) {
        periods.push({
          value: p.period_start,
          label: `${runMonth(p.period_end)}: ${formatLeaveRange(p.period_start, p.period_end)}, paid ${formatDate(p.pay_date)}`,
          payDate: p.pay_date,
        });
      }
      date = addDays(p.period_start, -1);
    }
  }

  // Workers for the off-cycle picker: employed on some day of those periods.
  const offCycleWorkers: OffCycleWorkerOption[] = [];
  const earliest = offCyclePeriods.at(-1)?.value;
  if (canPrepare && earliest) {
    const { data, error } = await readAllById(() =>
      ctx.supabase
        .from("workers")
        .select("id, first_name, last_name, staff_id, start_date, end_date")
        .eq("organisation_id", ctx.organisationId)
        .or(`end_date.is.null,end_date.gte.${earliest}`),
    );
    if (error) throw new Error(`Could not read workers (${error.code})`);
    const byName = (a: string, b: string) => a.localeCompare(b);
    data.sort((a, b) => byName(a.first_name, b.first_name) || byName(a.last_name, b.last_name));
    for (const w of data) {
      offCycleWorkers.push({
        id: w.id,
        name: `${w.first_name} ${w.last_name}`.trim(),
        staffId: w.staff_id,
        note: w.end_date
          ? `Last day ${formatDate(w.end_date)}`
          : w.start_date >= earliest
            ? `Started ${formatDate(w.start_date)}`
            : null,
      });
    }
  }

  const thisMonth: Month = `${ctx.today.slice(0, 7)}-01`;
  const open = runs.filter(isOpenRun);
  const [opens, team, turns, board, expenses, contractors, payReviews] = await Promise.all([
    canOpenPages("/app/timesheets", "/app/settings/team", "/app/revenue"),
    loadPayrollTeam(ctx.supabase, ctx.organisationId),
    loadOpenTurns(ctx.supabase, ctx.organisationId, open, ctx.userId, ctx.today),
    runs.length === 0
      ? null
      : loadDashboard(
          ctx,
          runs,
          { month: first(query.month), dept: first(query.dept) },
          thisMonth,
        ).catch((e: unknown) => {
          console.error("payroll.dashboard_failed:", e instanceof Error ? e.name : "unknown");
          return "unavailable" as const;
        }),
    // Slice 3.2: the way to expense claims, while the company takes them.
    loadExpenseState(ctx.supabase, ctx.organisationId),
    // Slice 3.10: the way to contractor payments, once the company switches them on.
    loadContractorsEnabled(ctx.supabase, ctx.organisationId),
    // Slice 5.3b: the way to pay reviews, once the company switches them on.
    payReviewsOn(ctx.supabase, ctx.organisationId),
  ]);
  const shown = board === "unavailable" ? null : board;
  const all = first(query.runs) === "all";
  const listed = all ? runs : runs.slice(0, LISTED);
  const restHref = `/app/payroll?${new URLSearchParams({
    ...(shown ? { month: shown.month.slice(0, 7) } : {}),
    ...(shown?.departmentKey ? { dept: shown.departmentKey } : {}),
    runs: "all",
  }).toString()}#runs`;
  const cycle = `${runs.length} ${runs.length === 1 ? "run" : "runs"} · ${cycleText}One person prepares; a different person approves and releases.`;
  const remittances = runs.some((r) => r.status === "approved" || r.status === "released");
  const prepare = runs.length > 0 && canPrepare && periods.length > 0;

  return (
    <>
      <PageHeader
        back={{ href: "/app", label: "dashboard" }}
        eyebrow="Payroll"
        title={say("Pay {staff}")}
        description={shown ? paySentence(shown.dashboard, shown.department, thisMonth) : cycle}
        actions={
          remittances || prepare || expenses?.enabled || contractors || payReviews ? (
            <>
              {expenses?.enabled ? (
                <Button asChild variant="outline">
                  <Link href="/app/expenses">Expense claims</Link>
                </Button>
              ) : null}
              {payReviews ? (
                <Button asChild variant="outline">
                  <Link href="/app/payroll/reviews">Pay reviews</Link>
                </Button>
              ) : null}
              {contractors ? (
                <Button asChild variant="outline">
                  <Link href="/app/payroll/contractors">Contractor payments</Link>
                </Button>
              ) : null}
              {remittances ? (
                <Button asChild variant="outline">
                  <Link href="/app/payroll/remittances">Statutory remittances</Link>
                </Button>
              ) : null}
              {prepare ? (
                // The main button only while no run is waiting for someone.
                <Button asChild variant={open.length > 0 ? "outline" : "default"}>
                  <Link href="#prepare">Prepare a run</Link>
                </Button>
              ) : null}
            </>
          ) : undefined
        }
      />

      <PayrollTeamNotice
        team={team}
        canOpenTeam={opens["/app/settings/team"]}
        seesGap={seesTeamGap([...ctx.access.packs])}
      />
      <PayrollApproverTaxNote team={team} />

      {open.length > 0 ? (
        <section
          aria-label="Runs still open"
          className="flex flex-col gap-3"
          data-testid="open-runs"
        >
          {turns.map(({ run, result }) => {
            const name = `${monthLabel(monthOfRun(run))}: ${runWords(run, say)}`;
            return result ? (
              <RunTurnCard
                key={run.id}
                runId={run.id}
                turn={result.turn}
                place={null}
                canOpenTeam={opens["/app/settings/team"]}
                name={name}
              />
            ) : (
              <p key={run.id} className="m-0 rounded-xl border border-line p-4">
                <Link href={`/app/payroll/${run.id}`}>{name}</Link> is open. Open it to see what is
                next.
              </p>
            );
          })}
          {open.length > OPEN_RUNS_SHOWN ? (
            <p className="m-0 text-sm text-fg-muted">
              {open.length - OPEN_RUNS_SHOWN} more open in the <a href="#runs">list of runs</a>.
            </p>
          ) : null}
        </section>
      ) : null}

      {board === "unavailable" ? (
        <p
          role="alert"
          data-testid="pay-unavailable"
          className="m-0 rounded-lg border border-line bg-surface px-4 py-3 text-sm"
        >
          The figures couldn&apos;t be worked out just now, so none are shown. Open this page again
          in a minute. Your runs are below.
        </p>
      ) : null}
      {shown ? (
        <>
          <FilterBar
            label="Filter pay"
            filters={shown.filters}
            clearHref={shown.department ? shown.href({ dept: null }) : undefined}
            extra={
              <nav aria-label="Month" className="flex flex-wrap items-center gap-2">
                {(
                  [
                    [addMonths(shown.month, -1), "Previous month"],
                    ...(shown.month === shown.newest
                      ? []
                      : [[shown.newest, "Newest run"] as const]),
                    [addMonths(shown.month, 1), "Next month"],
                  ] as const
                ).map(([m, text]) => (
                  <Button
                    key={text}
                    asChild
                    variant="outline"
                    size="sm"
                    className="rounded-full max-sm:h-11 max-sm:px-4"
                  >
                    <Link href={shown.href({ month: m })} scroll={false}>
                      {text}
                    </Link>
                  </Button>
                ))}
              </nav>
            }
          />
          {shown.dashboard.month.runs > 0 ? (
            <PayOverview
              dashboard={shown.dashboard}
              thisMonth={thisMonth}
              department={shown.department}
              departmentHref={(key) => shown.href({ dept: key })}
              moneyOverview={opens["/app/revenue"]}
              nested={shown.nested}
              unpaidRead={shown.unpaidRead}
              say={say}
            />
          ) : (
            <EmptyState
              message={`No pay run counts in ${monthLabel(shown.month)} yet.`}
              action={
                <Button asChild className="h-11 rounded-lg px-5">
                  <Link href={shown.href({ month: shown.newest })}>
                    See {monthLabel(shown.newest)}
                  </Link>
                </Button>
              }
            />
          )}
        </>
      ) : null}

      {canPrepare && periods.length > 0 ? (
        <section
          aria-labelledby="prepare"
          className="flex flex-col gap-4 rounded-xl border border-line p-5"
        >
          <div className="flex flex-col gap-1">
            <h2 id="prepare" className="m-0 type-h3">
              Prepare a run
            </h2>
            <p className="m-0 text-sm text-fg-muted">
              The run pays approved timesheet days and approved leave, with the payroll rules in
              force on its pay date. You see the totals before anything is saved.
            </p>
          </div>
          <CreateRunForm
            periods={periods}
            today={ctx.today}
            late={latePeriodsText(
              periods,
              ctx.today,
              runs
                .filter((r) => r.kind === "regular" && ["released", "reversed"].includes(r.status))
                .map((r) => r.periodStart),
            )}
          />
        </section>
      ) : null}

      {canPrepare && offCyclePeriods.length > 0 && offCycleWorkers.length > 0 ? (
        <details
          data-testid="new-off-cycle"
          className="group flex flex-col gap-4 rounded-xl border border-line p-5"
        >
          <summary className="cursor-pointer list-none type-h3 marker:hidden">
            New off-cycle run
            <span className="mt-1 block font-sans text-sm font-normal text-fg-muted">
              {say(
                "A leaver's final pay, {a worker} the regular run missed, a correction or a one-off payment. It has its own payslips and bank file, and a different person approves it.",
              )}
            </span>
          </summary>
          <div className="mt-4">
            <OffCycleRunForm
              periods={offCyclePeriods}
              reasons={Object.entries(OFF_CYCLE_REASONS)
                .filter(([value]) => value !== "weekly")
                .map(([value, r]) => ({
                  value,
                  label: labelInWords(r.label, say),
                  hint: labelInWords(r.hint, say),
                }))}
              workers={offCycleWorkers}
              defaultPayDate={ctx.today}
            />
          </div>
        </details>
      ) : null}

      {canPrepare ? (
        <WeeklyPanel ctx={ctx} workers={offCycleWorkers} cycles={offCyclePeriods} />
      ) : null}

      {runs.length === 0 ? (
        <EmptyState
          message="No payroll runs yet. Approve timesheets to prepare the first run."
          action={
            canPrepare && periods.length > 0 ? (
              <Button asChild className="h-11 rounded-lg px-5">
                <Link href="#prepare">Prepare the first run</Link>
              </Button>
            ) : opens["/app/timesheets"] ? (
              <Button asChild className="h-11 rounded-lg px-5">
                <Link href="/app/timesheets">Approve timesheets</Link>
              </Button>
            ) : undefined
          }
          noAction="Roles that can neither prepare a run nor open Timesheets see the sentence only."
          help="first-payroll-run"
        />
      ) : (
        <section aria-labelledby="runs" className="flex min-w-0 flex-col gap-3">
          <div className="flex flex-col gap-1">
            <h2 id="runs" className="m-0 type-h3">
              Every run
            </h2>
            {shown ? <p className="m-0 text-sm text-fg-muted">{cycle}</p> : null}
          </div>
          {/* Slice U.2: tick runs to export them (totals in naira; owner, hr and finance only). */}
          <RowSelection
            rowIds={listed.map((r) => r.id)}
            matchingCount={listed.length}
            noun={{ one: "run", many: "runs" }}
          >
            <ListSelectionBar
              params={{ list: "payroll_runs" }}
              noun={{ one: "run", many: "runs" }}
            />
            <div className="relative overflow-x-auto rounded-xl border border-line">
              <table className="w-full border-collapse text-sm" aria-label="Payroll runs">
                <thead className="bg-surface">
                  <tr>
                    <th scope="col" className="w-10 px-4 py-2.5">
                      <SelectAllCheckbox label="Select all runs" />
                    </th>
                    <th
                      scope="col"
                      className="px-4 py-2.5 text-left font-semibold whitespace-nowrap"
                    >
                      Period
                    </th>
                    <th
                      scope="col"
                      className="px-4 py-2.5 text-left font-semibold whitespace-nowrap"
                    >
                      Pay date
                    </th>
                    <th scope="col" className="px-4 py-2.5 text-right font-semibold">
                      {say("{Workers}")}
                    </th>
                    <th
                      scope="col"
                      className="px-4 py-2.5 text-right font-semibold whitespace-nowrap"
                    >
                      Net pay
                    </th>
                    <th scope="col" className="px-4 py-2.5 text-left font-semibold">
                      Status
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {listed.map((r) => {
                    const reversal = r.kind === "reversal";
                    const status = r.discardedAt
                      ? ({ label: "Discarded", tone: "partial" } as const)
                      : (reversal ? REVERSAL_STATUS : RUN_STATUS)[r.status];
                    return (
                      <tr key={r.id} className={`border-t border-line ${selectableRowClass}`}>
                        <td className="px-4 py-3">
                          <RowCheckbox
                            rowId={r.id}
                            label={`Select ${reversal ? "reversal of " : ""}${runMonth(r.periodEnd)}`}
                          />
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <Link
                            href={`/app/payroll/${r.id}`}
                            className="inline-flex min-h-11 items-center font-semibold text-signal"
                          >
                            {reversal
                              ? `Reversal of ${runMonth(r.periodEnd)}`
                              : runMonth(r.periodEnd)}
                          </Link>
                          {r.kind === "off_cycle" ? (
                            <span
                              data-testid="off-cycle-label"
                              className="ml-2 rounded-sm border border-line px-1.5 py-0.5 text-xs font-medium"
                            >
                              Off-cycle
                            </span>
                          ) : null}
                          <span className="block text-xs text-fg-muted">
                            {formatLeaveRange(r.periodStart, r.periodEnd)}
                            {r.offCycleReason
                              ? ` · ${labelInWords(OFF_CYCLE_REASONS[r.offCycleReason].label, say)}`
                              : ""}
                          </span>
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">{formatDate(r.payDate)}</td>
                        <td className="px-4 py-3 text-right tabular-nums">
                          {r.totals.workerCount}
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums">
                          {/* A reversal's totals count negatively (slice 5.7a's sign convention). */}
                          {formatNaira(reversal ? -r.totals.netKobo : r.totals.netKobo, {
                            whole: true,
                          })}
                        </td>
                        <td className="px-4 py-3">
                          <Status tone={status.tone}>{status.label}</Status>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </RowSelection>
          {listed.length < runs.length ? (
            <p className="m-0 flex flex-wrap items-center gap-3 text-sm text-fg-muted">
              Showing the newest {listed.length} of {runs.length} runs.
              <Button asChild variant="outline" className="max-sm:h-11">
                <Link href={restHref} scroll={false}>
                  Show all runs
                </Link>
              </Button>
            </p>
          ) : null}
        </section>
      )}

      <CarriedPanel data={carried} />
    </>
  );
}

export default function Page({ searchParams }: PageProps<"/app/payroll">) {
  return (
    <RouteGate href="/app/payroll">
      <PayrollRunsPage searchParams={searchParams} />
    </RouteGate>
  );
}
