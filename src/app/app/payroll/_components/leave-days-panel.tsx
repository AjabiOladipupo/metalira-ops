import Link from "next/link";

import { formatDate } from "@/lib/dates";
import { formatLeaveDays, leaveDayLines } from "@/lib/leave/no-shift-text";
import { formatLeaveRange } from "@/lib/leave/requests";
import { formatNaira } from "@/lib/money";
import type { LeaveDaysPerson } from "@/server/payroll/leave-days";

import { LeaveDaysForm, LeaveDaysUndoForm } from "./run-forms";

const WEEKDAY = new Intl.DateTimeFormat("en-GB", { weekday: "short", timeZone: "UTC" });
const dayLabel = (iso: string) =>
  `${WEEKDAY.format(new Date(`${iso}T00:00:00Z`))} ${formatDate(iso)}`;

const open = (p: LeaveDaysPerson) =>
  p.days.some((d) => !d.part && (d.how === "unclear" || !d.applies));
const answered = (p: LeaveDaysPerson) => p.answers.length > 0;

/**
 * Approved leave on days with no shift planned (slice 12.10): how each day counts, who answered and
 * why with what it changes, and for whoever prepares the run, the answer itself.
 */
export function LeaveDaysPanel({
  people,
  asked,
  runId,
  canAnswer,
  linkPeople,
}: {
  people: readonly LeaveDaysPerson[];
  /** Who the run warns about. */
  asked: ReadonlySet<string>;
  runId: string;
  canAnswer: boolean;
  linkPeople: boolean;
}) {
  if (people.length === 0) return null;
  const shown = people.filter((p) => asked.has(p.workerId) || answered(p));
  const settled = people.filter((p) => !shown.includes(p));
  const list = (rows: readonly LeaveDaysPerson[]) => (
    <ul className="m-0 flex list-none flex-col gap-4 p-0 text-sm">
      {rows.map((p) => (
        <Person
          key={p.requestId}
          p={p}
          runId={runId}
          canAnswer={canAnswer}
          linkPeople={linkPeople}
        />
      ))}
    </ul>
  );
  return (
    <section
      aria-labelledby="leave-days"
      data-testid="leave-days"
      className="flex flex-col gap-3 rounded-xl border border-line p-5"
    >
      <h2 id="leave-days" className="m-0 type-h3">
        Leave days with no shift
      </h2>
      <p className="m-0 max-w-prose text-sm text-fg-muted">
        No shift can be planned on approved leave, so these days show nothing on the rota. Each one
        is either a working day they took off, or a day off anyway.
      </p>
      {shown.length > 0 ? list(shown) : null}
      {settled.length > 0 ? (
        <details className="text-sm" open={shown.length === 0 && settled.length <= 3}>
          <summary className="cursor-pointer">
            {settled.length} {settled.length === 1 ? "person" : "people"} with nothing to answer
          </summary>
          <div className="mt-3">{list(settled)}</div>
        </details>
      ) : null}
    </section>
  );
}

function Person({
  p,
  runId,
  canAnswer,
  linkPeople,
}: {
  p: LeaveDaysPerson;
  runId: string;
  canAnswer: boolean;
  linkPeople: boolean;
}) {
  const days = p.days.filter((d) => d.canAnswer);
  const said = days.filter((d) => d.how === "answer").map((d) => d.date);
  const forms = canAnswer && !p.own && days.length > 0;
  return (
    <li className="flex flex-col gap-1.5 break-words">
      <span>
        {linkPeople ? (
          <Link href={`/app/people/${p.workerId}`}>{p.name}</Link>
        ) : (
          <span className="font-medium">{p.name}</span>
        )}{" "}
        <span className="text-fg-muted">
          ({p.staffId}) · {p.typeName}
          {p.payPercent === null ? "" : `, ${p.payPercent}% pay`},{" "}
          {formatLeaveRange(p.startDate, p.endDate)}
        </span>
      </span>
      {leaveDayLines(p.days).map((line) => (
        <span key={line}>{line}</span>
      ))}
      {p.effectKobo !== null && p.effectKobo !== 0n ? (
        <span className="font-medium">
          Payroll&apos;s answers {p.effectKobo > 0n ? "add" : "take off"}{" "}
          {formatNaira(p.effectKobo > 0n ? p.effectKobo : -p.effectKobo)} for this person, before
          tax.
        </span>
      ) : null}
      {p.answers.length > 0 ? (
        <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[13px] text-fg-muted">
          {p.answers.map((a) => (
            <li key={a.at}>
              {a.by}, {formatDate(a.at.slice(0, 10))}:{" "}
              {a.working === null
                ? `took back the answer for ${formatLeaveDays(a.days)}`
                : `of ${formatLeaveDays(a.days)}, working days ${formatLeaveDays(a.working)}`}
              . {a.reason}
            </li>
          ))}
        </ul>
      ) : null}
      {p.own && canAnswer ? (
        <span className="text-fg-muted">
          Someone else answers this for you: nobody changes their own pay.
        </span>
      ) : null}
      {forms ? (
        <details>
          <summary className="cursor-pointer font-medium">
            {said.length > 0 || !open(p)
              ? "Change which were working days"
              : "Say which were working days"}
          </summary>
          <div className="mt-3 max-w-xl">
            <LeaveDaysForm
              key={`${p.requestId}-${p.answers.length}`}
              runId={runId}
              requestId={p.requestId}
              name={p.name}
              days={days.map((d) => ({
                value: d.date,
                label: d.holiday
                  ? `${dayLabel(d.date)}, public holiday: never taken as leave, but a working day counts in the cycle`
                  : dayLabel(d.date),
                working: d.working,
              }))}
            />
          </div>
        </details>
      ) : null}
      {forms && said.length > 0 ? (
        <details>
          <summary className="cursor-pointer font-medium">Take the answer back</summary>
          <div className="mt-3 max-w-xl">
            <LeaveDaysUndoForm
              key={`${p.requestId}-undo-${p.answers.length}`}
              runId={runId}
              requestId={p.requestId}
              name={p.name}
              days={said}
            />
          </div>
        </details>
      ) : null}
    </li>
  );
}
