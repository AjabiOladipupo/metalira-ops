import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";

import { PageHeader } from "@/components/page-header";
import { hasAnyPack } from "@/lib/access";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import { formatDate } from "@/lib/dates";
import { formatNaira } from "@/lib/money";
import { PAY_REVIEW_APPROVERS, PAY_REVIEW_STATUS, percentWords } from "@/lib/pay-review";
import { createServerSupabase } from "@/lib/supabase/server";
import { getPageSession } from "@/server/identity/session";
import { loadPayReview } from "@/server/payroll/pay-reviews";

import { RouteGate } from "../../../_shell/slots";
import { DecideReview, ReviewLines } from "../review-forms";

export const metadata: Metadata = { title: "Pay review" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function Review({ params }: { params: PageProps<"/app/payroll/reviews/[id]">["params"] }) {
  const [{ id }, session] = await Promise.all([params, getPageSession()]);
  if (!session?.active) redirect(NO_ACCESS_PATH);
  const { organisationId, access } = session.active;
  if (!UUID.test(id)) notFound();
  const loaded = await loadPayReview(await createServerSupabase(), organisationId, id);
  if (!loaded) notFound();
  const { review, lines } = loaded;
  const mine = review.proposedBy === session.user.id;
  const pending = review.status === "pending";
  // Approving writes pay rates, which a role that hides People can't.
  const hidesPeople = access.areas !== null && !access.areas.has("people");
  const approver = hasAnyPack(access, PAY_REVIEW_APPROVERS) && !hidesPeople;
  const how =
    review.percentBps === null
      ? `${formatNaira(review.amount ?? 0n)} a month added to basic`
      : `${percentWords(review.percentBps)} raise`;

  return (
    <>
      <PageHeader
        back={{ href: "/app/payroll/reviews", label: "Pay reviews" }}
        eyebrow="Pay review"
        title={review.title}
        description={`${PAY_REVIEW_STATUS[review.status]}. ${how}, from ${formatDate(review.effectiveFrom)}.`}
      />
      <p className="m-0 text-lg font-bold" data-testid="pay-cost">
        {formatNaira(review.monthlyNew - review.monthlyNow)} more gross pay a month for{" "}
        {review.people - review.unpriced}{" "}
        {review.people - review.unpriced === 1 ? "person" : "people"}
        {review.unpriced > 0
          ? `, and ${review.unpriced} paid by the day or hour (not in that figure)`
          : ""}
        .
      </p>
      <ReviewLines lines={lines} />
      {pending && mine ? (
        <p className="m-0 text-sm">You proposed this, so someone else approves it.</p>
      ) : null}
      {pending && !mine && hidesPeople && hasAnyPack(access, PAY_REVIEW_APPROVERS) ? (
        <p className="m-0 text-sm">
          Approving changes pay on people&apos;s records, and your role hides People. Ask an owner
          to show it in Settings, Team.
        </p>
      ) : null}
      <DecideReview
        reviewId={review.id}
        canApprove={pending && approver && !mine}
        canWithdraw={pending && mine}
      />
    </>
  );
}

export default function Page(props: PageProps<"/app/payroll/reviews/[id]">) {
  return (
    <RouteGate href="/app/payroll/reviews/[id]">
      <div className="flex flex-col gap-6">
        <Review params={props.params} />
      </div>
    </RouteGate>
  );
}
