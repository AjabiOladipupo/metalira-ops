import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { ReviewCard } from "@/app/app/expenses/_components/review";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { hasAnyPack } from "@/lib/access";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import {
  EXPENSE_GROUPS,
  EXPENSE_NOT_PAID_YET,
  EXPENSE_PAGE_SIZE,
  EXPENSE_SETTERS,
  type ExpenseGroup,
} from "@/lib/expenses";
import { createServerSupabase } from "@/lib/supabase/server";
import { sayWith } from "@/lib/words";
import { pageWords } from "@/server/identity/company-words";
import { getPageSession } from "@/server/identity/session";
import {
  loadExpenseClaims,
  loadExpenseState,
  loadExpenseTagOptions,
} from "@/server/people/expenses";

import { RouteGate } from "../_shell/slots";

export const metadata: Metadata = { title: "Expense claims" };

const PATH = "/app/expenses";
type Search = PageProps<"/app/expenses">["searchParams"];

async function Claims({ searchParams }: { searchParams: Search }) {
  const say = sayWith(await pageWords());
  const active = (await getPageSession())?.active;
  if (!active) redirect(NO_ACCESS_PATH);
  const params = await searchParams;
  const group: ExpenseGroup = EXPENSE_GROUPS.find(([id]) => id === params.list)?.[0] ?? "waiting";
  const wanted = Number(params.page);
  const page = Number.isInteger(wanted) && wanted > 0 && wanted <= 100000 ? wanted : 1;
  const supabase = await createServerSupabase();
  const [state, list] = await Promise.all([
    loadExpenseState(supabase, active.organisationId),
    loadExpenseClaims(supabase, active.organisationId, { group, page }),
  ]);
  const canSet = hasAnyPack(active.access, EXPENSE_SETTERS);
  // Only for the claims the viewer can still place a cost for.
  const options = await Promise.all(
    list.rows.map((c) =>
      c.can || (list.costWriter && !c.own && c.cost && !c.cost.billed)
        ? loadExpenseTagOptions(supabase, active.organisationId, c.id)
        : null,
    ),
  );
  const href = (to: ExpenseGroup, n = 1) => `${PATH}?list=${to}${n > 1 ? `&page=${n}` : ""}`;

  if (!state?.enabled && list.total === 0 && group === "waiting") {
    return (
      <EmptyState
        message={say(
          "Expense claims are off. When they are on, {staff} send a receipt from their phone.",
        )}
        help="expense-claims"
        action={
          canSet ? (
            <Button asChild className="h-11 rounded-lg px-5">
              <Link href="/app/settings/expenses">Switch them on</Link>
            </Button>
          ) : undefined
        }
        noAction="An owner or super admin switches them on."
      />
    );
  }
  return (
    <div className="flex w-full max-w-2xl flex-col gap-4">
      <nav aria-label="Claims" className="flex gap-2">
        {EXPENSE_GROUPS.map(([id, label]) => (
          <Button
            key={id}
            asChild
            variant={id === group ? "default" : "outline"}
            className="h-11 no-underline"
          >
            <Link href={href(id)} aria-current={id === group ? "page" : undefined}>
              {label}
            </Link>
          </Button>
        ))}
      </nav>
      {group === "approved" ? (
        <p className="m-0 text-sm text-fg-muted">{EXPENSE_NOT_PAID_YET}</p>
      ) : null}
      {list.rows.length === 0 ? (
        <EmptyState
          message={
            group === "waiting"
              ? "No claims are waiting."
              : group === "approved"
                ? "No approved claims yet."
                : "No claims have been closed."
          }
          help="expense-claims"
          noAction="Claims arrive from staff."
        />
      ) : (
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {list.rows.map((claim, i) => (
            <ReviewCard
              key={claim.id}
              claim={claim}
              options={options[i] ?? null}
              costWriter={list.costWriter}
              finance={list.finance}
            />
          ))}
        </ul>
      )}
      {list.total > EXPENSE_PAGE_SIZE ? (
        <div className="flex items-center justify-between gap-3">
          {page > 1 ? (
            <Button asChild variant="outline" className="h-11">
              <Link href={href(group, page - 1)}>Newer</Link>
            </Button>
          ) : (
            <span />
          )}
          <span className="text-sm text-fg-muted">{list.total} claims</span>
          {page * EXPENSE_PAGE_SIZE < list.total ? (
            <Button asChild variant="outline" className="h-11">
              <Link href={href(group, page + 1)}>Older</Link>
            </Button>
          ) : (
            <span />
          )}
        </div>
      ) : null}
    </div>
  );
}

/** Expense claims to approve (slice 3.2): the line manager, then Finance above the limit. */
export default function Page({ searchParams }: PageProps<"/app/expenses">) {
  return (
    <RouteGate href={PATH}>
      <div className="flex flex-col gap-4">
        <PageHeader title="Expense claims" description="Receipts to be repaid." />
        <Suspense fallback={<span aria-hidden className="h-64 w-full rounded bg-surface" />}>
          <Claims searchParams={searchParams} />
        </Suspense>
      </div>
    </RouteGate>
  );
}
