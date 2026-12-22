import Link from "next/link";

import type { Column } from "@/components/data-table";
import { BarChart } from "@/components/dashboard/bar-chart";
import { ChartCard } from "@/components/dashboard/chart-card";
import { DetailTable } from "@/components/dashboard/detail-table";
import { NumberCards, type NumberCard } from "@/components/dashboard/number-cards";
import { PairChart } from "@/components/dashboard/pair-chart";
import { formatNaira, formatNairaShort, sumKobo, type Kobo } from "@/lib/money";
import {
  TASK_COLUMNS,
  budgetBars,
  costBars,
  type ProjectDashboard,
  type ProjectMoney,
  type ProjectsMoney,
} from "@/lib/project-dashboard";
import { TASK_STATUS_LABELS } from "@/lib/project-tasks";
import { PROJECT_STATUS_LABELS, formatMinutes, type ProjectTools } from "@/lib/projects";

import { NOT_SHOWN } from "../../revenue/_components/figures";

const count = (n: number) => n.toLocaleString("en-NG");
const plural = (n: number, one: string, many: string) => `${count(n)} ${n === 1 ? one : many}`;
const shown = (v: Kobo | null) => (v === null ? NOT_SHOWN : formatNaira(v));
const href = (id: string) => `/app/projects/${id}`;

/** "costs and materials" */
const inWords = (parts: readonly string[]) =>
  parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;

const without = (hidden: readonly string[]) => `Without ${inWords(hidden)}`;
const coversWord = (covers: ProjectDashboard["covers"]) =>
  covers === "open" ? "open" : PROJECT_STATUS_LABELS[covers].toLowerCase();
const periodLine = (covers: ProjectDashboard["covers"]) =>
  `${covers === "open" ? "Open" : PROJECT_STATUS_LABELS[covers]} projects, from their first day to the end of this month`;

function budgetCard(m: ProjectsMoney): NumberCard {
  const b = m.budgetUsed;
  const card = (value: string, note: string) => ({
    id: "budget-used",
    label: "Budget used",
    value,
    note,
  });
  if (b.projects === 0) return card("No budgets yet", "Add a budget on a project's page");
  if (b.spend === null || b.percent === null) {
    const hidden = m.cost?.hidden ?? ["costs", "materials", "labour"];
    return card(NOT_SHOWN, `Your role doesn't see ${inWords(hidden)}, so spend isn't added up`);
  }
  const sum = `${formatNaira(b.spend)} of ${formatNaira(b.budget)}`;
  const over =
    b.projectsOver === null || b.projectsOver === 0
      ? "No project is over its budget"
      : `${plural(b.projectsOver, "project is", "projects are")} over budget`;
  return card(
    b.percent,
    b.over !== null && b.over > 0n
      ? `Over budget by ${formatNaira(b.over)}: ${sum}. ${over}`
      : `${sum}. ${over}`,
  );
}

function costCard(m: ProjectsMoney): NumberCard {
  const card = (value: string, note: string) => ({
    id: "cost-so-far",
    label: "Cost so far",
    value,
    note,
  });
  if (m.cost === null) return card(NOT_SHOWN, "Your role doesn't see costs");
  const { total, hidden } = m.cost;
  return card(
    formatNaira(total),
    hidden.length > 0
      ? `${without(hidden)}: your role doesn't see ${hidden.length === 1 ? "it" : "them"}`
      : "Costs, materials and labour on released payslips",
  );
}

/** What couldn't be read, in one line: no figure is guessed. Nothing when it all was. */
export function FiguresNotRead({
  money,
  tasks,
  notNarrowed,
}: {
  /** True: that part's read failed. */
  money: boolean;
  tasks: boolean;
  notNarrowed: "mine" | "overdue" | null;
}) {
  if (!money && !tasks) return null;
  const what =
    money && tasks
      ? "The money and the tasks couldn't be read, so none are shown."
      : money
        ? "The money couldn't be read, so none is shown. Tasks and dates aren't affected."
        : "The tasks couldn't be read, so none are counted. The money isn't affected.";
  const list = notNarrowed
    ? ` The list isn't narrowed to ${notNarrowed === "mine" ? "your" : "overdue"} projects either.`
    : "";
  return (
    <p role="status" className="m-0 text-sm" data-testid="figures-failed">
      {`${what}${list} Reload the page to try again.`}
    </p>
  );
}

const NOT_READ = "Not read";

/**
 * The cards, what they leave out, and the two charts: one set of projects behind them all. The
 * money is a slower read than the tasks, so it may still be on its way, or have failed, alone.
 */
export function ProjectsOverview({
  dashboard: d,
  reading = false,
  notNarrowed,
  tools,
  costsHref,
}: {
  dashboard: ProjectDashboard;
  /** The money is still being read; with none and not reading, its read failed. */
  reading?: boolean;
  notNarrowed: "mine" | "overdue" | null;
  tools: ProjectTools;
  /** Null when the reader can't open Costs. */
  costsHref: string | null;
}) {
  const advanced = tools === "advanced";
  const which = coversWord(d.covers);
  const onlyOpen = d.covers === "open" ? null : "Only open projects count";
  const { money, work } = d;
  const noMoney = reading ? "Reading the money…" : "The money couldn't be read.";
  const cards: NumberCard[] = [
    {
      id: "open",
      label: "Open projects",
      value: count(d.active),
      note:
        onlyOpen ??
        (d.active === 0
          ? "None planned, active or on hold"
          : d.byStatus
              .map((s) => `${count(s.count)} ${PROJECT_STATUS_LABELS[s.status].toLowerCase()}`)
              .join(", ")),
    },
    {
      id: "overdue-tasks",
      label: "Overdue tasks",
      value: work ? count(work.overdueTasks) : NOT_READ,
      note:
        onlyOpen ??
        `Due before today and not done${
          work && work.projectsWithOverdue > 0
            ? `, on ${plural(work.projectsWithOverdue, "project", "projects")}`
            : ""
        }`,
    },
    {
      id: "off-track",
      label: "Off track",
      value: d.offTrack === null ? NOT_READ : count(d.offTrack),
      note:
        onlyOpen ?? (advanced ? "Past the end date, or a target off track" : "Past the end date"),
    },
    money
      ? advanced
        ? budgetCard(money)
        : costCard(money)
      : {
          id: advanced ? "budget-used" : "cost-so-far",
          label: advanced ? "Budget used" : "Cost so far",
          value: reading ? "Reading…" : NOT_READ,
          note: noMoney,
        },
  ];
  const b = money?.budgetUsed;
  const notes = [
    advanced && b && b.projects > 0 && b.without > 0
      ? {
          id: "no-budget",
          text: `${plural(b.without, "project has", "projects have")} no approved budget, so ${b.without === 1 ? "it isn't" : "they aren't"} in Budget used.${
            b.withoutSpend !== null && b.withoutSpend !== 0n
              ? ` Spent there: ${formatNaira(b.withoutSpend)}.`
              : ""
          }`,
        }
      : null,
    advanced && money && money.linesWaiting > 0
      ? {
          id: "lines-waiting",
          text: `${plural(money.linesWaiting, "budget change waits", "budget changes wait")} for approval and ${money.linesWaiting === 1 ? "isn't" : "aren't"} counted.`,
        }
      : null,
    money && money.minutesWaiting > 0
      ? {
          id: "hours-waiting",
          text: `${formatMinutes(money.minutesWaiting)} of approved work isn't on a released payslip yet, so its pay isn't counted.`,
        }
      : null,
    money?.labourSeen
      ? { id: "other-days", text: "Pay for days not on a project isn't here." }
      : null,
  ].filter((n) => n !== null);

  const taskTotal = work ? TASK_COLUMNS.reduce((n, c) => n + work.tasks[c], 0) : 0;

  return (
    <>
      <FiguresNotRead money={!money && !reading} tasks={!work} notNarrowed={notNarrowed} />
      <NumberCards cards={cards} label="Projects in numbers" />
      {notes.length > 0 ? (
        <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm text-fg-muted">
          {notes.map((n) => (
            <li key={n.id} data-testid={`note-${n.id}`}>
              {n.text}
            </li>
          ))}
        </ul>
      ) : null}
      <div className="grid min-w-0 gap-3 lg:grid-cols-2">
        {!money ? (
          <ChartCard
            testId={advanced ? "chart-budget" : "chart-cost"}
            title={advanced ? "Budget against spend" : "Cost so far by project"}
            subtitle={periodLine(d.covers)}
            notShown={noMoney}
            table={{ head: ["Project", "Spent"], rows: [] }}
          >
            {null}
          </ChartCard>
        ) : advanced ? (
          <BudgetChart money={money.projects} period={periodLine(d.covers)} />
        ) : (
          <CostChart money={money} period={periodLine(d.covers)} costsHref={costsHref} />
        )}
        <ChartCard
          testId="chart-tasks"
          title="Tasks by status"
          subtitle={`On ${which} projects. Cancelled tasks are left out`}
          notShown={
            !work
              ? "The tasks couldn't be read."
              : taskTotal === 0
                ? `No tasks on ${which} projects here.`
                : null
          }
          table={{
            head: ["Status", "Tasks"],
            rows: TASK_COLUMNS.map((c) => ({
              key: c,
              cells: [TASK_STATUS_LABELS[c], count(work?.tasks[c] ?? 0)],
            })),
          }}
        >
          <BarChart
            label="Tasks by status"
            noun={{ one: "task", many: "tasks" }}
            rows={TASK_COLUMNS.map((c) => ({
              key: c,
              label: TASK_STATUS_LABELS[c],
              count: work?.tasks[c] ?? 0,
            }))}
          />
          {d.covers === "open" && work && work.overdueTasks > 0 ? (
            <p className="m-0 type-caption text-fg-muted">
              {plural(work.overdueTasks, "of these is", "of these are")} overdue.
            </p>
          ) : null}
        </ChartCard>
      </div>
    </>
  );
}

function BudgetChart({ money, period }: { money: readonly ProjectMoney[]; period: string }) {
  const { bars, left, rows } = budgetBars(money);
  return (
    <ChartCard
      testId="chart-budget"
      title="Budget against spend"
      subtitle={period}
      notShown={rows.length === 0 ? "No project here has an approved budget." : null}
      table={{
        head: ["Project", "Budget", "Spent"],
        rows: rows.map((m) => ({
          key: m.id,
          cells: [m.name, shown(m.budget), shown(m.spend)],
        })),
      }}
    >
      <PairChart
        label="Budget against spend by project"
        names={["Budget", "Spent"]}
        rows={bars.map((m) => ({
          key: m.id,
          label: m.name,
          href: href(m.id),
          first: m.budget,
          second: m.spend,
          flag: m.over !== null && m.over > 0n ? `▼ Over by ${formatNairaShort(m.over)}` : null,
        }))}
      />
      {left > 0 ? (
        <p className="m-0 type-caption text-fg-muted">{count(left)} more in the table below.</p>
      ) : null}
    </ChartCard>
  );
}

function CostChart({
  money,
  period,
  costsHref,
}: {
  money: ProjectsMoney;
  period: string;
  costsHref: string | null;
}) {
  const { bars, left, rows } = costBars(money.projects);
  const seen = money.cost !== null;
  const hidden = money.cost?.hidden ?? [];
  const partly = seen && hidden.length > 0;
  if (seen && rows.length === 0) {
    return (
      <p className="m-0 self-start text-sm text-fg-muted" data-testid="no-costs-yet">
        No costs on these projects yet.{" "}
        {costsHref ? <Link href={costsHref}>Log a cost and choose its project</Link> : null}
      </p>
    );
  }
  return (
    <ChartCard
      testId="chart-cost"
      title="Cost so far by project"
      // A part the role doesn't see is named here and in the table, as on the card.
      subtitle={partly ? `${period}. ${without(hidden)}` : period}
      notShown={seen ? null : "Not shown: your role doesn't see costs."}
      table={{
        head: ["Project", partly ? `Cost so far, without ${inWords(hidden)}` : "Cost so far"],
        rows: rows.map((r) => ({ key: r.key, cells: [r.label, formatNaira(r.kobo)] })),
      }}
    >
      <BarChart
        label="Cost so far by project"
        rows={bars.map((r) => ({ ...r, href: href(r.key) }))}
      />
      {left > 0 ? (
        <p className="m-0 type-caption text-fg-muted">{count(left)} more in the table below.</p>
      ) : null}
    </ChartCard>
  );
}

type BreakdownRow = Omit<ProjectMoney, "over" | "id"> & { id: string | null };

const total = (values: readonly (Kobo | null)[]): Kobo | null =>
  values.some((v) => v === null) ? null : sumKobo(values.map((v) => v ?? 0n));

/** Every project's money part by part, closed until asked for: what a role sees, part by part. */
export function ProjectsBreakdown({
  money,
  covers,
  tools,
}: {
  money: readonly ProjectMoney[];
  covers: ProjectDashboard["covers"];
  tools: ProjectTools;
}) {
  const advanced = tools === "advanced";
  const rows: BreakdownRow[] = money.filter(
    (m) =>
      (advanced && m.budget !== null) ||
      [m.costs, m.materials, m.labour].some((v) => v !== null && v !== 0n),
  );
  if (rows.length === 0) return null;
  const all: BreakdownRow[] = [
    ...rows,
    {
      id: null,
      name: `Total, ${coversWord(covers)} projects`,
      budget: sumKobo(rows.map((r) => r.budget ?? 0n)),
      costs: total(rows.map((r) => r.costs)),
      materials: total(rows.map((r) => r.materials)),
      labour: total(rows.map((r) => r.labour)),
      spend: total(rows.map((r) => r.spend)),
    },
  ];
  const budgetOf = (r: BreakdownRow) => (r.budget === null ? "No budget" : formatNaira(r.budget));
  const name = (r: BreakdownRow) =>
    r.id === null ? <strong>{r.name}</strong> : <Link href={href(r.id)}>{r.name}</Link>;
  const columns: Column<BreakdownRow>[] = [
    { key: "name", header: "Project", cell: name },
    { key: "costs", header: "Costs", kind: "money", cell: (r) => shown(r.costs) },
    { key: "materials", header: "Materials", kind: "money", cell: (r) => shown(r.materials) },
    { key: "labour", header: "Labour", kind: "money", cell: (r) => shown(r.labour) },
    { key: "spend", header: "Spent in all", kind: "money", cell: (r) => shown(r.spend) },
    ...(advanced
      ? [
          {
            key: "budget",
            header: "Budget",
            kind: "money",
            cell: budgetOf,
          } satisfies Column<BreakdownRow>,
        ]
      : []),
  ];
  return (
    <details
      data-testid="full-breakdown"
      data-no-fx=""
      className="min-w-0 rounded-lg border border-line bg-background"
    >
      <summary className="cursor-pointer px-4 py-3.5 font-semibold">Show full breakdown</summary>
      <div className="flex min-w-0 flex-col gap-3 border-t border-line p-4">
        <p className="m-0 type-caption text-fg-muted">{periodLine(covers)}</p>
        <DetailTable
          caption="What each project has cost so far"
          columns={columns}
          rows={all}
          getRowId={(r) => r.id ?? "total"}
          item={(r) => ({
            title: name(r),
            value: shown(r.spend),
            detail: `Costs ${shown(r.costs)}. Materials ${shown(r.materials)}. Labour ${shown(r.labour)}.${
              advanced ? ` Budget: ${budgetOf(r)}.` : ""
            }`,
          })}
          listTestId="breakdown-list"
        />
      </div>
    </details>
  );
}
