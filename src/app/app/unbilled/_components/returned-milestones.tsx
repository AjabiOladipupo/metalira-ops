"use client";

import Link from "next/link";
import { useActionState } from "react";

import { Field, FormAlert, SubmitButton } from "@/components/form";
import { formatNaira } from "@/lib/money";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { stopMilestoneBillingAction } from "@/server/projects/review-actions";
import { keepForm } from "@/lib/keep-form";

/**
 * Slice 8.7 (review L1): milestones back in Ready to bill after their invoice line was credited in
 * full. An owner, a super admin or Finance may keep one off invoices for good ("Don't bill
 * again", with a reason); others see the list only. Amounts arrive as whole-kobo text.
 */

export interface ReturnedMilestoneRow {
  reviewId: string;
  projectId: string;
  text: string;
  amountKobo: string;
}

function StopForm({ row }: { row: ReturnedMilestoneRow }) {
  const [state, formAction] = useActionState<CompanyFormState, FormData>(
    stopMilestoneBillingAction,
    null,
  );
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  if (state?.ok) {
    return (
      <p className="m-0 text-fg-muted" role="status" data-testid="milestone-billing-stopped">
        Kept off invoices.
      </p>
    );
  }
  return (
    <details>
      <summary className="cursor-pointer font-semibold">Don&apos;t bill again</summary>
      <form
        action={formAction}
        onReset={keepForm(state)}
        aria-label="Don't bill this milestone again"
        className="flex flex-col gap-3 pt-2"
        data-testid="milestone-stop-form"
      >
        <input type="hidden" name="reviewId" value={row.reviewId} />
        <input type="hidden" name="projectId" value={row.projectId} />
        <Field
          label="Why it isn't billed again"
          name="reason"
          required
          maxLength={500}
          error={errors?.reason}
          hint="Kept with the milestone. It stays off every later invoice."
        />
        {state && !state.ok && state.formError ? <FormAlert message={state.formError} /> : null}
        <SubmitButton pendingLabel="Saving…" className="sm:w-auto sm:self-start sm:px-5">
          Don&apos;t bill again
        </SubmitButton>
      </form>
    </details>
  );
}

export function ReturnedMilestones({
  rows,
  canStop,
}: {
  rows: ReturnedMilestoneRow[];
  canStop: boolean;
}) {
  if (rows.length === 0) return null;
  return (
    <section
      aria-labelledby="unbilled-returned-milestones"
      className="flex flex-col gap-2 rounded-xl border border-line p-4 text-[13px]"
      data-testid="unbilled-returned-milestones"
    >
      <h2 id="unbilled-returned-milestones" className="m-0 text-sm font-semibold">
        {rows.length} credited {rows.length === 1 ? "milestone" : "milestones"} back in Ready to
        bill
      </h2>
      <p className="m-0 text-fg-muted">
        Their invoice line was credited in full, so they go on the next draft.
        {canStop ? " Keep one off invoices if it shouldn't be billed again." : ""}
      </p>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {rows.map((m) => (
          <li key={m.reviewId} className="flex min-w-0 flex-col gap-1 break-words">
            <span>
              <Link href={`/app/projects/${m.projectId}`} className="font-medium">
                {m.text}
              </Link>
              , {formatNaira(BigInt(m.amountKobo))}
            </span>
            {canStop ? <StopForm row={m} /> : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
