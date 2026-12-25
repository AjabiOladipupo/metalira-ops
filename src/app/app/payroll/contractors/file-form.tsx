"use client";

import { useActionState } from "react";

import { FormAlert, SubmitButton } from "@/components/form";
import { keepForm } from "@/lib/keep-form";
import { contractorFileAction } from "@/server/payroll/contractor-actions";

export function FileForm({ rows }: { rows: { id: string; label: string; ready: boolean }[] }) {
  const [state, action] = useActionState(contractorFileAction, null);
  return (
    <form action={action} onReset={keepForm(state)} className="flex max-w-xl flex-col gap-2">
      {rows.map((r) => (
        <label key={r.id} className="flex min-h-11 cursor-pointer items-center gap-3 text-sm">
          <input
            type="checkbox"
            name="paymentId"
            value={r.id}
            defaultChecked={r.ready}
            disabled={!r.ready}
            className="size-[18px] shrink-0 accent-foreground"
          />
          <span>
            {r.label}
            {r.ready ? "" : " · no approved account ready yet"}
          </span>
        </label>
      ))}
      <SubmitButton pendingLabel="Making the file…">Make the bank file</SubmitButton>
      {state?.ok ? (
        <p role="status" className="m-0 text-sm font-medium">
          {state.message}
        </p>
      ) : (
        <FormAlert message={state?.message} />
      )}
    </form>
  );
}
