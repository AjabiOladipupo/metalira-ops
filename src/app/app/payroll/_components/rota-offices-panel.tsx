import { formatDate } from "@/lib/dates";
import type { RotaOffice, RotaPayException } from "@/lib/payroll/office-pay";

import { RotaPayExceptionForm } from "./run-forms";

/** The company's own premises whose rota decides working days in this run (slice 12.7). */
export function RotaOfficesPanel({
  offices,
  draft,
}: {
  offices: readonly RotaOffice[];
  /** Still to be submitted: say what to settle first. */
  draft: boolean;
}) {
  if (offices.length === 0) return null;
  return (
    <section
      aria-labelledby="rota-offices"
      data-testid="rota-offices"
      className="flex flex-col gap-2 rounded-xl border border-line p-4"
    >
      <h2 id="rota-offices" className="m-0 text-[15px] font-semibold">
        Working days follow the rota
      </h2>
      <p className="m-0 text-sm text-fg-muted">
        At these places a day with a shift is a working day and a day without one is an off day.
      </p>
      {draft ? (
        <p className="m-0 text-sm">
          Before you submit, settle who is moving and the shifts in the week after this pay cycle. A
          change there after you submit can send the run back.
        </p>
      ) : null}
      <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm">
        {offices.map((o) => (
          <li key={`${o.siteId} ${o.since}`} className="break-words">
            <span className="font-medium">{o.name}</span>{" "}
            <span className="text-fg-muted">
              since {formatDate(o.since)}
              {o.until ? `, until ${formatDate(o.until)}` : ""}
              {o.byName ? `, set by ${o.byName}` : ""}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * People on their usual days for this pay cycle although their place follows the rota (slice 12.7):
 * who, why and by whom, for whoever approves the run. On a draft, HR adds one or takes it back.
 */
export function RotaPayExceptionsPanel({
  periodStart,
  exceptions,
  people,
  canEdit,
}: {
  periodStart: string;
  exceptions: readonly RotaPayException[];
  /** People this run warns about, whose usual days could be used instead. */
  people: readonly { id: string; name: string }[];
  canEdit: boolean;
}) {
  const offer = canEdit && people.length > 0;
  if (exceptions.length === 0 && !offer) return null;
  return (
    <section
      aria-labelledby="rota-exceptions"
      data-testid="rota-exceptions"
      className="flex flex-col gap-3 rounded-xl border border-line p-4"
    >
      <h2 id="rota-exceptions" className="m-0 text-[15px] font-semibold">
        Usual days instead of the rota
      </h2>
      {exceptions.length > 0 ? (
        <ul className="m-0 flex list-none flex-col gap-3 p-0 text-sm">
          {exceptions.map((e) => (
            <li key={e.workerId} className="flex flex-col gap-2 break-words">
              <span>
                <span className="font-medium">{e.name}</span>{" "}
                <span className="text-fg-muted">
                  ·{" "}
                  {e.putBack
                    ? `Put back on the rota${e.byName ? ` by ${e.byName}` : ""}, ${formatDate(e.at.slice(0, 10))}`
                    : `On usual days this cycle, not the rota${e.byName ? `, set by ${e.byName}` : ""}, ${formatDate(e.at.slice(0, 10))}`}{" "}
                  · {e.reason}
                </span>
              </span>
              {canEdit && !e.putBack ? (
                <details>
                  <summary className="cursor-pointer text-sm">Back to the rota</summary>
                  <div className="pt-3">
                    <RotaPayExceptionForm
                      periodStart={periodStart}
                      undo={{ id: e.workerId, name: e.name }}
                    />
                  </div>
                </details>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {offer ? (
        <details>
          <summary className="cursor-pointer text-sm font-medium">
            Use usual days for someone
          </summary>
          <div className="flex flex-col gap-3 pt-3">
            <p className="m-0 text-sm text-fg-muted">
              For someone whose shifts weren&apos;t planned, once those days have passed. It is for
              this pay cycle only, and whoever sets it can&apos;t approve the run.
            </p>
            <RotaPayExceptionForm periodStart={periodStart} people={people} />
          </div>
        </details>
      ) : null}
    </section>
  );
}
