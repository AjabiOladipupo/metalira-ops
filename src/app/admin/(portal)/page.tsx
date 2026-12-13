import type { Metadata } from "next";

import { PageHeader } from "@/components/page-header";

export const metadata: Metadata = { title: "Overview" };

export default function AdminOverviewPage() {
  return (
    <>
      <PageHeader
        title="Overview"
        description="Customer companies, their subscriptions and their health, without personal data."
      />
      <section className="flex flex-col gap-2 rounded-xl border border-line p-4 sm:p-5">
        <h2 className="m-0 type-h3">Overview arrives in AP.2</h2>
        <p className="m-0 text-sm text-fg-muted">
          Counts by subscription status, income, sign-ups, Lira use and the customer list come next.
          For now: the admin team and the activity log.
        </p>
      </section>
    </>
  );
}
