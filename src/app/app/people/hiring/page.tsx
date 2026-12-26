import type { Metadata } from "next";
import Link from "next/link";

import { EmptyState } from "@/components/empty-state";
import { Illustration } from "@/components/illustration";
import { PageHeader } from "@/components/page-header";
import { countWords, HIRING_PATH, noCounts, openingPath } from "@/lib/hiring";
import { loadOpeningChoices, loadOpenings, loadStageCounts } from "@/server/people/hiring-data";
import { peoplePageContext } from "@/server/people/page-context";

import { RouteGate } from "../../_shell/slots";
import { OpeningForm } from "./hiring-forms";

export const metadata: Metadata = { title: "Hiring" };

/** People > Hiring (slice 5.4a): the jobs the company is filling and who applied. */
async function Hiring() {
  const ctx = await peoplePageContext();
  const [openings, counts, choices] = await Promise.all([
    loadOpenings(ctx.supabase, ctx.organisationId),
    loadStageCounts(ctx.supabase, ctx.organisationId),
    loadOpeningChoices(ctx.supabase, ctx.organisationId),
  ]);
  return (
    <>
      <PageHeader
        back={{ href: "/app/people", label: "People" }}
        eyebrow="People"
        title="Hiring"
        description="The jobs you're filling and who applied for them."
      />
      {openings.length === 0 ? (
        <EmptyState
          illustration={<Illustration name="all-covered" size="empty" decorative />}
          message="No openings yet. Add the job you're hiring for."
          noAction="The form to add one is below."
          help="hiring"
        />
      ) : (
        <ul className="m-0 flex max-w-2xl list-none flex-col gap-2 p-0" data-testid="openings">
          {openings.map((o) => (
            <li key={o.id}>
              <Link
                href={openingPath(o.id)}
                className="flex flex-col gap-0.5 rounded-lg border border-line p-3 text-foreground no-underline hover:bg-surface"
              >
                <span className="font-semibold">
                  {o.title}
                  {o.status === "closed" ? " (closed)" : ""}
                </span>
                <span className="text-sm text-fg-muted tabular-nums">
                  {countWords(counts.get(o.id) ?? noCounts())}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <section aria-labelledby="new-opening" className="flex flex-col gap-3">
        <h2 id="new-opening" className="m-0 text-lg font-bold">
          Add an opening
        </h2>
        <OpeningForm departments={choices.departments} sites={choices.sites} />
      </section>
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href={HIRING_PATH}>
      <div className="flex flex-col gap-6">
        <Hiring />
      </div>
    </RouteGate>
  );
}
