import type { Metadata } from "next";
import { Suspense } from "react";

import { MyExpensesView, pageNumber } from "@/app/app/expenses/_components/my-expenses-view";
import { workerMessages } from "@/lib/messages/worker";
import { requireWorkerPageSession } from "@/server/identity/worker-session";

import { WorkerTopBar } from "../../_components/worker-top-bar";

export const metadata: Metadata = { title: "Expenses" };

async function Expenses({
  searchParams,
}: {
  searchParams: PageProps<"/m/expenses">["searchParams"];
}) {
  const session = await requireWorkerPageSession();
  const { page } = await searchParams;
  return (
    <MyExpensesView
      organisationId={session.organisationId}
      page={pageNumber(page)}
      path="/m/expenses"
    />
  );
}

/** Expenses (slice 3.2): send a receipt and see where each claim is. */
export default function ExpensesPage({ searchParams }: PageProps<"/m/expenses">) {
  return (
    <main className="flex flex-1 flex-col">
      <div className="px-4 pt-3 pb-1">
        <WorkerTopBar back={{ href: "/m/me", label: workerMessages.back.me }} inbox>
          <h1 className="m-0 font-display text-xl font-bold">Expenses</h1>
        </WorkerTopBar>
      </div>
      <div className="flex flex-col gap-5 px-4 pt-2 pb-4">
        <Suspense fallback={<span aria-hidden className="h-64 w-full rounded bg-surface" />}>
          <Expenses searchParams={searchParams} />
        </Suspense>
      </div>
    </main>
  );
}
