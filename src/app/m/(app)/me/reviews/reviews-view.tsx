"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { FormAlert } from "@/components/form";
import { ReviewAnswersView, ReviewNotesView } from "@/components/review-answers";
import { draftOf, ReviewFields, TextArea, type Draft } from "@/components/review-fields";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/dates";
import type { MyReview } from "@/server/people/reviews-data";
import { selfReviewAction, signReviewAction } from "@/server/people/own-review-actions";

type Outcome = { ok: true } | { ok: false; message: string };

function useSend() {
  const router = useRouter();
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<string>();
  const [pending, start] = useTransition();
  function send(run: () => Promise<Outcome>, message: string) {
    setError(undefined);
    setDone(undefined);
    start(async () => {
      try {
        const r = await run();
        if (!r.ok) return setError(r.message);
        setDone(message);
        router.refresh();
      } catch {
        setError("That was not sent. Check your connection and try again.");
      }
    });
  }
  return { send, error, done, pending };
}

function ReviewCard({ review }: { review: MyReview }) {
  const { send, error, done, pending } = useSend();
  const { round, text } = review;
  const writing = review.status === "open" && review.selfSubmittedAt === null;
  const [draft, setDraft] = useState<Draft>(() => draftOf(round.questions, text.self));
  const [comment, setComment] = useState("");
  const self = (submit: boolean) =>
    send(
      () => selfReviewAction({ reviewId: review.id, answers: draft, submit }),
      submit ? "Sent to your manager." : "Saved. Only you can see it until you send it.",
    );
  const where = {
    open: writing
      ? `Write your part by ${formatDate(round.selfDueOn)}`
      : "Sent. Waiting for your manager",
    shared: `Read and sign by ${formatDate(round.dueOn)}`,
    signed: review.closedWithoutSignature ? "Closed without your signature" : "Signed",
    cancelled: "Cancelled",
  }[review.status];
  return (
    <li className="flex flex-col gap-3 rounded-xl border border-line p-4">
      <div className="flex flex-col gap-0.5">
        <span className="text-[15px] font-semibold">{round.name}</span>
        <span className="text-sm text-fg-muted tabular-nums">{where}</span>
      </div>
      <ReviewNotesView notes={text.notes} />
      {text.manager ? (
        <>
          <h3 className="m-0 text-base font-bold">Your manager&apos;s review</h3>
          <ReviewAnswersView
            questions={round.questions}
            scale={round.scale}
            answers={text.manager}
            summary={text.summary}
          />
        </>
      ) : null}
      {writing ? (
        <form
          noValidate
          aria-label={`Self-review, ${round.name}`}
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            self(true);
          }}
        >
          <ReviewFields
            questions={round.questions}
            scale={round.scale}
            draft={draft}
            onChange={setDraft}
          />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" className="h-11 rounded-lg" disabled={pending}>
              Send to my manager
            </Button>
            <Button
              type="button"
              variant="outline"
              className="h-11 rounded-lg"
              disabled={pending}
              onClick={() => self(false)}
            >
              Save for later
            </Button>
          </div>
        </form>
      ) : text.self ? (
        <details>
          <summary className="flex min-h-11 cursor-pointer items-center font-semibold">
            Your self-review
          </summary>
          <ReviewAnswersView questions={round.questions} scale={round.scale} answers={text.self} />
        </details>
      ) : null}
      {text.comment ? (
        <p className="m-0 text-sm whitespace-pre-line">Your comment: {text.comment}</p>
      ) : null}
      {review.status === "shared" ? (
        <form
          noValidate
          aria-label={`Sign, ${round.name}`}
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            send(() => signReviewAction({ reviewId: review.id, comment }), "Signed.");
          }}
        >
          <TextArea
            label="Your comment (optional)"
            value={comment}
            onChange={setComment}
            hint="Signing says you have read it, not that you agree. It can't be changed after."
          />
          <Button type="submit" className="h-11 self-start rounded-lg" disabled={pending}>
            Sign
          </Button>
        </form>
      ) : null}
      <FormAlert message={error} />
      {done ? (
        <p role="status" className="m-0 text-sm">
          {done}
        </p>
      ) : null}
    </li>
  );
}

export function MyReviewsView({ reviews }: { reviews: MyReview[] }) {
  if (reviews.length === 0) return <p className="m-0 text-[15px]">No reviews yet.</p>;
  return (
    <ul className="m-0 flex list-none flex-col gap-3 p-0" data-testid="my-reviews">
      {reviews.map((r) => (
        <ReviewCard key={`${r.id}:${r.status}`} review={r} />
      ))}
    </ul>
  );
}
