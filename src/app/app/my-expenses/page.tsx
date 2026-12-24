import type { Metadata } from "next";
import { Suspense } from "react";

import { MyExpensesView, pageNumber } from "@/app/app/expenses/_components/my-expenses-view";
import { PageHeader } from "@/components/page-header";
import { isOwner } from "@/lib/access";
import { MY_EXPENSES_NAV_ITEM } from "@/lib/nav";
import { getPageSession } from "@/server/identity/session";

import { RouteGate } from "../_shell/slots";
import { NotLinked } from "../my-time/not-linked";

export const metadata: Metadata = { title: "My expenses" };

type Search = PageProps<"/app/my-expenses">["searchParams"];

/** A linked manager's own expense claims (slice 3.2), as the worker app's /m/expenses. */
async function MyExpensesPage({ searchParams }: { searchParams: Search }) {
  const active = (await getPageSession())?.active;
  if (!active) return null;
  const { page } = await searchParams;
  return (
    <>
      <PageHeader
        title={MY_EXPENSES_NAV_ITEM.label}
        description={MY_EXPENSES_NAV_ITEM.description}
      />
      {active.linkedWorkerId ? (
        <div className="w-full max-w-xl">
          <MyExpensesView
            organisationId={active.organisationId}
            page={pageNumber(page)}
            path="/app/my-expenses"
          />
        </div>
      ) : (
        <NotLinked organisationName={active.organisationName} owner={isOwner(active.access)} />
      )}
    </>
  );
}

export default function Page({ searchParams }: PageProps<"/app/my-expenses">) {
  return (
    <RouteGate href={MY_EXPENSES_NAV_ITEM.href}>
      <div className="flex flex-col gap-4">
        <Suspense fallback={<span aria-hidden className="h-64 w-full rounded bg-surface" />}>
          <MyExpensesPage searchParams={searchParams} />
        </Suspense>
      </div>
    </RouteGate>
  );
}
