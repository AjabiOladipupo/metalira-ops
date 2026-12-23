import { StatusDot } from "@/components/status";
import { formatNaira } from "@/lib/money";

import { PAY_RUN } from "./sample";
import { Btn } from "./screens";

/**
 * Pieces of the app the role pages show and the landing doesn't (slice LP.5): each copies a real
 * page's words, order and number formats, with the landing's made-up company. Callers wrap a piece
 * in `inert` with a sentence for screen readers; the ones that stand alone do it themselves.
 */

const h = "font-display text-[19px] leading-tight font-medium";

/* ----------------------------------------------------------------- pay runs */

/** The turn box of a pay run (src/app/app/payroll/_components/run-top.tsx). */
export function PayTurn() {
  return (
    <div>
      <p className="sr-only">
        On the November 2026 run, the owner sees: Your turn, approve or return this run, with one
        button, Check and approve.
      </p>
      <div
        inert
        className="flex flex-col gap-4 rounded-xl border border-foreground bg-background p-5 sm:flex-row sm:items-center sm:justify-between lg:p-7"
      >
        <span className="flex flex-col gap-1.5">
          <span className="text-[14px] text-signal">November 2026: Main run</span>
          <span className="flex items-start gap-3 text-[18px] font-semibold lg:text-[20px]">
            <StatusDot tone="action" className="mt-2.5" />
            Your turn: approve or return this run
          </span>
          <span className="text-[15px]">
            {PAY_RUN.people} workers · net pay {formatNaira(PAY_RUN.net, { whole: true })}. Check it
            against the last run and the problems HR looked at.
          </span>
          <span className="text-[14px] text-fg-muted">By 25 Nov 2026, pay day.</span>
        </span>
        <Btn primary className="h-11 px-5 text-[14px]">
          Check and approve
        </Btn>
      </div>
    </div>
  );
}

/** Who does each step of a pay run, and who can't (docs: rule 10, two people). */
const STEPS = [
  { step: "Prepared", who: "Oluwaseun Adeyemi", role: "HR", when: "20 Nov, 10:12", done: true },
  { step: "Approved", who: "Waiting for you", role: "Owner", when: "Never the person who prepared it", done: false },
  { step: "Bank file", who: "Finance makes it", role: "You upload it to your bank", when: "After approval", done: false },
  { step: "Released", who: "Someone who didn't prepare it or make the file", role: "Owner or Finance", when: "Then payslips open", done: false },
] as const;

export function WhoDidWhat() {
  return (
    <ol className="m-0 grid list-none gap-6 p-0 sm:grid-cols-2 lg:grid-cols-4 lg:gap-0 lg:divide-x lg:divide-line">
      {STEPS.map((s, i) => (
        <li key={s.step} className="flex flex-col gap-1 lg:px-6 lg:first:pl-0 lg:last:pr-0">
          <span className="flex items-center gap-2.5 text-[15px] font-semibold">
            <StatusDot tone={s.done ? "done" : i === 1 ? "action" : "pending"} />
            {s.step}
          </span>
          <span className="mt-1 text-[16px]">{s.who}</span>
          <span className="text-[14px] text-fg-muted">{s.role}</span>
          <span className="text-[14px] text-fg-muted tabular-nums">{s.when}</span>
        </li>
      ))}
    </ol>
  );
}

/* --------------------------------------------------------------------- rota */

/** The Uncovered tray of the rota, with one place open (roster-board.tsx). */
export function UncoveredShift() {
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-line bg-background p-4 text-[13px]">
      <span className="flex items-baseline justify-between">
        <span className={h}>Uncovered</span>
        <span className="font-semibold tabular-nums">2 open</span>
      </span>
      {(
        [
          ["Reception", "Thu 26 Nov · 08:00–17:00", "Bola Kareem", "Bola"],
          ["Night gate", "Sat 28 Nov · 19:00–07:00", "Tunde Akin", "Tunde"],
        ] as const
      ).map(([post, when, name, first]) => (
        <span key={post} className="flex flex-col gap-2 rounded-lg bg-surface p-3.5">
          <span className="text-[14px] font-semibold">{post}</span>
          <span className="text-fg-muted tabular-nums">{when}</span>
          <span>
            Suggested: <b>{name}</b> · Mapped here
          </span>
          <span className="flex flex-wrap gap-2">
            <Btn className="bg-background">Assign {first}</Btn>
            <Btn className="border-transparent">Someone else</Btn>
          </span>
        </span>
      ))}
    </div>
  );
}

