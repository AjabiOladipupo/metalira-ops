import Link from "next/link";

import { ExpenseFormToggle } from "@/app/app/expenses/_components/claim-form";
import { MyExpenseClaims } from "@/app/app/expenses/_components/my-claims";
import { Button } from "@/components/ui/button";
import { EXPENSE_NOT_PAID_YET, EXPENSE_PAGE_SIZE } from "@/lib/expenses";
import { formatNaira } from "@/lib/money";
import { createServerSupabase } from "@/lib/supabase/server";
import { loadExpenseState, loadMyExpenseSites, loadMyExpenses } from "@/server/people/expenses";

/** One's own expense claims: the worker app, and a linked manager's My expenses. */
export async function MyExpensesView({
  organisationId,
  page,
  path,
}: {
  organisationId: string;
  page: number;
  path: "/m/expenses" | "/app/my-expenses";
}) {
  const supabase = await createServerSupabase();
  const state = await loadExpenseState(supabase, organisationId);
  if (!state || (!state.enabled && !state.hasOwnClaims)) {
    return (
      <p className="m-0 text-[15px]">
        Your company doesn&apos;t take expense claims in the app. Ask your manager how to claim.
      </p>
    );
  }
  const [mine, sites] = await Promise.all([
    loadMyExpenses(supabase, organisationId, page),
    state.enabled && state.workerId ? loadMyExpenseSites(supabase, organisationId) : [],
  ]);
  return (
    <div className="flex flex-col gap-4">
      <p className="m-0 text-sm text-fg-muted">
        Your line manager approves each claim
        {state.financeLimitKobo > 0n
          ? `, and Finance too above ${formatNaira(state.financeLimitKobo)}`
          : ", and then Finance"}
        . {EXPENSE_NOT_PAID_YET}
      </p>
      {state.enabled && state.workerId ? (
        <ExpenseFormToggle sites={sites} today={state.today} />
      ) : null}
      {mine.rows.length === 0 ? (
        <p className="m-0 text-[15px]" data-testid="my-expenses-empty">
          No claims yet.
        </p>
      ) : (
        <MyExpenseClaims rows={mine.rows} receiptBase={`${path}/receipt`} />
      )}
      {mine.total > EXPENSE_PAGE_SIZE ? (
        <div className="flex items-center justify-between gap-3">
          {page > 1 ? (
            <Button asChild variant="outline" className="h-11">
              <Link href={`${path}?page=${page - 1}`}>Newer</Link>
            </Button>
          ) : (
            <span />
          )}
          <span className="text-sm text-fg-muted">{mine.total} claims</span>
          {page * EXPENSE_PAGE_SIZE < mine.total ? (
            <Button asChild variant="outline" className="h-11">
              <Link href={`${path}?page=${page + 1}`}>Older</Link>
            </Button>
          ) : (
            <span />
          )}
        </div>
      ) : null}
    </div>
  );
}

/** A page number from the address. */
export function pageNumber(value: string | string[] | undefined): number {
  const n = Number(Array.isArray(value) ? value[0] : value);
  return Number.isInteger(n) && n > 0 && n <= 100000 ? n : 1;
}
