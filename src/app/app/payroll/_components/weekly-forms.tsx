"use client";

import { useActionState } from "react";

import { FormAlert, SubmitButton } from "@/components/form";
import { keepForm } from "@/lib/keep-form";
import {
  weeklyPaySwitchAction,
  weeklyPersonAction,
  weeklyRunAction,
  type WeeklyState,
} from "@/server/payroll/weekly-actions";

const field = "h-11 rounded-lg border border-line bg-background px-3 text-base";
const label = "flex flex-col gap-1 text-sm font-medium";

function Result({ state }: { state: WeeklyState }) {
  return state?.ok ? (
    <p role="status" className="m-0 text-sm font-medium">
      {state.message}
    </p>
  ) : (
    <FormAlert message={state?.message} />
  );
}

export function WeeklySwitchForm({ enabled }: { enabled: boolean }) {
  const [state, action] = useActionState(weeklyPaySwitchAction, null);
  return (
    <form action={action} onReset={keepForm(state)} className="flex flex-col items-start gap-2">
      <input type="hidden" name="enabled" value={String(!enabled)} />
      <SubmitButton pendingLabel="Saving…">
        {enabled ? "Switch weekly pay off" : "Switch weekly pay on"}
      </SubmitButton>
      <Result state={state} />
    </form>
  );
}

export function WeeklyRunForm({ monday, payDate }: { monday: string; payDate: string }) {
  const [state, action] = useActionState(weeklyRunAction, null);
  return (
    <form action={action} onReset={keepForm(state)} className="flex max-w-md flex-col gap-3">
      <label className={label}>
        Week starting (a Monday)
        <input type="date" name="weekStart" required defaultValue={monday} className={field} />
      </label>
      <label className={label}>
        Pay date
        <input type="date" name="payDate" required defaultValue={payDate} className={field} />
      </label>
      <SubmitButton pendingLabel="Preparing…">Prepare weekly pay</SubmitButton>
      <Result state={state} />
    </form>
  );
}

export function WeeklyPersonForm({
  workers,
  cycles,
}: {
  workers: readonly { id: string; name: string }[];
  cycles: readonly { value: string; label: string }[];
}) {
  const [state, action] = useActionState(weeklyPersonAction, null);
  return (
    <form action={action} onReset={keepForm(state)} className="flex max-w-md flex-col gap-3">
      <label className={label}>
        Person
        <select name="workerId" required className={field}>
          {workers.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
        </select>
      </label>
      <label className={label}>
        Paid
        <select name="weekly" className={field}>
          <option value="true">By the week</option>
          <option value="false">By the month again</option>
        </select>
      </label>
      <label className={label}>
        From the pay cycle
        <select name="effectiveFrom" className={field}>
          {cycles.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>
      </label>
      <SubmitButton pendingLabel="Saving…">Save how they are paid</SubmitButton>
      <Result state={state} />
    </form>
  );
}
