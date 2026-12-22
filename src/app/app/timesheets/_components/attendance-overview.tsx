import Link from "next/link";

import type { Column } from "@/components/data-table";
import { BarChart } from "@/components/dashboard/bar-chart";
import { ChartCard } from "@/components/dashboard/chart-card";
import { DetailTable } from "@/components/dashboard/detail-table";
import { LineChart } from "@/components/dashboard/line-chart";
import { NumberCards } from "@/components/dashboard/number-cards";
import { pickBars } from "@/lib/charts";
import { formatShortDay } from "@/lib/roster";
import {
  notMissedText,
  type AttendanceCounts,
  type AttendanceFigures,
  type SiteCounts,
} from "@/lib/timesheets/dashboard";
import type { Say } from "@/lib/words";
import type { UnknownReason } from "@/server/workforce/attendance-reasons";

/**
 * Slice 13.10: the number cards and the two charts at the top of /app/timesheets, and the same days
 * by site. Everything comes from one set of figures (src/lib/timesheets/dashboard.ts), worked out
 * from the days the reader may see. No pay.
 */

const NOT_SHOWN = "Not shown";
const WORKED = { one: "day worked", many: "days worked" };
const MISSED = { one: "missed shift", many: "missed shifts" };

const UNKNOWN_TEXT: Record<UnknownReason, string> = {
  leave:
    "Some shifts were decided or corrected before anyone's leave could be checked here, so a person on approved leave may still count as missed.",
  holiday: "Public holidays couldn't be checked, so a missed shift may have been on one.",
  off: "Who doesn't clock in couldn't be checked here, so one of them may still count as missed.",
};

const count = (n: number) => n.toLocaleString("en-NG");
const days = (n: number) => `${count(n)} ${n === 1 ? "day" : "days"}`;

export function AttendanceOverview({
  figures,
  range,
  cleanDays,
  hidden,
  notes,
  unknown,
  siteLabel,
  siteHref,
  say,
}: {
  figures: AttendanceFigures;
  /** "1 to 22 December 2026". */
  range: string;
  /** Days "Approve N clean" would take. */
  cleanDays: number;
  /** The filters need people this reader can't see: nothing may be counted. */
  hidden: boolean;
  notes: readonly { id: string; text: string }[];
  unknown: readonly UnknownReason[];
  siteLabel: (key: string) => string;
  siteHref: (key: string) => string;
  say: Say;
}) {
  const { total, byDay, bySite } = figures;
  const value = (n: number) => (hidden ? NOT_SHOWN : count(n));
  const note = (text: string) => (hidden ? undefined : text);
  const sites = bySite.map((s) => ({ ...s, label: siteLabel(s.key) }));
  const { bars, left } = pickBars(
    sites
      .filter((s) => s.missed > 0)
      .map((s) => ({ key: s.key, label: s.label, count: s.missed, href: siteHref(s.key) })),
  );
  const excused = notMissedText(figures.notMissed);
  const lines = [
    ...notes,
    ...(hidden
      ? []
      : [
          ...(excused ? [{ id: "not-missed", text: excused }] : []),
          ...unknown.map((u) => ({ id: `unknown-${u}`, text: UNKNOWN_TEXT[u] })),
        ]),
  ];
  const whyHidden = hidden ? "Not shown: your role can't see the people these filters need." : null;
  return (
    <>
      <NumberCards
        label={`Attendance, ${range}`}
        cards={[
          {
            id: "present",
            label: "Present",
            value: value(total.present),
            note: note(`of ${days(total.days)}`),
          },
          {
            id: "late",
            label: "Late",
            value: value(total.late),
            note: note("Among the days present"),
          },
          {
            id: "missed",
            label: "Missed",
            value: value(total.missed),
            note: note("No clock-in. Check before you decide."),
          },
          {
            id: "waiting",
            label: "Waiting for approval",
            value: value(total.waiting),
            note: note(cleanDays > 0 ? `${count(cleanDays)} clean` : "None are clean"),
          },
        ]}
      />
      {lines.length > 0 ? (
        <ul
          className="m-0 flex list-none flex-col gap-1 p-0 type-caption text-fg-muted"
          data-testid="attendance-notes"
        >
          {lines.map((l) => (
            <li key={l.id}>{l.text}</li>
          ))}
        </ul>
      ) : null}
      <div className="grid min-w-0 gap-4 lg:grid-cols-2">
        <ChartCard
          testId="chart-by-day"
          title="Present by day"
          subtitle={`${range}. A night shift counts on the day it starts.`}
          notShown={whyHidden}
          table={{
            head: ["Day", "Present"],
            rows: byDay.map((d) => ({
              key: d.date,
              cells: [formatShortDay(d.date), count(d.present)],
            })),
          }}
        >
          <LineChart
            label="Present by day"
            noun={WORKED}
            points={byDay.map((d) => ({
              key: d.date,
              label: formatShortDay(d.date),
              short: formatShortDay(d.date).replace(/^\S+ /, ""),
              count: d.present,
            }))}
          />
        </ChartCard>
        <ChartCard
          testId="chart-by-site"
          title={say("Missed by {site}")}
          subtitle={range}
          notShown={whyHidden ?? (total.missed === 0 ? "No missed shifts." : null)}
          table={{
            head: [say("{Site}"), "Missed"],
            rows: sites.map((s) => ({ key: s.key, cells: [s.label, count(s.missed)] })),
          }}
        >
          <BarChart label={say("Missed by {site}")} noun={MISSED} rows={bars} />
          {left > 0 ? (
            <p className="m-0 type-caption text-fg-muted">
              {left} more in &quot;Show as a table&quot;.
            </p>
          ) : null}
        </ChartCard>
      </div>
    </>
  );
}

type Row = Omit<SiteCounts, "key"> & { key: string; label: string };

/** The same days by site: a table, and a list on a phone. */
export function SiteAttendance({
  figures,
  siteLabel,
  siteHref,
  say,
}: {
  figures: AttendanceFigures;
  siteLabel: (key: string) => string;
  siteHref: (key: string) => string;
  say: Say;
}) {
  const rows: Row[] = [
    ...figures.bySite.map((s) => ({ ...s, label: siteLabel(s.key) })),
    { ...figures.total, key: "total", label: "Total" },
  ];
  const isTotal = (r: Row) => r.key === "total";
  const number = (key: keyof AttendanceCounts, header: string): Column<Row> => ({
    key,
    header,
    kind: "number",
    cell: (r) => <span className={isTotal(r) ? "font-semibold" : undefined}>{count(r[key])}</span>,
  });
  const name = (r: Row) =>
    isTotal(r) ? (
      <span className="font-semibold">Total</span>
    ) : (
      <Link href={siteHref(r.key)}>{r.label}</Link>
    );
  return (
    <DetailTable
      caption={say("Attendance by {site}")}
      listTestId="site-attendance-list"
      columns={[
        { key: "name", header: say("{Site}"), className: "whitespace-normal", cell: name },
        number("days", "Days"),
        number("present", "Present"),
        number("late", "Late"),
        number("missed", "Missed"),
        number("waiting", "Waiting for approval"),
      ]}
      rows={rows}
      getRowId={(r) => r.key}
      item={(r) => ({
        title: name(r),
        value: <span className="font-semibold tabular-nums">{count(r.missed)} missed</span>,
        detail: `${count(r.present)} present of ${days(r.days)} · ${count(r.late)} late · ${count(r.waiting)} waiting for approval`,
      })}
    />
  );
}
