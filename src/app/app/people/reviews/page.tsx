import type { Metadata } from "next";
import Link from "next/link";

import { EmptyState } from "@/components/empty-state";
import { Illustration } from "@/components/illustration";
import { PageHeader } from "@/components/page-header";
import { canSeeArea, hasAnyPack } from "@/lib/access";
import { formatDate } from "@/lib/dates";
import { loadGroups } from "@/server/people/groups";
import { peoplePageContext } from "@/server/people/page-context";
import { loadForms, loadRounds } from "@/server/people/reviews-data";
import { loadPeople } from "@/server/people/training-data";

import { RouteGate } from "../../_shell/slots";
import { ArchiveForm, ReviewFormBuilder, StartRoundForm } from "./review-forms";

export const metadata: Metadata = { title: "Reviews" };

const PATH = "/app/people/reviews";

/** People > Reviews (slice 5.1b): the rounds one may see; owner and HR start them and keep forms. */
async function Reviews() {
  const ctx = await peoplePageContext();
  const keeps = hasAnyPack(ctx.access, ["owner", "hr"]);
  const [rounds, forms, people, groups] = await Promise.all([
    loadRounds(ctx.supabase, ctx.organisationId),
    keeps ? loadForms(ctx.supabase, ctx.organisationId) : [],
    keeps ? loadPeople(ctx.supabase, ctx.organisationId, true) : [],
    keeps ? loadGroups(ctx.supabase, ctx.organisationId) : [],
  ]);
  return (
    <>
      <PageHeader
        back={
          canSeeArea(ctx.access, "people") ? { href: "/app/people", label: "People" } : undefined
        }
        eyebrow="People"
        title="Reviews"
        description={
          keeps
            ? "Review rounds: a self-review, the manager's review and a sign-off."
            : "Your team's reviews."
        }
      />
      <section aria-labelledby="rounds" className="flex max-w-2xl flex-col gap-3">
        <h2 id="rounds" className="m-0 text-lg font-bold">
          Rounds
        </h2>
        {rounds.length === 0 ? (
          <EmptyState
            illustration={<Illustration name="all-covered" size="empty" decorative />}
            message={
              keeps
                ? "No rounds yet. Make a form, then start a round."
                : "No rounds yet. Your team's appear here once a round starts."
            }
            noAction="Owners and HR start a round from the forms here."
            help="reviews"
          />
        ) : (
          <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="review-rounds">
            {rounds.map((r) => (
              <li key={r.id}>
                <Link
                  href={`${PATH}/${r.id}`}
                  className="flex flex-col gap-0.5 rounded-lg border border-line p-3 text-foreground no-underline hover:bg-surface"
                >
                  <span className="font-semibold">{r.name}</span>
                  <span className="text-sm text-fg-muted tabular-nums">
                    Self-reviews by {formatDate(r.selfDueOn)}. All signed by {formatDate(r.dueOn)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
      {keeps && forms.length > 0 ? (
        <section aria-labelledby="start" className="flex flex-col gap-3">
          <h2 id="start" className="m-0 text-lg font-bold">
            Start a round
          </h2>
          <StartRoundForm forms={forms} people={people} groups={groups} />
        </section>
      ) : null}
      {keeps ? (
        <section aria-labelledby="forms" className="flex max-w-2xl flex-col gap-3">
          <h2 id="forms" className="m-0 text-lg font-bold">
            Forms
          </h2>
          {forms.map((f) => (
            <details key={f.id} className="rounded-lg border border-line p-3">
              <summary className="flex min-h-11 cursor-pointer items-center font-semibold">
                {f.name}
              </summary>
              <div className="flex flex-col gap-3 pt-2">
                <p className="m-0 text-sm text-fg-muted">
                  Changing a form does not change rounds already started.
                </p>
                <ReviewFormBuilder form={f} />
                <ArchiveForm formId={f.id} />
              </div>
            </details>
          ))}
          <h3 className="m-0 text-base font-bold">New form</h3>
          <ReviewFormBuilder />
        </section>
      ) : null}
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href={PATH}>
      <div className="flex flex-col gap-6">
        <Reviews />
      </div>
    </RouteGate>
  );
}
