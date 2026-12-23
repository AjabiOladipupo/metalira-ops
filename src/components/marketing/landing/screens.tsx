import { BarChart } from "@/components/dashboard/bar-chart";
import { LineChart } from "@/components/dashboard/line-chart";
import { Status, StatusDot } from "@/components/status";
import { formatNaira, formatNairaShort, type Kobo } from "@/lib/money";
import { cn } from "@/lib/utils";

import { Glyph } from "./glyph";
import {
  BILLED_BEFORE,
  INVOICES,
  LAST_RUN,
  LEFT_OVER_BY_MONTH,
  leftOver,
  MONTH,
  outstanding,
  OVERDUE,
  OWED,
  PAY_DIFFERENCE,
  PAY_RUN,
  RECEIVED,
  SITES,
  TO_BILL,
  type SampleInvoice,
} from "./sample";

/**
 * The app's screens as pictures (slice LP.4): the layout, words and number formats of the pages in
 * src/app/app, with the figures of src/components/marketing/landing/sample.ts. The charts are the
 * app's own components. Keep each in step with its page: a visitor who signs up must recognise it.
 * Every screen is `inert` (a picture has nothing to press) with a sentence for screen readers.
 */
export function Screen({
  describe,
  className,
  children,
}: {
  describe: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <>
      <p className="sr-only">{describe}</p>
      <div inert className={cn("flex flex-col gap-4 p-4 @2xl:gap-5 @2xl:p-7", className)}>
        {children}
      </div>
    </>
  );
}

export function PageTitle({
  title,
  headline,
  children,
}: {
  title: string;
  headline?: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="font-display text-[26px] leading-[1.1] font-bold tracking-[-0.02em] @2xl:text-[29px]">
        {title}
      </span>
      {headline ? (
        <span className="font-display text-[19px] leading-tight font-medium @2xl:text-[21px]">
          {headline}
        </span>
      ) : null}
      {children ? <span className="text-[14px] text-fg-muted">{children}</span> : null}
    </div>
  );
}

export function SectionTabs({ items, current }: { items: readonly string[]; current: string }) {
  return (
    <div className="-mt-1 flex gap-5 overflow-hidden border-b border-line text-[13px] font-medium">
      {items.map((item) => (
        <span
          key={item}
          className={cn(
            "-mb-px shrink-0 border-b-2 pb-2 whitespace-nowrap",
            item === current ? "border-foreground" : "border-transparent text-fg-muted",
          )}
        >
          {item}
        </span>
      ))}
    </div>
  );
}

export function Btn({
  children,
  primary = false,
  className,
}: {
  children: React.ReactNode;
  primary?: boolean;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex h-9 shrink-0 items-center justify-center rounded-lg border px-3.5 text-[13px] font-medium whitespace-nowrap",
        primary ? "border-foreground bg-foreground text-background" : "border-line",
        className,
      )}
    >
      {children}
    </span>
  );
}

export function Filters({ first, others }: { first?: string; others: readonly string[] }) {
  return (
    <div className="flex gap-2 overflow-hidden rounded-full border border-line p-1.5 text-[13px] font-medium">
      {first ? (
        <span className="flex h-9 shrink-0 items-center gap-2 rounded-full bg-foreground px-4 text-background">
          {first}
          <Glyph name="down" className="size-3.5" />
        </span>
      ) : null}
      {others.map((text) => (
        <span
          key={text}
          className="flex h-9 shrink-0 items-center gap-2 rounded-full border border-line px-4"
        >
          {text}
          <Glyph name="down" className="size-3.5" />
        </span>
      ))}
    </div>
  );
}

export function Cards({ cards }: { cards: readonly { label: string; value: string; note: string }[] }) {
  const longest = Math.max(...cards.map((c) => c.value.length));
  return (
    <div className="grid grid-cols-2 gap-2.5 @2xl:grid-cols-4">
      {cards.map((c, i) => (
        <div
          key={c.label}
          className={cn(
            "@container flex min-w-0 flex-col gap-1 rounded-lg border p-3.5",
            i === 0 ? "border-foreground bg-foreground text-background" : "border-line",
            (i === 0 || i === cards.length - 1) && "col-span-2 @2xl:col-span-1",
          )}
        >
          <span className={cn("text-[13px]", i === 0 ? "opacity-80" : "text-fg-muted")}>
            {c.label}
          </span>
          <span
            className="font-display font-bold whitespace-nowrap tabular-nums"
            style={{ fontSize: `clamp(15px, ${Math.floor(150 / longest)}cqi, 25px)` }}
          >
            {c.value}
          </span>
          <span className={cn("text-[12px] leading-snug", i === 0 ? "opacity-80" : "text-fg-muted")}>
            {c.note}
          </span>
        </div>
      ))}
    </div>
  );
}

export const label = "font-display text-[11px] font-medium tracking-[0.06em] uppercase text-fg-muted";

/* ---------------------------------------------------------------------- Home */

const TODAY: readonly [count: number, title: string, sentence: string, action: string][] = [
  [1, "Payroll to approve", "1 payroll run waiting for approval.", "Review payroll"],
  [6, "Timesheets", "6 timesheet days waiting for your decision.", "Review days"],
  [2, "Leave", "2 leave requests for you to decide.", "Decide leave"],
  [
    3,
    "Payments to match",
    `${formatNaira(845_000_000n, { whole: true })} · 3 payments into your bank account to match to invoices.`,
    "Match payments",
  ],
  [
    OVERDUE.count,
    "Overdue invoices",
    `${formatNaira(OVERDUE.kobo, { whole: true })} · ${OVERDUE.count} invoice · oldest 1–30 days`,
    "See who owes",
  ],
  [4, "Ready to bill", "4 invoices ready to make from approved work.", "Bill the work"],
];

/** What waits for a person, as Home lists it. */
export function TodayRows() {
  return (
    <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
      {TODAY.map(([count, title, sentence, action]) => (
        <li
          key={title}
          className="flex flex-col gap-3 rounded-xl border border-line px-4 py-3 @2xl:flex-row @2xl:items-center"
        >
          <span className="flex min-w-0 flex-1 items-center gap-4">
            <span className="w-8 shrink-0 text-center font-display text-[22px] leading-none font-semibold tabular-nums">
              {count}
            </span>
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="text-[14px] font-semibold">{title}</span>
              <span className="text-[13px] text-fg-muted tabular-nums">{sentence}</span>
            </span>
          </span>
          <Btn className="@2xl:w-auto">{action}</Btn>
        </li>
      ))}
    </ul>
  );
}

export function HomeScreen() {
  return (
    <Screen describe="Home: a list of what needs you today, each with a count and one button. One payroll run to approve, 6 timesheet days, 2 leave requests, 3 payments to match, 1 overdue invoice and 4 invoices ready to bill.">
      <PageTitle title="Home">Shifts, approvals and money that need you today.</PageTitle>
      <span className="-mb-1.5 font-display text-[18px] font-medium">Needs you today</span>
      <TodayRows />
    </Screen>
  );
}

/* ---------------------------------------------------------------------- Rota */

type Cell = string | { away: string } | null;
const DAYS = ["Mon 23", "Tue 24", "Wed 25", "Thu 26", "Fri 27", "Sat 28", "Sun 29"] as const;
const repeat = (name: string, n: number): string[] => Array.from({ length: n }, () => name);
const POSTS: readonly { post: string; hours: string; cells: readonly Cell[] }[] = [
  {
    post: "Front gate",
    hours: "07:00–19:00",
    cells: [...repeat("Yusuf L.", 5), "Sunday A.", "Sunday A."],
  },
  {
    post: "Reception",
    hours: "08:00–17:00",
    cells: [...repeat("Ada O.", 3), { away: "Ada O." }, "Bola K.", "Bola K.", null],
  },
  { post: "Stores", hours: "08:00–17:00", cells: [...repeat("Grace U.", 6), null] },
  {
    post: "Night gate",
    hours: "19:00–07:00",
    cells: [...repeat("Emeka N.", 5), "", "Tunde A."],
  },
];
/** An empty name is an uncovered place; so is one approved leave took. */
const uncovered = (cell: Cell) => cell !== null && (cell === "" || typeof cell === "object");
const required = POSTS.flatMap((p) => p.cells).filter((c) => c !== null).length;
const open = POSTS.flatMap((p) => p.cells).filter(uncovered).length;

function RotaCell({ cell }: { cell: Cell }) {
  const chip = "flex min-h-9 w-full items-center rounded-[4px] px-2 text-[12px] font-medium whitespace-nowrap";
  if (cell === null) return <span className="block py-2 text-[12px] text-fg-muted">Not staffed</span>;
  return (
    <span className="flex flex-col gap-1">
      {typeof cell === "object" ? (
        <span
          className={cn(chip, "justify-between gap-1 border border-line px-1.5 text-fg-muted")}
        >
          <span className="truncate text-[11px] line-through">{cell.away}</span>
          <span className="shrink-0 text-[10px] font-semibold text-foreground">On leave</span>
        </span>
      ) : null}
      {uncovered(cell) ? (
        <span className={cn(chip, "border-[1.5px] border-dashed border-foreground font-semibold")}>
          Uncovered
        </span>
      ) : (
        <span className={cn(chip, "bg-surface")}>{cell as string}</span>
      )}
    </span>
  );
}

function dayCounts(day: number) {
  const cells = POSTS.map((p) => p.cells[day] ?? null).filter((c) => c !== null);
  return { required: cells.length, scheduled: cells.filter((c) => !uncovered(c)).length };
}

export function RotaScreen() {
  const phoneDay = 3;
  return (
    <Screen
      describe={`Rota for the Yaba office, week of 23 November 2026: four posts by seven days, ${required - open} of ${required} shifts covered. Thursday's reception is uncovered because Ada is on leave, and Saturday's night gate has nobody yet.`}
    >
      <SectionTabs items={["Rota", "Live attendance", "Timesheets"]} current="Rota" />
      <div className="flex flex-wrap items-center gap-2">
        <Btn className="gap-3 @max-2xl:gap-1.5 @max-2xl:px-3">
          Yaba office <Glyph name="down" className="size-3.5" />
        </Btn>
        <Btn className="w-9 px-0">‹</Btn>
        <Btn className="w-9 px-0">›</Btn>
        <Btn className="ml-auto hidden @2xl:inline-flex">Copy last week</Btn>
        <Btn primary className="@max-2xl:ml-auto @max-2xl:px-3">
          Publish rota
        </Btn>
      </div>
      <div className="flex flex-col gap-1">
        <span className={label}>Yaba office · Office</span>
        <PageTitle title="Rota" headline="Week of 23 Nov 2026">
          {required - open} of {required} shifts covered · {open} open
        </PageTitle>
      </div>
      <span className="-mt-1.5 flex flex-wrap items-center gap-x-2 text-[13px]">
        <StatusDot tone="partial" />
        Published · version 2 · 20 Nov 16:40
        <span className="text-fg-muted">· Changes for 2 workers not published yet</span>
      </span>
      <div className="hidden overflow-hidden rounded-xl border border-line @min-[46rem]:block">
        <table className="w-full table-fixed border-collapse text-left">
          <thead>
            <tr className="bg-surface align-top">
              <th className={cn(label, "w-[112px] border-b border-line p-2.5")}>Post</th>
              {DAYS.map((day, i) => {
                const c = dayCounts(i);
                const short = c.scheduled < c.required;
                return (
                  <th key={day} className="border-b border-l border-line p-2 font-normal">
                    <span className="block text-[13px] font-semibold">
                      {day.slice(0, 3)}{" "}
                      <span className="font-normal text-fg-muted">{day.slice(4)}</span>
                    </span>
                    <span
                      className={cn(
                        "mt-0.5 flex items-start gap-1.5 text-[11px] leading-snug tabular-nums [&>span]:mt-[3px]",
                        short && "font-semibold",
                      )}
                    >
                      <StatusDot tone={short ? "pending" : "done"} />
                      Required {c.required} · Scheduled {c.scheduled}
                    </span>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {POSTS.map((p) => (
              <tr key={p.post} className="align-top [&:last-child>*]:border-b-0">
                <th className="border-b border-line p-2.5 font-normal">
                  <span className="block text-[13px] font-semibold">{p.post}</span>
                  <span className="block text-[11px] text-fg-muted tabular-nums">{p.hours}</span>
                </th>
                {p.cells.map((cell, i) => (
                  <td key={DAYS[i]} className="border-b border-l border-line p-1.5">
                    <RotaCell cell={cell} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {/* One day at a time on a phone, as the app does. */}
      <div className="flex flex-col gap-2.5 @min-[46rem]:hidden">
        <div className="grid grid-cols-7 gap-1">
          {DAYS.map((day, i) => {
            const c = dayCounts(i);
            return (
              <span
                key={day}
                className={cn(
                  "flex h-14 flex-col items-center justify-center gap-0.5 rounded-lg border text-[12px]",
                  i === phoneDay ? "border-foreground bg-surface font-semibold" : "border-line",
                )}
              >
                {day.slice(0, 3)}
                <span className="tabular-nums">{day.slice(4)}</span>
                <StatusDot tone={c.scheduled < c.required ? "pending" : "done"} />
              </span>
            );
          })}
        </div>
        {POSTS.map((p) => (
          <div key={p.post} className="flex flex-col gap-2 rounded-xl border border-line p-3">
            <span className="flex justify-between text-[13px] font-semibold">
              {p.post}
              <span className="font-normal text-fg-muted tabular-nums">{p.hours}</span>
            </span>
            <RotaCell cell={p.cells[phoneDay] ?? null} />
          </div>
        ))}
      </div>
    </Screen>
  );
}

/* ------------------------------------------------------------ Live attendance */

export const ATTENDANCE_TILES = [
  ["On site", 47],
  ["Late", 2],
  ["No-show", 1],
  ["Starting in 2 h", 6],
  ["Clocked out", 4],
] as const;
const LATE = [
  ["Tunde Adeyemi", "PGS-0031", "Apapa Warehouse · Loading bay", "07:00–19:00"],
  ["Amina Yusuf", "PGS-0058", "Ikeja Retail Park · Reception", "07:00–16:00"],
] as const;
const BY_SITE = [
  ["Apapa Warehouse", 16, 15, 1, 0, "2 min ago"],
  ["Lekki Estate", 14, 13, 0, 1, "Just now"],
  ["Ikeja Retail Park", 11, 10, 1, 0, "4 min ago · 2 sent late today"],
  ["Tin Can Yard", 8, 8, 0, 0, "6 min ago"],
  ["Yaba office", 1, 1, 0, 0, "24 min ago"],
] as const;

/** The people who are late now, each with Call and Send replacement. */
export function LateRows() {
  return (
    <div className="flex flex-col gap-2.5 @2xl:gap-0 @2xl:rounded-xl @2xl:border @2xl:border-line">
      {LATE.map(([name, id, place, shift]) => (
        <div
          key={id}
          className="flex flex-col gap-2 rounded-xl border border-line p-3.5 text-[13px] @2xl:grid @2xl:grid-cols-[1.1fr_1.7fr_0.8fr_0.8fr_auto] @2xl:items-center @2xl:gap-3 @2xl:rounded-none @2xl:border-0 @2xl:border-b @2xl:px-3.5 @2xl:py-2.5 @2xl:last:border-b-0"
        >
          <span className="font-semibold">
            {name}
            <span className="block text-[12px] font-normal text-fg-muted">{id}</span>
          </span>
          <span>{place}</span>
          <span className="text-fg-muted tabular-nums">{shift}</span>
          <Status tone="action" className="text-[13px]">
            Late 22 min
          </Status>
          <span className="flex gap-2">
            <Btn>Call</Btn>
            <Btn className="border-foreground">Send replacement</Btn>
          </span>
        </div>
      ))}
    </div>
  );
}

export function AttendanceScreen() {
  return (
    <Screen describe="Live attendance at 07:22: 47 people on site, 2 late, 1 no-show, 6 starting in the next 2 hours and 4 clocked out. The two late people are listed with buttons to call them or send a replacement, then a count for each site.">
      <SectionTabs items={["Rota", "Live attendance", "Timesheets"]} current="Live attendance" />
      <div className="flex items-center justify-between gap-3">
        <span className={label}>Live · updated 07:22</span>
        <Btn className="gap-4">
          All sites <Glyph name="down" className="size-3.5" />
        </Btn>
      </div>
      <PageTitle title="Live attendance" headline="50 on shift now">
        5 sites · 2 clock-ins and outs sent late today
      </PageTitle>
      <div className="grid grid-cols-2 gap-2.5 @2xl:grid-cols-5">
        {ATTENDANCE_TILES.map(([name, count]) => (
          <div
            key={name}
            className={cn(
              "flex flex-col gap-1 rounded-xl border px-3.5 py-3",
              name === "Late" ? "border-foreground bg-foreground text-background" : "border-line",
            )}
          >
            <span className="font-display text-[11px] font-medium tracking-[0.06em] uppercase">
              {name}
            </span>
            <span className="font-display text-[26px] leading-tight font-bold tabular-nums">
              {count}
            </span>
          </div>
        ))}
      </div>
      <span className="-mb-1.5 font-display text-[19px] font-medium">Late now (2)</span>
      <LateRows />
      <table className="hidden w-full border-collapse text-[13px] @2xl:table">
        <thead>
          <tr className="text-left [&>*]:border-b [&>*]:border-line [&>*]:py-2 [&>*]:font-semibold">
            <th>By site</th>
            {["On the rota now", "On site", "Late", "No-show"].map((h) => (
              <th key={h} className="text-right">
                {h}
              </th>
            ))}
            <th className="pl-8">Last sync</th>
          </tr>
        </thead>
        <tbody>
          {BY_SITE.map(([site, ...cells]) => (
            <tr key={site} className="[&>*]:border-b [&>*]:border-line [&>*]:py-2">
              <td className="font-semibold">{site}</td>
              {cells.slice(0, 4).map((n, i) => (
                <td key={i} className="text-right tabular-nums">
                  {n}
                </td>
              ))}
              <td className="pl-8 text-fg-muted">{cells[4]}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Screen>
  );
}

/* ----------------------------------------------------------------- Timesheets */

type Day = {
  name: string;
  where: string;
  hours: string;
  flag?: string;
};
const WAITING: readonly Day[] = [
  { name: "Kunle Bamidele", where: "Lekki Estate · Block C", hours: "0 h", flag: "No clock-out" },
  { name: "Ngozi Eze", where: "Tin Can Yard · Weighbridge", hours: "12 h", flag: "Overtime" },
  { name: "Ibrahim Musa", where: "Apapa Warehouse · Main gate", hours: "12 h" },
  { name: "Halima Sani", where: "Ikeja Retail Park · Reception", hours: "8 h" },
  { name: "Emeka Nwosu", where: "Apapa Warehouse · Night gate", hours: "12 h" },
  { name: "Grace Udo", where: "Yaba office · Stores", hours: "8 h" },
];
const DETAIL = [
  ["Worked", "0 min"],
  ["Clock in", "06:58"],
  ["Clock out", "None"],
  ["Distance", "18 m, inside the site"],
  ["Device vs server time", "Matched"],
  ["Method", "Own phone"],
] as const;

/** Timesheet days waiting for a decision. */
export function WaitingDays() {
  return (
    <ul className="m-0 w-full list-none self-start overflow-hidden rounded-xl border border-line p-0">
      {WAITING.map((d, i) => (
        <li
          key={d.name}
          className={cn(
            "flex gap-3 border-b border-line px-3.5 py-3 text-[13px] last:border-b-0",
            i === 0 && "bg-surface shadow-[inset_0_0_0_1.5px_var(--signal)]",
          )}
        >
          <span className="mt-0.5 size-4 shrink-0 rounded-[4px] border border-line bg-background" />
          <span className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="text-[14px] font-semibold">{d.name}</span>
            <span className="text-fg-muted">{d.where} · Sun 22 Nov</span>
            {d.flag ? (
              <span className="self-start rounded border border-foreground px-1.5 py-0.5 text-[11px] font-medium">
                {d.flag}
              </span>
            ) : null}
          </span>
          <span className="flex shrink-0 flex-col items-end gap-1">
            <span className="text-[14px] font-semibold tabular-nums">{d.hours}</span>
            <Status tone="action" className="text-[13px]">
              {d.flag ? "Needs decision" : "Clean"}
            </Status>
          </span>
        </li>
      ))}
    </ul>
  );
}

export function TimesheetsScreen() {
  return (
    <Screen describe="Timesheets for the pay period 20 November to 19 December 2026: 6 to decide. Most days are clean and can be approved together; Kunle's has no clock-out, so his day is open beside the list with Approve, Adjust hours and Reject.">
      <SectionTabs items={["Rota", "Live attendance", "Timesheets"]} current="Timesheets" />
      <div className="flex items-center justify-between gap-3">
        <span className={label}>Period 20 Nov 2026 – 19 Dec 2026</span>
        <Btn primary>Approve 4 clean</Btn>
      </div>
      <PageTitle title="Timesheets" headline="6 timesheets to decide">
        165 days worked, 9 of them started late, and 3 shifts missed, 20 to 23 November 2026.
      </PageTitle>
      <Filters first="20 Nov – 19 Dec" others={["All sites", "All departments"]} />
      <div className="grid gap-4 @2xl:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
        <WaitingDays />
        <div className="flex flex-col gap-3 self-start rounded-xl border border-line p-4 text-[13px]">
          <span className={label}>Not billed until minutes are counted</span>
          <span className="-mt-1.5 font-display text-[21px] font-medium">Kunle Bamidele</span>
          <span className="text-fg-muted">
            Lekki Estate · Block C · Sun 22 Nov · 07:00–19:00
          </span>
          <span className="text-[14px]">
            No clock-out, so the day counts no hours until you set one with Adjust hours.
          </span>
          <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5">
            {DETAIL.map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="text-fg-muted">{k}</dt>
                <dd className="m-0 tabular-nums">{v}</dd>
              </div>
            ))}
          </dl>
          <span className="flex flex-wrap gap-2 pt-1">
            <Btn primary>Approve</Btn>
            <Btn>Adjust hours</Btn>
            <Btn>Reject</Btn>
          </span>
        </div>
      </div>
    </Screen>
  );
}

/* ----------------------------------------------------------------- Pay staff */

export const signed = (kobo: Kobo) => `${kobo < 0n ? "−" : "+"}${formatNaira(kobo < 0n ? -kobo : kobo)}`;

export function Rows({
  rows,
}: {
  rows: readonly { name: string; value: string; strong?: boolean; rule?: boolean }[];
}) {
  return (
    <dl className="m-0 flex flex-col gap-2 text-[14px]">
      {rows.map((r) => (
        <div
          key={r.name}
          className={cn("flex justify-between gap-4", r.rule && "border-t border-line pt-2")}
        >
          <dt className={r.strong ? "font-semibold" : undefined}>{r.name}</dt>
          <dd className={cn("m-0 tabular-nums", r.strong && "font-semibold")}>{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The four steps of a pay run, the one it is at in black (run-top.tsx). */
export function RunSteps({ at }: { at: number }) {
  return (
    <div className="grid grid-cols-2 gap-2 @2xl:grid-cols-4">
      {["Check", "Approve", "Pay", "Payslips"].map((name, i) => (
        <span
          key={name}
          className={cn(
            "flex h-10 items-center gap-2.5 rounded-lg border px-3 text-[13px] font-medium",
            i + 1 === at
              ? "border-foreground bg-foreground text-background"
              : i + 1 < at
                ? "border-surface bg-surface"
                : "border-line text-fg-muted",
          )}
        >
          <span className="font-display text-[12px] font-bold">{i + 1 < at ? "✓" : i + 1}</span>
          {name}
        </span>
      ))}
    </div>
  );
}

export function PayrollScreen() {
  const whole = (kobo: Kobo) => formatNaira(kobo, { whole: true });
  return (
    <Screen
      describe={`The November 2026 pay run for ${PAY_RUN.people} workers, net pay ${whole(PAY_RUN.net)}, at the Approve step. It says it is your turn, shows PAYE, pension and NSITF, and compares the run with October: who joined, who left and whose pay changed. A different person prepared it.`}
    >
      <div className="flex flex-col gap-1">
        <span className={label}>20 Oct to 19 Nov 2026 · Pay date 25 Nov 2026</span>
        <div className="flex flex-wrap items-end justify-between gap-2">
          <PageTitle title="Run November 2026 payroll">
            {PAY_RUN.people} workers · net pay {whole(PAY_RUN.net)} · rule set NTA 2025 v1
          </PageTitle>
          <Status tone="action" className="text-[13px]">
            Waiting for approval
          </Status>
        </div>
      </div>
      <div className="flex flex-col gap-1 rounded-xl border border-foreground px-4 py-3.5 text-[13px]">
        <span className="flex items-center gap-2.5 text-[16px] font-semibold">
          <StatusDot tone="action" />
          Your turn: approve or return this run
        </span>
        <span>Check it against the last run and the problems HR looked at.</span>
        <span className="text-fg-muted">By 25 Nov 2026, pay day.</span>
      </div>
      <RunSteps at={2} />
      <div className="grid gap-4 @2xl:grid-cols-2">
        <div className="flex flex-col gap-3 rounded-xl border border-line p-4">
          <span className="font-display text-[18px] font-medium">Approval</span>
          <Rows
            rows={[
              { name: `Net pay to ${PAY_RUN.people} workers`, value: whole(PAY_RUN.net), strong: true },
              { name: "PAYE to Lagos State IRS", value: whole(PAY_RUN.paye) },
              { name: "Pension to 5 PFAs (8% + 10%)", value: whole(PAY_RUN.pension) },
              { name: "NSITF 1%", value: whole(PAY_RUN.nsitf) },
              { name: "Problems checked", value: "7 of 7" },
            ]}
          />
          <p className="m-0 mt-auto pt-1 text-[13px] text-fg-muted">
            Prepared by Oluwaseun Adeyemi. A different person must approve it before any payment
            file is released.
          </p>
          <span className="flex gap-2">
            <Btn primary>Check and approve</Btn>
            <Btn>Return to HR</Btn>
          </span>
        </div>
        <div className="flex flex-col gap-3 rounded-xl border border-line p-4">
          <span className="font-display text-[18px] font-medium">Compared with October 2026</span>
          <Rows
            rows={[
              { name: `October 2026 · ${LAST_RUN.people} workers`, value: formatNaira(LAST_RUN.net) },
              { name: `This run · ${PAY_RUN.people} workers`, value: formatNaira(PAY_RUN.net) },
              { name: "Difference", value: signed(PAY_DIFFERENCE), strong: true, rule: true },
              { name: `Joined · ${PAY_RUN.joined.people}`, value: signed(PAY_RUN.joined.kobo) },
              {
                name: `No longer on the run · ${PAY_RUN.left.people}`,
                value: signed(PAY_RUN.left.kobo),
              },
              {
                name: `Net pay changed · ${PAY_RUN.changed.people}`,
                value: signed(PAY_RUN.changed.kobo),
              },
            ]}
          />
          <p className="m-0 mt-auto pt-1 text-[13px] text-fg-muted">
            {PAY_RUN.people - PAY_RUN.joined.people - PAY_RUN.changed.people} workers have the same
            net pay as October 2026. Nobody is left out as paid outside Metalira.
          </p>
        </div>
      </div>
    </Screen>
  );
}

/* ------------------------------------------------------------------ Invoices */

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

function InvoiceStatus({ status }: { status: SampleInvoice["status"] }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <span
        className={cn(
          "inline-block size-2 rounded-full border-[1.5px]",
          status === "Overdue"
            ? "border-signal bg-signal"
            : status === "Paid"
              ? "border-foreground"
              : "border-foreground bg-foreground",
        )}
      />
      {status}
    </span>
  );
}

export function InvoicesScreen() {
  return (
    <Screen
      describe={`Invoices: clients owe ${formatNaira(OWED.kobo)}, ${formatNaira(OVERDUE.kobo)} of it overdue, and ${formatNaira(RECEIVED.kobo)} came in during November 2026. Below, each invoice with its client, period, total, what is outstanding, when it is due and its status.`}
    >
      <SectionTabs
        items={["Clients", "Projects", "Ready to bill", "Invoices", "Money in"]}
        current="Invoices"
      />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <PageTitle title="Invoices">
          Clients owe you {formatNaira(OWED.kobo)}, {formatNaira(OVERDUE.kobo)} of it overdue.
        </PageTitle>
        <Btn primary>New invoice</Btn>
      </div>
      <Filters others={["All months", "All clients", "Any status"]} />
      <Cards
        cards={[
          {
            label: "Owed to you",
            value: formatNaira(OWED.kobo),
            note: `Today's balance · ${plural(OWED.count, "invoice")}, every month`,
          },
          {
            label: "Overdue",
            value: formatNaira(OVERDUE.kobo),
            note: `Past the due date today · ${plural(OVERDUE.count, "invoice")}, every month`,
          },
          {
            label: "Received",
            value: formatNaira(RECEIVED.kobo),
            note: `November 2026, by bank value date · ${plural(RECEIVED.count, "payment")}`,
          },
          {
            label: "Not yet billed",
            value: formatNaira(TO_BILL),
            note: "Work up to 22 Nov 2026, before VAT",
          },
        ]}
      />
      <div className="overflow-hidden rounded-xl border border-line">
        <table className="w-full border-collapse text-left text-[13px]">
          <thead className="bg-surface text-fg-muted">
            <tr className="[&>*]:px-3.5 [&>*]:py-2.5 [&>*]:font-medium">
              <th>Invoice</th>
              <th>Client</th>
              <th className="hidden @2xl:table-cell">Period</th>
              <th className="hidden text-right @2xl:table-cell">Total</th>
              <th className="hidden text-right @2xl:table-cell">Outstanding</th>
              <th className="hidden @3xl:table-cell">Due</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {INVOICES.map((i) => (
              <tr
                key={i.number}
                className="border-t border-line [&>*]:px-3.5 [&>*]:py-2.5 [&>*]:whitespace-nowrap"
              >
                <td className="font-medium text-signal">{i.number}</td>
                <td>{i.client}</td>
                <td className="hidden text-fg-muted @2xl:table-cell">{i.period}</td>
                <td className="hidden text-right tabular-nums @2xl:table-cell">
                  {formatNaira(i.total)}
                </td>
                <td className="hidden text-right tabular-nums @2xl:table-cell">
                  {formatNaira(outstanding(i))}
                </td>
                <td className="hidden @3xl:table-cell">{i.due}</td>
                <td>
                  <InvoiceStatus status={i.status} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Screen>
  );
}

/* ------------------------------------------------------------ Profit by site */

const percent = (part: Kobo, of: Kobo) => `${(part * 100n + of / 2n) / of}% of what you billed`;
const losing = SITES.filter((s) => leftOver(s) < 0n);

function Panel({
  title,
  note,
  children,
}: {
  title: string;
  note: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-4 rounded-lg border border-line p-4">
      <span className="flex flex-col gap-0.5">
        <span className="font-display text-[18px] font-medium">{title}</span>
        <span className="text-[12px] text-fg-muted">{note}</span>
      </span>
      {children}
    </div>
  );
}

/** The app's own bar chart of what each site leaves over. */
export function SiteBars() {
  return (
    <BarChart
      label="Left over by site"
      rows={SITES.map((s) => ({ key: s.site, label: s.site, kobo: leftOver(s), estimate: false }))}
    />
  );
}

export function ProfitScreen() {
  const kept = leftOver(MONTH);
  return (
    <Screen
      describe={`Money overview for October 2026: billed ${formatNaira(MONTH.billed)}, wages ${formatNaira(MONTH.wages)}, other costs ${formatNaira(MONTH.other)}, leaving ${formatNaira(kept)}. A chart by month, a chart by site, and ${losing.map((s) => s.site).join(", ")} shown as losing money.`}
    >
      <PageTitle title="Money overview">
        You kept {formatNairaShort(kept)} in October 2026. {losing[0]?.site} is losing money.
      </PageTitle>
      <Filters first="October 2026" others={["All sites", "All clients"]} />
      <Cards
        cards={[
          { label: "Left over", value: formatNaira(kept), note: percent(kept, MONTH.billed) },
          {
            label: "Billed",
            value: formatNaira(MONTH.billed),
            note: `Up ${formatNairaShort(MONTH.billed - BILLED_BEFORE)} on September 2026`,
          },
          {
            label: "Wages",
            value: formatNaira(MONTH.wages),
            note: percent(MONTH.wages, MONTH.billed),
          },
          {
            label: "Other costs",
            value: formatNaira(MONTH.other),
            note: "Costs, materials and overheads",
          },
        ]}
      />
      <div className="grid min-w-0 gap-3 @2xl:grid-cols-2">
        <Panel title="Left over by month" note="6 months to October 2026">
          <LineChart
            label="Left over by month"
            points={LEFT_OVER_BY_MONTH.map((m) => ({
              key: m.key,
              label: `${m.key} 2026`,
              short: m.key,
              kobo: m.kobo,
              estimate: false,
            }))}
          />
        </Panel>
        <Panel title="Left over by site" note="October 2026">
          <SiteBars />
        </Panel>
      </div>
    </Screen>
  );
}

