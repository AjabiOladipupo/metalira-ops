import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { hasAnyPack } from "@/lib/access";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import { formatDate, lagosToday } from "@/lib/dates";
import { formatNaira } from "@/lib/money";
import { PAY_REVIEW_PROPOSERS, PAY_REVIEW_STATUS, percentWords } from "@/lib/pay-review";
import { createServerSupabase } from "@/lib/supabase/server";
import { pageSay } from "@/server/identity/company-words";
import { getPageSession } from "@/server/identity/session";
import { listPayReviews, type PayReview } from "@/server/payroll/pay-reviews";
import { loadGroups } from "@/server/people/groups";

import { RouteGate } from "../../_shell/slots";
import { NewReviewForm } from "./review-forms";

export const metadata: Metadata = { title: "Pay reviews" };

async function activePeople(
  supabase: Awaited<ReturnType<typeof createServerSupabase>>,
  organisationId: string,
) {
  const out: { value: string; label: string }[] = [];
  for (let from = 0; ; from += 1000) {
    const page = await supabase
      .from("workers")
      .select("id, staff_id, first_name, last_name")
      .eq("organisation_id", organisationId)
      .eq("status", "active")
      .order("first_name")
      .order("id")
      .range(from, from + 999);
    if (page.error) throw new Error(`Could not read people (${page.error.code})`);
    for (const w of page.data) {
      out.push({ value: w.id, label: `${w.first_name} ${w.last_name} · ${w.staff_id}` });
    }
    if (page.data.length < 1000) return out;
  }
}

function raise(r: PayReview) {
  return r.percentBps === null
    ? `${formatNaira(r.amount ?? 0n)} a month`
    : percentWords(r.percentBps);
}

async function PayReviews() {
  const session = await getPageSession();
  if (!session?.active) redirect(NO_ACCESS_PATH);
  const { organisationId, access } = session.active;
  const supabase = await createServerSupabase();
  const canPropose = hasAnyPack(access, PAY_REVIEW_PROPOSERS);
  const [reviews, people, groups] = await Promise.all([
    listPayReviews(supabase, organisationId),
    canPropose ? activePeople(supabase, organisationId) : [],
    canPropose ? loadGroups(supabase, organisationId) : [],
  ]);
  const say = await pageSay();
  const waiting = reviews.filter((r) => r.status === "pending").length;

  return (
    <>
      <PageHeader
        back={{ href: "/app/payroll", label: say("Pay {staff}") }}
        eyebrow="Payroll"
        title="Pay reviews"
        description="Raise pay for a group and have a second person approve it. Past pay and payslips stay as they are."
      />
      {reviews.length === 0 ? (
        <EmptyState
          message="No pay reviews yet."
          noAction="An owner, super admin or HR starts one with the form on this page."
          help="pay-reviews"
        />
      ) : (
        <section aria-labelledby="list" className="flex flex-col gap-2">
          <h2 id="list" className="m-0 text-lg font-bold">
            {waiting > 0 ? `${waiting} waiting for approval` : "Reviews"}
          </h2>
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {reviews.map((r) => (
              <li key={r.id}>
                <Link
                  href={`/app/payroll/reviews/${r.id}`}
                  className="flex flex-wrap justify-between gap-x-3 rounded-xl border border-line p-4"
                >
                  <span className="font-bold break-words">{r.title}</span>
                  <span className="text-sm">{PAY_REVIEW_STATUS[r.status]}</span>
                  <span className="w-full text-sm text-fg-muted tabular-nums">
                    {raise(r)} · {r.people} {r.people === 1 ? "person" : "people"} ·{" "}
                    {formatNaira(r.monthlyNew - r.monthlyNow)} more a month · from{" "}
                    {formatDate(r.effectiveFrom)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      {canPropose ? (
        <section aria-labelledby="new" className="flex flex-col gap-3">
          <h2 id="new" className="m-0 text-lg font-bold">
            New pay review
          </h2>
          <NewReviewForm
            people={people}
            groups={groups.map((g) => ({ value: g.id, label: g.name }))}
            today={lagosToday()}
          />
        </section>
      ) : null}
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href="/app/payroll/reviews">
      <div className="flex flex-col gap-6">
        <PayReviews />
      </div>
    </RouteGate>
  );
}
