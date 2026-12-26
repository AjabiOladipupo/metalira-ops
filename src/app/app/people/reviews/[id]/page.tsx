import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { PageHeader } from "@/components/page-header";
import { Pagination } from "@/components/pagination";
import { Button } from "@/components/ui/button";
import { hasAnyPack } from "@/lib/access";
import { formatDate } from "@/lib/dates";
import { pageWindow, parsePage } from "@/lib/pagination";
import { REVIEW_PAGE_SIZE, reviewState, type Review } from "@/lib/reviews";
import { loadGroups } from "@/server/people/groups";
import { peoplePageContext } from "@/server/people/page-context";
import { loadRound, loadRoundReviews } from "@/server/people/reviews-data";
import { loadPeople } from "@/server/people/training-data";

import { RouteGate } from "../../../_shell/slots";
import { ownRecordToLeaveOut } from "../../training/own-record";
import { AddPeopleForm } from "../review-forms";

export const metadata: Metadata = { title: "Review round" };

const PATH = "/app/people/reviews";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() ?? "";

const LISTS = [
  ["all", "All"],
  ["late", "Late"],
  ["open", "Being written"],
  ["shared", "Waiting for sign-off"],
  ["signed", "Signed"],
  ["cancelled", "Cancelled"],
] as const;

async function Round({ params, searchParams }: PageProps<"/app/people/reviews/[id]">) {
  const [{ id }, query, ctx] = await Promise.all([params, searchParams, peoplePageContext()]);
  const round = UUID.test(id) ? await loadRound(ctx.supabase, ctx.organisationId, id) : null;
  if (!round) notFound();
  const keeps = hasAnyPack(ctx.access, ["owner", "hr"]);
  const except = await ownRecordToLeaveOut(false);
  const [all, people, groups] = await Promise.all([
    loadRoundReviews(ctx.supabase, ctx.organisationId, round.id),
    loadPeople(ctx.supabase, ctx.organisationId, keeps),
    keeps ? loadGroups(ctx.supabase, ctx.organisationId) : [],
  ]);
  const names = new Map(people.map((p) => [p.id, p.name]));
  const asked = first(query.list);
  const list = LISTS.find(([key]) => key === asked)?.[0] ?? "all";
  const state = (r: Review) => reviewState(r, round, ctx.today);
  // One's own is read under My reviews, never among the team's.
  const rows = all
    .filter((r) => r.workerId !== except)
    .map((r) => ({ review: r, ...state(r), name: names.get(r.workerId) ?? "Someone who has left" }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const shown = rows.filter(
    (r) => list === "all" || (list === "late" ? r.late : r.review.status === list),
  );
  const page = parsePage(first(query.page));
  const hrefFor = (l: string, p = 1) => `${PATH}/${round.id}?list=${l}${p > 1 ? `&page=${p}` : ""}`;
  const late = rows.filter((r) => r.late).length;
  return (
    <>
      <PageHeader
        back={{ href: PATH, label: "Reviews" }}
        eyebrow="Review round"
        title={round.name}
        description={`${late} late of ${rows.length}. Self-reviews by ${formatDate(round.selfDueOn)}, all signed by ${formatDate(round.dueOn)}.`}
      />
      <section aria-labelledby="people" className="flex max-w-2xl flex-col gap-3">
        <h2 id="people" className="m-0 text-lg font-bold">
          People
        </h2>
        <nav aria-label="Which ones" className="flex flex-wrap gap-2">
          {LISTS.map(([key, label]) => (
            <Button
              key={key}
              asChild
              variant={key === list ? "default" : "outline"}
              className="h-11 rounded-lg"
            >
              <Link href={hrefFor(key)} aria-current={key === list ? "page" : undefined}>
                {label}
              </Link>
            </Button>
          ))}
        </nav>
        {shown.length === 0 ? (
          <p className="m-0 text-fg-muted">Nobody here.</p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="round-reviews">
            {shown.slice((page - 1) * REVIEW_PAGE_SIZE, page * REVIEW_PAGE_SIZE).map((r) => (
              <li key={r.review.id}>
                <Link
                  href={`${PATH}/review/${r.review.id}`}
                  className="flex flex-col gap-0.5 rounded-lg border border-line p-3 text-foreground no-underline hover:bg-surface"
                >
                  <span className="font-semibold">{r.name}</span>
                  <span className="text-sm text-fg-muted">
                    {r.words}
                    {r.late ? ". Late" : ""}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        <Pagination
          label="People"
          pages={pageWindow(shown.length, page, REVIEW_PAGE_SIZE as 50)}
          hrefFor={(n) => hrefFor(list, n)}
        />
      </section>
      {keeps ? (
        <section aria-labelledby="add" className="flex flex-col gap-3">
          <h2 id="add" className="m-0 text-lg font-bold">
            Add people
          </h2>
          <AddPeopleForm roundId={round.id} people={people} groups={groups} />
        </section>
      ) : null}
    </>
  );
}

export default function Page(props: PageProps<"/app/people/reviews/[id]">) {
  return (
    <RouteGate href="/app/people/reviews/[id]">
      <div className="flex flex-col gap-6">
        <Round {...props} />
      </div>
    </RouteGate>
  );
}
