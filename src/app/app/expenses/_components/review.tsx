"use client";

import { useActionState, useState } from "react";

import { FormAlert } from "@/components/form";
import { Button } from "@/components/ui/button";
import { useSay } from "@/components/words";
import { formatDate } from "@/lib/dates";
import { BARRED_APPROVAL_TEXT } from "@/lib/extra-approvals";
import {
  EXPENSE_CONFIRM_TEXT,
  expenseCategoryLabel,
  expenseStatusText,
  type ExpenseTagOptions,
  type ReviewClaim,
} from "@/lib/expenses";
import { keepForm } from "@/lib/keep-form";
import { formatNaira, toKobo } from "@/lib/money";
import {
  cancelExpenseAction,
  costExpenseAction,
  decideExpenseAction,
  paidOutsideExpenseAction,
  undoPaidOutsideExpenseAction,
} from "@/server/people/expense-actions";

const INPUT =
  "h-11 w-full min-w-0 rounded-lg border border-line bg-background px-3 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal";

/** "No site", a site or a client, as one choice. */
function WhereFields({
  options,
  current,
  costWriter,
  allowDefault,
  projectId,
  rebillable,
}: {
  options: ExpenseTagOptions;
  current: string;
  costWriter: boolean;
  /** Leave it to where the claimant said (no choice sent). */
  allowDefault: boolean;
  projectId?: string | null;
  rebillable?: boolean;
}) {
  const say = useSay();
  return (
    <>
      <label className="flex flex-col gap-1 text-sm font-medium">
        Where the cost goes
        <select name="tag" defaultValue={current} className={INPUT}>
          {allowDefault ? <option value="">Where the person said</option> : null}
          <option value="overhead">{say("No {site} (overhead)")}</option>
          {options.sites.length > 0 ? (
            <optgroup label={say("{Sites}")}>
              {options.sites.map((s) => (
                <option key={s.id} value={`site:${s.id}`}>
                  {s.name}
                </option>
              ))}
            </optgroup>
          ) : null}
          {options.clients.length > 0 ? (
            <optgroup label="Clients">
              {options.clients.map((c) => (
                <option key={c.id} value={`client:${c.id}`}>
                  {c.name}
                </option>
              ))}
            </optgroup>
          ) : null}
        </select>
      </label>
      {options.projects.length > 0 ? (
        <label className="flex flex-col gap-1 text-sm font-medium">
          Project (if any)
          <select name="projectId" defaultValue={projectId ?? ""} className={INPUT}>
            <option value="">None</option>
            {options.projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {costWriter ? (
        <label className="flex min-h-11 items-center gap-2 text-sm font-medium">
          <input
            type="checkbox"
            name="rebillable"
            defaultChecked={rebillable}
            className="size-[18px] accent-foreground"
          />
          Bill this to the client
        </label>
      ) : null}
    </>
  );
}

function Message({ state }: { state: { ok: boolean; message: string } | null }) {
  if (state?.ok) {
    return (
      <p role="status" className="m-0 text-sm font-medium">
        {state.message}
      </p>
    );
  }
  return <FormAlert message={state?.message} />;
}

function Decide({
  claim,
  options,
  costWriter,
}: {
  claim: ReviewClaim;
  options: ExpenseTagOptions | null;
  costWriter: boolean;
}) {
  const [state, action, pending] = useActionState(decideExpenseAction, null);
  const [refusing, setRefusing] = useState(false);
  const last = claim.can === "finance" || !claim.needsFinance;
  return (
    <form action={action} onReset={keepForm(state)} className="flex flex-col gap-3">
      <input type="hidden" name="claimId" value={claim.id} />
      <input type="hidden" name="step" value={claim.can ?? ""} />
      {last && options && !refusing ? (
        <details>
          <summary className="min-h-11 cursor-pointer py-2.5 text-sm font-medium">
            Where the cost goes
          </summary>
          <div className="flex flex-col gap-3 pt-2">
            <WhereFields options={options} current="" costWriter={costWriter} allowDefault />
          </div>
        </details>
      ) : null}
      {refusing ? (
        <label className="flex flex-col gap-1 text-sm font-medium">
          Why not? The person sees this.
          <input name="reason" required minLength={3} maxLength={300} className={INPUT} />
        </label>
      ) : null}
      {refusing ? null : (
        <label className="flex min-h-11 items-start gap-2 text-sm font-medium">
          <input
            type="checkbox"
            name="business"
            required
            className="mt-0.5 size-[18px] shrink-0 accent-foreground"
          />
          {EXPENSE_CONFIRM_TEXT}
        </label>
      )}
      <div className="flex flex-wrap gap-2">
        {refusing ? (
          <>
            <Button type="submit" name="approve" value="false" disabled={pending}>
              Do not approve
            </Button>
            <Button type="button" variant="outline" onClick={() => setRefusing(false)}>
              Back
            </Button>
          </>
        ) : (
          <>
            <Button
              type="submit"
              name="approve"
              value="true"
              disabled={pending || claim.barred || (last && !!claim.extraWaiting)}
            >
              Approve
            </Button>
            <Button type="button" variant="outline" onClick={() => setRefusing(true)}>
              Reject
            </Button>
          </>
        )}
      </div>
      {claim.extraWaiting ? (
        <p className="m-0 text-sm font-medium">
          {last
            ? `Waiting for ${claim.extraWaiting} to approve first.`
            : `${claim.extraWaiting} also approves this claim.`}
        </p>
      ) : null}
      {claim.barred ? <p className="m-0 text-sm font-medium">{BARRED_APPROVAL_TEXT}</p> : null}
      <Message state={state} />
    </form>
  );
}

function Move({ claim, options }: { claim: ReviewClaim; options: ExpenseTagOptions }) {
  const [state, action, pending] = useActionState(costExpenseAction, null);
  const cost = claim.cost!;
  const current =
    cost.tagKind === "site"
      ? `site:${cost.siteId}`
      : cost.tagKind === "client"
        ? `client:${cost.clientId}`
        : "overhead";
  return (
    <details>
      <summary className="min-h-11 cursor-pointer py-2.5 text-sm font-medium">
        Move the cost or bill it
      </summary>
      <form action={action} onReset={keepForm(state)} className="flex flex-col gap-3 pt-2">
        <input type="hidden" name="claimId" value={claim.id} />
        <WhereFields
          options={options}
          current={current}
          costWriter
          allowDefault={false}
          projectId={cost.projectId}
          rebillable={cost.rebillable}
        />
        <Button type="submit" variant="outline" disabled={pending} className="self-start">
          Save
        </Button>
        <Message state={state} />
      </form>
    </details>
  );
}

function PaidOutside({ claimId }: { claimId: string }) {
  const [state, action, pending] = useActionState(paidOutsideExpenseAction, null);
  return (
    <details>
      <summary className="min-h-11 cursor-pointer py-2.5 text-sm font-medium">
        Paid outside payroll
      </summary>
      <form action={action} onReset={keepForm(state)} className="flex flex-col gap-3 pt-2">
        <input type="hidden" name="claimId" value={claimId} />
        <label className="flex flex-col gap-1 text-sm font-medium">
          How was it paid?
          <input name="reason" required minLength={3} maxLength={300} className={INPUT} />
        </label>
        <p className="m-0 text-sm text-fg-muted">
          No pay run will take it. Its cost stays. You can undo this.
        </p>
        <Button type="submit" variant="outline" disabled={pending} className="self-start">
          Record as paid
        </Button>
        <Message state={state} />
      </form>
    </details>
  );
}

function UndoPaidOutside({ claimId }: { claimId: string }) {
  const [state, action, pending] = useActionState(undoPaidOutsideExpenseAction, null);
  return (
    <details>
      <summary className="min-h-11 cursor-pointer py-2.5 text-sm font-medium">
        Undo paid outside payroll
      </summary>
      <form action={action} onReset={keepForm(state)} className="flex flex-col gap-3 pt-2">
        <input type="hidden" name="claimId" value={claimId} />
        <label className="flex flex-col gap-1 text-sm font-medium">
          Why are you undoing it?
          <input name="reason" required minLength={3} maxLength={300} className={INPUT} />
        </label>
        <p className="m-0 text-sm text-fg-muted">
          Only undo if it wasn&apos;t paid. The next pay run will pay it.
        </p>
        <Button type="submit" variant="outline" disabled={pending} className="self-start">
          Undo
        </Button>
        <Message state={state} />
      </form>
    </details>
  );
}

function Cancel({ claimId }: { claimId: string }) {
  const [state, action, pending] = useActionState(cancelExpenseAction, null);
  return (
    <details>
      <summary className="min-h-11 cursor-pointer py-2.5 text-sm font-medium">
        Cancel this claim
      </summary>
      <form action={action} onReset={keepForm(state)} className="flex flex-col gap-3 pt-2">
        <input type="hidden" name="claimId" value={claimId} />
        <label className="flex flex-col gap-1 text-sm font-medium">
          Why? The person sees this.
          <input name="reason" required minLength={3} maxLength={300} className={INPUT} />
        </label>
        <p className="m-0 text-sm text-fg-muted">
          Its cost is reversed. A corrected claim is sent as a new one.
        </p>
        <Button type="submit" variant="outline" disabled={pending} className="self-start">
          Cancel the claim
        </Button>
        <Message state={state} />
      </form>
    </details>
  );
}

/** One claim on the review page, with what the viewer may do to it. */
export function ReviewCard({
  claim,
  options,
  costWriter,
  finance,
}: {
  claim: ReviewClaim;
  options: ExpenseTagOptions | null;
  costWriter: boolean;
  finance: boolean;
}) {
  return (
    <li
      className="flex flex-col gap-2 rounded-xl border border-line p-4"
      data-testid="expense-claim"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="text-lg font-semibold">{formatNaira(toKobo(claim.amountKobo))}</span>
        <span className="text-sm text-fg-muted">{formatDate(claim.spentOn)}</span>
      </div>
      <p className="m-0 text-sm font-medium">
        {claim.workerName} · {claim.staffId}
      </p>
      <p className="m-0 text-sm break-words">
        {expenseCategoryLabel(claim.category)} · {claim.note}
        {claim.siteName ? ` · ${claim.siteName}` : ""}
      </p>
      <p className="m-0 text-sm text-fg-muted" data-testid="expense-status">
        {expenseStatusText(claim)}
        {claim.needsFinance && claim.status === "waiting_manager"
          ? " · Finance approves it too"
          : ""}
      </p>
      {claim.standIn ? (
        <p className="m-0 text-sm break-words text-fg-muted">Approved by {claim.standIn}</p>
      ) : null}
      {claim.reason ? (
        <p className="m-0 text-sm break-words text-fg-muted">{claim.reason}</p>
      ) : null}
      {claim.payrollWarning ? (
        <p className="m-0 text-sm font-medium" data-testid="expense-payroll-warning">
          {claim.payrollWarning === "ended"
            ? "This person has left. Their claim goes on the next monthly run unless you pay it another way."
            : "This person is left off payroll, so salary won't repay this claim."}{" "}
          {finance ? "If you pay it another way, record it as paid outside payroll." : ""}
        </p>
      ) : null}
      {claim.lookAlikes > 0 ? (
        <p className="m-0 text-sm font-medium">
          Check:{" "}
          {claim.lookAlikes === 1 ? "1 other claim is" : `${claim.lookAlikes} other claims are`} for
          the same amount on the same day.
        </p>
      ) : null}
      <a
        href={`/app/expenses/receipt/${claim.id}`}
        target="_blank"
        rel="noreferrer"
        className="min-h-11 self-start py-2.5 text-sm font-medium underline"
      >
        See receipt
      </a>
      {finance && !claim.own && claim.status === "paid_outside" ? (
        <UndoPaidOutside claimId={claim.id} />
      ) : null}
      {claim.own ? (
        <p className="m-0 text-sm text-fg-muted">Your own claim. Someone else decides it.</p>
      ) : null}
      {claim.can ? <Decide claim={claim} options={options} costWriter={costWriter} /> : null}
      {!claim.own && (claim.status === "approved" || claim.status === "paid_outside") ? (
        <>
          {claim.cost?.billed ? (
            <p className="m-0 text-sm text-fg-muted">Its cost is on an invoice.</p>
          ) : (
            <>
              {claim.cost && costWriter && options ? (
                <Move claim={claim} options={options} />
              ) : null}
              {finance && !claim.pay && claim.status === "approved" ? (
                <>
                  <PaidOutside claimId={claim.id} />
                  <Cancel claimId={claim.id} />
                </>
              ) : null}
            </>
          )}
        </>
      ) : null}
    </li>
  );
}
