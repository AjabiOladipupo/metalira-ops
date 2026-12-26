import { formatDate } from "@/lib/dates";
import type { ReviewAnswers, ReviewNote, ReviewQuestion, ReviewScale } from "@/lib/reviews";

/** One side of a review, read only (slice 5.1b): each question with its words and score. */
export function ReviewAnswersView({
  questions,
  scale,
  answers,
  summary,
}: {
  questions: ReviewQuestion[];
  scale: ReviewScale;
  answers: ReviewAnswers;
  summary?: string | null;
}) {
  return (
    <dl className="m-0 flex flex-col gap-3">
      {questions.map((q) => {
        const a = answers[q.id];
        return (
          <div key={q.id} className="rounded-lg border border-line p-3">
            <dt className="text-sm font-semibold">{q.text}</dt>
            <dd className="m-0 text-sm whitespace-pre-line">
              {a?.score ? `${scale.name}: ${scale.steps[a.score - 1]}` : null}
              {a?.score && a.words ? "\n" : null}
              {a?.words ?? (a?.score ? null : "Not answered")}
            </dd>
          </div>
        );
      })}
      {summary ? (
        <div className="rounded-lg border border-line p-3">
          <dt className="text-sm font-semibold">Summary</dt>
          <dd className="m-0 text-sm whitespace-pre-line">{summary}</dd>
        </div>
      ) : null}
    </dl>
  );
}

export function ReviewNotesView({ notes }: { notes: ReviewNote[] }) {
  if (notes.length === 0) return null;
  const words = { correction: "Correction", closed: "Closed", cancelled: "Cancelled" };
  return (
    <ul className="m-0 flex list-none flex-col gap-2 p-0">
      {notes.map((n) => (
        <li key={n.id} className="rounded-lg border border-line p-3 text-sm">
          <p className="m-0 font-semibold">
            {words[n.kind]}, {formatDate(n.writtenAt.slice(0, 10))}
          </p>
          {n.note ? <p className="m-0 whitespace-pre-line">{n.note}</p> : null}
          <p className="m-0">Why: {n.reason}</p>
        </li>
      ))}
    </ul>
  );
}
