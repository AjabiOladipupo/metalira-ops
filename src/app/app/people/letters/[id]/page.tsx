import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";

import { PageHeader } from "@/components/page-header";
import { Status } from "@/components/status";
import { Button } from "@/components/ui/button";
import { formatDate, formatDateTime, lagosToday } from "@/lib/dates";
import {
  canRemindNow,
  checkedWithWords,
  PDF_FINGERPRINT,
  SENDER_SENT_INVITE,
  letterStatusLabel,
} from "@/lib/letters";
import { personHref } from "@/lib/person-tabs";
import { getStaffParts } from "@/server/identity/staff-parts";
import { loadLetterFacts } from "@/server/people/letters-data";
import { peoplePageContext } from "@/server/people/page-context";

import { RouteGate } from "../../../_shell/slots";
import { DetailList, Section } from "../../_components/display";
import { OnPaperForm, RemindButton, WithdrawLetterForm } from "../_components/letter-forms";

export const metadata: Metadata = { title: "Letter" };

const LIST = "/app/people/letters";
const day = (at: string) => formatDate(lagosToday(new Date(at)));
const groups = (sha: string) => sha.match(/.{1,8}/g)!.join(" ");

/**
 * One letter's facts (slice 2.2a): where it stands, who sent and who signed it, and the fingerprints. Never
 * its text: that opens as the PDF, which the database counts and logs.
 */
async function LetterPage({ params }: { params: PageProps<"/app/people/letters/[id]">["params"] }) {
  const [{ id }, ctx] = await Promise.all([params, peoplePageContext()]);
  if (!z.uuid().safeParse(id).success) notFound();
  const letter = await loadLetterFacts(ctx.supabase, ctx.organisationId, id);
  if (!letter) notFound();
  const { signature } = letter;
  const parts = await getStaffParts(ctx.organisationId);
  const waiting = letter.status === "sent";
  const signedInApp = signature?.answer === "signed";
  const canRemind = waiting && letter.handles && letter.can_sign_in && canRemindNow(letter);

  return (
    <>
      <PageHeader
        back={{ href: LIST, label: "Letters" }}
        eyebrow={letter.name}
        title={letter.person}
        actions={
          letter.opens ? (
            <>
              {signedInApp ? (
                <Button asChild>
                  <a href={`${LIST}/${letter.id}/file?copy=signed`}>Download the signed copy</a>
                </Button>
              ) : null}
              <Button asChild variant="outline">
                <a href={`${LIST}/${letter.id}/file`}>
                  {signedInApp ? "The PDF as sent" : "Download the PDF"}
                </a>
              </Button>
            </>
          ) : undefined
        }
      />
      <DetailList
        items={[
          {
            label: "Where it stands",
            value: (
              <Status
                tone={
                  letter.status === "declined"
                    ? "action"
                    : ["signed", "confirmed", "paper"].includes(letter.status)
                      ? "done"
                      : waiting
                        ? "pending"
                        : "partial"
                }
              >
                {letterStatusLabel(letter.status, letter.kind)}
              </Status>
            ),
            testId: "letter-status",
          },
          {
            label: "Person",
            value: (
              <Link href={personHref(letter.worker_id, "letters")}>
                {letter.person}
                {letter.staff_id ? `, ${letter.staff_id}` : ""}
              </Link>
            ),
          },
          {
            label: letter.kind === "sign" ? "Signed for the company by" : "Sent by",
            value: [letter.signer_name, letter.signer_role, letter.signer_email]
              .filter(Boolean)
              .join(", "),
          },
          {
            label: "Sent",
            value: `${formatDateTime(letter.sent_at)} · wording version ${letter.version}`,
          },
          ...(letter.due_on ? [{ label: "Answer by", value: formatDate(letter.due_on) }] : []),
          ...(letter.reminded_at ? [{ label: "Reminded", value: day(letter.reminded_at) }] : []),
          ...(letter.replaces
            ? [
                {
                  label: "Takes the place of",
                  value: <Link href={`${LIST}/${letter.replaces}`}>The letter before it</Link>,
                },
              ]
            : []),
          ...(letter.replaced_by
            ? [
                {
                  label: "Replaced by",
                  value: <Link href={`${LIST}/${letter.replaced_by}`}>A newer signed letter</Link>,
                },
              ]
            : []),
          ...(letter.reason
            ? [
                {
                  label: "Why it was withdrawn",
                  value: `${letter.reason}${letter.ended_by ? ` (${letter.ended_by})` : ""}`,
                },
              ]
            : []),
          ...(letter.status === "paper" && letter.ended_by
            ? [{ label: "Recorded by", value: letter.ended_by }]
            : []),
        ]}
      />

      {signature ? (
        <Section
          id="answer"
          title={
            signature.answer === "signed"
              ? "Signed electronically"
              : signature.answer === "declined"
                ? "They don't agree"
                : "They said they have read it"
          }
          description={
            signature.answer === "confirmed"
              ? "This isn't a signature: no PIN was asked for."
              : undefined
          }
        >
          <DetailList
            items={[
              ...(signature.typed_name
                ? [{ label: "Name typed", value: signature.typed_name }]
                : []),
              { label: "When", value: `${formatDateTime(signature.at)}, Lagos time` },
              ...(signature.answer === "signed"
                ? [
                    {
                      label: "How",
                      value: `They were ${checkedWithWords(signature.checked_with)}.`,
                    },
                  ]
                : []),
              ...(signature.reason ? [{ label: "Why", value: signature.reason }] : []),
              ...(signature.pin_set_at
                ? [{ label: "Their PIN was last set", value: formatDateTime(signature.pin_set_at) }]
                : []),
              ...(signature.invite_sent_at
                ? [
                    {
                      label: "The invite that PIN was set from",
                      value: `Sent by ${signature.invite_sent_by ?? "somebody no longer named"}, ${formatDateTime(signature.invite_sent_at)}.${signature.invite_by_sender ? ` ${SENDER_SENT_INVITE}` : ""}`,
                    },
                  ]
                : []),
              ...(signature.pdf_sha256
                ? [
                    {
                      label: `${PDF_FINGERPRINT} (SHA-256)`,
                      value: (
                        <code className="text-xs break-words" data-testid="pdf-fingerprint">
                          {groups(signature.pdf_sha256)}
                        </code>
                      ),
                    },
                  ]
                : []),
            ]}
          />
          {signedInApp ? (
            <p className="m-0 max-w-2xl text-sm text-fg-muted">
              They read the text on screen; the PDF as sent has the same text, and opening it was up
              to them. The signed copy adds a last page with these facts. Work out the fingerprint
              of the PDF as sent again, and it is the one above while the file hasn&apos;t changed.{" "}
              {letter.document_id
                ? "The signed copy is on their file, under Signed letters."
                : parts.documents
                  ? "The signed copy goes on their file within a day."
                  : "The signed copy goes on their file once Documents is on."}
            </p>
          ) : null}
        </Section>
      ) : null}

      {letter.status === "declined" && letter.handles ? (
        <p className="m-0 text-sm">
          To offer something else, change the wording and{" "}
          <Link href={`${LIST}/send?letter=${letter.template_id}&people=${letter.worker_id}`}>
            send a new letter
          </Link>
          .
        </p>
      ) : null}

      {["signed", "paper"].includes(letter.status) &&
      letter.kind === "sign" &&
      letter.handles &&
      letter.working ? (
        <p className="m-0 text-sm">
          A signed letter stays as it is.{" "}
          <Link
            href={`${LIST}/send?letter=${letter.template_id}&people=${letter.worker_id}&replaces=${letter.id}`}
          >
            Send one that takes its place
          </Link>
          .
        </p>
      ) : null}

      {waiting && letter.handles ? (
        <div className="flex flex-wrap items-start gap-3">
          {canRemind ? <RemindButton letterIds={[letter.id]} /> : null}
          <WithdrawLetterForm letterId={letter.id} person={letter.person} />
        </div>
      ) : null}

      {waiting && letter.opens && letter.handles ? (
        <Section
          id="on-paper"
          title="Signed on paper"
          description={
            letter.can_sign_in
              ? "For somebody who would rather sign on paper."
              : "This person has no app sign-in, so they can't answer in the app."
          }
        >
          {!parts.documents ? (
            <p className="m-0 text-sm">
              Turn Documents on in <Link href="/app/settings/app">App and features</Link> first: the
              scan goes there.
            </p>
          ) : letter.scans.length === 0 ? (
            <ol className="m-0 flex list-decimal flex-col gap-1 pl-5 text-sm">
              <li>Download the PDF, print it, and have them sign it.</li>
              <li>
                Add the scan to{" "}
                <Link href={personHref(letter.worker_id, "documents")}>their Documents</Link>, under
                a restricted type such as Signed contract.
              </li>
              <li>Come back here and choose it.</li>
            </ol>
          ) : (
            <OnPaperForm
              letterId={letter.id}
              scans={letter.scans.map((s) => ({
                value: s.id,
                label: `${s.type}, added ${formatDateTime(s.added_at)}`,
              }))}
            />
          )}
        </Section>
      ) : null}
    </>
  );
}

export default function Page({ params }: PageProps<"/app/people/letters/[id]">) {
  return (
    <RouteGate href={LIST}>
      <LetterPage params={params} />
    </RouteGate>
  );
}
