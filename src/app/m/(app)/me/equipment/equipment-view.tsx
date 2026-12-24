import { Status } from "@/components/status";
import { formatDate } from "@/lib/dates";
import { CONDITION_LABELS, itemLabel, lineText, type MyEquipment } from "@/lib/equipment";

import { AnswerHandOver } from "./answer-form";

/**
 * One's own equipment (slice 2.4), in the worker app and for a manager linked to their own record: what the
 * company says one holds, "I received this" or "This is wrong", and what one had before.
 */
export function MyEquipmentView({ mine }: { mine: MyEquipment }) {
  // Signed on paper counts as settled, but the person can still say it is wrong.
  const asked = mine.held.filter((h) => h.to_answer.some((a) => !a.on_paper));
  const settled = mine.held.filter((h) => h.to_answer.every((a) => a.on_paper));
  return (
    <div className="flex flex-col gap-6">
      {asked.length > 0 ? (
        <section aria-labelledby="to-confirm" className="flex flex-col gap-3">
          <h2 id="to-confirm" className="m-0 font-display text-lg font-bold">
            Did you receive {asked.length === 1 ? "this" : "these"}?
          </h2>
          <ul className="m-0 flex list-none flex-col gap-3 p-0" data-testid="equipment-to-confirm">
            {asked.flatMap((h) =>
              h.to_answer
                .filter((a) => !a.on_paper)
                .map((a) => {
                  const label = itemLabel({ ...h, quantity: a.quantity }, true);
                  return (
                    <li
                      key={a.movement_id}
                      className="flex flex-col gap-2 rounded-xl border border-foreground px-4 py-3"
                    >
                      <span className="text-base font-semibold break-words">{label}</span>
                      <span className="text-sm text-fg-muted">
                        {h.name && h.tag ? `${h.kind} · ` : ""}
                        {CONDITION_LABELS[h.condition]} · given {formatDate(a.on)}
                        {a.by ? ` by ${a.by}` : ""}
                      </span>
                      {a.said_wrong ? (
                        <Status tone="action">You said it&apos;s wrong. HR can see it</Status>
                      ) : (
                        <Status tone="pending">Not confirmed</Status>
                      )}
                      {a.confirmed_as ? (
                        <p className="m-0 text-sm break-words">
                          You confirmed “{a.confirmed_as}”. Its details changed since, so please
                          check again.
                        </p>
                      ) : null}
                      {a.mine ? (
                        <p className="m-0 text-sm">
                          You recorded this one yourself, so another manager has to record it.
                        </p>
                      ) : (
                        <AnswerHandOver
                          movementId={a.movement_id}
                          label={label}
                          saidWrong={a.said_wrong}
                        />
                      )}
                    </li>
                  );
                }),
            )}
          </ul>
        </section>
      ) : null}

      <section aria-labelledby="with-me" className="flex flex-col gap-3">
        <h2 id="with-me" className="m-0 font-display text-lg font-bold">
          With you
        </h2>
        {settled.length === 0 ? (
          <p className="m-0 text-sm text-fg-muted">
            {asked.length > 0
              ? "Things show here once you confirm them."
              : "Nothing. What your company gives you shows here."}
          </p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="my-equipment">
            {settled.map((h) => (
              <li
                key={h.item_id}
                className="flex flex-col gap-1 rounded-xl border border-line px-4 py-3"
              >
                <span className="text-[15px] font-semibold break-words">{itemLabel(h, true)}</span>
                <Status tone="done">
                  {h.to_answer.length > 0 ? "Signed on paper" : "Confirmed"}
                </Status>
                <span className="text-sm text-fg-muted">
                  {CONDITION_LABELS[h.condition]} · since {formatDate(h.since_on)}
                </span>
                {h.to_answer.map((a) =>
                  a.mine ? null : (
                    <AnswerHandOver
                      key={a.movement_id}
                      movementId={a.movement_id}
                      label={itemLabel(h)}
                      saidWrong={false}
                      onPaper
                    />
                  ),
                )}
              </li>
            ))}
          </ul>
        )}
        <p className="m-0 text-sm text-fg-muted">
          Giving something back? Hand it to your manager: they record it. Lost or broken? Tell them.
          Nothing here is taken from your pay.
        </p>
      </section>

      {mine.lines.length > 0 ? (
        <details>
          <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium text-fg-muted">
            History · {mine.lines.length}
          </summary>
          <ol className="m-0 flex list-none flex-col gap-2 p-0">
            {mine.lines.map((l) => (
              <li key={l.id} className="flex flex-col border-b border-line pb-2 text-sm">
                <span className="font-medium break-words">
                  {l.item}: {lineText(l, null, "person")}
                  {l.undone ? <span className="font-normal text-fg-muted"> (undone)</span> : null}
                </span>
                {l.reason ? <span className="break-words">{l.reason}</span> : null}
                <span className="text-fg-muted">
                  {formatDate(l.happened_on)}
                  {l.by ? ` · ${l.by}` : ""}
                </span>
              </li>
            ))}
          </ol>
        </details>
      ) : null}
    </div>
  );
}
