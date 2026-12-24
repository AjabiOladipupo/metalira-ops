import { Status, type StatusTone } from "@/components/status";
import { formatDate } from "@/lib/dates";
import {
  PROBATION_ADVISER_NOTE,
  PROBATION_STATE_LABELS,
  probationCountdown,
  writtenStatementDue,
  type ProbationState,
} from "@/lib/probation";
import type { DecisionView, ProbationView } from "@/server/people/probation";

import { DetailList, Section } from "./display";
import { ConfirmProbationForm, EndProbationForm } from "./probation-forms";

export const PROBATION_TONES: Record<ProbationState, StatusTone> = {
  on_probation: "pending",
  due: "action",
  overdue: "action",
  confirmed: "done",
  ended: "done",
  left: "partial",
};

const DECISION_LABELS: Record<DecisionView["decision"], string> = {
  confirmed: "Confirmed",
  ended: "Employment ended",
  extended: "Extended",
};

/**
 * Slice L2.18: the employee's probation on their page. Dates, where it stands, the Labour Act s.7
 * written statement's date and, for owner and HR, Confirm and End employment while it is
 * undecided. The app never decides on its own: past the end date it says "Decision overdue".
 */
export function ProbationPanel({
  probation,
  today,
  probationNoticeDays,
  canDecide,
  self,
  stillHeld,
}: {
  probation: ProbationView & { decisions: DecisionView[] };
  today: string;
  /** Slice L2.14: offboarding preset A's notice during probation (1 day unless the company set more). */
  probationNoticeDays: number;
  canDecide: boolean;
  /** The viewer's own record: someone else decides. */
  self: boolean;
  /** Slice 2.4: what they still hold from the equipment register, before their employment ends. */
  stillHeld?: React.ReactNode;
}) {
  const open = probation.decision === null && probation.workerActive;
  return (
    <Section
      id="probation"
      title="Probation"
      description={`${probation.months} months from the start date, no extension. ${PROBATION_ADVISER_NOTE}`}
    >
      <DetailList
        items={[
          {
            label: "Status",
            value: (
              <Status tone={PROBATION_TONES[probation.state]}>
                {PROBATION_STATE_LABELS[probation.state]}
              </Status>
            ),
            testId: "probation-status",
          },
          { label: "Started", value: formatDate(probation.startsOn) },
          {
            label: "Probation ends",
            value: open
              ? `${formatDate(probation.endsOn)} · ${probationCountdown(probation.endsOn, today)}`
              : formatDate(probation.endsOn),
            testId: "probation-ends",
          },
          {
            label: "Written statement of terms",
            value: `Due by ${formatDate(writtenStatementDue(probation.startsOn))} (Labour Act s.7)`,
          },
        ]}
      />
      {probation.decisions.length > 0 ? (
        <ul className="m-0 flex list-none flex-col gap-2 p-0" aria-label="Probation decisions">
          {probation.decisions.map((d, i) => (
            <li key={i} className="rounded-xl border border-line px-4 py-3 text-sm">
              <span className="font-medium">{DECISION_LABELS[d.decision]}</span> on{" "}
              {formatDate(d.decidedOn)}
              {d.note ? <span className="block text-fg-muted">{d.note}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
      {open && canDecide && !self ? (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,320px),1fr))] gap-5">
          <div className="flex flex-col gap-2 rounded-xl border border-line p-4">
            <h3 className="m-0 text-base font-semibold">Confirm</h3>
            <ConfirmProbationForm workerId={probation.workerId} />
          </div>
          <div className="flex flex-col gap-2 rounded-xl border border-line p-4">
            <h3 className="m-0 text-base font-semibold">End employment</h3>
            <p className="m-0 text-sm text-fg-muted">
              Closes their assignments on the last working day. Notice: follow their contract;
              notice presets come in a later update.
            </p>
            {stillHeld}
            <EndProbationForm
              workerId={probation.workerId}
              today={today}
              noticeDays={probationNoticeDays}
            />
          </div>
        </div>
      ) : null}
      {open && canDecide && self ? (
        <p className="m-0 text-sm text-fg-muted">Someone else decides your own probation.</p>
      ) : null}
    </Section>
  );
}
