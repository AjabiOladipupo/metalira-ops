import type { AttendanceEffectView } from "@/lib/attendance-effect";
import { REGULAR_ONLY_NOTE, type PayRuleEffectView } from "@/lib/payroll/rule-effect";

/**
 * What a pay rule would have cost, shown with the preview before the rule is saved (slice 11.12,
 * Phase 11 R17). Plain markup (no hooks) so it works in client forms. Figures arrive as text from
 * the payroll engine's answer; nothing here works out money. Per-person rows come only for roles
 * that see pay (the server sends `rows: null` to everyone else).
 */
export function PayRuleEffect({ view }: { view: PayRuleEffectView }) {
  if (view.kind !== "effect") {
    return (
      <p
        data-testid="pay-rule-effect"
        data-kind={view.kind}
        className="m-0 rounded-lg bg-surface px-3 py-2.5 text-sm"
      >
        {view.message}
      </p>
    );
  }
  return (
    <div
      data-testid="pay-rule-effect"
      data-kind="effect"
      className="flex flex-col gap-3 rounded-xl border border-foreground bg-surface p-4"
    >
      <p className="m-0 text-sm font-semibold" data-testid="pay-rule-effect-headline">
        {view.headline}
      </p>
      <p className="m-0 text-[13px] text-fg-muted" data-testid="pay-rule-effect-scope">
        {REGULAR_ONLY_NOTE}
      </p>
      {view.notes.map((note) => (
        <p key={note} className="m-0 text-[13px] text-fg-muted">
          {note}
        </p>
      ))}
      {view.rows === null ? (
        <p className="m-0 text-[13px] text-fg-muted">
          {view.peopleAffected} of {view.peopleInRun} people in that payroll would be paid
          differently. Ask an owner, HR or Finance for the cost.
        </p>
      ) : view.rows.length > 0 ? (
        <ul className="m-0 flex list-none flex-col divide-y divide-line p-0 text-sm">
          {view.rows.map((row, i) => (
            <li
              key={`${row.name}-${i}`}
              className="flex flex-col gap-0.5 py-2 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4"
            >
              <span className="font-medium">{row.name}</span>
              <span className="tabular-nums">
                <span className="text-fg-muted">
                  {row.before} → {row.after}
                </span>{" "}
                <span className="font-semibold">{row.change}</span>
              </span>
            </li>
          ))}
          {view.moreRows > 0 ? (
            <li className="py-2 text-[13px] text-fg-muted">and {view.moreRows} more</li>
          ) : null}
        </ul>
      ) : null}
    </div>
  );
}

/** The attendance preview: sentences about flags, then the engine's answer on pay. */
export function AttendanceEffect({ view }: { view: AttendanceEffectView }) {
  return (
    <div
      data-testid="attendance-effect"
      className="flex flex-col gap-3 rounded-xl border border-foreground bg-surface p-4"
    >
      {view.sentences.map((sentence) => (
        <p key={sentence} className="m-0 text-sm">
          {sentence}
        </p>
      ))}
      {view.pay ? <PayRuleEffect view={view.pay} /> : null}
    </div>
  );
}
