import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";

import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/dates";
import { applicantPath, deletedOn, isUnsuccessful, openingPath, STAGE_WORDS } from "@/lib/hiring";
import { OFFERS_PATH } from "@/lib/offers";
import {
  loadApplicant,
  loadApplicantNotes,
  loadOfferFor,
  loadOpening,
} from "@/server/people/hiring-data";
import { getStaffParts } from "@/server/identity/staff-parts";
import { peoplePageContext } from "@/server/people/page-context";

import { RouteGate } from "../../../../_shell/slots";
import {
  CvForm,
  DeleteApplicant,
  EditApplicantForm,
  HoldForm,
  NoteForm,
  StageForm,
} from "../../hiring-forms";

export const metadata: Metadata = { title: "Applicant" };

type Props = { params: Promise<{ id: string }> };

const Section = ({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: React.ReactNode;
}) => (
  <section aria-labelledby={id} className="flex flex-col gap-3">
    <h2 id={id} className="m-0 text-lg font-bold">
      {title}
    </h2>
    {children}
  </section>
);

/** One application: everything the company holds about it is on this page. */
async function ApplicantView({ params }: Props) {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const ctx = await peoplePageContext();
  const found = await loadApplicant(ctx.supabase, ctx.organisationId, id);
  if (!found) notFound();
  const [opening, notes, parts] = await Promise.all([
    loadOpening(ctx.supabase, ctx.organisationId, found.openingId),
    loadApplicantNotes(ctx.supabase, ctx.organisationId, id),
    getStaffParts(ctx.organisationId),
  ]);
  const offer = parts.letters ? await loadOfferFor(ctx.supabase, ctx.organisationId, found) : null;
  return (
    <>
      <PageHeader
        back={{ href: openingPath(found.openingId), label: opening?.title ?? "Opening" }}
        eyebrow="Applicant"
        title={`${found.firstName} ${found.lastName}`}
        description={`${STAGE_WORDS[found.stage]}. ${found.fromPage ? "Applied through the public page" : "Added"} ${formatDate(found.createdAt.slice(0, 10))}.`}
      />
      {isUnsuccessful(found.stage) && found.decidedAt && !found.holdReason ? (
        <p className="m-0 text-sm">
          This application is deleted by itself on {formatDate(deletedOn(found.decidedAt))}.
        </p>
      ) : null}
      <Section id="stage" title="Stage">
        <StageForm applicant={found} />
        {offer ? (
          <p className="m-0 text-sm">
            Job offer: {offer.status}. <Link href={`${OFFERS_PATH}/${offer.id}`}>Open it</Link>
          </p>
        ) : found.stage === "offer" && parts.letters && found.email ? (
          <Button asChild variant="outline" className="h-11 w-fit rounded-lg px-5">
            <Link href={`${OFFERS_PATH}/new?applicant=${found.id}`}>Send a job offer</Link>
          </Button>
        ) : found.stage === "offer" ? (
          <p className="m-0 text-sm text-fg-muted">
            {parts.letters
              ? "Add their email address to send a job offer."
              : "Turn on Letters in Settings > App and features to send job offers from the app."}
          </p>
        ) : null}
      </Section>
      <Section id="cv" title="CV">
        {found.cvFileName ? (
          <p className="m-0 text-sm break-all">
            <a href={`${applicantPath(found.id)}/cv`}>Download the CV</a> ({found.cvFileName}). The
            app doesn&apos;t check files for viruses.
          </p>
        ) : null}
        <CvForm applicant={found} />
      </Section>
      <Section id="details" title="Details">
        <EditApplicantForm applicant={found} />
      </Section>
      <Section id="notes" title="Notes">
        {notes.length > 0 ? (
          <ul className="m-0 flex max-w-2xl list-none flex-col gap-2 p-0">
            {notes.map((n) => (
              <li key={n.id} className="rounded-lg border border-line p-3 text-sm">
                <span className="whitespace-pre-wrap">{n.body}</span>
                <span className="block text-fg-muted">{formatDate(n.createdAt.slice(0, 10))}</span>
              </li>
            ))}
          </ul>
        ) : null}
        <NoteForm applicantId={found.id} />
      </Section>
      <Section id="keep" title="Keeping and deleting">
        <HoldForm applicant={found} />
        {found.holdReason ? null : <DeleteApplicant applicant={found} />}
      </Section>
    </>
  );
}

export default function Page(props: Props) {
  return (
    <RouteGate href="/app/people/hiring/applicants/[id]">
      <div className="flex flex-col gap-6">
        <ApplicantView {...props} />
      </div>
    </RouteGate>
  );
}
