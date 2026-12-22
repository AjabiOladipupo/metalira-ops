import { pageSay } from "@/server/identity/company-words";
import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { PageHeader } from "@/components/page-header";
import { DETAIL_LINK_STATUS_LABELS, DETAIL_SECTION_LABELS } from "@/lib/worker-details";
import { loadDetailsReview, type DetailsReview } from "@/server/people/detail-links";
import { peoplePageContext } from "@/server/people/page-context";

import { RouteGate } from "../../../_shell/slots";
import { ApplyDetailsForm, CancelLinkForm } from "../../_components/details-forms";

export const metadata: Metadata = { title: "Review details" };

const masked = (last4: string | null) => (last4 ? `•••• ${last4}` : null);

function Row({
  label,
  value,
  onFile,
}: {
  label: string;
  value: string | null;
  /** What the company already holds for this field (presence only). */
  onFile?: boolean;
}) {
  return (
    <div className="flex flex-col gap-0.5 border-t border-line py-3 first:border-t-0 sm:grid sm:grid-cols-[200px_minmax(0,1fr)] sm:gap-4">
      <dt className="text-[13px] text-fg-muted">{label}</dt>
      <dd className="m-0 text-sm break-words">
        {value ?? <span className="text-fg-muted">Not given</span>}
        {value && onFile ? (
          <span className="ml-2 text-xs text-fg-muted">Replaces what is on file</span>
        ) : null}
      </dd>
    </div>
  );
}

function SentDetails({ review }: { review: DetailsReview }) {
  const has = (s: (typeof review.sections)[number]) => review.sections.includes(s);
  return (
    <dl className="m-0 flex flex-col rounded-xl bg-surface px-4 sm:px-5">
      {has("personal") ? (
        <>
          <Row
            label="Date of birth"
            value={review.dateOfBirth}
            onFile={review.onFile.dateOfBirth}
          />
          <Row label="Home address" value={review.homeAddress} onFile={review.onFile.homeAddress} />
          <Row
            label="Emergency contact"
            value={
              review.nextOfKinName
                ? `${review.nextOfKinName}${review.nextOfKinPhone ? ` · ${review.nextOfKinPhone}` : ""}`
                : null
            }
            onFile={review.onFile.nextOfKin}
          />
        </>
      ) : null}
      {has("tax") ? (
        <>
          <Row label="NIN" value={masked(review.ninLast4)} onFile={review.onFile.nin} />
          <Row label="Tax state" value={review.taxState} onFile={review.onFile.taxState} />
          <Row label="National Housing Fund" value={review.nhfOptIn ? "Contributes" : null} />
        </>
      ) : null}
      {has("pension") ? (
        <>
          <Row label="Pension fund (PFA)" value={review.pfaName} onFile={review.onFile.pfaName} />
          <Row label="RSA PIN" value={masked(review.rsaPinLast4)} onFile={review.onFile.rsaPin} />
        </>
      ) : null}
      {has("bank") ? (
        <Row
          label="Bank account"
          value={
            review.bankName
              ? `${review.bankName} · ${review.accountName ?? ""} · ${masked(review.bankAccountLast4) ?? ""}`
              : null
          }
          onFile={review.onFile.bankAccount}
        />
      ) : null}
    </dl>
  );
}

async function Review({ params }: { params: PageProps<"/app/people/details/[id]">["params"] }) {
  const say = await pageSay();
  const { id } = await params;
  const ctx = await peoplePageContext();
  const review = /^[0-9a-f-]{36}$/.test(id)
    ? await loadDetailsReview(ctx.supabase, ctx.organisationId, id)
    : null;
  if (!review) notFound();
  const waiting = review.status === "submitted";
  return (
    <>
      <PageHeader
        back={{ href: "/app/people/details", label: say("Details from {employees}") }}
        eyebrow={say("Details from {an employee}")}
        title={review.workerName}
        description={`${review.staffId} · ${DETAIL_LINK_STATUS_LABELS[review.status]} · ${review.sections
          .map((s) => DETAIL_SECTION_LABELS[s].toLowerCase())
          .join(
            ", ",
          )} · asked for by ${review.issuedBy === ctx.userId ? "you" : review.issuedByName}`}
      />
      {waiting ? (
        <section aria-labelledby="sent-details" className="flex flex-col gap-2">
          <h2 id="sent-details" className="m-0 type-h3">
            What they sent
          </h2>
          <SentDetails review={review} />
        </section>
      ) : (
        <p className="m-0 text-sm text-fg-muted" role="status">
          {review.status === "applied"
            ? "These details were applied. What they sent has been cleared from this page."
            : "Nothing is waiting here. Anything sent has been cleared."}
        </p>
      )}
      {/* Mounted for applied too, so the outcome sentence survives the refresh after applying. */}
      {review.workerActive ? (
        <ApplyDetailsForm
          linkId={review.id}
          hasBank={review.bankAccountLast4 !== null}
          closed={!waiting}
          askedByYou={review.issuedBy === ctx.userId}
          workerName={review.workerName}
          typedName={review.accountName}
        />
      ) : null}
      {waiting && review.workerActive ? (
        <CancelLinkForm linkId={review.id} workerId={review.workerId} />
      ) : null}
      {waiting && !review.workerActive ? (
        <>
          <p className="m-0 text-sm text-fg-muted">
            {say("This {employee} has left, so their record can't change. Cancel the link.")}
          </p>
          <CancelLinkForm linkId={review.id} workerId={review.workerId} />
        </>
      ) : null}
    </>
  );
}

export default function Page({ params }: PageProps<"/app/people/details/[id]">) {
  return (
    <RouteGate href="/app/people/details/[id]">
      <Review params={params} />
    </RouteGate>
  );
}
