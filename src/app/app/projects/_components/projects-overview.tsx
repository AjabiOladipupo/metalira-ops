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

function budgetCard(d: ProjectDashboard, hidden: readonly string[]): NumberCard {
  const b = d.budgetUsed;
  const card = (value: string, note: string) => ({
    id: "budget-used",
    label: "Budget used",
    value,
    note,
  });
  if (b.projects === 0) return card("No budgets yet", "Add a budget on a project's page");
  if (b.spend === null || b.percent === null) {
    return card(NOT_SHOWN, `Your role doesn't see ${inWords(hidden)}, so spend isn't added up`);
  }
  const sum = `${formatNaira(b.spend)} of ${formatNaira(b.budget)}`;
  const over =
    b.projectsOver === null || b.projectsOver === 0
      ? "No project is over its budget"
      : `${plural(b.projectsOver, "project is", "projects are")} over budget`;
  return card(
    `${count(Number(b.percent))}%`,
    b.over !== null && b.over > 0n
      ? `Over budget by ${formatNaira(b.over)}: ${sum}. ${over}`
      : `${sum}. ${over}`,
  );
}

/** The cards, what they leave out, and the two charts: one set of projects behind them all. */
export function ProjectsOverview({
  dashboard: d,
  tools,
  costsHref,
}: {
  dashboard: ProjectDashboard;
  tools: ProjectTools;
  /** Null when the reader can't open Costs. */
  costsHref: string | null;
}) {
  const advanced = tools === "advanced";
  const hidden = d.cost?.hidden ?? ["costs", "materials", "labour"];
  const which = d.covers === "open" ? "open" : PROJECT_STATUS_LABELS[d.covers].toLowerCase();
  const onlyOpen = d.covers === "open" ? null : "Only open projects count";
  const cards: NumberCard[] = [
    {
      id: "active",
      label: "Active projects",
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
      value: count(d.overdueTasks),
      note:
        onlyOpen ??
        `Due before today and not done${
          d.projectsWithOverdue > 0
            ? `, on ${plural(d.projectsWithOverdue, "project", "projects")}`
            : ""
        }`,
    },
    {
      id: "off-track",
      label: "Off track",
      value: count(d.offTrack),
      note:
        onlyOpen ?? (advanced ? "Past the end date, or a target off track" : "Past the end date"),
    },
    advanced
      ? budgetCard(d, hidden)
      : {
          id: "cost-so-far",
          label: "Cost so far",
          value: d.cost === null ? NOT_SHOWN : formatNaira(d.cost.total),
          note:
            d.cost === null
              ? "Your role doesn't see costs"
              : hidden.length > 0
                ? `Without ${inWords(hidden)}: your role doesn't see ${hidden.length === 1 ? "it" : "them"}`
                : "Costs, materials and labour on released payslips",
        },
  ];
  const b = d.budgetUsed;
  const notes = [
    advanced && b.projects > 0 && b.without > 0
      ? {
          id: "no-budget",
          text: `${plural(b.without, "project has", "projects have")} no approved budget, so ${b.without === 1 ? "it isn't" : "they aren't"} in Budget used.${
            b.withoutSpend !== null && b.withoutSpend !== 0n
              ? ` Spent there: ${formatNaira(b.withoutSpend)}.`
              : ""
          }`,
        }
      : null,
    advanced && d.linesWaiting > 0
      ? {
          id: "lines-waiting",
          text: `${plural(d.linesWaiting, "budget change waits", "budget changes wait")} for approval and ${d.linesWaiting === 1 ? "isn't" : "aren't"} counted.`,
        }
      : null,
    d.minutesWaiting > 0
      ? {
          id: "hours-waiting",
          text: `${formatMinutes(d.minutesWaiting)} of approved work isn't on a released payslip yet, so its pay isn't counted.`,
        }
      : null,
  ].filter((n) => n !== null);

  const taskTotal = TASK_COLUMNS.reduce((n, c) => n + d.tasks[c], 0);
  const period = `${which === "open" ? "Open" : PROJECT_STATUS_LABELS[d.covers as "done"]} projects, from their first day to the end of this month`;

  return (
    <>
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
        {advanced ? (
          <BudgetChart money={d.money} period={period} />
        ) : (
          <CostChart money={d.money} period={period} seen={d.cost !== null} costsHref={costsHref} />
        )}
        <ChartCard
          testId="chart-tasks"
          title="Tasks by status"
          subtitle={`On ${which} projects. Cancelled tasks are left out`}
          notShown={taskTotal === 0 ? `No tasks on ${which} projects here.` : null}
          table={{
            head: ["Status", "Tasks"],
            rows: TASK_COLUMNS.map((c) => ({
              key: c,
              cells: [TASK_STATUS_LABELS[c], count(d.tasks[c])],
            })),
          }}
        >
          <BarChart
            label="Tasks by status"
            noun={{ one: "task", many: "tasks" }}
            rows={TASK_COLUMNS.map((c) => ({
              key: c,
              label: TASK_STATUS_LABELS[c],
              count: d.tasks[c],
            }))}
          />
          {d.covers === "open" && d.overdueTasks > 0 ? (
            <p className="m-0 type-caption text-fg-muted">
              {plural(d.overdueTasks, "of these is", "of these are")} overdue.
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
  seen,
  costsHref,
}: {
  money: readonly ProjectMoney[];
  period: string;
  seen: boolean;
  costsHref: string | null;
}) {
  const { bars, left, rows } = costBars(money);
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
      subtitle={period}
      notShown={seen ? null : "Not shown: your role doesn't see costs."}
      table={{
        head: ["Project", "Cost so far"],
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
  tools,
}: {
  money: readonly ProjectMoney[];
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
      name: "Total",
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
