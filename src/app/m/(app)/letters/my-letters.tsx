import { ChevronRight } from "lucide-react";
import Link from "next/link";

import { Status, type StatusTone } from "@/components/status";
import { formatDate, formatDateTime, lagosToday } from "@/lib/dates";
import {
  letterStatusLabel,
  type LetterKind,
  type LetterStatus,
  type MyLetter,
  type MyLetterRow,
} from "@/lib/letters";

import { AnswerLetter } from "./answer-letter";
import { LetterText } from "@/components/letters/letter-text";

const day = (at: string) => formatDate(lagosToday(new Date(at)));

const TONES: Record<LetterStatus, StatusTone> = {
  sent: "action",
  signed: "done",
  confirmed: "done",
  paper: "done",
  declined: "partial",
  replaced: "partial",
  withdrawn: "partial",
  cancelled: "partial",
};

/** Where a letter stands, said to the person it was sent to. */
function mine(l: { status: LetterStatus; kind: LetterKind }): string {
  if (l.status === "sent") return l.kind === "sign" ? "To sign" : "To read";
  if (l.status === "declined") return "You didn't agree";
  if (l.status === "confirmed") return "You said you have read it";
  if (l.status === "withdrawn") return "Taken back by your company";
  return letterStatusLabel(l.status, l.kind);
}

/** One's own letters (slice 2.2a), those to answer first. */
export function MyLettersView({
  letters,
  base,
  today,
}: {
  letters: readonly MyLetterRow[];
  base: string;
  today: string;
}) {
  if (letters.length === 0) {
    return (
      <p className="m-0 text-[15px] text-fg-muted">
        No letters yet. Contracts and policies your company sends you come here.
      </p>
    );
  }
  return (
    <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="my-letters">
      {letters.map((l) => (
        <li key={l.id}>
          <Link
            href={`${base}/${l.id}`}
            className="flex min-h-14 items-center gap-3 rounded-xl border border-line px-4 py-3 text-foreground no-underline hover:bg-surface hover:text-foreground"
          >
            <span className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="text-[15px] font-semibold break-words">{l.name}</span>
              <Status tone={TONES[l.status]}>{mine(l)}</Status>
              <span className="text-sm text-fg-muted">
                Sent {day(l.sent_at)}
                {l.status === "sent" && l.due_on
                  ? ` · ${l.due_on < today ? "was due" : "by"} ${formatDate(l.due_on)}`
                  : ""}
                {l.status === "withdrawn" && l.answered_at
                  ? ` · taken back ${day(l.answered_at)}${l.taken_back_by ? ` by ${l.taken_back_by}` : ""}`
                  : ""}
              </span>
            </span>
            <ChevronRight
              strokeWidth={1.75}
              className="size-4 shrink-0 text-fg-muted"
              aria-hidden
            />
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** One of them: to read and answer, or as it was answered. */
export function MyLetterView({
  letter,
  base,
  secret,
}: {
  letter: MyLetter;
  base: string;
  secret: "pin" | "password";
}) {
  const fileHref = `${base}/${letter.id}/file`;
  if (letter.status === "withdrawn" || letter.body === null) {
    return (
      <div className="flex flex-col gap-2">
        <Status tone="partial">Taken back by your company</Status>
        {letter.answered_at ? (
          <span className="text-sm text-fg-muted">
            {letter.taken_back_by ? `By ${letter.taken_back_by}, ` : ""}
            {formatDateTime(letter.answered_at)}
          </span>
        ) : null}
        {letter.reason ? <p className="m-0 text-[15px] break-words">{letter.reason}</p> : null}
      </div>
    );
  }
  if (letter.status === "sent") {
    return (
      <AnswerLetter letter={{ ...letter, body: letter.body }} secret={secret} fileHref={fileHref} />
    );
  }
  const signed = letter.typed_name !== null;
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1" data-testid="my-letter-answer">
        <Status tone={TONES[letter.status]}>{mine(letter)}</Status>
        {letter.answered_at ? (
          <span className="text-sm text-fg-muted">
            {signed ? `Signed electronically as ${letter.typed_name}, ` : ""}
            {formatDateTime(letter.answered_at)}
          </span>
        ) : null}
        {letter.decline_reason ? (
          <span className="text-sm break-words">You said: {letter.decline_reason}</span>
        ) : null}
      </div>
      <article className="rounded-xl border border-line px-4 py-4">
        <LetterText body={letter.body} />
        <p className="m-0 mt-5 text-sm text-fg-muted">
          {letter.kind === "sign" ? "Signed for the company by" : "Sent for the company by"}{" "}
          {letter.signer_name}, {letter.signer_role}
        </p>
      </article>
      <p className="m-0 text-sm text-fg-muted">
        <a
          href={signed ? `${fileHref}?copy=signed` : fileHref}
          className="inline-flex min-h-11 items-center"
        >
          {signed ? "Download the signed copy" : "Download it as a PDF"}
        </a>
        . On a phone others use, delete it from the downloads after.
      </p>
    </div>
  );
}
