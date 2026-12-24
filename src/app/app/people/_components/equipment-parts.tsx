import { Status, type StatusTone } from "@/components/status";
import { formatDate, formatDateTime } from "@/lib/dates";
import { WRONG_REASON_SAYS, answerLabel, lineText, type EquipmentLine } from "@/lib/equipment";

export function answerTone(answer: "received" | "wrong" | null): StatusTone {
  return answer === "received" ? "done" : answer === "wrong" ? "action" : "pending";
}

export function AnswerStatus({ answer }: { answer: "received" | "wrong" | null }) {
  return <Status tone={answerTone(answer)}>{answerLabel(answer)}</Status>;
}

/** The history, newest first. A line taken back stays, marked, beside the one that took it back. */
export function EquipmentHistory({
  lines,
  siteNames,
  about,
  most,
}: {
  lines: readonly EquipmentLine[];
  siteNames: ReadonlyMap<string, string>;
  about: "item" | "person";
  /** The read stops here: say so. */
  most: number;
}) {
  return (
    <>
      <ol className="m-0 flex list-none flex-col gap-3 p-0" data-testid="equipment-history">
        {lines.map((l) => (
          <li key={l.id} className="flex flex-col gap-0.5 border-b border-line pb-3 text-sm">
            <span className="flex flex-wrap items-baseline justify-between gap-x-4">
              <span className="text-[15px] font-medium break-words">
                {about === "person" ? `${l.item}: ` : ""}
                {lineText(l, l.site_id ? (siteNames.get(l.site_id) ?? null) : null, about)}
                {l.undone ? <span className="font-normal text-fg-muted"> (undone)</span> : null}
              </span>
              <span className="text-fg-muted">{formatDate(l.happened_on)}</span>
            </span>
            {l.reason ? <span className="break-words">{l.reason}</span> : null}
            {l.answers.map((a) => (
              <span key={a.at} className="break-words">
                {a.answer === "received"
                  ? a.how === "paper"
                    ? `Signed on paper${a.document ? ", form on file" : ""}, ${formatDateTime(a.at)}`
                    : `Confirmed in the app${a.called === l.item ? "" : ` as “${a.called}”`}, ${formatDateTime(a.at)}`
                  : `Said it's wrong, ${formatDateTime(a.at)}: ${WRONG_REASON_SAYS[a.wrong_reason ?? "other"]}${a.note ? `. ${a.note}` : ""}`}
              </span>
            ))}
            <span className="text-xs text-fg-muted">
              Recorded by {l.by ?? "a manager"}, {formatDateTime(l.recorded_at)}
            </span>
          </li>
        ))}
      </ol>
      {lines.length >= most ? (
        <p className="m-0 text-sm text-fg-muted">
          The last {most} lines. A copy of the company&apos;s data has all of them.
        </p>
      ) : null}
    </>
  );
}

/**
 * Before somebody leaves, and on their final pay (slice 2.4): what they still hold. A note only: it stops
 * nothing, and nothing here is taken from pay.
 */
export function StillHeldNote({
  people,
}: {
  people: readonly { name?: string; items: readonly string[] }[];
}) {
  if (people.length === 0) return null;
  return (
    <div
      className="flex flex-col gap-1 rounded-xl bg-surface px-4 py-3 text-sm"
      data-testid="still-held"
    >
      {people.map((p, i) => (
        <p key={i} className="m-0 break-words">
          <strong>{p.name ? `${p.name} still has` : "Still with them"}:</strong>{" "}
          {p.items.slice(0, 10).join(", ")}
          {p.items.length > 10 ? ` and ${p.items.length - 10} more` : ""}.
        </p>
      ))}
      <p className="m-0 text-fg-muted">
        For your information. It never holds final pay back, and nothing is taken from pay for it.
      </p>
    </div>
  );
}
