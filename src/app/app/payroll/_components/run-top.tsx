import Link from "next/link";

import { StatusDot } from "@/components/status";
import { RUN_STEPS, type RunStepId } from "@/lib/payroll/run-format";
import {
  CHECK_STEPS,
  RUN_STAGES,
  stageOf,
  type RunProgress,
  type RunStageId,
  type RunTurn,
  type StepState,
} from "@/lib/payroll/run-turn";
import { cn } from "@/lib/utils";

/** Where the person is: one of the run's steps, or its payslips page. */
export type RunPlace = RunStepId | "payslips";

const SAID: Record<StepState, string> = {
  done: "Finished:",
  not_needed: "Not needed:",
  todo: "",
};

/**
 * The top of a pay run (slice 13.2): whose turn it is, what they do next and by when, with one
 * main button. The button is left out where the person already is: that step has its own.
 */
export function RunTurnCard({
  runId,
  turn,
  place,
  canOpenTeam,
  name,
}: {
  runId: string;
  turn: RunTurn;
  /** Null away from the run (the Pay staff page): the button always shows. */
  place: RunPlace | null;
  canOpenTeam: boolean;
  /** The run's name, linked to it, where the page isn't the run's own (slice 13.9). */
  name?: string;
}) {
  const here =
    place === null
      ? null
      : place === "payslips"
        ? `/app/payroll/${runId}/payslips`
        : `/app/payroll/${runId}?step=${place}`;
  const action =
    turn.action &&
    (here === null || (turn.action.href !== here && !turn.action.href.startsWith(`${here}&`)))
      ? turn.action
      : null;
  return (
    <section
      aria-label={name ? `Whose turn it is: ${name}` : "Whose turn it is"}
      data-testid="run-turn"
      data-who={turn.who}
      className={cn(
        "flex flex-col gap-3 rounded-xl border p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5",
        turn.who === "you" ? "border-foreground" : "border-line",
      )}
    >
      <div className="flex min-w-0 flex-col gap-1">
        {name ? (
          <Link
            href={`/app/payroll/${runId}`}
            className="inline-flex min-h-11 w-fit items-center text-sm sm:min-h-0"
          >
            {name}
          </Link>
        ) : null}
        <p className="m-0 flex items-start gap-2.5 text-[17px] font-semibold">
          <StatusDot
            tone={turn.who === "done" ? "done" : turn.who === "others" ? "pending" : "action"}
            className="mt-2"
          />
          <span className="min-w-0 break-words">{turn.title}</span>
        </p>
        {turn.detail ? <p className="m-0 text-sm break-words">{turn.detail}</p> : null}
        {turn.by ? (
          <p className="m-0 text-sm text-fg-muted" data-testid="run-turn-by">
            {turn.by}
          </p>
        ) : null}
        {turn.who === "nobody" ? (
          canOpenTeam ? (
            <Link
              href="/app/settings/team"
              className="inline-flex min-h-11 w-fit items-center text-sm"
            >
              Open Team
            </Link>
          ) : (
            <p className="m-0 text-sm text-fg-muted">An owner does this in Settings &gt; Team.</p>
          )
        ) : null}
      </div>
      {action ? (
        <Link
          href={action.href}
          data-testid="run-turn-action"
          className="inline-flex h-11 shrink-0 items-center justify-center rounded-lg border border-foreground bg-foreground px-5 text-sm font-semibold text-background no-underline hover:text-background"
        >
          {action.label}
        </Link>
      ) : null}
    </section>
  );
}

function Mark({ state, number }: { state: StepState; number: number }) {
  return (
    <>
      {SAID[state] ? <span className="sr-only">{SAID[state]} </span> : null}
      <span aria-hidden="true" className="font-heading text-[13px] font-bold">
        {state === "done" ? "✓" : state === "not_needed" ? "–" : number}
      </span>
    </>
  );
}

/** Check, Approve, Pay, Payslips, and the five steps under Check. A tick means finished. */
export function RunNav({
  runId,
  place,
  progress,
  opensAt,
  asOf,
}: {
  runId: string;
  place: RunPlace;
  /** Null when it couldn't be worked out: no ticks rather than wrong ones. */
  progress: RunProgress | null;
  /** The step whose turn it is, so Check opens at the part that needs doing. */
  opensAt: RunStepId | null;
  /** When a draft was last worked out: its ticks say nothing about changes since. */
  asOf: string | null;
}) {
  const stage: RunStageId = place === "payslips" ? "payslips" : stageOf(place);
  const at = (step: RunStepId) => `/app/payroll/${runId}?step=${step}`;
  const href: Record<RunStageId, string> = {
    check: at(opensAt && stageOf(opensAt) === "check" ? opensAt : "period"),
    approve: at("submit"),
    pay: at("pay"),
    payslips: `/app/payroll/${runId}/payslips`,
  };
  return (
    <nav aria-label="Run steps" className="flex flex-col gap-2">
      <ol
        aria-label="Steps"
        className="m-0 grid list-none grid-cols-2 gap-2 p-0 sm:grid-cols-4"
        data-testid="run-stages"
      >
        {RUN_STAGES.map((s, i) => {
          const state = progress?.stages[s.id] ?? "todo";
          return (
            <li key={s.id} className="flex" data-stage={s.id} data-state={state}>
              <Link
                href={href[s.id]}
                aria-current={s.id === stage ? "step" : undefined}
                className={cn(
                  "flex h-11 w-full items-center gap-2.5 rounded-lg border px-3 text-sm font-medium no-underline",
                  s.id === stage
                    ? "border-foreground bg-foreground text-background hover:text-background"
                    : state === "done"
                      ? "border-surface bg-surface text-foreground hover:text-foreground"
                      : "border-line bg-background text-fg-muted hover:text-foreground",
                )}
              >
                <Mark state={state} number={i + 1} />
                <span>{s.label}</span>
              </Link>
            </li>
          );
        })}
      </ol>
      {stage === "check" ? (
        <ol
          aria-label="Parts of Check"
          className="m-0 flex list-none flex-wrap gap-x-1 gap-y-0 p-0"
          data-testid="run-check-steps"
        >
          {CHECK_STEPS.map((s) => {
            const state = progress?.steps[s.id] ?? "todo";
            const current = s.id === place;
            return (
              <li key={s.id} data-step={s.id} data-state={state}>
                <Link
                  href={at(s.id)}
                  aria-current={current ? "page" : undefined}
                  className={cn(
                    "inline-flex min-h-11 items-center gap-1.5 rounded-lg px-3 text-sm no-underline",
                    current
                      ? "font-semibold text-foreground underline decoration-2 underline-offset-8 hover:text-foreground"
                      : "text-fg-muted hover:text-foreground",
                  )}
                >
                  {SAID[state] ? <span className="sr-only">{SAID[state]} </span> : null}
                  {state === "done" ? <span aria-hidden="true">✓</span> : null}
                  <span>{s.label}</span>
                </Link>
              </li>
            );
          })}
        </ol>
      ) : null}
      {stage === "check" && asOf ? (
        <p className="m-0 px-3 text-sm text-fg-muted" data-testid="run-ticks-as-of">
          Ticks are as last worked out on {asOf}.
        </p>
      ) : null}
    </nav>
  );
}

/** Back and Next at the foot of a step, outlined: the one main button is at the top. */
export function RunFootNav({ runId, step }: { runId: string; step: RunStepId }) {
  const index = RUN_STEPS.findIndex((s) => s.id === step);
  const prev = RUN_STEPS[index - 1];
  const next = RUN_STEPS[index + 1];
  const box =
    "inline-flex h-11 items-center rounded-lg border border-line px-4 text-sm font-medium text-foreground no-underline hover:bg-surface hover:text-foreground";
  return (
    <nav
      aria-label="Step navigation"
      className="flex justify-between gap-3 border-t border-line pt-3"
    >
      {prev ? (
        <Link href={`/app/payroll/${runId}?step=${prev.id}`} className={box}>
          Back
        </Link>
      ) : (
        <span />
      )}
      <Link
        href={next ? `/app/payroll/${runId}?step=${next.id}` : `/app/payroll/${runId}/payslips`}
        className={box}
      >
        Next: {next ? next.label : "Payslips"}
      </Link>
    </nav>
  );
}
