"use client";

import { useActionState } from "react";

import { FormAlert } from "@/components/form";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/dates";
import { EXPENSE_STATUS_TEXT, expenseCategoryLabel, type ExpenseClaim } from "@/lib/expenses";
import { keepForm } from "@/lib/keep-form";
import { formatNaira, toKobo } from "@/lib/money";
import { withdrawExpenseAction } from "@/server/people/expense-actions";

function Withdraw({ claimId }: { claimId: string }) {
  const [state, action, pending] = useActionState(withdrawExpenseAction, null);
  return (
    <form action={action} onReset={keepForm(state)} className="flex flex-col gap-2">
      <input type="hidden" name="claimId" value={claimId} />
      <Button type="submit" variant="outline" disabled={pending} className="h-11 rounded-lg">
        {pending ? "Taking back…" : "Take back"}
      </Button>
      <FormAlert message={state?.ok === false ? state.message : undefined} />
    </form>
  );
}

/** One's own claims, newest first. `receiptBase` is the route that opens a receipt. */
export function MyExpenseClaims({
  rows,
  receiptBase,
}: {
  rows: ExpenseClaim[];
  receiptBase: string;
}) {
  return (
    <ul className="m-0 flex list-none flex-col gap-3 p-0" data-testid="my-expenses">
      {rows.map((c) => (
        <li key={c.id} className="flex flex-col gap-2 rounded-xl border border-line p-4">
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-lg font-semibold">{formatNaira(toKobo(c.amountKobo))}</span>
            <span className="text-sm text-fg-muted">{formatDate(c.spentOn)}</span>
          </div>
          <p className="m-0 text-sm break-words">
            {expenseCategoryLabel(c.category)} · {c.note}
            {c.siteName ? ` · ${c.siteName}` : ""}
          </p>
          <p className="m-0 text-sm font-medium" data-testid="expense-status">
            {EXPENSE_STATUS_TEXT[c.status]}
          </p>
          {c.reason ? <p className="m-0 text-sm break-words text-fg-muted">{c.reason}</p> : null}
          <a
            href={`${receiptBase}/${c.id}`}
            target="_blank"
            rel="noreferrer"
            className="min-h-11 self-start py-2 text-sm font-medium underline"
          >
            See receipt
          </a>
          {c.status === "waiting_manager" || c.status === "waiting_finance" ? (
            <Withdraw claimId={c.id} />
          ) : null}
        </li>
      ))}
    </ul>
  );
}
