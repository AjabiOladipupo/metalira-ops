import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { PageHeader } from "@/components/page-header";
import { formatNaira } from "@/lib/money";
import {
  canOnboardRole,
  ONBOARDING_STATUS_LABELS,
  onboardingApp,
  onboardingLabel,
  onboardingSentenceLabel,
} from "@/lib/self-onboarding";
import { listActivePayItems } from "@/server/payroll/pay-items";
import { peoplePageContext } from "@/server/people/page-context";
import { loadOnboardingReview } from "@/server/people/self-onboarding";

import { RouteGate } from "../../../_shell/slots";
import { ApproveOnboardingForm } from "./approve-form";

export const metadata: Metadata = { title: "Review onboarding" };

const masked = (last4: string | null) => (last4 ? `•••• ${last4}` : "Not given");

function Row({ label, value }: { label: string; value: string | null }) {
  return (
    <div className="flex flex-col gap-0.5 border-t border-line py-3 first:border-t-0 sm:grid sm:grid-cols-[200px_minmax(0,1fr)] sm:gap-4">
      <dt className="text-[13px] text-fg-muted">{label}</dt>
      <dd className="m-0 text-sm break-words">{value ?? "Not given"}</dd>
    </div>
  );
}

async function Review({ params }: { params: PageProps<"/app/people/onboarding/[id]">["params"] }) {
  const { id } = await params;
  const ctx = await peoplePageContext();
  const review = /^[0-9a-f-]{36}$/.test(id)
    ? await loadOnboardingReview(ctx.supabase, ctx.organisationId, id)
    : null;
  if (!review) notFound();
  const name =
    review.firstName && review.lastName ? `${review.firstName} ${review.lastName}` : review.email;
  const role = onboardingLabel(review.role, review.jobTitle);
  const allowances = ctx.canEditPay
    ? await listActivePayItems(ctx.supabase, ctx.organisationId)
    : [];
  return (
    <>
      <PageHeader
        back={{ href: "/app/people/onboarding", label: "Onboard" }}
        eyebrow={`Onboarding · ${role}`}
        title={name}
        description={`${ONBOARDING_STATUS_LABELS[review.status]} · ${review.email}`}
      />
      <section aria-labelledby="sent-details" className="flex flex-col gap-2">
        <h2 id="sent-details" className="m-0 type-h3">
          What they sent
        </h2>
        <dl className="m-0 flex flex-col rounded-xl bg-surface px-4 sm:px-5">
          <Row label="Role (fixed by the invite)" value={role} />
          <Row label="App" value={onboardingApp(review.role)} />
          <Row label="Phone" value={review.phone} />
          {review.onPayroll ? (
            <>
              <Row label="Date of birth" value={review.dateOfBirth} />
              <Row label="Home address" value={review.homeAddress} />
              <Row
                label="Emergency contact"
                value={
                  review.nextOfKinName
                    ? `${review.nextOfKinName}${review.nextOfKinPhone ? ` · ${review.nextOfKinPhone}` : ""}`
                    : null
                }
              />
              <Row label="NIN" value={masked(review.ninLast4)} />
              <Row
                label="Bank"
                value={
                  review.bankName
                    ? `${review.bankName} · ${review.accountName ?? ""} · ${masked(review.bankAccountLast4)}`
                    : null
                }
              />
              <Row label="PFA" value={review.pfaName} />
              <Row label="RSA PIN" value={masked(review.rsaPinLast4)} />
              <Row label="Tax state" value={review.taxState} />
              <Row
                label="NHF"
                value={`${review.nhfOptIn ? "Opted in" : "Not opted in"} · number ${masked(review.nhfNumberLast4)}`}
              />
              <Row
                label="Annual rent declared"
                value={review.annualRentKobo ? formatNaira(BigInt(review.annualRentKobo)) : null}
              />
              <Row
                label="Clock-in notices"
                value={`Location notice: ${review.locationConsent ? "read" : "not read"} · Selfie notice: ${review.selfieConsent ? "read" : "not read"}`}
              />
              <Row label="Department" value={review.departmentName} />
            </>
          ) : null}
        </dl>
      </section>
      {review.status === "submitted" && !canOnboardRole(ctx.access, review.role) ? (
        <p className="m-0 text-sm text-fg-muted">Only the owner can approve a manager.</p>
      ) : null}
      {/* Mounted for approved too, so the outcome sentence survives the refresh after approving. */}
      {(review.status === "submitted" || review.status === "approved") &&
      canOnboardRole(ctx.access, review.role) ? (
        <ApproveOnboardingForm
          approvedAs={
            review.status === "approved"
              ? onboardingSentenceLabel(review.role, review.jobTitle)
              : null
          }
          inviteId={review.id}
          onPayroll={review.onPayroll}
          canSetPay={ctx.canEditPay}
          today={ctx.today}
          hasBank={review.bankAccountLast4 !== null}
          allowances={allowances}
        />
      ) : null}
    </>
  );
}

export default function Page({ params }: PageProps<"/app/people/onboarding/[id]">) {
  return (
    <RouteGate href="/app/people/onboarding/[id]">
      <Review params={params} />
    </RouteGate>
  );
}
