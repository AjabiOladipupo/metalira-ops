import type { Metadata } from "next";
import Link from "next/link";

import { PageHeader } from "@/components/page-header";
import { Pagination } from "@/components/pagination";
import { Button } from "@/components/ui/button";
import { personHref } from "@/lib/person-tabs";
import { hasAnyPack } from "@/lib/access";
import { CARDS_AT_ONCE } from "@/lib/id-cards";
import { pageWindow, parsePage } from "@/lib/pagination";
import {
  ID_CARD_MAKERS,
  idCardsOn,
  loadCardPeople,
  type CardPerson,
} from "@/server/people/id-cards";
import { peoplePageContext } from "@/server/people/page-context";
import { signPhotoLinks } from "@/server/people/profile-photos";

import { RouteGate } from "../../_shell/slots";
import { MakeManyForm } from "./make-many";

export const metadata: Metadata = { title: "ID cards" };

const PATH = "/app/people/id-cards";
const WAITING_SHOWN = 100;

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** Why somebody has no card yet, and what to do. */
function Waiting({
  one,
  title,
  body,
  people,
  id,
}: {
  /** The words after "1". */
  one: string;
  title: string;
  body: string;
  people: CardPerson[];
  id: string;
}) {
  if (people.length === 0) return null;
  return (
    <details className="rounded-xl border border-line px-4 py-2" data-testid={`waiting-${id}`}>
      <summary className="flex min-h-11 cursor-pointer items-center text-sm font-semibold">
        {people.length} {people.length === 1 ? one : title}
      </summary>
      <p className="m-0 pb-2 text-sm">{body}</p>
      <ul className="m-0 flex list-none flex-col p-0 pb-2 text-sm">
        {people.slice(0, WAITING_SHOWN).map((p) => (
          <li key={p.workerId}>
            <Link
              href={personHref(p.workerId, "id-card")}
              className="flex min-h-11 items-center gap-2"
            >
              {p.name} · {p.staffId}
            </Link>
          </li>
        ))}
      </ul>
      {people.length > WAITING_SHOWN ? (
        <p className="m-0 pb-2 text-sm text-fg-muted">
          The first {WAITING_SHOWN} are shown. Find the others in People.
        </p>
      ) : null}
    </details>
  );
}

/** People > ID cards (slice ID.1): make cards for many people, and who is waiting for what. */
async function MakeCards({
  searchParams,
}: Pick<PageProps<"/app/people/id-cards">, "searchParams">) {
  const page = parsePage(first((await searchParams).page));
  const { supabase, organisationId, access } = await peoplePageContext();
  const [on, people] = await Promise.all([
    idCardsOn(supabase, organisationId),
    loadCardPeople(supabase, organisationId),
  ]);
  const of = (state: CardPerson["state"]) => people.filter((p) => p.state === state);
  const cards = of("card");
  const ready = of("ready");
  const pages = pageWindow(ready.length, page, CARDS_AT_ONCE);
  const shown = ready.slice(Math.max(pages.from - 1, 0), pages.to);
  const links = await signPhotoLinks(
    supabase,
    shown.flatMap((p) => p.photoPath ?? []),
  );
  const canMake = hasAnyPack(access, ID_CARD_MAKERS);
  return (
    <>
      <PageHeader
        back={{ href: "/app/people", label: "People" }}
        eyebrow="People"
        title="ID cards"
        description={`${cards.length} of ${people.length} people have a card.`}
        actions={
          <>
            <Button asChild variant="outline">
              <Link href={`${PATH}/notice`}>The notice, to show or print</Link>
            </Button>
            {on && canMake && cards.length > 0 ? (
              <Button asChild>
                <Link href={`${PATH}/print`}>Print cards</Link>
              </Button>
            ) : null}
          </>
        }
      />
      {!on ? (
        <p className="m-0 text-sm">
          ID cards are off. An owner or a super admin turns them on in{" "}
          <Link href="/app/settings/id-cards">Settings &gt; ID cards</Link>.
        </p>
      ) : (
        <>
          <section className="flex flex-col gap-3" aria-labelledby="ready">
            <h2 id="ready" className="m-0 type-h3">
              {ready.length === 0 ? "No pictures to check" : `${ready.length} ready for a card`}
            </h2>
            {canMake ? (
              <MakeManyForm
                key={pages.page}
                people={shown.map((p) => ({
                  workerId: p.workerId,
                  photoId: p.photoId ?? "",
                  name: p.name,
                  detail: [p.jobTitle, p.staffId].filter(Boolean).join(" · "),
                  url: links.get(p.photoPath ?? "") ?? null,
                  own: p.own,
                }))}
              />
            ) : (
              <p className="m-0 text-sm">An owner, a super admin or HR makes the cards.</p>
            )}
            {ready.length > CARDS_AT_ONCE ? (
              <Pagination
                pages={pages}
                hrefFor={(n) => `${PATH}?page=${n}`}
                label="Pictures to check"
              />
            ) : null}
          </section>
          {people.some((p) => p.detailsChanged || !["card", "ready"].includes(p.state)) ? (
            <section className="flex flex-col gap-3" aria-labelledby="waiting">
              <h2 id="waiting" className="m-0 type-h3">
                Not ready yet
              </h2>
              <Waiting
                id="notice"
                one="hasn't read the notice"
                title="haven't read the notice"
                body="They read it in the app, under Me > My ID card. For someone who doesn't use the app, show or print it, then record that on their page."
                people={of("notice")}
              />
              <Waiting
                id="no_picture"
                one="has no picture"
                title="have no picture"
                body="They add one in the app, under Me. For someone who doesn't use the app, take one for the card on their page."
                people={of("no_picture")}
              />
              <Waiting
                id="no_job_title"
                one="has no job title"
                title="have no job title"
                body="The card shows it, so add it first."
                people={of("no_job_title")}
              />
              <Waiting
                id="changed"
                one="has a card with old details"
                title="have a card with old details"
                body="Their name, job title, department or staff ID changed since. Replace the card to show the new details."
                people={cards.filter((p) => p.detailsChanged)}
              />
            </section>
          ) : null}
        </>
      )}
    </>
  );
}

export default function IdCardsPage({ searchParams }: PageProps<"/app/people/id-cards">) {
  return (
    <RouteGate href="/app/people/id-cards">
      <MakeCards searchParams={searchParams} />
    </RouteGate>
  );
}
