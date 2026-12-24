import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";

import { PageHeader } from "@/components/page-header";
import { Status } from "@/components/status";
import { Button } from "@/components/ui/button";
import { formatDate, formatDateTime } from "@/lib/dates";
import { PDF_FINGERPRINT } from "@/lib/letters";
import {
  LINK_ACCEPTANCE,
  OFFERS_PATH,
  OFFER_STATE_LABELS,
  OFFER_STATE_TONES,
  type OfferFacts,
} from "@/lib/offers";
import { personHref } from "@/lib/person-tabs";
import { loadOfferFacts } from "@/server/people/offers-data";
import { peoplePageContext } from "@/server/people/page-context";

import { RouteGate } from "../../../../_shell/slots";
import { DetailList, Section } from "../../../_components/display";
import {
  CloseOfferForm,
  JoinOfferButtons,
  NewLinkButton,
  PersonCopyForm,
  WithdrawOfferForm,
  WrongAddressForm,
} from "../_components/offer-forms";

export const metadata: Metadata = { title: "Job offer" };

const groups = (sha: string) => sha.match(/.{1,8}/g)!.join(" ");

function linkLine(l: OfferFacts["links"][number]): string {
  const went = {
    sent: `Sent ${formatDateTime(l.sent_at)}`,
    failed: `${formatDateTime(l.sent_at)}: the email didn't go`,
    limit: `${formatDateTime(l.sent_at)}: not sent, the day's emails were used up`,
    off: `${formatDateTime(l.sent_at)}: not sent, email isn't set up`,
  }[l.delivery];
  return [
    went,
    l.opened_at ? `opened ${formatDateTime(l.opened_at)}` : null,
    l.failed_checks > 0
      ? `${l.failed_checks} wrong ${l.failed_checks === 1 ? "address" : "addresses"} typed`
      : null,
    l.ended ? "ended" : `works until ${formatDateTime(l.expires_at)}`,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** One offer's facts (slice 2.2b). Its text opens as the PDF, which the database counts and logs. */
async function OfferDetail({
  params,
}: {
  params: PageProps<"/app/people/letters/offers/[id]">["params"];
}) {
  const [{ id }, ctx] = await Promise.all([params, peoplePageContext()]);
  if (!z.uuid().safeParse(id).success) notFound();
  const o = await loadOfferFacts(ctx.supabase, ctx.organisationId, id);
  if (!o) notFound();
  const { answer } = o;
  const accepted = o.status === "accepted";
  const toJoin = o.state === "accepted";
  return (
    <>
      <PageHeader
        back={{ href: OFFERS_PATH, label: "Job offers" }}
        eyebrow={o.name}
        title={o.person}
        actions={
          <>
            {accepted ? (
              <Button asChild>
                <a href={`${OFFERS_PATH}/${o.id}/file?copy=signed`}>Download the accepted copy</a>
              </Button>
            ) : null}
            <Button asChild variant="outline">
              <a href={`${OFFERS_PATH}/${o.id}/file`}>The PDF as sent</a>
            </Button>
          </>
        }
      />
      <DetailList
        items={[
          {
            label: "Where it stands",
            value: <Status tone={OFFER_STATE_TONES[o.state]}>{OFFER_STATE_LABELS[o.state]}</Status>,
            testId: "offer-state",
          },
          { label: "Email address", value: o.email },
          { label: "Sent by", value: `${o.signer_name}, ${o.signer_role}` },
          { label: "Sent", value: `${formatDateTime(o.sent_at)} · wording version ${o.version}` },
          ...(o.job_title ? [{ label: "Job title", value: o.job_title }] : []),
          ...(o.start_date ? [{ label: "Start date", value: formatDate(o.start_date) }] : []),
          ...(o.status === "withdrawn"
            ? [
                {
                  label:
                    o.withdrawn_kind === "wrong_address" ? "Withdrawn: wrong address" : "Withdrawn",
                  value: `${o.reason}. ${o.withdrawn_by ?? "Somebody no longer named"}, ${formatDateTime(o.answered_at!)}`,
                },
              ]
            : []),
          ...(o.closed_at
            ? [
                {
                  label: "Not joining",
                  value: `${o.closed_note}. ${o.closed_by ?? "Somebody no longer named"}, ${formatDateTime(o.closed_at)}`,
                },
              ]
            : []),
          ...(o.misdirected_at
            ? [
                {
                  label: "Wrong address",
                  value: `${o.misdirected_note}. ${o.misdirected_by ?? "Somebody no longer named"}, ${formatDateTime(o.misdirected_at)}`,
                },
              ]
            : []),
        ]}
      />

      {answer ? (
        <Section
          id="answer"
          title={
            answer.answer === "accepted" ? "Accepted from an emailed link" : "They don't accept"
          }
          description={answer.answer === "accepted" ? LINK_ACCEPTANCE : undefined}
        >
          <DetailList
            items={[
              ...(answer.typed_name ? [{ label: "Name typed", value: answer.typed_name }] : []),
              { label: "When", value: `${formatDateTime(answer.at)}, Lagos time` },
              ...(answer.reason ? [{ label: "Why", value: answer.reason }] : []),
              {
                label: "From the link sent",
                value: `${formatDateTime(answer.link_sent_at)}, to ${answer.email}`,
              },
              ...(answer.pdf_sha256
                ? [
                    {
                      label: `${PDF_FINGERPRINT.replace("signed", "answered")} (SHA-256)`,
                      value: (
                        <code className="text-xs break-words" data-testid="pdf-fingerprint">
                          {groups(answer.pdf_sha256)}
                        </code>
                      ),
                    },
                  ]
                : []),
            ]}
          />
        </Section>
      ) : null}

      {o.letter && o.letter.status !== "declined" && o.state !== "accepted" ? (
        <Section id="joined" title="Signing it in the app">
          <p className="m-0 text-sm">
            Sent to <Link href={personHref(o.letter.worker_id)}>{o.letter.person}</Link> to sign
            after signing in.{" "}
            {o.state === "joined"
              ? "They signed it. Both copies go on their file, under Signed letters."
              : "The accepted offer goes on their file once they sign it."}{" "}
            <Link href={`/app/people/letters/${o.letter.id}`}>Open the letter</Link>
          </p>
        </Section>
      ) : null}

      {toJoin ? (
        <Section
          id="next"
          title="Next"
          description="An offer adds nobody to your People list and sets nobody's pay."
        >
          {o.people.length > 0 ? (
            <JoinOfferButtons offerId={o.id} offered={o.person} people={o.people} />
          ) : (
            <div className="flex flex-col gap-2">
              <p className="m-0 text-sm">
                {o.invited
                  ? "They have an invite to fill in their details. Once you approve them, come back here and send them this letter to sign in the app."
                  : "Invite them to fill in their details. Once you approve them, come back here and send them this letter to sign in the app."}
              </p>
              <Button asChild className="h-11 self-start rounded-lg px-5">
                <Link
                  href={
                    o.invited ? "/app/people/onboarding" : `/app/people/onboarding?offer=${o.id}`
                  }
                >
                  {o.invited ? "See their invite" : "Invite them to fill in their details"}
                </Link>
              </Button>
            </div>
          )}
          <details className="rounded-xl border border-line px-4 py-3">
            <summary className="min-h-6 cursor-pointer text-sm font-medium">
              They aren&apos;t joining after all
            </summary>
            <div className="pt-4">
              <CloseOfferForm offerId={o.id} />
            </div>
          </details>
        </Section>
      ) : null}

      <Section id="links" title="Links" description="Sent to their email. Nobody here can see one.">
        <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm" data-testid="offer-links">
          {o.links.map((l) => (
            <li key={l.sent_at}>{linkLine(l)}</li>
          ))}
        </ul>
        {o.status === "sent" ? (
          <div className="flex flex-col gap-4">
            <NewLinkButton offerId={o.id} left={o.links_left} />
            <WithdrawOfferForm offerId={o.id} />
          </div>
        ) : null}
        {o.state === "accepted" || o.state === "declined" ? (
          <details className="rounded-xl border border-line px-4 py-3">
            <summary className="min-h-6 cursor-pointer text-sm font-medium">
              It went to the wrong address
            </summary>
            <div className="pt-4">
              <WrongAddressForm offerId={o.id} />
            </div>
          </details>
        ) : null}
      </Section>

      <Section
        id="copy"
        title="If they ask what you hold about them"
        description="Every offer sent to this address, with what each says, their answers and the links. What else they may ask for, and for how long you keep it, is for your lawyer."
      >
        <PersonCopyForm offerId={o.id} />
      </Section>
    </>
  );
}

export default function Page({ params }: PageProps<"/app/people/letters/offers/[id]">) {
  return (
    <RouteGate href={OFFERS_PATH}>
      <OfferDetail params={params} />
    </RouteGate>
  );
}
