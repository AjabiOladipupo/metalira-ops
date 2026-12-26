import { formatDate, formatDateTime } from "@/lib/dates";
import { MASK } from "@/lib/mask";
import { accountState, type loadContractorData } from "@/server/payroll/contractors";

import { AccountDecision, AccountForm } from "./forms";

/** A payee's bank account and its second-person approval, on their own page and on a supplier's. */
export function ContractorAccountSection({
  contractor,
  accounts,
  userId,
  canApprove,
}: {
  contractor: { id: string; archived_at: string | null };
  accounts: Awaited<ReturnType<typeof loadContractorData>>["accounts"];
  userId: string;
  canApprove: boolean;
}) {
  const state = accountState(accounts.filter((a) => a.contractor_id === contractor.id));
  const line = (a: NonNullable<typeof state.current>) =>
    `${a.bank_name} ${MASK}${a.account_number_last4} · ${a.account_name}`;

  return (
    <section className="flex flex-col gap-2">
      <h3 className="m-0 text-sm font-semibold">Bank account</h3>
      <p className="m-0 text-sm">
        {state.current ? line(state.current) : "No account is ready to be paid yet."}
      </p>
      {state.onHold ? (
        <>
          <p className="m-0 text-sm">
            {line(state.onHold)}: approved, used from {formatDateTime(state.onHold.applies_after!)}
          </p>
          {canApprove ? (
            <AccountDecision
              id={state.onHold.id}
              buttons={[{ decision: "cancel", label: "Stop this account" }]}
            />
          ) : null}
        </>
      ) : null}
      {state.pending ? (
        <>
          <p className="m-0 text-sm">
            {line(state.pending)}: waiting for approval, entered{" "}
            {formatDate(state.pending.requested_at)}
          </p>
          <AccountDecision
            id={state.pending.id}
            buttons={
              state.pending.requested_by === userId
                ? [{ decision: "cancel", label: "Withdraw" }]
                : canApprove
                  ? [
                      { decision: "approve", label: "Approve account" },
                      { decision: "reject", label: "Reject" },
                    ]
                  : []
            }
          />
        </>
      ) : contractor.archived_at ? null : (
        <details>
          <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium">
            {state.current ? "Change the account" : "Add an account"}
          </summary>
          <div className="py-2">
            <AccountForm contractorId={contractor.id} />
          </div>
        </details>
      )}
    </section>
  );
}
