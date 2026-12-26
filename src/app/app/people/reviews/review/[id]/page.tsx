import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { PageHeader } from "@/components/page-header";
import { ReviewAnswersView, ReviewNotesView } from "@/components/review-answers";
import { hasAnyPack } from "@/lib/access";
import { reviewState } from "@/lib/reviews";
import { loadGoals } from "@/server/people/goals-data";
import { getPageSession } from "@/server/identity/session";
import { getStaffParts } from "@/server/identity/staff-parts";
import { peoplePageContext } from "@/server/people/page-context";
import { loadReview, loadReviewText, loadRound } from "@/server/people/reviews-data";

import { RouteGate } from "../../../../_shell/slots";
import { goalLine } from "../../../goals/goal-row";
import { ManagerReviewForm, NoteForm } from "../../review-forms";

export const metadata: Metadata = { title: "Review" };

const PATH = "/app/people/reviews";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

async function ReviewPage({ params }: PageProps<"/app/people/reviews/review/[id]">) {
  const [{ id }, ctx] = await Promise.all([params, peoplePageContext()]);
  const review = UUID.test(id) ? await loadReview(ctx.supabase, ctx.organisationId, id) : null;
  if (!review) notFound();
  const [round, session] = await Promise.all([
    loadRound(ctx.supabase, ctx.organisationId, review.roundId),
    getPageSession(),
  ]);
  if (!round) notFound();
  if (session?.active?.linkedWorkerId === review.workerId) {
    return (
      <p className="m-0">
        This is your own review. Read it and write your part under{" "}
        <Link href="/app/my-reviews">My reviews</Link>.
      </p>
    );
  }
  const keeps = hasAnyPack(ctx.access, ["owner", "hr"]);
  const [text, person, goals] = await Promise.all([
    loadReviewText(ctx.supabase, ctx.organisationId, [review.id]),
    ctx.supabase
      .from("workers")
      .select("first_name, last_name")
      .eq("organisation_id", ctx.organisationId)
      .eq("id", review.workerId)
      .maybeSingle(),
    getStaffParts(ctx.organisationId).then((parts) =>
      parts.goals
        ? loadGoals(ctx.supabase, ctx.organisationId, {
            status: null,
            page: 1,
            worker: review.workerId,
          })
        : null,
    ),
  ]);
  const words = text.get(review.id)!;
  const name = person.data ? `${person.data.first_name} ${person.data.last_name}` : "Someone";
  const state = reviewState(review, round, ctx.today);
  return (
    <>
      <PageHeader
        back={{ href: `${PATH}/${round.id}`, label: round.name }}
        eyebrow={round.name}
        title={name}
        description={`${state.words}${state.late ? ". Late" : ""}`}
      />
      <ReviewNotesView notes={words.notes} />
      <section aria-labelledby="self" className="flex max-w-2xl flex-col gap-3">
        <h2 id="self" className="m-0 text-lg font-bold">
          Self-review
        </h2>
        {words.self ? (
          <ReviewAnswersView questions={round.questions} scale={round.scale} answers={words.self} />
        ) : (
          <p className="m-0 text-fg-muted">Not sent yet.</p>
        )}
      </section>
      {goals && goals.rows.length > 0 ? (
        <section aria-labelledby="goals" className="flex max-w-2xl flex-col gap-2">
          <h2 id="goals" className="m-0 text-lg font-bold">
            Goals
          </h2>
          <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm">
            {goals.rows.map((g) => (
              <li key={g.id}>
                {g.title} <span className="text-fg-muted">{goalLine(g, ctx.today)}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <section aria-labelledby="manager" className="flex max-w-2xl flex-col gap-3">
        <h2 id="manager" className="m-0 text-lg font-bold">
          Manager&apos;s review
        </h2>
        {review.status === "open" ? (
          <ManagerReviewForm
            key={review.managerSavedAt ?? "new"}
            review={review}
            round={round}
            answers={words.manager}
            summary={words.summary}
          />
        ) : words.manager ? (
          <ReviewAnswersView
            questions={round.questions}
            scale={round.scale}
            answers={words.manager}
            summary={words.summary}
          />
        ) : (
          <p className="m-0 text-fg-muted">None written.</p>
        )}
      </section>
      {words.comment ? (
        <section aria-labelledby="comment" className="flex max-w-2xl flex-col gap-2">
          <h2 id="comment" className="m-0 text-lg font-bold">
            Their comment
          </h2>
          <p className="m-0 whitespace-pre-line">{words.comment}</p>
        </section>
      ) : null}
      {review.status === "signed" ? <NoteForm reviewId={review.id} step="correction" /> : null}
      {keeps && review.status === "shared" ? <NoteForm reviewId={review.id} step="closed" /> : null}
      {keeps && (review.status === "open" || review.status === "shared") ? (
        <NoteForm reviewId={review.id} step="cancelled" />
      ) : null}
    </>
  );
}

export default function Page(props: PageProps<"/app/people/reviews/review/[id]">) {
  return (
    <RouteGate href="/app/people/reviews/review/[id]">
      <div className="flex flex-col gap-6">
        <ReviewPage {...props} />
      </div>
    </RouteGate>
  );
}
