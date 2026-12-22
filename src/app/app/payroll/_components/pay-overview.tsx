import Link from "next/link";

import type { Column } from "@/components/data-table";
import { BarChart } from "@/components/dashboard/bar-chart";
import { ChartCard } from "@/components/dashboard/chart-card";
import { DetailTable } from "@/components/dashboard/detail-table";
import { LineChart } from "@/components/dashboard/line-chart";
import { NumberCards, type NumberCard } from "@/components/dashboard/number-cards";
import { pickBars } from "@/lib/charts";
import { formatDate } from "@/lib/dates";
import { labelInWords } from "@/lib/label-words";
import { formatNaira } from "@/lib/money";
import {
  mainRunsText,
  payChange,
  peopleText,
  signedNaira,
  type Amounts,
  type DashboardRun,
  type MonthGap,
  type PayDashboard,
  type PayRow,
} from "@/lib/payroll/dashboard";
import { OFF_CYCLE_REASONS } from "@/lib/payroll/run-format";
import { monthLabel, type Month } from "@/lib/revenue/costs";
import { cn } from "@/lib/utils";
import type { Say } from "@/lib/words";

/** Lines under the cards before "and 3 more". */
const NOTES_SHOWN = 4;

/** "The main run", "Off-cycle run (Final pay for a leaver)". */
export function runWords(run: DashboardRun, say: Say): string {
  if (run.kind === "reversal") return "Reversal";
  return run.offCycleReason
    ? `Off-cycle run (${labelInWords(OFF_CYCLE_REASONS[run.offCycleReason].label, say)})`
    : "Main run";
}

const stateOf = (run: DashboardRun) =>
  run.status === "draft"
    ? run.needsRecalculation
      ? "is a draft and needs working out again"
      : "is a draft"
    : run.status === "review"
      ? "is waiting for approval"
      : "is approved and not released yet";

type Note = { key: string; text: React.ReactNode };

function gapNote(gap: MonthGap, month: Month, say: Say): Note {
  if (gap.kind === "no_main_run") {
    return {
      key: "no-main-run",
      text: gap.prepared
        ? `${monthLabel(month)}'s main run isn't worked out yet, so its pay isn't in these figures.`
        : `${monthLabel(month)} has no main run, only off-cycle pay.`,
    };
  }
  return {
    key: gap.run.id,
    text: (
      <>
        <RunLink run={gap.run} say={say} /> {stateOf(gap.run)}
        {gap.reversalWaiting ? ", and a reversal of it is waiting" : ""}, so its figures can still
        change.
      </>
    ),
  };
}

/** "Main run, paid 25 Dec 2026", so two runs of a kind are told apart. */
function RunLink({ run, say }: { run: DashboardRun; say: Say }) {
  return (
    <Link href={`/app/payroll/${run.id}`}>
      {runWords(run, say)}, pay date {formatDate(run.payDate)}
    </Link>
  );
}

const pension = (a: Amounts) => a.pensionEmployee + a.pensionEmployer;
const other = (a: Amounts) => a.nhf + a.otherDeductions;

function cardsOf(d: PayDashboard, thisMonth: Month): NumberCard[] {
  const { month } = d;
  const a = month.amounts;
  const hidden = month.broken.length > 0;
  const change = payChange(d, thisMonth);
  const notes = (...bits: (string | false)[]) => bits.filter(Boolean).join(" · ") || undefined;
  const est = month.estimate && "Estimate";
  return [
    {
      id: "total-pay",
      label: "Total pay",
      value: hidden ? "Not shown" : formatNaira(a.gross),
      note: hidden
        ? undefined
        : notes(est, "Before tax and deductions", `take-home ${formatNaira(a.net)}`),
    },
    {
      id: "people",
      label: month.estimate ? "People to pay" : "People paid",
      value: hidden ? "Not shown" : month.people.toLocaleString("en-NG"),
      note: hidden
        ? undefined
        : notes(
            est,
            month.nothingToTake > 0 && `${peopleText(month.nothingToTake)} more with no take-home`,
          ),
    },
    {
      id: "paye-pension",
      label: "PAYE and pension",
      value: hidden ? "Not shown" : formatNaira(a.paye + pension(a)),
      note: hidden
        ? undefined
        : notes(
            est,
            `PAYE ${formatNaira(a.paye)}`,
            `pension ${formatNaira(pension(a))}, includes the company's share of ${formatNaira(a.pensionEmployer)}, which isn't part of total pay`,
          ),
    },
    {
      id: "change",
      label: "Change from last month",
      value: change.kind === "change" ? signedNaira(change.kobo) : "Not compared",
      note:
        change.kind === "change"
          ? notes(change.estimate && "Estimate", change.text)
          : `${change.why}.`,
    },
  ];
}

/** The dashboard of the Pay staff page (slice 13.9): cards, two charts and every department. */
export function PayOverview({
  dashboard: d,
  thisMonth,
  department,
  departmentHref,
  moneyOverview,
  nested,
  unpaidRead,
  say,
}: {
  dashboard: PayDashboard;
  thisMonth: Month;
  /** The chosen department's name, or null. */
  department: string | null;
  departmentHref: (key: string) => string;
  /** The reader can open Money overview, so how the two fit is worth saying. */
  moneyOverview: boolean;
  /** The company has departments under others, so what a row counts is worth saying. */
  nested: boolean;
  /** False when who is still unpaid couldn't be read. */
  unpaidRead: boolean;
  say: Say;
}) {
  const { month, trend, departments } = d;
  const name = monthLabel(month.key);
  const broken = [...new Map(trend.flatMap((m) => m.broken).map((r) => [r.id, r])).values()];
  const hidden = month.broken.length > 0;
  const notes: Note[] = [
    ...(!hidden && month.mainRuns > 1
      ? [
          {
            key: "main-runs",
            text: `${name} has ${mainRunsText(month.mainRuns)}, because the pay calendar moved, so it holds more than one month's pay.`,
          },
        ]
      : []),
    ...(!hidden
      ? month.stillUnpaid.map((r) => ({
          key: `unpaid-${r.id}`,
          text: (
            <>
              Someone left out of the bank file counts here. <RunLink run={r} say={say} /> shows who
              is still waiting.
            </>
          ),
        }))
      : []),
    ...(!hidden && !unpaidRead && month.runs > 0
      ? [
          {
            key: "unpaid-not-read",
            text: "People left out of a bank file count here. Whether anyone is still waiting couldn't be read just now; the run shows it.",
          },
        ]
      : []),
    ...(hidden ? [] : month.gaps.map((g) => gapNote(g, month.key, say))),
    ...(month.reversed > 0
      ? [
          {
            key: "reversed",
            text: `${month.reversed} reversed ${month.reversed === 1 ? "run isn't" : "runs aren't"} counted.`,
          },
        ]
      : []),
  ];
  const more = notes.length - NOTES_SHOWN;
  const amount = (m: PayDashboard["month"]) =>
    m.broken.length > 0 ? null : m.runs === 0 ? 0n : m.amounts.gross;
  const { bars, left } = pickBars(
    departments.map((r) => ({
      key: r.key,
      label: r.label,
      kobo: r.amounts.gross,
      estimate: month.estimate,
      href: departmentHref(r.key),
    })),
  );
  const where = department ? `, ${department}` : "";
  return (
    <>
      <NumberCards cards={cardsOf(d, thisMonth)} label={`Pay in ${name}${where}`} />
      {broken.length > 0 ? (
        <div
          role="alert"
          data-testid="pay-not-equal"
          className="rounded-lg border border-foreground px-4 py-3 text-sm"
        >
          <p className="m-0 font-semibold">Some figures aren&apos;t shown</p>
          <ul className="m-0 mt-1 flex list-none flex-col gap-1 p-0">
            {broken.map((r) => (
              <li key={r.id}>
                The payslips on{" "}
                <Link href={`/app/payroll/${r.id}`}>
                  {monthLabel(`${r.periodEnd.slice(0, 7)}-01`)}: {runWords(r, say)}
                </Link>{" "}
                don&apos;t add up to the run&apos;s own totals, so{" "}
                {`${monthLabel(`${r.periodEnd.slice(0, 7)}-01`)}`} is left blank. If it was being
                worked out just now, open this page again. If not, contact Metalira support before
                paying from it.
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <ul
        data-testid="pay-notes"
        className="m-0 flex list-none flex-col gap-1 p-0 text-sm text-fg-muted"
      >
        {notes.slice(0, NOTES_SHOWN).map((n) => (
          <li key={n.key}>{n.text}</li>
        ))}
        {more > 0 ? <li>And {more} more. Every run is in the list below.</li> : null}
        <li>
          Departments are where people are today, so moving someone moves their past pay too. A run
          counts in the month its pay period ends in. People paid outside Metalira aren&apos;t
          counted.
        </li>
        {moneyOverview ? (
          <li data-testid="money-overview-fit">
            <Link href="/app/revenue">Money overview</Link> shows what {say("{staff}")} cost the
            company: this pay plus the company&apos;s own contributions, in the months the days were
            worked. So the two pages differ.
          </li>
        ) : null}
      </ul>

      <div className="grid min-w-0 gap-3 lg:grid-cols-2">
        <ChartCard
          testId="chart-by-month"
          title="Total pay by month"
          subtitle={`${trend.length === 1 ? name : `${trend.length} months to ${name}`}${where}`}
          table={{
            head: ["Month", "Total pay"],
            rows: trend.map((m) => ({
              key: m.key,
              cells: [
                monthLabel(m.key),
                m.broken.length > 0
                  ? "Not shown"
                  : m.runs === 0
                    ? "No pay run"
                    : `${formatNaira(m.amounts.gross)}${m.estimate ? " (estimate)" : ""}`,
              ],
            })),
          }}
        >
          <LineChart
            label="Total pay by month"
            points={trend.map((m) => ({
              key: m.key,
              label: monthLabel(m.key),
              short: monthLabel(m.key).slice(0, 3),
              kobo: amount(m),
              estimate: m.estimate,
            }))}
            estimateNote="Estimate: a run isn't released, or the main run isn't worked out yet"
          />
        </ChartCard>
        <ChartCard
          testId="chart-by-department"
          title="Total pay by department"
          subtitle={month.estimate ? `${name}, estimate` : name}
          notShown={
            hidden
              ? `Not shown: a run in ${name} doesn't add up.`
              : departments.length === 0
                ? `Nobody here has pay in ${name}.`
                : null
          }
          table={{
            head: ["Department", "Total pay"],
            rows: departments.map((r) => ({
              key: r.key,
              cells: [
                r.label,
                `${formatNaira(r.amounts.gross)}${month.estimate ? " (estimate)" : ""}`,
              ],
            })),
          }}
        >
          <BarChart label="Total pay by department" rows={bars} />
          {nested ? (
            <p className="m-0 type-caption text-fg-muted" data-testid="row-counts">
              Each department counts only the people placed directly in it. Open one to see it with
              those under it.
            </p>
          ) : null}
          {left > 0 ? (
            <p className="m-0 type-caption text-fg-muted">{left} more in the table below.</p>
          ) : null}
        </ChartCard>
      </div>

      {departments.length > 0 ? (
        <section aria-labelledby="every-department" className="flex min-w-0 flex-col gap-3">
          <h2 id="every-department" className="m-0 type-h3">
            Every department
            {month.estimate ? <span className="text-fg-muted">, estimate</span> : null}
          </h2>
          <Departments rows={departments} total={month} href={departmentHref} />
        </section>
      ) : null}
    </>
  );
}

type Listed = PayRow & { label: string; isTotal?: boolean };

function Departments({
  rows,
  total,
  href,
}: {
  rows: readonly (PayRow & { label: string })[];
  total: PayRow;
  href: (key: string) => string;
}) {
  const all: Listed[] = [...rows, { ...total, label: "Total", isTotal: true }];
  const money = (key: string, header: string, pick: (a: Amounts) => bigint): Column<Listed> => ({
    key,
    header,
    kind: "money",
    cell: (r) => (
      <span className={cn(r.isTotal && "font-semibold")}>{formatNaira(pick(r.amounts))}</span>
    ),
  });
  const name = (r: Listed) =>
    r.isTotal ? (
      <span className="font-semibold">Total</span>
    ) : (
      <Link href={href(r.key)} scroll={false}>
        {r.label}
      </Link>
    );
  return (
    <DetailTable
      caption="Pay by department"
      listTestId="pay-list"
      columns={[
        { key: "name", header: "Department", className: "whitespace-normal", cell: name },
        {
          key: "people",
          header: "People",
          kind: "number",
          cell: (r) => (
            <span className={cn(r.isTotal && "font-semibold")}>
              {r.people.toLocaleString("en-NG")}
            </span>
          ),
        },
        money("gross", "Total pay", (a) => a.gross),
        money("paye", "PAYE", (a) => a.paye),
        money("pension", "Pension deducted", (a) => a.pensionEmployee),
        money("other", "Other deductions", other),
        money("net", "Take-home", (a) => a.net),
        money("company-pension", "Company pension", (a) => a.pensionEmployer),
      ]}
      rows={all}
      getRowId={(r) => (r.isTotal ? "total" : r.key)}
      item={(r) => ({
        title: name(r),
        value: <span className="font-semibold tabular-nums">{formatNaira(r.amounts.gross)}</span>,
        detail: (
          <>
            {peopleText(r.people)} · PAYE {formatNaira(r.amounts.paye)} · pension deducted{" "}
            {formatNaira(r.amounts.pensionEmployee)} · other deductions{" "}
            {formatNaira(other(r.amounts))} · take-home {formatNaira(r.amounts.net)} · company
            pension {formatNaira(r.amounts.pensionEmployer)}
          </>
        ),
      })}
    />
  );
}
