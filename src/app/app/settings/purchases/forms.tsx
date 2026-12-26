"use client";

import { useActionState } from "react";

import { FormAlert, SelectField, SubmitButton } from "@/components/form";
import { keepForm } from "@/lib/keep-form";
import {
  buyingSwitchAction,
  firstApproverAction,
  type PurchaseActionState,
} from "@/server/business/purchase-actions";
import { billsNeedRequestAction } from "@/server/revenue/bill-actions";

function Said({ state }: { state: { ok: boolean; message?: string } | null }) {
  return state?.ok ? (
    <p role="status" className="m-0 text-sm font-medium">
      {state.message}
    </p>
  ) : (
    <FormAlert message={state?.message} />
  );
}

export function BuyingSwitchForm({ enabled }: { enabled: boolean }) {
  const [state, action] = useActionState(buyingSwitchAction, null);
  return (
    <form action={action} onReset={keepForm(state)} className="flex max-w-md flex-col gap-4">
      <label className="flex min-h-11 cursor-pointer items-center gap-3 text-base font-semibold">
        <input
          type="checkbox"
          name="enabled"
          defaultChecked={enabled}
          className="size-[18px] accent-foreground"
        />
        Use Buying in the app
      </label>
      <SubmitButton pendingLabel="Saving…">Save</SubmitButton>
      <Said state={state} />
    </form>
  );
}

export function BillsNeedRequestForm({ required }: { required: boolean }) {
  const [state, action] = useActionState(billsNeedRequestAction, null);
  return (
    <form action={action} onReset={keepForm(state)} className="flex max-w-md flex-col gap-4">
      <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm font-medium">
        <input
          type="checkbox"
          name="required"
          defaultChecked={required}
          className="size-[18px] accent-foreground"
        />
        Every supplier bill needs an approved purchase request
      </label>
      <SubmitButton pendingLabel="Saving…">Save</SubmitButton>
      <Said state={state} />
    </form>
  );
}

export function FirstApproverForm({
  current,
  options,
}: {
  current: string;
  options: { value: string; label: string }[];
}) {
  const [state, action] = useActionState(firstApproverAction, null);
  return (
    <form action={action} onReset={keepForm(state)} className="flex max-w-md flex-col gap-4">
      <SelectField
        label="Who approves first"
        name="userId"
        required
        placeholder="Choose a person"
        defaultValue={current}
        options={options}
        hint="Requests waiting now move to this person. An owner always approves last."
      />
      <SubmitButton pendingLabel="Saving…">Save</SubmitButton>
      <Said state={state} />
    </form>
  );
}
