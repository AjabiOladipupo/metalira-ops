import Link from "next/link";

import { IdCardBack, IdCardFront } from "@/components/id-card";
import { Status } from "@/components/status";
import { canSeeArea, hasAnyPack } from "@/lib/access";
import { addDays, formatDate, lagosToday } from "@/lib/dates";
import { STOP_LABELS, cardOrdinal } from "@/lib/id-cards";
import {
  ID_CARD_MAKERS,
  ID_CARD_READERS,
  idCardsOn,
  loadCardFaces,
  loadCardHistory,
  loadCardPeople,
  type CardHistoryRow,
} from "@/server/people/id-cards";
import type { PeoplePageContext } from "@/server/people/page-context";
import { signPhotoLinks } from "@/server/people/profile-photos";

import { Section } from "./display";
import { GiveNoticeForm, MakeCardForm, StopCardForm } from "./id-card-forms";
import { PrintOneCard } from "./id-card-print";

const day = (at: string) => formatDate(lagosToday(new Date(at)));

function historyLine(card: CardHistoryRow): string {
  const { stop } = card;
  if (!stop) {
    return card.works ? "works" : `ran to ${formatDate(card.validUntil)}`;
  }
  const until =
    card.works && stop.keepUntil ? `, and works until ${formatDate(stop.keepUntil)}` : "";
  return `${STOP_LABELS[stop.kind]} on ${day(stop.at)}${stop.reason ? ` (${stop.reason})` : ""}${until}`;
}

/** ID card (slice ID.1) on the person page. Nothing until the company turns cards on. */
export async function IdCardSection({
  ctx,
  workerId,
  name,
}: {
  ctx: PeoplePageContext;
  workerId: string;
  name: string;
}) {
  const { supabase, organisationId, access, today } = ctx;
  if (!hasAnyPack(access, ID_CARD_READERS) || !canSeeArea(access, "people")) return null;
  const [on, people, history] = await Promise.all([
    idCardsOn(supabase, organisationId),
    loadCardPeople(supabase, organisationId, [workerId]),
    loadCardHistory(supabase, organisationId, workerId),
  ]);
  if (!on && history.length === 0) return null;
  const person = people[0] ?? null;
  const current = history.find((c) => c.works && c.id === person?.cardId) ?? null;
  const maker = hasAnyPack(access, ID_CARD_MAKERS);
  const [faces, links] = await Promise.all([
    current
      ? loadCardFaces(supabase, organisationId, [current.id], maker ? "with codes" : "no codes")
      : [],
    person?.photoPath ? signPhotoLinks(supabase, [person.photoPath]) : new Map<string, string>(),
  ]);
  const face = faces[0]?.face ?? null;
  const url = person?.photoPath ? links.get(person.photoPath) : undefined;
  const photo = person?.photoId && url ? { id: person.photoId, url } : null;
  const canMake = on && person !== null && maker;
  const soon = current !== null && current.validUntil <= addDays(today, 30);
  // Their own profile picture needs any reading; HR's own picture needs one after any removal.
  const noticeNeeded = person !== null && (!person.notice || (!photo && person.noticeAgain));

  return (
    <Section
      id="id-card"
      title="ID card"
      description="Shows their picture, name, job title, staff ID and company. Anyone can scan it to check it."
    >
      {!on ? (
        <p className="m-0 text-sm">ID cards are off, so no card passes a check.</p>
      ) : current ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <Status tone="done">Card works until {formatDate(current.validUntil)}</Status>
          {soon ? <Status tone="action">Renew it soon</Status> : null}
        </div>
      ) : person ? (
        <Status tone="pending">No card</Status>
      ) : (
        <p className="m-0 text-sm">They have left, so they can&apos;t have a card.</p>
      )}
      {face ? (
        <div className="flex flex-wrap gap-6" data-testid="id-card-preview">
          <div className="w-60 max-w-full">
            <IdCardFront face={face} />
          </div>
          <div className="w-60 max-w-full">
            <IdCardBack face={face} />
          </div>
        </div>
      ) : null}
      {face && !face.code ? (
        <p className="m-0 text-sm">
          {maker
            ? "This card still works, but its code can't be printed again. Replace it to print one."
            : "The code to scan is left out here. An owner, a super admin or HR sees it."}
        </p>
      ) : null}
      {current && person?.detailsChanged ? (
        <p className="m-0 text-sm" data-testid="id-card-details-changed">
          Their name, job title, department or staff ID changed since this card was made. Replace it
          to show the new details.
        </p>
      ) : null}
      {current && person?.pictureChanged ? (
        <p className="m-0 text-sm">
          Their profile picture changed since. The card keeps the old one.
        </p>
      ) : null}

      {canMake && person ? (
        !person.jobTitle ? (
          <p className="m-0 text-sm">
            Add their job title first.{" "}
            <Link href={`/app/people/${workerId}/edit`}>Edit details</Link>
          </p>
        ) : noticeNeeded ? (
          person.own ? (
            <p className="m-0 text-sm">
              Read the notice about ID cards yourself first, in{" "}
              <Link href="/app/my-time">My time</Link>.
            </p>
          ) : (
            <GiveNoticeForm workerId={workerId} name={name} again={Boolean(person.notice)} />
          )
        ) : person.own && !photo ? (
          <p className="m-0 text-sm">
            <Link href="/app/settings/account">Add your own profile picture</Link>. Your card uses
            that one.
          </p>
        ) : current ? (
          <details data-testid="new-id-card">
            <summary className="flex min-h-11 w-fit cursor-pointer items-center text-sm font-medium underline underline-offset-4">
              Renew or replace
            </summary>
            <div className="pt-1">
              <MakeCardForm
                key={current.id}
                workerId={workerId}
                name={name}
                photo={photo}
                replace={{
                  id: current.id,
                  picture: current.hrPicture ? (face?.photo ?? null) : null,
                }}
              />
            </div>
          </details>
        ) : (
          <MakeCardForm workerId={workerId} name={name} photo={photo} />
        )
      ) : null}
      {on && current && face?.code && maker ? <PrintOneCard cardId={current.id} /> : null}
      {current && maker ? (
        <StopCardForm
          key={current.id}
          cardId={current.id}
          name={name}
          older={history.some((c) => c.works && c.id !== current.id)}
        />
      ) : null}

      {history.length > 0 ? (
        <details>
          <summary className="flex min-h-11 w-fit cursor-pointer items-center text-sm font-medium underline underline-offset-4">
            Card history ({history.length})
          </summary>
          <ol
            className="m-0 flex list-none flex-col gap-2 p-0 pt-1 text-sm"
            data-testid="id-card-history"
          >
            {history.map((card) => (
              <li key={card.id}>
                <span className="font-semibold">{cardOrdinal(card.number)} card</span>, issued{" "}
                {formatDate(card.issuedOn)}: {historyLine(card)}.{" "}
                <span className="text-fg-muted">
                  {card.hrPicture ? "Picture added for the card by " : "Picture confirmed by "}
                  {card.confirmedBy ?? "someone no longer here"}
                  {card.selfConfirmed ? " (their own, as the only person who could)" : ""}.
                  {card.printedAt ? ` Downloaded to print, last on ${day(card.printedAt)}.` : ""}
                </span>
              </li>
            ))}
          </ol>
        </details>
      ) : null}
    </Section>
  );
}
