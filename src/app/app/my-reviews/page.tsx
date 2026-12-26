import type { Metadata } from "next";

import { MyReviewsView } from "@/app/m/(app)/me/reviews/reviews-view";
import { PageHeader } from "@/components/page-header";
import { isOwner } from "@/lib/access";
import { MY_REVIEWS_NAV_ITEM } from "@/lib/nav";
import { createServerSupabase } from "@/lib/supabase/server";
import { getPageSession } from "@/server/identity/session";
import { loadMyReviews } from "@/server/people/reviews-data";

import { RouteGate } from "../_shell/slots";
import { NotLinked } from "../my-time/not-linked";

export const metadata: Metadata = { title: "My reviews" };

const PATH = MY_REVIEWS_NAV_ITEM.href;

/** A linked manager's own reviews (slice 5.1b), as the worker app's /m/me/reviews shows them. */
async function MyReviewsPage() {
  const active = (await getPageSession())?.active;
  if (!active) return null;
  const header = (
    <PageHeader title={MY_REVIEWS_NAV_ITEM.label} description={MY_REVIEWS_NAV_ITEM.description} />
  );
  if (!active.linkedWorkerId) {
    return (
      <>
        {header}
        <NotLinked organisationName={active.organisationName} owner={isOwner(active.access)} />
      </>
    );
  }
  const mine = await loadMyReviews(
    await createServerSupabase(),
    active.organisationId,
    active.linkedWorkerId,
  );
  return (
    <>
      {header}
      {mine ? (
        <div className="w-full max-w-xl">
          <MyReviewsView reviews={mine} />
        </div>
      ) : null}
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href={PATH}>
      <div className="flex flex-col gap-4">
        <MyReviewsPage />
      </div>
    </RouteGate>
  );
}
